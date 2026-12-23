/// <reference types="@cloudflare/workers-types" />

import { isPrivateKey, THUMB_SUFFIX } from "@captureflow/shared/object-keys";
import { parseRecordingConfigJson } from "@/lib/recording-config";
import type { RecordingBlur } from "./blurs";
import { newStorageId } from "./media-url";
import { posterThumbnail, THUMB_CACHE_CONTROL } from "./poster-blur";
import {
  markStale,
  sweepStaleMedia,
  type OriginalEnv,
} from "./private-original";
import { MEDIA_CACHE_CONTROL } from "./r2";
import {
  blursOf,
  copyObjectsOf,
  coveringBlurs,
  isCurrentCopy,
  parseSafeCopy,
  parseSafeJob,
  viewerRecording,
  type SafeCopy,
  type SafeJob,
  type StaleObject,
} from "./safe-copy";
import { SAFE_PART_BYTES } from "./safe-copy-plan";
import type { RecordingRow } from "./types";

/*
 * Making the copy viewers get. The owner's browser paints it, with the same
 * code as the preview and the exports, and sends it here in parts. A new start
 * takes over from an earlier one, whose parts are then refused.
 */
export const MAX_STARTS_PER_HOUR = 12;
const HOUR_MS = 60 * 60 * 1000;
const MAX_POSTER_BYTES = 4 * 1024 * 1024;

export type SafeState = "none" | "ready" | "outdated" | "processing";

export type SafeStatus = {
  // What viewers get now: "outdated" is an earlier copy that still hides everything.
  state: SafeState;
  failed: boolean;
};

export type StartedJob = {
  id: string;
  blurs: RecordingBlur[];
};

export type StartResult =
  | { kind: "started"; job: StartedJob }
  | { kind: "ready" }
  | { kind: "limit" }
  | { kind: "busy" };

export function safeStatusOf(row: RecordingRow): SafeStatus {
  const blurs = blursOf(row.configJson);
  const failed = parseSafeJob(row.safeJobJson)?.status === "failed";
  if (coveringBlurs(blurs).length === 0)
    return { state: "none", failed: false };
  if (isCurrentCopy(parseSafeCopy(row.safeCopyJson), blurs)) {
    return { state: "ready", failed: false };
  }
  return { state: viewerRecording(row) ? "outdated" : "processing", failed };
}

// A copy is much the size of its original; this leaves room for a tiny one.
export const maxCopyBytes = (originalBytes: number): number =>
  Math.max(512 * 1024 * 1024, originalBytes * 6);

const posterKeyFor = (videoKey: string): string =>
  videoKey.replace(/^videos\//, "posters/").replace(/\.mp4$/, ".jpg");
const thumbKeyFor = (videoKey: string): string =>
  posterKeyFor(videoKey).replace(/\.jpg$/, THUMB_SUFFIX);

async function replaceJob(
  db: D1Database,
  row: Pick<RecordingRow, "slug" | "safeJobJson">,
  job: SafeJob,
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE recordings SET safe_job_json = ?2
        WHERE slug = ?1 AND safe_job_json IS ?3`,
    )
    .bind(row.slug, JSON.stringify(job), row.safeJobJson)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function abortSafeUpload(
  bucket: R2Bucket,
  job: SafeJob | null,
): Promise<void> {
  if (!job?.uploadId) return;
  // Gone already when it finished or was aborted before.
  await bucket
    .resumeMultipartUpload(job.key, job.uploadId)
    .abort()
    .catch(() => undefined);
}

export async function startSafeCopy(
  env: OriginalEnv,
  row: RecordingRow,
  now = Date.now(),
): Promise<StartResult> {
  const blurs = blursOf(row.configJson);
  if (
    coveringBlurs(blurs).length === 0 ||
    isCurrentCopy(parseSafeCopy(row.safeCopyJson), blurs)
  ) {
    return { kind: "ready" };
  }
  const last = parseSafeJob(row.safeJobJson);
  const starts = (last?.starts ?? []).filter((at) => at > now - HOUR_MS);
  if (starts.length >= MAX_STARTS_PER_HOUR) return { kind: "limit" };
  const key = `videos/${newStorageId()}.mp4`;
  const upload = await env.BUCKET.createMultipartUpload(key, {
    httpMetadata: {
      contentType: "video/mp4",
      cacheControl: MEDIA_CACHE_CONTROL,
    },
  });
  const job: SafeJob = {
    id: crypto.randomUUID(),
    key,
    uploadId: upload.uploadId,
    status: "making",
    blurs: coveringBlurs(blurs),
    starts: [...starts, now],
  };
  if (!(await replaceJob(env.DB, row, job))) {
    await abortSafeUpload(env.BUCKET, job);
    return { kind: "busy" };
  }
  if (last?.status === "making") await abortSafeUpload(env.BUCKET, last);
  return { kind: "started", job: { id: job.id, blurs: job.blurs } };
}

// The job if it is still the one being made.
export function runningJob(row: RecordingRow, jobId: string): SafeJob | null {
  const job = parseSafeJob(row.safeJobJson);
  return job?.id === jobId && job.status === "making" ? job : null;
}

export async function putSafePart(
  env: OriginalEnv,
  row: RecordingRow,
  job: SafeJob,
  partNumber: number,
  body: ArrayBuffer,
): Promise<{ partNumber: number; etag: string } | null> {
  const most = Math.ceil(maxCopyBytes(row.sizeBytes) / SAFE_PART_BYTES);
  if (
    !job.uploadId ||
    !Number.isInteger(partNumber) ||
    partNumber < 1 ||
    partNumber > most ||
    body.byteLength === 0 ||
    body.byteLength > SAFE_PART_BYTES
  ) {
    return null;
  }
  const part = await env.BUCKET.resumeMultipartUpload(
    job.key,
    job.uploadId,
  ).uploadPart(partNumber, body);
  return { partNumber, etag: part.etag };
}

export async function putSafePoster(
  env: OriginalEnv,
  job: SafeJob,
  body: ArrayBuffer,
): Promise<boolean> {
  if (body.byteLength === 0 || body.byteLength > MAX_POSTER_BYTES) return false;
  const thumb = posterThumbnail(body, "image/jpeg");
  if (!thumb) return false;
  await Promise.all([
    env.BUCKET.put(posterKeyFor(job.key), body, {
      httpMetadata: { contentType: "image/jpeg", cacheControl: "no-cache" },
    }),
    env.BUCKET.put(thumbKeyFor(job.key), thumb.thumb, {
      httpMetadata: {
        contentType: "image/jpeg",
        cacheControl: THUMB_CACHE_CONTROL,
      },
    }),
  ]);
  return true;
}

export async function finishSafeCopy(
  env: OriginalEnv,
  row: RecordingRow,
  job: SafeJob,
  parts: { partNumber: number; etag: string }[],
): Promise<boolean> {
  if (!job.uploadId) return false;
  const video = await env.BUCKET.resumeMultipartUpload(
    job.key,
    job.uploadId,
  ).complete(parts);
  const [poster, thumb] = await Promise.all([
    env.BUCKET.head(posterKeyFor(job.key)),
    env.BUCKET.head(thumbKeyFor(job.key)),
  ]);
  const copy: SafeCopy = {
    key: job.key,
    sizeBytes: video.size,
    posterKey: poster ? posterKeyFor(job.key) : null,
    thumbKey: thumb ? thumbKeyFor(job.key) : null,
    blurs: job.blurs,
  };
  const json = JSON.stringify(copy);
  const old = parseSafeCopy(row.safeCopyJson);
  const done: SafeJob = { ...job, uploadId: null, status: "done", blurs: [] };
  const [saved] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE recordings SET safe_copy_json = ?2, safe_job_json = ?3
        WHERE slug = ?1 AND safe_job_json IS ?4 AND safe_copy_json IS ?5`,
    ).bind(
      row.slug,
      json,
      JSON.stringify(done),
      row.safeJobJson,
      row.safeCopyJson,
    ),
    ...markStale(env.DB, old ? copyObjectsOf(old) : [], {
      slug: row.slug,
      column: "safe_copy_json",
      is: json,
    }),
  ]);
  if (!saved?.meta?.changes) {
    await env.BUCKET.delete(copyObjectsOf(copy).map(({ key }) => key));
    return false;
  }
  return true;
}

export async function failSafeCopy(
  env: OriginalEnv,
  row: RecordingRow,
  job: SafeJob,
): Promise<void> {
  await abortSafeUpload(env.BUCKET, job);
  await env.BUCKET.delete([posterKeyFor(job.key), thumbKeyFor(job.key)]);
  await replaceJob(env.DB, row, { ...job, uploadId: null, status: "failed" });
}

/*
 * Makes the copy the only video. Its blurs leave the settings, as they are part
 * of the picture now. False when there is no up-to-date copy to keep.
 */
export async function deleteOriginal(
  env: OriginalEnv,
  row: RecordingRow,
): Promise<boolean> {
  const config = parseRecordingConfigJson(row.configJson);
  const copy = parseSafeCopy(row.safeCopyJson);
  if (
    !copy ||
    !row.sourceKey ||
    !isPrivateKey(row.sourceKey) ||
    coveringBlurs(config.blurs).length === 0 ||
    !isCurrentCopy(copy, config.blurs)
  ) {
    return false;
  }
  const originals: StaleObject[] = [
    row.sourceKey,
    row.posterKey,
    row.posterThumbKey,
  ]
    .filter((key): key is string => !!key && isPrivateKey(key))
    .map((key) => ({ key, sizeBytes: 0 }));
  const [saved] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE recordings
          SET source_key = ?2, poster_key = ?3, poster_thumb_key = ?4,
              poster_blur = NULL, config_json = ?5, safe_copy_json = NULL,
              originals_id = NULL, hide_due_at = NULL, original_deleted_at = ?6,
              size_bytes = MIN(size_bytes, ?7)
        WHERE slug = ?1 AND config_json IS ?8 AND safe_copy_json IS ?9
          AND source_key IS ?10`,
    ).bind(
      row.slug,
      copy.key,
      copy.posterKey,
      copy.thumbKey,
      JSON.stringify({
        ...config,
        blurs: config.blurs.filter((blur) => blur.kind !== "blur"),
      }),
      Date.now(),
      copy.sizeBytes,
      row.configJson,
      row.safeCopyJson,
      row.sourceKey,
    ),
    ...markStale(env.DB, originals, {
      slug: row.slug,
      column: "source_key",
      is: copy.key,
    }),
  ]);
  if (!saved?.meta?.changes) return false;
  await sweepStaleMedia(env);
  return true;
}
