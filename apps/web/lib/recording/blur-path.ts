import type { FollowStep } from "./follow";

/*
 * Where a box that follows the content is at each moment. The movement is worked
 * out once in the editor and saved, so players only look it up. Every time the
 * box is placed by hand a new run starts: it holds from `fromMs` until the next
 * one, and its path was followed both ways from the frame at `atMs`.
 *
 * `path` is flat triples of ms, x and y, the last two in UNIT parts of the
 * frame. It is empty until it is worked out; the editor holds playback rather
 * than show the box somewhere else meanwhile. `lost` is flat pairs of ms between
 * which the content was not found. `twins` is triples like the path's, for frames
 * that share their time with a later one: a player shows either after a seek, and
 * does not say which. A path from an older `version` of following is
 * shown as it is until the editor has worked it out again.
 */
export type FollowRun = {
  fromMs: number;
  atMs: number;
  x: number;
  y: number;
  width: number;
  height: number;
  path: readonly number[];
  lost: readonly number[];
  twins: readonly number[];
  version: number;
};

export type FollowResult = Pick<
  FollowRun,
  "path" | "lost" | "twins" | "version"
>;
export type PathBox = { x: number; y: number; width: number; height: number };
export type Span = { fromMs: number; toMs: number };
type Followed = PathBox & {
  startMs: number;
  endMs: number;
  runs: readonly FollowRun[];
};
export type PathStep = FollowStep & { ms: number };

// Raise it when following gets better, and the editor redoes what was saved.
export const FOLLOW_VERSION = 3;
const UNIT = 100_000;
export const MAX_RUNS = 200;
const MAX_PATH_NUMBERS = 3 * 4000;
const MAX_REACH = 100;
const MIN_SIZE = 0.02;
const PATH_TOLERANCE = 0.0003 * UNIT;
const TWIN_APART = 0.001 * UNIT;
const MAX_PATH_POINTS = 1500;
// Longer between frames than this, the picture stood still rather than moved on.
const HOLD_MS = 40;
// Further between frames than this, the page jumped rather than scrolled.
const JUMP = 0.05;
// The box shows a little before and after its span.
const SPAN_SLACK_MS = 100;
// Placed again within this of the last time, it is the same placement.
const SAME_MOMENT_MS = 20;
const MIN_LOST_MS = 150;

const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v));

const isInt = (v: unknown): v is number => Number.isSafeInteger(v);

function numbersOf(
  raw: unknown,
  per: number,
  max: number,
  isRepeatable = false,
): number[] {
  if (!Array.isArray(raw) || raw.length > max || raw.length % per !== 0) {
    return [];
  }
  if (!raw.every(isInt)) return [];
  for (let i = per; i < raw.length; i += per) {
    const step = raw[i]! - raw[i - per]!;
    if (step < 0 || (step === 0 && !isRepeatable)) return [];
  }
  return raw;
}

export function normalizeRuns(value: unknown): FollowRun[] {
  if (!Array.isArray(value)) return [];
  const runs: FollowRun[] = [];
  for (const item of value.slice(0, MAX_RUNS)) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const { x, y, width, height, fromMs, atMs } = raw;
    if (![x, y, width, height, fromMs, atMs].every(Number.isFinite)) continue;
    const from = runs.length === 0 ? 0 : Math.round(fromMs as number);
    if (runs.length > 0 && from <= runs[runs.length - 1]!.fromMs) continue;
    const path = numbersOf(raw.path, 3, MAX_PATH_NUMBERS);
    const reach = MAX_REACH * UNIT;
    const isNear = (points: number[]): boolean =>
      points.every((v, i) => i % 3 === 0 || Math.abs(v) <= reach);
    const twins = numbersOf(raw.twins, 3, MAX_PATH_NUMBERS, true);
    runs.push({
      fromMs: from,
      atMs: Math.max(0, Math.round(atMs as number)),
      x: clamp(x as number, -1, 1),
      y: clamp(y as number, -1, 1),
      width: clamp(width as number, MIN_SIZE, 1),
      height: clamp(height as number, MIN_SIZE, 1),
      path: isNear(path) ? path : [],
      lost: numbersOf(raw.lost, 2, MAX_PATH_NUMBERS),
      twins: isNear(twins) ? twins : [],
      version: isInt(raw.version) ? raw.version : 1,
    });
  }
  return runs;
}

function runIndexAt(runs: readonly FollowRun[], ms: number): number {
  let index = 0;
  while (index + 1 < runs.length && runs[index + 1]!.fromMs <= ms) index++;
  return index;
}

function boxInRun(run: FollowRun, ms: number): PathBox {
  const { x, y, width, height, path } = run;
  const count = path.length / 3;
  if (count === 0) return { x, y, width, height };
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (path[mid * 3]! <= ms) low = mid;
    else high = mid - 1;
  }
  const at = low * 3;
  const next = Math.min(low + 1, count - 1) * 3;
  const gap = path[next]! - path[at]!;
  const k = gap > 0 ? clamp((ms - path[at]!) / gap, 0, 1) : 0;
  const between = (o: number): number =>
    (path[at + o]! + (path[next + o]! - path[at + o]!) * k) / UNIT;
  return { x: between(1), y: between(2), width, height };
}

const isLostIn = (run: FollowRun, ms: number): boolean => {
  for (let i = 0; i < run.lost.length; i += 2) {
    if (ms >= run.lost[i]! && ms < run.lost[i + 1]!) return true;
  }
  return false;
};

// As frames are timed in a path, or a box would be on the way to the next one.
const frameTime = (ms: number): number => Math.floor(ms + 0.01);

// The box in the frame shown at `ms`, which may be partly or wholly out of view.
// Lost content leaves it where that was last seen.
export function boxAt(
  blur: Followed,
  time: number,
): { box: PathBox; lost: boolean } {
  const ms = frameTime(time);
  const run = blur.runs[runIndexAt(blur.runs, ms)];
  if (!run) {
    const { x, y, width, height } = blur;
    return { box: { x, y, width, height }, lost: false };
  }
  return { box: boxInRun(run, ms), lost: isLostIn(run, ms) };
}

// Where else the box may be at `ms`, for frames that share that time.
export function twinBoxesAt(blur: Followed, time: number): PathBox[] {
  const ms = frameTime(time);
  const run = blur.runs[runIndexAt(blur.runs, ms)];
  const boxes: PathBox[] = [];
  for (let i = 0; run && i < run.twins.length; i += 3) {
    if (run.twins[i] !== ms) continue;
    const { width, height, twins } = run;
    boxes.push({
      x: twins[i + 1]! / UNIT,
      y: twins[i + 2]! / UNIT,
      width,
      height,
    });
  }
  return boxes;
}

export const isInFrame = (box: PathBox): boolean =>
  box.x < 1 && box.y < 1 && box.x + box.width > 0 && box.y + box.height > 0;

export function unionBox(a: PathBox, b: PathBox): PathBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export function insideFrame(box: PathBox): PathBox {
  return {
    ...box,
    x: clamp(box.x, 0, 1 - box.width),
    y: clamp(box.y, 0, 1 - box.height),
  };
}

// The part of the frame the box is over at any time in its span, or null if none.
export function sweptBox(blur: Followed): PathBox | null {
  const boxes: PathBox[] = [];
  const add = (ms: number): void => {
    const all = [boxAt(blur, ms).box, ...twinBoxesAt(blur, ms)];
    boxes.push(...all.filter(isInFrame));
  };
  add(blur.startMs);
  add(blur.endMs);
  blur.runs.forEach((run, i) => {
    const until = blur.runs[i + 1]?.fromMs ?? Infinity;
    if (run.fromMs > blur.startMs && run.fromMs < blur.endMs) add(run.fromMs);
    for (const points of [run.path, run.twins]) {
      for (let p = 0; p < points.length; p += 3) {
        const ms = points[p]!;
        if (ms < Math.max(run.fromMs, blur.startMs)) continue;
        if (ms < Math.min(until, blur.endMs)) add(ms);
      }
    }
  });
  if (boxes.length === 0) return null;
  const { x, y, width, height } = boxes.reduce(unionBox);
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  return {
    x: left,
    y: top,
    width: Math.min(1, x + width) - left,
    height: Math.min(1, y + height) - top,
  };
}

const newRun = (box: PathBox, fromMs: number, atMs: number): FollowRun => ({
  x: box.x,
  y: box.y,
  width: box.width,
  height: box.height,
  fromMs,
  atMs,
  path: [],
  lost: [],
  twins: [],
  version: FOLLOW_VERSION,
});

export function setFollowing<T extends Followed>(
  blur: T,
  on: boolean,
  ms: number,
): T {
  const { box } = boxAt(blur, ms);
  if (!on) return { ...blur, ...insideFrame(box), runs: [] };
  return { ...blur, runs: [newRun(box, 0, ms)] };
}

/*
 * Puts the box somewhere by hand at one moment. A fixed one moves for its whole
 * span; one that follows is corrected from there until it was next placed.
 */
export function placeAt<T extends Followed>(
  blur: T,
  ms: number,
  box: PathBox,
): T {
  if (blur.runs.length === 0) return { ...blur, ...box };
  const index = runIndexAt(blur.runs, ms);
  const run = blur.runs[index]!;
  const same = Math.abs(ms - run.atMs) <= SAME_MOMENT_MS;
  // Before anything shows there is no earlier part to keep.
  const first = index === 0 && ms <= blur.startMs;
  const runs =
    same || first
      ? blur.runs.with(index, newRun(box, run.fromMs, ms))
      : ms === run.fromMs
        ? blur.runs.with(index, newRun(box, ms, ms))
        : blur.runs.toSpliced(index + 1, 0, newRun(box, ms, ms));
  return { ...blur, ...box, runs };
}

// Only what a run says from `fromMs` until `toMs`.
function partOf(run: FollowRun, fromMs: number, toMs: number): FollowRun {
  const atMs = clamp(run.atMs, fromMs, Math.max(fromMs, toMs - 1));
  const { x, y } = boxInRun(run, atMs);
  const count = run.path.length;
  const path = run.path.filter((_, i) => {
    const at = i - (i % 3);
    return (
      (at + 3 >= count || run.path[at + 3]! > fromMs) &&
      (at === 0 || run.path[at - 3]! < toMs)
    );
  });
  const twins = run.twins.filter((_, i) => {
    const ms = run.twins[i - (i % 3)]!;
    return ms >= fromMs && ms < toMs;
  });
  return { ...run, fromMs, atMs, x, y, path, twins };
}

export type Hold = Span & { box: PathBox };

/*
 * Keeps the box still over a larger place for some spans, in order, and has it
 * follow as before around them. For a blur that was followed once.
 */
export function holdFor<T extends Followed>(
  blur: T,
  holds: readonly Hold[],
): T {
  const [run] = blur.runs;
  if (!run || holds.length === 0) return blur;
  const end = blur.endMs + 2 * SPAN_SLACK_MS;
  const runs: FollowRun[] = [];
  let ms = 0;
  for (const hold of holds) {
    const fromMs = Math.max(ms, hold.fromMs);
    if (fromMs >= hold.toMs) continue;
    if (fromMs > ms) runs.push(partOf(run, ms, fromMs));
    const at = [Math.round(hold.box.x * UNIT), Math.round(hold.box.y * UNIT)];
    runs.push({
      ...newRun(hold.box, fromMs, fromMs),
      path: [fromMs, ...at, Math.max(hold.toMs, fromMs + 1), ...at],
    });
    ms = hold.toMs;
  }
  if (ms < end) runs.push(partOf(run, ms, Infinity));
  return { ...blur, runs };
}

// The time a run's path has to cover, or null when none of it shows.
export function neededSpan(blur: Followed, index: number): Span | null {
  const run = blur.runs[index]!;
  const next = blur.runs[index + 1];
  const start = Math.max(0, blur.startMs - SPAN_SLACK_MS);
  const end = blur.endMs + SPAN_SLACK_MS;
  const fromMs = Math.max(run.fromMs, start);
  const toMs = next ? Math.min(next.fromMs, end) : end;
  if (toMs <= fromMs) return null;
  return {
    fromMs: Math.min(fromMs, run.atMs),
    toMs: Math.max(toMs, run.atMs + 1),
  };
}

export function isCovered(run: FollowRun, span: Span): boolean {
  const { path, version } = run;
  return (
    version === FOLLOW_VERSION &&
    path.length > 0 &&
    path[0]! <= span.fromMs &&
    path[path.length - 3]! >= span.toMs
  );
}

// How far the path of a run is worked out: at least the frame it was placed on.
const knownSpan = ({ path, atMs, version }: FollowRun): Span =>
  path.length > 0 && version === FOLLOW_VERSION
    ? { fromMs: path[0]!, toMs: path[path.length - 3]! }
    : { fromMs: atMs - SAME_MOMENT_MS, toMs: atMs + SAME_MOMENT_MS };

// Until when, playing from `ms`, it is known where the box goes. Null when it
// already is not at `ms`.
export function knownUntil(blur: Followed, ms: number): number | null {
  if (blur.runs.length === 0) return Infinity;
  let at = Math.max(ms, blur.startMs);
  for (let i = runIndexAt(blur.runs, at); i < blur.runs.length; i++) {
    if (at > blur.endMs) break;
    const { fromMs, toMs } = knownSpan(blur.runs[i]!);
    if (at < fromMs || at > toMs) return at > ms ? at : null;
    const until = Math.min(blur.runs[i + 1]?.fromMs ?? Infinity, blur.endMs);
    if (toMs < until) return toMs;
    at = until;
  }
  return Infinity;
}

// What `next` says, and past its ends what was known before. Both were followed
// from the same frame, so they agree where they meet.
export function extendPath(
  known: FollowResult,
  next: FollowResult,
): FollowResult {
  if (known.version !== next.version || known.path.length === 0) return next;
  if (next.path.length === 0) return known;
  const from = next.path[0]!;
  const to = next.path[next.path.length - 3]!;
  const points = (key: "path" | "twins"): number[] => {
    const outside = (after: number, before: number): number[] =>
      known[key].filter((_, i) => {
        const ms = known[key][i - (i % 3)]!;
        return ms > after && ms < before;
      });
    return [
      ...outside(-Infinity, from),
      ...next[key],
      ...outside(to, Infinity),
    ];
  };
  const spans: Span[] = [];
  const add = (lost: readonly number[], min: number, max: number): void => {
    for (let i = 0; i < lost.length; i += 2) {
      const fromMs = Math.max(min, lost[i]!);
      const toMs = Math.min(max, lost[i + 1]!);
      if (toMs <= fromMs) continue;
      const last = spans[spans.length - 1];
      if (last?.toMs === fromMs) last.toMs = toMs;
      else spans.push({ fromMs, toMs });
    }
  };
  add(known.lost, -Infinity, from);
  add(next.lost, from, to);
  add(known.lost, to, Infinity);
  return {
    version: next.version,
    path: points("path"),
    twins: points("twins"),
    lost: spans.flatMap(({ fromMs, toMs }) => [fromMs, toMs]),
  };
}

// When the content of a box was not found, leaving out blinks and what is off screen.
export function lostSpans(blur: Followed): Span[] {
  return blur.runs.flatMap((run, i) => {
    const from = Math.max(run.fromMs, blur.startMs);
    const to = Math.min(blur.runs[i + 1]?.fromMs ?? Infinity, blur.endMs);
    const spans: Span[] = [];
    for (let l = 0; l < run.lost.length; l += 2) {
      const fromMs = Math.max(from, run.lost[l]!);
      const toMs = Math.min(to, run.lost[l + 1]!);
      if (toMs - fromMs < MIN_LOST_MS) continue;
      spans.push({ fromMs, toMs });
    }
    return spans;
  });
}

const pointOf = ({ ms, x, y }: PathStep): number[] => [
  ms,
  Math.round(x * UNIT),
  Math.round(y * UNIT),
];

const isJump = (a: PathStep, b: PathStep): boolean =>
  Math.hypot(b.x - a.x, b.y - a.y) > JUMP;

// Steps in order of time, in fractions of the frame, as a path over the span. Of
// steps that share a time the last makes the path.
export function pathFromSteps(
  all: readonly PathStep[],
  span: Span,
): FollowResult {
  const steps: PathStep[] = [];
  const twins: number[] = [];
  for (const step of all) {
    if (steps.at(-1)?.ms === step.ms) steps.pop();
    steps.push(step);
  }
  let index = 0;
  for (const step of all) {
    while (steps[index]!.ms < step.ms) index++;
    const at = pointOf(step);
    const last = pointOf(steps[index]!);
    const isApart = at.some((v, i) => Math.abs(v - last[i]!) > TWIN_APART);
    if (isApart) twins.push(...at);
  }
  const points: number[][] = [];
  const add = (ms: number, step: PathStep): void => {
    const last = points[points.length - 1];
    if (last && ms <= last[0]!) return;
    points.push(pointOf({ ...step, ms }));
  };
  const lost: number[] = [];
  steps.forEach((step, i) => {
    const before = steps[i - 1];
    if (!before) add(Math.min(span.fromMs, step.ms), step);
    else if (step.ms - before.ms > HOLD_MS || isJump(before, step)) {
      add(step.ms - 1, before);
    }
    add(step.ms, step);
    if (step.lost && !before?.lost) lost.push(step.ms);
    if (!step.lost && before?.lost) lost.push(step.ms);
  });
  const last = steps[steps.length - 1];
  if (last) add(span.toMs, last);
  if (lost.length % 2) lost.push(Math.max(span.toMs, last!.ms + 1));
  let tolerance = PATH_TOLERANCE;
  let kept = simplify(points, tolerance);
  while (kept.length > MAX_PATH_POINTS) {
    tolerance *= 1.5;
    kept = simplify(points, tolerance);
  }
  return { path: kept.flat(), lost, twins, version: FOLLOW_VERSION };
}

// Drops the points a straight line between their neighbours already gives.
function simplify(points: number[][], tolerance: number): number[][] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const parts: [number, number][] = [[0, points.length - 1]];
  while (parts.length > 0) {
    const [from, to] = parts.pop()!;
    const a = points[from]!;
    const b = points[to]!;
    let worst = tolerance;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const p = points[i]!;
      const k = (p[0]! - a[0]!) / (b[0]! - a[0]!);
      const off = Math.max(
        Math.abs(a[1]! + (b[1]! - a[1]!) * k - p[1]!),
        Math.abs(a[2]! + (b[2]! - a[2]!) * k - p[2]!),
      );
      if (off > worst) {
        worst = off;
        at = i;
      }
    }
    if (at === -1) continue;
    keep[at] = 1;
    parts.push([from, at], [at, to]);
  }
  return points.filter((_, i) => keep[i]);
}
