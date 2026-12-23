import type { RecordingCut } from "@/lib/recording/cuts";
import type { TranscriptSegment } from "@/lib/recording/types";
import type { Look, Page } from "./pages";
import { changedTiles, countChanged, looksSame } from "./pages";
import type { DetectedItem, Size } from "./private-items";
import {
  coverage,
  growRect,
  overlapArea,
  toLines,
  unionRect,
  type Rect,
  type Segment,
} from "./text";

export type HighlightReason = "said" | "clicked" | "appeared" | "heading";
export type Pointer = { ms: number; x: number; y: number };
type Candidate = {
  reason: HighlightReason;
  score: number;
  startMs: number;
  endMs: number;
  atMs: number;
  rect: Rect;
};

const TILE = 8;
// A pointer is smaller than this part of the frame, and a page larger.
const MIN_AREA = 0.004;
const MAX_AREA = 0.35;
const MIN_STAY_MS = 1200;
const MIN_SHOWN_MS = 1500;
const MAX_SHOWN_MS = 4000;
const APART_MS = 200;
const EVERY_MS = 15_000;
const MAX_HIGHLIGHTS = 6;
const REST_MS = 250;
const MIN_CLICK_MS = 800;
// What a click opens is there by then, and a page being scrolled still moves.
const SETTLED_MS = 500;
const SETTLED_TILES = 0.05;
const CLICK_LEAD_MS = 1500;
const SAID_LEAD_MS = 300;
const PAGE_GONE = 0.45;
// Part of the words around something new that were there before it.
const STILL_THERE = 0.5;
// Part of all that changed that something new has to be.
const MAIN_CHANGE = 0.6;
const MIN_WORDS = 2;
const SAME_VIEW = 0.3;
const MIN_REST_MS = 1800;
const HEADING = 1.7;

const POINTING =
  /\b(?:click|press|tap|select|choose|open|look at|see|notice|here(?:'s| is| you)|this is|important|key (?:point|part|thing)|main|remember|focus|highlight|pay attention|make sure|the result)\b/i;
const COMMON = new Set(
  "the a an and or but of to in on at for with from by is are was were be been it its this that these those you your we our they i me my can will just now then so as if not no do does have has had there here what which who how all one some more very also into out up down over get got go going see look click press open page button screen thing part want need like let lets okay right really main important number".split(
    " ",
  ),
);

const wordsOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(
    (word) => !COMMON.has(word),
  );

// "visits" is said of "Visit".
const stem = (word: string): string =>
  word.length > 4 ? word.replace(/(?:ing|ed|es|s)$/, "") : word;

const isIn = (cuts: readonly RecordingCut[], ms: number): boolean =>
  cuts.some((cut) => ms >= cut.startMs && ms < cut.endMs);

const areaOf = (rect: Rect, { width, height }: Size): number =>
  (rect.width * rect.height) / (width * height);

// Parts of the screen that changed together, a few tiles apart at most.
export function changedParts(before: Look, after: Look): Rect[] {
  const { across, down, changed } = changedTiles(before, after);
  const size = TILE * after.scale;
  const seen = new Uint8Array(changed.length);
  const parts: Rect[] = [];
  for (let start = 0; start < changed.length; start++) {
    if (!changed[start] || seen[start]) continue;
    seen[start] = 1;
    const stack = [start];
    const tiles: Rect[] = [];
    while (stack.length > 0) {
      const at = stack.pop()!;
      const x = at % across;
      const y = Math.floor(at / across);
      tiles.push({ x: x * size, y: y * size, width: size, height: size });
      for (let v = Math.max(0, y - 2); v <= Math.min(down - 1, y + 2); v++) {
        for (
          let u = Math.max(0, x - 2);
          u <= Math.min(across - 1, x + 2);
          u++
        ) {
          const next = v * across + u;
          if (!changed[next] || seen[next]) continue;
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
    parts.push(unionRect(tiles));
  }
  return parts;
}

const stayUntil = (
  pages: readonly Page[],
  index: number,
  rect: Rect,
): number => {
  const { look } = pages[index]!;
  let until = pages[index]!.untilMs;
  for (const page of pages.slice(index + 1)) {
    if (!looksSame(look, page.look, rect)) break;
    until = page.untilMs;
  }
  return until;
};

function appeared(pages: readonly Page[], size: Size): Candidate[] {
  const found: Candidate[] = [];
  for (let i = 1; i < pages.length; i++) {
    const changes = changedParts(pages[i - 1]!.look, pages[i]!.look);
    const total = changes.reduce((sum, part) => sum + areaOf(part, size), 0);
    const { ms, words } = pages[i]!;
    const before = pages[i - 1]!.words;
    const left = before.filter((word) => words.includes(word)).length;
    // Another page came, rather than something on this one.
    if (total > PAGE_GONE || left < STILL_THERE * before.length) continue;
    for (const rect of changes) {
      const area = areaOf(rect, size);
      if (area < MIN_AREA || area > MAX_AREA) continue;
      if (area < MAIN_CHANGE * total) continue;
      // Something new says something; what a closed dialog leaves behind was
      // there before it.
      const inside = words.filter((word) => coverage(rect, word) > 0.5);
      if (inside.length < MIN_WORDS) continue;
      const wasThere = pages
        .slice(0, i - 1)
        .some((page) => looksSame(pages[i]!.look, page.look, rect));
      if (wasThere) continue;
      const endMs = stayUntil(pages, i, rect);
      if (endMs - ms < MIN_STAY_MS) continue;
      // Things can grow into place, so its size is taken from the end.
      const last = pages.findLast((page) => page.ms <= endMs)!;
      const parts = toLines(last.words)
        .flat()
        .filter((segment) => coverage(rect, segment) > 0.3);
      const stay = Math.min(1, (endMs - ms) / 5000);
      found.push({
        reason: "appeared",
        score: 1 + stay / 2 + Math.min(0.5, area * 5),
        startMs: ms,
        endMs,
        atMs: last.ms,
        rect: unionRect([rect, ...parts]),
      });
    }
  }
  return found;
}

const nearest = (
  segments: readonly Segment[],
  { x, y }: Pointer,
): Segment | null => {
  const point = { x, y, width: 1, height: 1 };
  const under = segments.filter(
    (s) => overlapArea(growRect(s, s.height * 1.5, s.height), point) > 0,
  );
  return under.toSorted((a, b) => a.width - b.width)[0] ?? null;
};

// The largest text of a view that was stayed on, over all the lines it takes.
function headingOf(page: Page, size: Size): Rect | null {
  const segments = toLines(page.words)
    .flat()
    .filter((s) => /\p{L}{3}/u.test(s.text))
    .map((s) => {
      const heights = s.words.map((w) => w.height).toSorted((a, b) => a - b);
      return { ...s, height: heights[heights.length >> 1]! };
    });
  const heights = segments.map((s) => s.height).toSorted((a, b) => a - b);
  const usual = heights[heights.length >> 1] ?? 0;
  const large = segments
    .filter((s) => s.height >= HEADING * usual && s.height < size.height / 4)
    .filter((s) => s.words.length >= MIN_WORDS)
    .toSorted((a, b) => b.height - a.height);
  const [first] = large;
  if (!first) return null;
  let rect: Rect = first;
  for (const s of segments.toSorted((a, b) => a.y - b.y)) {
    const near = growRect(rect, 0, first.height);
    if (s.height > first.height * 0.6 && overlapArea(near, s) > 0) {
      rect = unionRect([rect, s]);
    }
  }
  return growRect(rect, first.height * 0.4, first.height * 0.3);
}

function headings(pages: readonly Page[], size: Size): Candidate[] {
  const found: Candidate[] = [];
  for (let from = 0, to = 0; from < pages.length; from = to) {
    const { look, ms } = pages[from]!;
    to = from + 1;
    while (to < pages.length) {
      const tiles = changedTiles(look, pages[to]!.look);
      if (countChanged(tiles) > SAME_VIEW * tiles.changed.length) break;
      to++;
    }
    const rest = pages[to - 1]!.untilMs - ms;
    const rect = rest >= MIN_REST_MS ? headingOf(pages[from]!, size) : null;
    if (!rect || areaOf(rect, size) > MAX_AREA) continue;
    const endMs = stayUntil(pages, from, rect);
    if (endMs - ms < MIN_STAY_MS) continue;
    const score = 0.7 + Math.min(0.4, rest / 12_000);
    found.push({
      reason: "heading",
      score,
      startMs: ms,
      endMs,
      atMs: ms,
      rect,
    });
  }
  return found;
}

// The pointer came to rest on something, and then the screen changed.
function clicked(
  pages: readonly Page[],
  pointers: readonly Pointer[],
  size: Size,
): Candidate[] {
  const found: Candidate[] = [];
  for (let i = 1; i < pages.length; i++) {
    const page = pages[i]!;
    const before = pages[i - 1]!;
    const rest = pointers.findLast((p) => p.ms < page.ms);
    if (!rest || page.ms - rest.ms < REST_MS) continue;
    if (page.ms - rest.ms > 10_000) continue;
    const parts = changedParts(before.look, page.look);
    if (!parts.some((part) => areaOf(part, size) >= MIN_AREA)) continue;
    const next = pages.findLast((p) => p.ms <= page.ms + SETTLED_MS)!;
    const later = pages.find((p) => p.ms > next.ms) ?? next;
    const tiles = changedTiles(next.look, later.look);
    if (countChanged(tiles) > SETTLED_TILES * tiles.changed.length) continue;
    const target = nearest(toLines(before.words).flat(), rest);
    if (!target || target.words.length > 6) continue;
    found.push({
      reason: "clicked",
      score: 1.6,
      startMs: Math.max(rest.ms, page.ms - CLICK_LEAD_MS),
      endMs: page.ms,
      atMs: before.ms,
      rect: growRect(target, target.height * 0.9, target.height * 0.7),
    });
  }
  return found;
}

function said(
  pages: readonly Page[],
  segments: readonly TranscriptSegment[],
  pointers: readonly Pointer[],
): Candidate[] {
  const found: Candidate[] = [];
  for (const sentence of segments.flatMap(sentencesOf)) {
    const { text, startMs, endMs } = sentence;
    const spoken = new Set(wordsOf(text).map(stem));
    if (spoken.size === 0) continue;
    const cue = POINTING.test(text);
    const page = pages.findLast((p) => p.ms <= (startMs + endMs) / 2);
    if (!page) continue;
    const lines = toLines(page.words).flat();
    const onScreen = lines.map((s) => new Set(wordsOf(s.text).map(stem)));
    // A word that stands all over the page points at nothing.
    const weight = (word: string): number =>
      1 / Math.max(1, onScreen.filter((words) => words.has(word)).length);
    let best: { segment: Segment; score: number } | null = null;
    const pointer = pointers.findLast((p) => p.ms <= endMs);
    const pointed = pointer && nearest(lines, pointer);
    lines.forEach((segment, i) => {
      const words = onScreen[i]!;
      const hits = [...spoken].filter((word) => words.has(word));
      const sum = hits.reduce((total, word) => total + weight(word), 0);
      const share = hits.length / Math.max(1, words.size);
      const score = sum + share + (segment === pointed ? 0.5 : 0);
      if (hits.length < (cue ? 1 : 2)) return;
      if (!best || score > best.score) best = { segment, score };
    });
    const { segment, score } =
      (best as { segment: Segment; score: number } | null) ?? {};
    if (!segment || score! < 0.8) continue;
    found.push({
      reason: "said",
      score: Math.min(3, score!) + (cue ? 1 : 0),
      startMs: Math.max(page.ms, startMs - SAID_LEAD_MS),
      endMs: Math.max(endMs, startMs + MIN_SHOWN_MS),
      atMs: page.ms,
      rect: growRect(segment, segment.height * 0.8, segment.height * 0.6),
    });
  }
  return found;
}

type Sentence = Pick<TranscriptSegment, "text" | "startMs" | "endMs">;

function sentencesOf({
  text,
  startMs,
  endMs,
  words,
}: TranscriptSegment): Sentence[] {
  if (!words?.length) return [{ text, startMs, endMs }];
  const sentences: Sentence[] = [];
  let begun = false;
  for (const word of words) {
    const last = sentences.at(-1);
    if (begun && last) {
      last.text += ` ${word.text.trim()}`;
      last.endMs = word.endMs;
    } else sentences.push({ ...word, text: word.text.trim() });
    begun = !/[.!?…]$/.test(word.text.trim());
  }
  return sentences;
}

// When it can show without another at the same time, or null if hardly at all.
function freeSpan(
  { reason, startMs, endMs }: Candidate,
  kept: readonly Candidate[],
  durationMs: number,
): { startMs: number; endMs: number } | null {
  const least = reason === "clicked" ? MIN_CLICK_MS : MIN_SHOWN_MS;
  let from = Math.max(0, Math.min(startMs, durationMs - least));
  let to = Math.min(durationMs, endMs, from + MAX_SHOWN_MS);
  for (const other of kept) {
    if (other.endMs + APART_MS <= from || other.startMs - APART_MS >= to) {
      continue;
    }
    if (other.startMs <= from) from = other.endMs + APART_MS;
    else to = other.startMs - APART_MS;
  }
  return to - from >= least ? { startMs: from, endMs: to } : null;
}

export function highlightItems(
  pages: readonly Page[],
  pointers: readonly Pointer[],
  segments: readonly TranscriptSegment[],
  cuts: readonly RecordingCut[],
  size: Size,
  durationMs: number,
): DetectedItem<HighlightReason>[] {
  const most = Math.min(MAX_HIGHLIGHTS, 1 + Math.ceil(durationMs / EVERY_MS));
  const kept: Candidate[] = [];
  const all = [
    ...said(pages, segments, pointers),
    ...clicked(pages, pointers, size),
    ...appeared(pages, size),
    ...headings(pages, size),
  ];
  for (const found of all.toSorted((a, b) => b.score - a.score)) {
    if (kept.length === most) break;
    const span = freeSpan(found, kept, durationMs);
    if (!span || isIn(cuts, span.startMs) || isIn(cuts, span.endMs - 1)) {
      continue;
    }
    const isAgain = kept.some(
      (k) =>
        Math.max(coverage(k.rect, found.rect), coverage(found.rect, k.rect)) >
          0.6 && Math.abs(k.startMs - span.startMs) < 3 * EVERY_MS,
    );
    if (!isAgain) kept.push({ ...found, ...span });
  }
  return kept
    .toSorted((a, b) => a.startMs - b.startMs)
    .map(({ reason, startMs, endMs, atMs, rect }) => {
      const x = Math.max(0, rect.x);
      const y = Math.max(0, rect.y);
      return {
        type: reason,
        sure: true,
        startMs: Math.round(startMs),
        endMs: Math.round(endMs),
        atMs,
        rect: {
          x: x / size.width,
          y: y / size.height,
          width: (Math.min(size.width, rect.x + rect.width) - x) / size.width,
          height:
            (Math.min(size.height, rect.y + rect.height) - y) / size.height,
        },
        seen: [],
      };
    });
}
