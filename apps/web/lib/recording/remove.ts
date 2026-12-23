import { purgeRecordingMedia, type CachedMedia } from "./cdn-purge";
import { getCloudflareEnv } from "./cf-env";
import { deleteRecording } from "./db";
import {
  audioPartPrefixFor,
  objectKeysFor,
  originalsPrefixFor,
  segmentPrefixFor,
  shareImagePrefixFor,
} from "@captureflow/shared/object-keys";
import { abortMultipartUpload, deleteObject, deleteObjectPrefix } from "./r2";
import type { RecordingRow } from "./types";

// Takes a recording out of storage and the database: open multipart uploads,
// the video, then the row. Callers have checked who may do this.
export async function removeRecording(row: RecordingRow): Promise<void> {
  if (row.uploadId) {
    await abortMultipartUpload(row.storageKey, row.uploadId);
  }
  if (row.webcamUploadId && row.webcamStorageKey) {
    try {
      await abortMultipartUpload(row.webcamStorageKey, row.webcamUploadId);
    } catch (err) {
      console.warn(`[delete] webcam abort failed for ${row.slug}:`, err);
    }
  }
  await deleteObject(row.storageKey);
  // Poster/webcam/sidecars/audio are best-effort: the video is already gone, so
  // a failure here must not leave the caller with an undeletable recording.
  const stranded = await Promise.allSettled([
    ...objectKeysFor(row)
      .filter((key) => key !== row.storageKey)
      .map((key) => deleteObject(key)),
    deleteObjectPrefix(audioPartPrefixFor(row.storageKey)),
    deleteObjectPrefix(segmentPrefixFor(row.storageKey)),
    deleteObjectPrefix(shareImagePrefixFor(row.storageKey)),
    ...(row.originalsId
      ? [deleteObjectPrefix(originalsPrefixFor(row.originalsId))]
      : []),
    ...(row.webcamStorageKey
      ? [deleteObjectPrefix(segmentPrefixFor(row.webcamStorageKey))]
      : []),
  ]);
  for (const result of stranded) {
    if (result.status === "rejected") {
      console.warn(`[delete] r2 delete failed for ${row.slug}:`, result.reason);
    }
  }
  await purgeCachedMedia(row);
  await deleteRecording(row.slug);
}

// After the objects are gone, so a refill straight after the purge finds nothing.
export async function purgeCachedMedia(row: CachedMedia): Promise<void> {
  const env = await getCloudflareEnv();
  if (!env?.DB) return;
  await purgeRecordingMedia({ ...env, DB: env.DB }, row);
}
