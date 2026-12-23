import {
  isInFrame,
  pathFromSteps,
  unionBox,
  type FollowResult,
  type Hold,
  type PathBox,
  type PathStep,
} from "@/lib/recording/blur-path";
import { MIN_BLUR_SIZE } from "@/lib/recording/blurs";
import { onOldest, type PagePlace } from "@/lib/recording/page-track";
import type { DetectedItem, Sighting } from "./private-items";
import { coverage, type Rect } from "./text";

// Where the page is in a frame, in fractions of the frame. Places on different
// sheets cannot be compared.
export type PageMove = { ms: number; sheet: object; x: number; y: number };

export type ItemPath = { result: FollowResult; holds: Hold[] };

const COVERED = 0.9;
// Text is not read at exactly the same place every time.
const NEAR_X = 0.004;
const NEAR_Y = 0.006;
// The box shows a little before and after its span.
const SLACK_MS = 100;
const COMING_MS = 2000;

export function pageMoves(
  frames: readonly { ms: number; place: PagePlace }[],
  { width, height }: { width: number; height: number },
): PageMove[] {
  return frames.map(({ ms, place }) => {
    const { sheet, at } = onOldest(place);
    return { ms, sheet, x: at.x / width, y: at.y / height };
  });
}

export function boxOf({ rect }: DetectedItem): PathBox {
  const width = Math.min(1, Math.max(MIN_BLUR_SIZE, rect.width));
  const height = Math.min(1, Math.max(MIN_BLUR_SIZE, rect.height));
  return {
    x: rect.x - (width - rect.width) / 2,
    y: rect.y - (height - rect.height) / 2,
    width,
    height,
  };
}

function inView(rect: Rect): Rect {
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(1, rect.x + rect.width) - x),
    height: Math.max(0, Math.min(1, rect.y + rect.height) - y),
  };
}

export const coversRect = (box: PathBox, rect: Rect): boolean =>
  coverage(box, inView(rect)) >= COVERED;

const moveAt = (moves: readonly PageMove[], ms: number): PageMove => {
  let low = 0;
  let high = moves.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (moves[mid]!.ms <= ms) low = mid;
    else high = mid - 1;
  }
  return moves[low]!;
};
const goAlong = <T extends { x: number; y: number }>(
  box: T,
  a: PageMove,
  b: PageMove,
): T | null =>
  a.sheet === b.sheet
    ? { ...box, x: box.x + b.x - a.x, y: box.y + b.y - a.y }
    : null;
const isNear = (a: Rect, b: Rect): boolean =>
  Math.abs(a.x - b.x) <= NEAR_X && Math.abs(a.y - b.y) <= NEAR_Y;

/*
 * Which sightings the ones around them speak against: with the pointer over a
 * text, it is read a little beside where it is.
 */
function oddOnes(
  seen: readonly Sighting[],
  moves: readonly PageMove[],
): ReadonlySet<Sighting> {
  const whole = seen.filter((s) => s.isWhole);
  const agree = (a: Sighting, b: Sighting): boolean => {
    const along = goAlong(a.rect, moveAt(moves, a.ms), moveAt(moves, b.ms));
    return isNear(a.rect, b.rect) || (!!along && isNear(along, b.rect));
  };
  return new Set(
    whole.filter((s, i) => {
      const from = Math.max(0, Math.min(i - 2, whole.length - 5));
      const others = whole.slice(from, from + 5).filter((other) => other !== s);
      return (
        !others.some((other) => agree(s, other)) &&
        others.some((a) => others.some((b) => a !== b && agree(a, b)))
      );
    }),
  );
}

// One that looked the same in place is something else once the page has moved.
function withoutElse(
  seen: readonly Sighting[],
  moves: readonly PageMove[],
): Sighting[] {
  const kept: Sighting[] = [];
  for (const s of seen) {
    const last = kept.at(-1);
    const a = last && moveAt(moves, last.ms);
    const b = moveAt(moves, s.ms);
    const isElse =
      s.isGuess &&
      a?.sheet === b.sheet &&
      Math.hypot(b.x - a.x, b.y - a.y) > NEAR_Y;
    if (!isElse) kept.push(s);
  }
  return kept;
}

// The item from a frame where it was read right.
function anchored<T extends string>(
  item: DetectedItem<T>,
  moves: readonly PageMove[],
): DetectedItem<T> {
  const anchor = item.seen.find(({ ms }) => ms === item.atMs);
  if (!anchor) return item;
  const odd = oddOnes(item.seen, moves);
  if (!odd.has(anchor)) return item;
  const away = (s: Sighting): number => Math.abs(s.ms - anchor.ms);
  const right = item.seen
    .filter((s) => s.isWhole && !odd.has(s))
    .reduce((a, b) => (away(b) < away(a) ? b : a));
  const { x, y, width, height } = item.rect;
  return {
    ...item,
    atMs: right.ms,
    rect: {
      x: x + right.rect.x - anchor.rect.x,
      y: y + right.rect.y - anchor.rect.y,
      width: width + right.rect.width - anchor.rect.width,
      height: height + right.rect.height - anchor.rect.height,
    },
  };
}

/*
 * When the page brings an item into view or takes it out, that can be a little
 * before it is first read or after the last time.
 */
function whileInView<T extends string>(
  item: DetectedItem<T>,
  moves: readonly PageMove[],
): DetectedItem<T> {
  const { seen, rect } = item;
  const anchor = seen.find(({ ms }) => ms === item.atMs);
  const outside = (s: Sighting, by: -1 | 1): number | null => {
    const from = moveAt(moves, s.ms);
    const box = {
      ...rect,
      x: rect.x + s.rect.x - anchor!.rect.x,
      y: rect.y + s.rect.y - anchor!.rect.y,
    };
    for (let i = moves.indexOf(from) + by; moves[i]; i += by) {
      const move = moves[i]!;
      const there = goAlong(box, from, move);
      if (!there || Math.abs(move.ms - s.ms) > COMING_MS) return null;
      if (!isInFrame(there)) return move.ms;
    }
    return null;
  };
  const first = seen.find((s) => s.isWhole);
  const last = seen.findLast((s) => s.isWhole);
  if (!anchor || !first || !last) return item;
  return {
    ...item,
    startMs: Math.min(item.startMs, outside(first, -1) ?? Infinity),
    endMs: Math.max(item.endMs, outside(last, 1) ?? 0),
  };
}

// The item with all that is known from how the page moved, its path included.
export function onPage<T extends string>(
  item: DetectedItem<T>,
  moves: readonly PageMove[],
): DetectedItem<T> {
  if (moves.length === 0) return item;
  const seen = withoutElse(item.seen, moves);
  const right = whileInView(anchored({ ...item, seen }, moves), moves);
  return { ...right, follow: followItem(right, moves) };
}

/*
 * The path of a box over an item: it goes along with the page, and every time
 * the item was read says whether that is right. Where it is not, or the page is
 * not known, `holds` cover all of the way between two of those places.
 */
function followItem(
  item: DetectedItem,
  moves: readonly PageMove[],
): ItemPath | null {
  const pageAt = (ms: number): PageMove => moveAt(moves, ms);
  const { seen } = item;
  const from = seen.findIndex(({ ms }) => ms === item.atMs);
  const anchor = seen[from];
  if (!anchor) return null;
  const start = boxOf(item);

  const around = (rect: Rect): PathBox => ({
    x: rect.x + start.x - anchor.rect.x,
    y: rect.y + start.y - anchor.rect.y,
    width: rect.width + start.width - anchor.rect.width,
    height: rect.height + start.height - anchor.rect.height,
  });

  const odd = oddOnes(seen, moves);
  const boxes: PathBox[] = [];
  const isOff = seen.map(() => false);
  // Whether the page does not lead from the one before to this one.
  const isApart = seen.map(() => false);
  boxes[from] = start;
  const place = (i: number, by: -1 | 1): void => {
    const s = seen[i]!;
    const near = seen[i - by]!;
    const box = goAlong(boxes[i - by]!, pageAt(near.ms), pageAt(s.ms));
    const read = {
      ...start,
      x: around(s.rect).x,
      y: around(s.rect).y,
    };
    const isRight =
      !!box && (s.isWhole ? isNear(box, read) : coversRect(box, s.rect));
    const isRead = s.isWhole && !odd.has(s);
    boxes[i] = isRight ? box : isRead ? read : (box ?? boxes[i - by]!);
    isOff[i] = !coversRect(boxes[i]!, s.rect);
    if (!isRight) isApart[by === 1 ? i : i + 1] = true;
  };
  for (let i = from + 1; i < seen.length; i++) place(i, 1);
  for (let i = from - 1; i >= 0; i--) place(i, -1);

  const span = {
    fromMs: Math.max(0, item.startMs - SLACK_MS),
    toMs: item.endMs + SLACK_MS,
  };
  const holds: Hold[] = [];
  seen.forEach((s, i) => {
    const before = seen[i - 1];
    if (before && (isApart[i] || isOff[i] || isOff[i - 1])) {
      const box = unionBox(around(before.rect), around(s.rect));
      holds.push({ fromMs: before.untilMs + 1, toMs: s.ms, box });
    }
    if (!isOff[i]) return;
    holds.push({
      fromMs: before ? s.ms : span.fromMs,
      toMs: seen[i + 1] ? s.untilMs + 1 : span.toMs,
      box: unionBox(around(s.rect), boxes[i]!),
    });
  });

  const steps: PathStep[] = [];
  let at = 0;
  for (const move of moves) {
    if (move.ms < span.fromMs - SLACK_MS || move.ms > span.toMs) continue;
    while (seen[at + 1] && seen[at + 1]!.ms <= move.ms) at++;
    const box = goAlong(boxes[at]!, pageAt(seen[at]!.ms), move) ?? boxes[at]!;
    steps.push({ ms: move.ms, x: box.x, y: box.y, lost: false });
  }
  if (steps.length === 0) return null;
  return {
    result: pathFromSteps(steps, span),
    holds: holds.filter(
      ({ fromMs, toMs, box }) => toMs > fromMs && isInFrame(box),
    ),
  };
}
