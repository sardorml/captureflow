import { coverage, type Rect, type Word } from "./text";

// A frame in shades of gray, small enough to keep one of every page.
export type Look = {
  width: number;
  height: number;
  data: Uint8Array;
  // Pixels of the frame per pixel of this.
  scale: number;
};
// What the screen showed from `ms` until it changed: `untilMs` is the last frame
// that looked the same. Words are in pixels of the frame.
export type Page = {
  ms: number;
  untilMs: number;
  look: Look;
  words: Word[];
};
// Full-width parts of the frame that were read again, from top to bottom.
export type Band = { top: number; bottom: number };

const TILE = 8;
// Compression alone changes a pixel by less.
const CHANGED = 26;
const BAND_PAD_TILES = 2;
// With more of the screen changed than this, all of it is read.
const WHOLE = 0.6;
const EDGE_PX = 3;
const DETAIL = 16;
const MIN_DETAIL = 6;

export type Tiles = { across: number; down: number; changed: Uint8Array };

export function changedTiles(a: Look, b: Look): Tiles {
  const { width, height } = a;
  const across = Math.ceil(width / TILE);
  const down = Math.ceil(height / TILE);
  const changed = new Uint8Array(across * down);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / TILE) * across;
    for (let x = 0, o = y * width; x < width; x++, o++) {
      if (Math.abs(a.data[o]! - b.data[o]!) > CHANGED) {
        changed[row + Math.floor(x / TILE)] = 1;
      }
    }
  }
  return { across, down, changed };
}

export const countChanged = ({ changed }: Tiles): number =>
  changed.reduce((sum, v) => sum + v, 0);

export function bandsOf(tiles: Tiles, look: Look): Band[] {
  const { across, down, changed } = tiles;
  const whole = [{ top: 0, bottom: look.height * look.scale }];
  const bands: Band[] = [];
  for (let row = 0; row < down; row++) {
    if (!changed.subarray(row * across, (row + 1) * across).includes(1)) {
      continue;
    }
    const top = Math.max(0, row - BAND_PAD_TILES) * TILE;
    const bottom = Math.min(look.height, (row + 1 + BAND_PAD_TILES) * TILE);
    const last = bands.at(-1);
    if (last && top <= last.bottom) last.bottom = bottom;
    else bands.push({ top, bottom });
  }
  const covered = bands.reduce((sum, b) => sum + b.bottom - b.top, 0);
  if (covered > WHOLE * look.height) return whole;
  return bands.map(({ top, bottom }) => ({
    top: Math.floor(top * look.scale),
    bottom: Math.ceil(bottom * look.scale),
  }));
}

function touches({ across, down, changed }: Tiles, rect: Rect, size: number) {
  const x1 = Math.min(across - 1, Math.floor((rect.x + rect.width) / size));
  const y1 = Math.min(down - 1, Math.floor((rect.y + rect.height) / size));
  for (let y = Math.max(0, Math.floor(rect.y / size)); y <= y1; y++) {
    for (let x = Math.max(0, Math.floor(rect.x / size)); x <= x1; x++) {
      if (changed[y * across + x]) return true;
    }
  }
  return false;
}

// What was read in the bands takes the place of the words that changed. Words cut
// by the edge of a band did not change, or the band would be larger.
export function mergeWords(
  before: readonly Word[],
  read: readonly Word[],
  tiles: Tiles,
  look: Look,
): Word[] {
  const size = TILE * look.scale;
  const kept = before.filter((word) => !touches(tiles, word, size));
  const added = read.filter(
    (word) =>
      touches(tiles, word, size) &&
      !kept.some((k) => coverage(k, word) > 0.4 || coverage(word, k) > 0.4),
  );
  return [...kept, ...added];
}

// Whether most of what is drawn in the rect is still there, whatever is over it.
export function looksSame(a: Look, b: Look, rect: Rect): boolean {
  const { width, height, scale } = a;
  const x0 = Math.max(0, Math.floor(rect.x / scale));
  const y0 = Math.max(0, Math.floor(rect.y / scale));
  const x1 = Math.min(width, Math.ceil((rect.x + rect.width) / scale));
  const y1 = Math.min(height, Math.ceil((rect.y + rect.height) / scale));
  const levels: number[] = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) levels.push(a.data[y * width + x]!);
  }
  const ground = levels.toSorted((p, q) => p - q)[levels.length >> 1] ?? 0;
  let detail = 0;
  let same = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const value = a.data[y * width + x]!;
      if (Math.abs(value - ground) < DETAIL) continue;
      detail++;
      if (Math.abs(value - b.data[y * width + x]!) <= DETAIL) same++;
    }
  }
  return detail >= MIN_DETAIL && same / detail >= 0.5;
}

export const isCutOff = (rect: Rect, frame: Rect): boolean =>
  rect.x < EDGE_PX ||
  rect.y < EDGE_PX ||
  rect.x + rect.width > frame.width - EDGE_PX ||
  rect.y + rect.height > frame.height - EDGE_PX;
