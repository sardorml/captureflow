import { isPrivateKey } from "@captureflow/shared/object-keys";
import { getAppWebEnv } from "@/lib/cf-env";
import { sealMediaLink } from "@/lib/media-link";
import {
  recordingBackgroundImageFile,
  recordingBackgroundImageKey,
} from "@/lib/recording-config";
import type { ExportSources } from "./export-plan";
import { publicUrlFor } from "./r2";
import { mediaKeyOf, sourceUrl } from "./safe-copy";

/*
 * Where a viewer fetches a recording's media. Public media comes from the CDN;
 * anything else gets an expiring link (/api/r/m/<token>) minted for this page
 * view, so going private or leaving a workspace actually cuts access.
 * Callers must have checked the viewer with canViewResource first.
 */
export async function viewerMediaUrl(
  row: {
    slug: string;
    visibility: string;
    posterKey?: string | null;
    posterThumbKey?: string | null;
  },
  storageKey: string,
): Promise<string> {
  // An original is checked on each request; a link to it would outlive a blur.
  if (isPrivateKey(storageKey)) {
    return sourceUrl(
      row.slug,
      storageKey === row.posterKey
        ? "poster"
        : storageKey === row.posterThumbKey
          ? "thumb"
          : "video",
    );
  }
  if (row.visibility === "public") return publicUrlFor(storageKey);
  return sealedMediaUrl(storageKey);
}

// Same-origin whatever the visibility, for media read by script (the CDN
// sends no CORS headers).
export async function sealedMediaUrl(storageKey: string): Promise<string> {
  const env = await getAppWebEnv();
  if (!env?.BETTER_AUTH_SECRET) {
    throw new Error("BETTER_AUTH_SECRET is required to link private media");
  }
  return `/api/r/m/${await sealMediaLink(env.BETTER_AUTH_SECRET, storageKey)}`;
}

export async function exportSourcesFor(
  row: {
    slug: string;
    storageKey: string;
    sourceKey: string | null;
    webcamStorageKey: string | null;
    webcamState: string | null;
  },
  background: string,
): Promise<ExportSources> {
  const image = recordingBackgroundImageFile(background);
  const [videoUrl, webcamUrl, backgroundImageUrl] = await Promise.all([
    isPrivateKey(mediaKeyOf(row))
      ? sourceUrl(row.slug, "video")
      : sealedMediaUrl(mediaKeyOf(row)),
    row.webcamStorageKey && row.webcamState === "ready"
      ? sealedMediaUrl(row.webcamStorageKey)
      : null,
    image ? sealedMediaUrl(recordingBackgroundImageKey(image)) : null,
  ]);
  return { videoUrl, webcamUrl, backgroundImageUrl };
}

// Opaque, so a storage key can't be derived from the share link.
export function newStorageId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

export function withVersion(url: string, version: number): string {
  if (!Number.isFinite(version) || version <= 0) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}v=${version}`;
}

export function posterMimeOf(posterKey: string | null): string {
  if (!posterKey) return "image/jpeg";
  const lower = posterKey.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

// Where the uploaded picture a background names is served, under the same rules as the recording's own media.
export async function backgroundImageUrlFor(
  row: { slug: string; visibility: string },
  background: string,
): Promise<string | null> {
  const file = recordingBackgroundImageFile(background);
  return file ? viewerMediaUrl(row, recordingBackgroundImageKey(file)) : null;
}
