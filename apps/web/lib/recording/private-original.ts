/// <reference types="@cloudflare/workers-types" />

import {
  isPrivateKey,
  originalKeyFor,
  segmentPrefixFor,
  shareImagePrefixFor,
} from "@captureflow/shared/object-keys";
import { purgeUrls, type PurgeEnv } from "./cdn-purge";
import { createD1Db } from "./db-d1";
import { deleteObjectsWithPrefix } from "./r2-prefix";
import {
  copyObjectsOf,
  hidesOriginal,
  mediaKeyOf,
  parseSafeCopy,
  viewerRecording,
  type StaleObject,
} from "./safe-copy";
import type { RecordingRow } from "./types";

/*
 * Moves a blurred recording's original to a key no viewer was ever given, so
 * the addresses handed out before stop working. Pages and routes already
 * refuse it from the moment the blur is saved; this closes the CDN's side.
 * It runs behind the save, and the five-minute cron finishes what a stopped
 * Worker left. No binding or runtime imports: the cron bundle uses it.
 */
export type OriginalEnv = PurgeEnv & { BUCKET: R2Bucket };

const LEASE_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const COPY_PART_BYTES = 16 * 1024 * 1024;
const COPY_AT_ONCE = 3;
const PRIVATE_CACHE = "private, no-store";
const CRON_BATCH = 20;
const STALE_BATCH = 100;

async function copyObject(
  bucket: R2Bucket,
  from: string,
  to: string,
): Promise<void> {
  const head = await bucket.head(from);
  if (!head) throw new Error(`nothing to copy for ${from}`);
  const httpMetadata = {
    contentType: head.httpMetadata?.contentType,
    cacheControl: PRIVATE_CACHE,
  };
  const read = async (offset: number) => {
    const length = Math.min(COPY_PART_BYTES, head.size - offset);
    const part = await bucket.get(from, { range: { offset, length } });
    if (!part) throw new Error(`${from} went away while copying`);
    return part.arrayBuffer();
  };
  if (head.size <= COPY_PART_BYTES) {
    await bucket.put(to, await read(0), { httpMetadata });
    return;
  }
  const upload = await bucket.createMultipartUpload(to, { httpMetadata });
  const parts: R2UploadedPart[] = [];
  const count = Math.ceil(head.size / COPY_PART_BYTES);
  for (let i = 0; i < count; i += COPY_AT_ONCE) {
    const batch = Array.from(
      { length: Math.min(COPY_AT_ONCE, count - i) },
      async (_, n) =>
        upload.uploadPart(i + n + 1, await read((i + n) * COPY_PART_BYTES)),
    );
    parts.push(...(await Promise.all(batch)));
  }
  await upload.complete(parts);
}

const extensionOf = (key: string): string =>
  /\.([a-z0-9]+)$/i.exec(key)?.[1] ?? "bin";

// Leaves objects to sweepStaleMedia if the update before it in the batch took hold.
export function markStale(
  db: D1Database,
  objects: readonly StaleObject[],
  done: {
    slug: string;
    column: "source_key" | "safe_copy_json";
    is: string | null;
  },
): D1PreparedStatement[] {
  return objects.map(({ key, sizeBytes }) =>
    db
      .prepare(
        `INSERT OR REPLACE INTO stale_media (key, size_bytes, created_at)
         SELECT ?1, ?2, ?3 WHERE EXISTS (
           SELECT 1 FROM recordings WHERE slug = ?4 AND ${done.column} IS ?5)`,
      )
      .bind(key, sizeBytes, Date.now(), done.slug, done.is),
  );
}

// Takes the row only if nobody else is moving it. The id is kept, so another
// try writes over what an earlier one left and a delete finds all of it.
async function claim(
  env: OriginalEnv,
  slug: string,
): Promise<RecordingRow | null> {
  const now = Date.now();
  const res = await env.DB.prepare(
    `UPDATE recordings
        SET hide_due_at = ?2, originals_id = COALESCE(originals_id, ?3)
      WHERE slug = ?1 AND state = 'ready' AND hide_due_at <= ?4`,
  )
    .bind(slug, now + LEASE_MS, crypto.randomUUID().replace(/-/g, ""), now)
    .run();
  if (!res.meta?.changes) return null;
  return createD1Db(env.DB).getRecording(slug);
}

// A copy that shows something hidden since goes at once, not when the next one is ready.
async function dropUnsafeCopy(
  env: OriginalEnv,
  row: RecordingRow,
): Promise<void> {
  const copy = parseSafeCopy(row.safeCopyJson);
  if (!copy || viewerRecording(row)) return;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE recordings SET safe_copy_json = NULL
        WHERE slug = ?1 AND safe_copy_json IS ?2 AND config_json IS ?3`,
    ).bind(row.slug, row.safeCopyJson, row.configJson),
    ...markStale(
      env.DB,
      [
        ...copyObjectsOf(copy),
        { key: shareImagePrefixFor(row.storageKey), sizeBytes: 0 },
      ],
      { slug: row.slug, column: "safe_copy_json", is: null },
    ),
  ]);
  await sweepStaleMedia(env);
}

export async function hideOriginal(
  env: OriginalEnv,
  slug: string,
): Promise<void> {
  const row = await claim(env, slug);
  if (!row?.originalsId) return;
  await dropUnsafeCopy(env, row);
  const from = mediaKeyOf(row);
  if (isPrivateKey(from) || !hidesOriginal(row.configJson)) {
    // Due again right away if the blurs were saved once more meanwhile.
    await env.DB.prepare(
      `UPDATE recordings
          SET hide_due_at = CASE
            WHEN source_key IS ?2 AND config_json IS ?3 THEN NULL ELSE 0 END
        WHERE slug = ?1`,
    )
      .bind(slug, row.sourceKey, row.configJson)
      .run();
    return;
  }
  try {
    const { originalsId, posterKey, posterThumbKey } = row;
    const source = originalKeyFor(originalsId, extensionOf(from));
    const poster =
      posterKey && originalKeyFor(originalsId, extensionOf(posterKey));
    const thumb = posterThumbKey && originalKeyFor(originalsId, "thumb2.jpg");
    await copyObject(env.BUCKET, from, source);
    if (posterKey && poster) await copyObject(env.BUCKET, posterKey, poster);
    if (posterThumbKey && thumb) {
      await copyObject(env.BUCKET, posterThumbKey, thumb);
    }
    const old: StaleObject[] = [
      { key: from, sizeBytes: row.sizeBytes },
      { key: segmentPrefixFor(row.storageKey), sizeBytes: 0 },
      { key: shareImagePrefixFor(row.storageKey), sizeBytes: 0 },
    ];
    if (posterKey) old.push({ key: posterKey, sizeBytes: row.sizeBytes });
    if (posterThumbKey) old.push({ key: posterThumbKey, sizeBytes: 0 });
    // A poster replaced meanwhile fails this, and the next try moves the new one.
    const [moved] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE recordings
            SET source_key = ?2, poster_key = ?3, poster_thumb_key = ?4,
                hide_due_at = CASE WHEN config_json IS ?8 THEN NULL ELSE 0 END
          WHERE slug = ?1 AND source_key IS ?5 AND poster_key IS ?6
            AND poster_thumb_key IS ?7`,
      ).bind(
        slug,
        source,
        poster,
        thumb,
        row.sourceKey,
        posterKey,
        posterThumbKey,
        row.configJson,
      ),
      ...markStale(env.DB, old, { slug, column: "source_key", is: source }),
    ]);
    if (!moved?.meta?.changes) throw new Error("the recording changed");
  } catch (err) {
    console.error(`[private] ${slug} not moved, will retry:`, err);
    await env.DB.prepare(
      `UPDATE recordings SET hide_due_at = ?2
        WHERE slug = ?1 AND hide_due_at IS NOT NULL`,
    )
      .bind(slug, Date.now() + RETRY_MS)
      .run();
    return;
  }
  await sweepStaleMedia(env);
}

// Storage first, so a refill straight after the purge finds nothing.
export async function sweepStaleMedia(env: OriginalEnv): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT key, size_bytes AS sizeBytes FROM stale_media
      ORDER BY created_at LIMIT ?1`,
  )
    .bind(STALE_BATCH)
    .all<StaleObject>();
  const stale = results ?? [];
  if (stale.length === 0) return;
  const objects = stale.filter(({ key }) => !key.endsWith("/"));
  for (const { key } of stale) {
    if (key.endsWith("/")) await deleteObjectsWithPrefix(env.BUCKET, key);
  }
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await purgeUrls(env, objects);
  await env.DB.batch(
    stale.map(({ key }) =>
      env.DB.prepare(`DELETE FROM stale_media WHERE key = ?1`).bind(key),
    ),
  );
}

// The five-minute cron: originals still to be moved, and objects still to go.
export async function finishHiding(env: OriginalEnv): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT slug FROM recordings
      WHERE hide_due_at IS NOT NULL AND hide_due_at <= ?1 AND state = 'ready'
      ORDER BY hide_due_at LIMIT ?2`,
  )
    .bind(Date.now(), CRON_BATCH)
    .all<{ slug: string }>();
  for (const { slug } of results ?? []) await hideOriginal(env, slug);
  await sweepStaleMedia(env);
}
