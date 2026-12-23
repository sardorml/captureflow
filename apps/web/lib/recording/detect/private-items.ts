import type { ItemPath } from "./item-path";
import { isCutOff, looksSame, type Page } from "./pages";
import { findSensitive, type SensitiveHit } from "./sensitive";
import type { SpokenCue } from "./spoken";
import {
  coverage,
  growRect,
  overlapArea,
  toLines,
  unionRect,
  type Rect,
} from "./text";
import type { SensitiveType } from "./types";

export type Size = { width: number; height: number };
// `isWhole` when it is known where all of it is, not only the part in view.
// `isGuess` when it could not be read, but looked the same as before.
export type Sighting = {
  ms: number;
  untilMs: number;
  rect: Rect;
  isWhole: boolean;
  isGuess: boolean;
};
// Something to cover, with rects in fractions of the frame and never any text.
export type DetectedItem<T extends string = string> = {
  type: T;
  sure: boolean;
  startMs: number;
  endMs: number;
  // The frame the rect is right in.
  atMs: number;
  rect: Rect;
  // Where it was every time it was read.
  seen: Sighting[];
  // How a box over it goes along, when that is known already.
  follow?: ItemPath | null;
};

// One that is not `isRead` is where it was before, with something over it.
type Seen = Omit<Sighting, "isWhole" | "isGuess"> & {
  page: number;
  isCut: boolean;
  isRead: boolean;
};
type Tracked = {
  type: SensitiveType;
  sure: boolean;
  text: string;
  seen: Seen[];
  startMs: number;
  endMs: number;
};

// Out of sight for less, it is the same time of being seen.
const BRIDGE_MS = 2000;
const SAME_TEXT = 0.75;
const MISREAD_TEXT = 0.6;
const MIN_TYPED = 3;
const INSIDE = 0.95;
const CUE_MS = 3000;

const plain = (text: string): string =>
  text.replace(/[^\p{L}\p{N}@]/gu, "").toLowerCase();

// Part of the text that is the same, from the number of edits between them.
export function likeness(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(
        Math.min(
          row[j]! + 1,
          next[j - 1]! + 1,
          row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    row = next;
  }
  return 1 - row[b.length]! / Math.max(a.length, b.length);
}

const distance = (a: Rect, b: Rect): number => Math.hypot(a.x - b.x, a.y - b.y);

const isPartOf = (a: string, b: string): boolean =>
  a.startsWith(b) || b.startsWith(a);

/*
 * Which hit is which one of before. The text says most: in a list that moved by
 * one row, another one is right where it was.
 */
function matched(
  open: readonly Tracked[],
  hits: readonly SensitiveHit[],
  page: number,
): Map<Tracked, SensitiveHit> {
  const pairs = open.flatMap((tracked) => {
    const { rect: last, page: lastPage } = tracked.seen.at(-1)!;
    return hits.flatMap((hit) => {
      const text = plain(hit.text);
      const like = likeness(tracked.text, text);
      const inPlace =
        lastPage === page - 1 &&
        hit.type === tracked.type &&
        (like >= MISREAD_TEXT || isPartOf(tracked.text, text)) &&
        overlapArea(last, hit.rect) >
          0.5 * Math.min(last.width, hit.rect.width) * last.height * 0.8;
      return like >= SAME_TEXT || inPlace
        ? [{ tracked, hit, like, away: distance(last, hit.rect) }]
        : [];
    });
  });
  const matches = new Map<Tracked, SensitiveHit>();
  const used = new Set<SensitiveHit>();
  for (const { tracked, hit } of pairs.toSorted(
    (a, b) => b.like - a.like || a.away - b.away,
  )) {
    if (matches.has(tracked) || used.has(hit)) continue;
    matches.set(tracked, hit);
    used.add(hit);
  }
  return matches;
}

// From when it was being typed: the start of it stood in the same place.
function typedFrom(tracked: Tracked, pages: readonly Page[]): number {
  const [first] = tracked.seen;
  const { rect } = first!;
  let ms = first!.ms;
  for (let i = first!.page - 1; i >= 0; i--) {
    const page = pages[i]!;
    const there = page.words.some((word) => {
      const text = plain(word.text);
      return (
        text.length >= MIN_TYPED &&
        Math.abs(word.x - rect.x) < rect.height &&
        coverage(rect, word) > 0.6 &&
        tracked.text.startsWith(text)
      );
    });
    if (!there) break;
    ms = page.ms;
  }
  return ms;
}

function track(pages: readonly Page[], frame: Rect): Tracked[] {
  const done: Tracked[] = [];
  let open: Tracked[] = [];
  pages.forEach((page, index) => {
    const hits = findSensitive(toLines(page.words));
    const see = (tracked: Tracked, rect: Rect, isRead = true): void => {
      const isCut = isCutOff(rect, frame);
      const { ms, untilMs } = page;
      tracked.seen.push({ ms, untilMs, rect, page: index, isCut, isRead });
    };
    const matches = matched(open, hits, index);
    for (const tracked of open) {
      const hit = matches.get(tracked);
      const last = tracked.seen.at(-1)!;
      if (hit) {
        hits.splice(hits.indexOf(hit), 1);
        see(tracked, hit.rect);
        tracked.sure ||= hit.sure;
        if (hit.text.length > tracked.text.length) {
          tracked.text = plain(hit.text);
        }
      } else if (looksSame(pages[last.page]!.look, page.look, last.rect)) {
        // Something like the pointer is over it, so it could not be read.
        see(tracked, last.rect, false);
      }
    }
    const isGone = (t: Tracked): boolean =>
      page.ms - t.seen.at(-1)!.untilMs > BRIDGE_MS;
    done.push(...open.filter(isGone));
    open = open.filter((tracked) => !isGone(tracked));
    for (const hit of hits) {
      const tracked: Tracked = {
        type: hit.type,
        sure: hit.sure,
        text: plain(hit.text),
        seen: [],
        startMs: 0,
        endMs: 0,
      };
      see(tracked, hit.rect);
      open.push(tracked);
    }
  });
  done.push(...open);
  for (const tracked of done) {
    const before = pages[tracked.seen[0]!.page - 1];
    const after = pages[tracked.seen.at(-1)!.page + 1];
    const from = typedFrom(tracked, pages);
    const was = pages.findLast((page) => page.ms < from);
    // It came somewhere between two pages, so the whole time between is covered.
    tracked.startMs = before ? Math.min(from, was?.untilMs ?? 0) : 0;
    tracked.endMs = after ? after.ms : Infinity;
  }
  return done;
}

// Talked about while it shows, a maybe is one after all.
const isNamed = (item: Tracked, cue: SpokenCue): boolean =>
  cue.type === item.type &&
  cue.startMs - CUE_MS < item.endMs &&
  cue.endMs + CUE_MS > item.startMs;

type Group = {
  type: SensitiveType;
  sure: boolean;
  startMs: number;
  endMs: number;
  // One rect per time it was seen, of all there was of it.
  seen: Map<number, Seen>;
  items: Tracked[];
};

// Rows of a column that move as one get one box.
function together(a: Group, b: Group, anyType: boolean): boolean {
  if ((a.type !== b.type && !anyType) || a.sure !== b.sure) return false;
  const row = b.items[0]!.seen[0]!.rect.height;
  const offsets: number[] = [];
  for (const [ms, p] of a.seen) {
    const q = b.seen.get(ms);
    if (!q || p.isCut || q.isCut || !p.isRead || !q.isRead) continue;
    const [top, low] =
      p.rect.y < q.rect.y ? [p.rect, q.rect] : [q.rect, p.rect];
    const both = unionRect([top, low]);
    if (low.y - (top.y + top.height) > 2.6 * row) return false;
    if (Math.abs(p.rect.x - q.rect.x) > 1.5 * row) return false;
    if (both.width > 1.6 * Math.min(p.rect.width, q.rect.width)) return false;
    offsets.push(q.rect.y - p.rect.y);
  }
  const usual = offsets.toSorted((x, y) => x - y)[offsets.length >> 1];
  const steady = offsets.filter((o) => Math.abs(o - usual!) <= 4).length;
  return offsets.length > 0 && steady >= 0.8 * offsets.length;
}

function merge(a: Group, b: Group): Group {
  const seen = new Map(a.seen);
  for (const [ms, sighting] of b.seen) {
    const other = seen.get(ms);
    seen.set(
      ms,
      other
        ? {
            ...other,
            rect: unionRect([other.rect, sighting.rect]),
            isCut: other.isCut || sighting.isCut,
            isRead: other.isRead && sighting.isRead,
          }
        : { ...sighting, isCut: true },
    );
  }
  for (const [ms, sighting] of a.seen) {
    if (!b.seen.has(ms)) seen.set(ms, { ...sighting, isCut: true });
  }
  return {
    ...a,
    startMs: Math.min(a.startMs, b.startMs),
    endMs: Math.max(a.endMs, b.endMs),
    seen,
    items: [...a.items, ...b.items],
  };
}

function grouped(items: Tracked[], anyType = false): Group[] {
  let groups: Group[] = items
    .toSorted((a, b) => a.seen[0]!.rect.y - b.seen[0]!.rect.y)
    .map((item) => ({
      type: item.type,
      sure: item.sure,
      startMs: item.startMs,
      endMs: item.endMs,
      seen: new Map(item.seen.map((s) => [s.ms, s])),
      items: [item],
    }));
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; ) {
      if (together(groups[i]!, groups[j]!, anyType)) {
        const joined = merge(groups[i]!, groups[j]!);
        groups = groups.toSpliced(j, 1).with(i, joined);
        j = i + 1;
      } else j++;
    }
  }
  return groups;
}

// Whether another box hides all of it anyway, every time it was seen.
const isInside = (inner: Group, outer: Group): boolean =>
  inner !== outer &&
  inner.sure === outer.sure &&
  inner.startMs >= outer.startMs &&
  inner.endMs <= outer.endMs &&
  [...inner.seen].every(([ms, { rect }]) => {
    const around = outer.seen.get(ms);
    return !!around && coverage(around.rect, rect) >= INSIDE;
  });

function withoutInner(groups: Group[]): Group[] {
  return groups.reduce(
    (kept, group) =>
      kept.some((other) => isInside(group, other))
        ? kept.filter((other) => other !== group)
        : kept,
    groups,
  );
}

const moved = (rect: Rect, dx: number, dy: number): Rect => ({
  ...rect,
  x: rect.x + dx,
  y: rect.y + dy,
});

/*
 * Where all rows of a group are at each time any of them was read: they move as
 * one, so those out of view or not read are known from the others.
 */
function allRows(group: Group, best: Seen): Map<number, Rect> {
  const readOf = (item: Tracked): Seen[] =>
    item.seen.filter((s) => s.isRead && !s.isCut);
  const origins = new Map([[best.ms, best.rect]]);
  const rows: Rect[] = [];
  let left = group.items;
  while (left.length > 0) {
    const isLinked = (item: Tracked): boolean =>
      readOf(item).some(({ ms }) => origins.has(ms));
    const item = left.find(isLinked);
    if (!item) break;
    left = left.filter((other) => other !== item);
    const there = readOf(item).find(({ ms }) => origins.has(ms))!;
    const origin = origins.get(there.ms)!;
    const row = moved(there.rect, -origin.x, -origin.y);
    rows.push(row);
    for (const { ms, rect } of readOf(item)) {
      if (!origins.has(ms)) {
        origins.set(ms, moved(rect, -row.x, -row.y));
      }
    }
  }
  if (rows.length === 0) return new Map();
  const all = unionRect(rows);
  return new Map([...origins].map(([ms, { x, y }]) => [ms, moved(all, x, y)]));
}

const toFraction = (rect: Rect, { width, height }: Size): Rect => ({
  x: rect.x / width,
  y: rect.y / height,
  width: rect.width / width,
  height: rect.height / height,
});

// Text is read as tightly as it is drawn; a blur needs some room around it.
export function padded(rect: Rect, row: number): Rect {
  return growRect(rect, 0.6 * row, 0.4 * row);
}

export function privateItems(
  pages: readonly Page[],
  size: Size,
  durationMs: number,
  cues: readonly SpokenCue[],
  // With more than this, rows of different types share a box as well.
  most: number,
): DetectedItem<SensitiveType>[] {
  const frame = { x: 0, y: 0, ...size };
  const items = track(pages, frame).map((item) => ({
    ...item,
    sure: item.sure || cues.some((cue) => isNamed(item, cue)),
  }));
  const byType = withoutInner(grouped(items));
  const groups =
    byType.length > most ? withoutInner(grouped(items, true)) : byType;
  const inOrder = groups.toSorted(
    (a, b) =>
      a.startMs - b.startMs ||
      a.items[0]!.seen[0]!.rect.y - b.items[0]!.seen[0]!.rect.y,
  );
  return inOrder.map((group) => {
    const seen = [...group.seen.values()].toSorted((a, b) => a.ms - b.ms);
    const whole = seen.filter((s) => !s.isCut && s.isRead);
    // The pointer over a text makes it look larger than it is.
    const heights = whole.map((s) => s.rect.height).toSorted((a, b) => a - b);
    const usual = heights[heights.length >> 1] ?? 0;
    const alike = whole.filter((s) => s.rect.height <= 1.15 * usual);
    const usable = alike.length > 0 ? alike : seen;
    const area = (s: Seen): number => s.rect.width * s.rect.height;
    const most = Math.max(...usable.map(area));
    const held = (s: Seen): number => s.untilMs - s.ms;
    // Where all of it was read, and best where it stood still.
    const best = usable
      .filter((s) => area(s) >= 0.85 * most)
      .reduce((a, b) => (held(b) > held(a) ? b : a));
    const rects = allRows(group, best);
    const row = Math.min(
      ...group.items.map((item) => item.seen[0]!.rect.height),
    );
    return {
      type: group.type,
      sure: group.sure,
      startMs: Math.max(0, group.startMs),
      endMs: Math.min(durationMs, group.endMs),
      atMs: best.ms,
      rect: toFraction(padded(rects.get(best.ms) ?? best.rect, row), size),
      seen: seen.map(({ ms, untilMs, rect, isRead }) => {
        const all = rects.get(ms);
        return {
          ms,
          untilMs,
          isWhole: !!all,
          isGuess: !all && !isRead,
          rect: toFraction(growRect(all ?? rect, 2, 2), size),
        };
      }),
    };
  });
}
