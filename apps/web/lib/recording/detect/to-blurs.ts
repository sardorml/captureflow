import {
  MAX_RUNS,
  boxAt,
  holdFor,
  insideFrame,
  setFollowing,
  unionBox,
  type Hold,
  type PathBox,
} from "@/lib/recording/blur-path";
import {
  DEFAULT_BLUR_STYLES,
  MIN_BLUR_MS,
  isBlurActive,
  type BlurKind,
  type RecordingBlur,
} from "@/lib/recording/blurs";
import { boxOf, coversRect } from "./item-path";
import type { DetectedItem, Sighting } from "./private-items";
import { coverage } from "./text";
import { SENSITIVE_TYPES, type SensitiveType } from "./types";

// Blurred text of these can still be guessed, so they are painted over.
const PAINTED: readonly SensitiveType[] = ["password", "key"];
const SAME_PLACE = 0.5;
const SAME_BOX = 0.002;

const isSensitive = (type: string): type is SensitiveType =>
  (SENSITIVE_TYPES as readonly string[]).includes(type);

const covers = (blur: RecordingBlur, { ms, rect }: Sighting): boolean =>
  coversRect(boxAt(blur, ms).box, rect);

// Whether effects of this kind are there for it already, from an earlier time or
// by hand.
export function isTaken(
  item: DetectedItem,
  kind: BlurKind,
  blurs: readonly RecordingBlur[],
): boolean {
  const others = blurs.filter((blur) => blur.kind === kind);
  if (kind === "highlight") {
    return others.some((other) => {
      const { box } = boxAt(other, item.atMs);
      return (
        other.startMs < item.endMs &&
        other.endMs > item.startMs &&
        Math.max(coverage(box, item.rect), coverage(item.rect, box)) >
          SAME_PLACE
      );
    });
  }
  return item.seen.every((seen) =>
    others.some((other) => isBlurActive(other, seen.ms) && covers(other, seen)),
  );
}

const isClose = (a: PathBox, b: PathBox): boolean =>
  (["x", "y", "width", "height"] as const).every(
    (key) => Math.abs(a[key] - b[key]) < SAME_BOX,
  );
const joined = (a: Hold, b: Hold): Hold => ({
  fromMs: a.fromMs,
  toMs: b.toMs,
  box: unionBox(a.box, b.box),
});

function fewer(all: readonly Hold[]): Hold[] {
  let holds = all.reduce<Hold[]>((kept, hold) => {
    const last = kept.at(-1);
    return last?.toMs === hold.fromMs && isClose(last.box, hold.box)
      ? kept.with(-1, joined(last, hold))
      : [...kept, hold];
  }, []);
  // Each hold can have a followed part after it.
  while (2 * holds.length + 1 > MAX_RUNS) {
    holds = holds.flatMap((hold, i) => {
      if (i % 2 === 1) return [];
      const next = holds[i + 1];
      return [next ? joined(hold, next) : hold];
    });
  }
  return holds;
}

export function blurFrom(
  item: DetectedItem,
  kind: BlurKind,
  id: string,
): RecordingBlur {
  const box = insideFrame(boxOf(item));
  const detected = isSensitive(item.type) ? item.type : null;
  const startMs = Math.round(item.startMs);
  const blur = setFollowing(
    {
      ...DEFAULT_BLUR_STYLES[kind],
      id,
      kind,
      ...box,
      startMs,
      endMs: Math.max(startMs + MIN_BLUR_MS, Math.round(item.endMs)),
      detected,
      filled: detected !== null && PAINTED.includes(detected),
    },
    true,
    item.atMs,
  );
  if (!item.follow) return blur;
  const { result, holds } = item.follow;
  const { x, y } = boxOf(item);
  const runs = blur.runs.map((run) => ({ ...run, x, y, ...result }));
  return holdFor({ ...blur, runs }, fewer(holds));
}
