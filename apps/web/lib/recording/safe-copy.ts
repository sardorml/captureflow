import { isPrivateKey } from "@captureflow/shared/object-keys";
import { parseRecordingConfigJson } from "@/lib/recording-config";
import { hidesPicture, normalizeBlurs, type RecordingBlur } from "./blurs";
import type { RecordingRow } from "./types";

/*
 * A recording with a blur has two videos: the original, which only its owner
 * may read, and a copy with the blurs painted in, which is what viewers get.
 * viewerRecording is the one place that decides which a viewer is given, so
 * every page and route that shows a recording goes through it.
 */
export type SafeCopy = {
  key: string;
  sizeBytes: number;
  posterKey: string | null;
  thumbKey: string | null;
  // The blurs painted into it.
  blurs: RecordingBlur[];
};

export type SafeJob = {
  id: string;
  key: string;
  uploadId: string | null;
  status: "making" | "failed" | "done";
  blurs: RecordingBlur[];
  // When each copy of this recording was started, for the hourly limit.
  starts: number[];
};

export type MediaFields = Pick<
  RecordingRow,
  | "storageKey"
  | "sourceKey"
  | "posterKey"
  | "posterThumbKey"
  | "posterBlur"
  | "sizeBytes"
  | "configJson"
  | "safeCopyJson"
>;

function parse(json: string | null | undefined): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json ?? "null");
    return value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

export function parseSafeCopy(
  json: string | null | undefined,
): SafeCopy | null {
  const raw = parse(json);
  const key = text(raw.key);
  if (!key) return null;
  return {
    key,
    sizeBytes: Number(raw.sizeBytes) || 0,
    posterKey: text(raw.posterKey),
    thumbKey: text(raw.thumbKey),
    blurs: normalizeBlurs(raw.blurs),
  };
}

export function parseSafeJob(json: string | null | undefined): SafeJob | null {
  const raw = parse(json);
  const [id, key] = [text(raw.id), text(raw.key)];
  if (!id || !key) return null;
  return {
    id,
    key,
    uploadId: text(raw.uploadId),
    status:
      raw.status === "making" || raw.status === "done" ? raw.status : "failed",
    blurs: normalizeBlurs(raw.blurs),
    starts: Array.isArray(raw.starts)
      ? raw.starts.filter((at): at is number => typeof at === "number")
      : [],
  };
}

export const mediaKeyOf = (
  row: Pick<RecordingRow, "storageKey" | "sourceKey">,
): string => row.sourceKey ?? row.storageKey;

export const coveringBlurs = (
  blurs: readonly RecordingBlur[],
): RecordingBlur[] => blurs.filter((blur) => blur.kind === "blur");

export const blursOf = (configJson: string | null): RecordingBlur[] => [
  ...parseRecordingConfigJson(configJson).blurs,
];

export const hidesOriginal = (configJson: string | null): boolean =>
  hidesPicture(blursOf(configJson));

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const EPSILON = 1e-6;

function boxCovers(painted: RecordingBlur, blur: RecordingBlur): boolean {
  const { x, y, width, height } = blur;
  const equal = same(
    [painted.x, painted.y, painted.width, painted.height],
    [x, y, width, height],
  );
  // One that follows goes where its track says, so only the same track will do.
  if (painted.runs.length > 0 || blur.runs.length > 0) {
    return (
      equal && same(painted.runs, blur.runs) && painted.radius <= blur.radius
    );
  }
  if (equal) return painted.radius <= blur.radius;
  return (
    painted.radius === 0 &&
    painted.x <= x + EPSILON &&
    painted.y <= y + EPSILON &&
    painted.x + painted.width >= x + width - EPSILON &&
    painted.y + painted.height >= y + height - EPSILON
  );
}

function covers(painted: RecordingBlur, blur: RecordingBlur): boolean {
  const filled = !blur.filled
    ? true
    : painted.filled && painted.fillOpacity >= blur.fillOpacity;
  return (
    painted.id === blur.id &&
    painted.startMs <= blur.startMs &&
    painted.endMs >= blur.endMs &&
    painted.strength >= blur.strength &&
    filled &&
    painted.posterMs === blur.posterMs &&
    boxCovers(painted, blur)
  );
}

// Whether a copy hides everything the blurs do now; when unsure, it doesn't.
export function coversAll(
  painted: readonly RecordingBlur[],
  blurs: readonly RecordingBlur[],
): boolean {
  return coveringBlurs(blurs).every((blur) =>
    painted.some((other) => covers(other, blur)),
  );
}

// Whether a copy looks exactly as the blurs do now, so no new one is needed.
export function isCurrentCopy(
  copy: SafeCopy | null,
  blurs: readonly RecordingBlur[],
): boolean {
  return !!copy && same(copy.blurs, coveringBlurs(blurs));
}

/*
 * The recording as anyone but its editor gets it, or null while there is
 * nothing safe to show. The keys, size and blurs in the result are the copy's
 * when there are blurs, so nothing after this can reach the original.
 */
export function viewerRecording<T extends MediaFields>(row: T): T | null {
  const config = parseRecordingConfigJson(row.configJson);
  if (!hidesPicture(config.blurs)) return row;
  const copy = parseSafeCopy(row.safeCopyJson);
  if (!copy || !coversAll(copy.blurs, config.blurs)) return null;
  return {
    ...row,
    sourceKey: copy.key,
    posterKey: copy.posterKey,
    posterThumbKey: copy.thumbKey,
    posterBlur: null,
    sizeBytes: copy.sizeBytes,
    configJson: JSON.stringify({
      ...config,
      blurs: config.blurs.filter((blur) => blur.kind !== "blur"),
    }),
  };
}

// A file to delete from storage and the CDN, with the size its address carried.
export type StaleObject = { key: string; sizeBytes: number };

export const copyObjectsOf = (copy: SafeCopy): StaleObject[] => [
  { key: copy.key, sizeBytes: copy.sizeBytes },
  ...(copy.posterKey
    ? [{ key: copy.posterKey, sizeBytes: copy.sizeBytes }]
    : []),
  ...(copy.thumbKey ? [{ key: copy.thumbKey, sizeBytes: 0 }] : []),
];

export type SourceFile = "video" | "poster" | "thumb";

export function sourceFileKey(
  row: Pick<
    RecordingRow,
    "storageKey" | "sourceKey" | "posterKey" | "posterThumbKey"
  >,
  file: SourceFile,
): string | null {
  if (file === "poster") return row.posterKey;
  if (file === "thumb") return row.posterThumbKey;
  return mediaKeyOf(row);
}

// The address of a file through the route that checks who asks, every time.
export const sourceUrl = (slug: string, file: SourceFile): string =>
  `/api/r/source/${slug}?file=${file}`;

export const isOriginalPrivate = (
  row: Pick<RecordingRow, "sourceKey">,
): boolean => !!row.sourceKey && isPrivateKey(row.sourceKey);
