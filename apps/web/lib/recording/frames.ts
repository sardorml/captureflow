/*
 * The pixels of a frame and pieces of it: cutting out what a box shows, and
 * saying how well that matches another place or another frame.
 */

export type GrayFrame = {
  width: number;
  height: number;
  data: Uint8Array;
};
export type Box = { x: number; y: number; width: number; height: number };
export type Point = { x: number; y: number };
export type Match = Point & { score: number };

type Range = { low: Uint8Array; high: Uint8Array };
export type Scene = { full: GrayFrame; half: GrayFrame; range?: Range };
export type Patch = {
  dx: Int16Array;
  dy: Int16Array;
  value: Uint8Array;
  // From the box's own corner to the whole pixel the offsets count from.
  shift: Point;
  // How well it matches itself a few pixels off; lower pins it down better.
  blunt: number;
  extent: { left: number; top: number; right: number; bottom: number };
  sums: { a: number; aa: number };
  // The points as steps through a frame of `width`, for when all are in view.
  steps: { width: number; offsets: Int32Array } | null;
};

const PATCH_POINTS = 900;
const SCAN_POINTS = 64;
// A wide search tries every place with these many, and all points at the best.
const SNAP_POINTS = 150;
const SNAP_PLACES = 6;
const WIDE_REACH = 4;
const FIND_CANDIDATES = 400;
const FIND_TRIES = 24;
// How far a pixel's brightness may drift and still count as the same one.
export const SAME_LEVEL = 14;
export const EDGE_LEVEL = 24;
// A look-alike elsewhere on the screen must not win.
const SURE_MATCH = 0.9;
const SURE_LEAD = 0.08;
const MIN_SEEN = 0.35;
const MIN_CONTRAST = 3;
const MAX_LEVEL_DRIFT = 12;
const MAX_SELF_MATCH = 0.97;
const MIN_EDGES = 40;

export const add = (a: Point, b: Point): Point => ({
  x: a.x + b.x,
  y: a.y + b.y,
});

export const makeScene = (full: GrayFrame): Scene => ({
  full,
  half: halve(full),
});

function halve(frame: GrayFrame): GrayFrame {
  const width = frame.width >> 1;
  const height = frame.height >> 1;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    let from = 2 * y * frame.width;
    for (let x = 0; x < width; x++, from += 2) {
      data[y * width + x] =
        (frame.data[from]! +
          frame.data[from + 1]! +
          frame.data[from + frame.width]! +
          frame.data[from + frame.width + 1]! +
          2) >>
        2;
    }
  }
  return { width, height, data };
}

function makePatch(
  dx: ArrayLike<number>,
  dy: ArrayLike<number>,
  value: ArrayLike<number>,
  shift: Point,
): Patch {
  const extent = { left: 0, top: 0, right: 0, bottom: 0 };
  const sums = { a: 0, aa: 0 };
  for (let i = 0; i < value.length; i++) {
    const x = dx[i]!;
    const y = dy[i]!;
    if (i === 0 || x < extent.left) extent.left = x;
    if (i === 0 || x > extent.right) extent.right = x;
    if (i === 0 || y < extent.top) extent.top = y;
    if (i === 0 || y > extent.bottom) extent.bottom = y;
    sums.a += value[i]!;
    sums.aa += value[i]! ** 2;
  }
  return {
    dx: Int16Array.from(dx),
    dy: Int16Array.from(dy),
    value: Uint8Array.from(value),
    shift,
    blunt: 0,
    extent,
    sums,
    steps: null,
  };
}

// About `points` of the patch's own, spread over all of it.
function thin(patch: Patch, points: number, scale = 1): Patch {
  const every = Math.max(1, Math.floor(patch.value.length / points));
  const pick = (values: ArrayLike<number>, by: number): number[] => {
    const out: number[] = [];
    for (let i = every >> 1; i < values.length; i += every) {
      out.push(Math.round(values[i]! * by));
    }
    return out;
  };
  return makePatch(
    pick(patch.dx, scale),
    pick(patch.dy, scale),
    pick(patch.value, 1),
    patch.shift,
  );
}

export function cutPatch(
  frame: GrayFrame,
  box: Box,
  grow: number,
): Patch | null {
  const x0 = Math.round(box.x);
  const y0 = Math.round(box.y);
  const left = Math.max(0, Math.round(box.x - grow));
  const top = Math.max(0, Math.round(box.y - grow));
  const right = Math.min(frame.width, Math.round(box.x + box.width + grow));
  const bottom = Math.min(frame.height, Math.round(box.y + box.height + grow));
  if (right - left < 4 || bottom - top < 4) return null;
  const step = Math.max(
    1,
    Math.sqrt(((right - left) * (bottom - top)) / PATCH_POINTS),
  );
  const dx: number[] = [];
  const dy: number[] = [];
  const value: number[] = [];
  let row = 0;
  for (let y = top; y < bottom; y += step, row++) {
    // Every other row is offset, so thin columns are not all missed.
    for (let x = left + (row % 2) * (step / 2); x < right; x += step) {
      const px = Math.floor(x);
      const py = Math.floor(y);
      dx.push(px - x0);
      dy.push(py - y0);
      value.push(frame.data[py * frame.width + px]!);
    }
  }
  const patch = makePatch(dx, dy, value, { x: box.x - x0, y: box.y - y0 });
  patch.blunt = bluntness(patch, frame, x0, y0);
  return patch.blunt < MAX_SELF_MATCH ? patch : null;
}

// A plain area or a soft gradient matches just as well a few pixels off.
function bluntness(
  patch: Patch,
  frame: GrayFrame,
  x: number,
  y: number,
): number {
  const near = [
    { x: x + 4, y },
    { x: x - 4, y },
    { x, y: y + 4 },
    { x, y: y - 4 },
  ];
  return Math.max(
    ...near.map((p) => correlate(patch, frame, p.x, p.y, 0) ?? 1),
  );
}

function offsetsIn(patch: Patch, width: number): Int32Array {
  if (patch.steps?.width !== width) {
    const offsets = new Int32Array(patch.value.length);
    for (let i = 0; i < offsets.length; i++) {
      offsets[i] = patch.dy[i]! * width + patch.dx[i]!;
    }
    patch.steps = { width, offsets };
  }
  return patch.steps.offsets;
}

// Correlation of the patch with the frame, over the part of it on screen.
// Null when too little of it is, or that part is plain.
export function correlate(
  patch: Patch,
  frame: GrayFrame,
  x: number,
  y: number,
  minSeen = MIN_SEEN,
): number | null {
  const { dx, dy, value, extent } = patch;
  const { width, height, data } = frame;
  if (
    x + extent.right < 0 ||
    y + extent.bottom < 0 ||
    x + extent.left >= width ||
    y + extent.top >= height
  ) {
    return null;
  }
  let n = 0;
  let a = 0;
  let b = 0;
  let aa = 0;
  let bb = 0;
  let ab = 0;
  const allInView =
    x + extent.left >= 0 &&
    y + extent.top >= 0 &&
    x + extent.right < width &&
    y + extent.bottom < height;
  if (allInView) {
    const offsets = offsetsIn(patch, width);
    const from = y * width + x;
    n = offsets.length;
    ({ a, aa } = patch.sums);
    for (let i = 0; i < n; i++) {
      const q = data[from + offsets[i]!]!;
      b += q;
      bb += q * q;
      ab += value[i]! * q;
    }
  }
  for (let i = allInView ? value.length : 0; i < value.length; i++) {
    const px = x + dx[i]!;
    const py = y + dy[i]!;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const p = value[i]!;
    const q = data[py * width + px]!;
    n++;
    a += p;
    b += q;
    aa += p * p;
    bb += q * q;
    ab += p * q;
  }
  if (n < value.length * minSeen) return null;
  const va = aa / n - (a / n) ** 2;
  const vb = bb / n - (b / n) ** 2;
  if (va < MIN_CONTRAST ** 2) return null;
  if (vb < 1) return 0;
  return (ab / n - (a / n) * (b / n)) / Math.sqrt(va * vb);
}

// Correlation alone calls any two gradients alike; a screen keeps its levels.
export function sameLevels(patch: Patch, frame: GrayFrame, at: Point): boolean {
  const { width, height, data } = frame;
  const x = Math.round(at.x - patch.shift.x);
  const y = Math.round(at.y - patch.shift.y);
  let off = 0;
  let n = 0;
  for (let i = 0; i < patch.value.length; i++) {
    const px = x + patch.dx[i]!;
    const py = y + patch.dy[i]!;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    off += Math.abs(patch.value[i]! - data[py * width + px]!);
    n++;
  }
  return n > 0 && off / n <= MAX_LEVEL_DRIFT;
}

// The part of the edges in a box that are the same in another box of its size.
// None when it has too few to tell, like a soft photo.
export function sameDetail(
  before: GrayFrame,
  from: Box,
  after: GrayFrame,
  to: Point,
): number {
  const { width, height, data } = before;
  const dx = Math.round(to.x) - Math.round(from.x);
  const dy = Math.round(to.y) - Math.round(from.y);
  const right = Math.min(width - 1, Math.round(from.x + from.width));
  const bottom = Math.min(height - 1, Math.round(from.y + from.height));
  let same = 0;
  let count = 0;
  for (let y = Math.max(1, Math.round(from.y)); y < bottom; y++) {
    for (let x = Math.max(1, Math.round(from.x)); x < right; x++) {
      const o = y * width + x;
      const edge =
        Math.abs(data[o + 1]! - data[o - 1]!) +
        Math.abs(data[o + width]! - data[o - width]!);
      if (edge <= EDGE_LEVEL) continue;
      count++;
      const px = x + dx;
      const py = y + dy;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      if (Math.abs(data[o]! - after.data[py * width + px]!) <= SAME_LEVEL) {
        same++;
      }
    }
  }
  return count >= MIN_EDGES ? same / count : 0;
}

function likelyPlaces(
  patch: Patch,
  frame: GrayFrame,
  cx: number,
  cy: number,
  reach: number,
): Match[] {
  const sparse = thin(patch, SNAP_POINTS);
  const places: Match[] = [];
  for (let y = cy - reach; y <= cy + reach; y++) {
    for (let x = cx - reach; x <= cx + reach; x++) {
      // A little less in view than asked: the full patch has the last word.
      const score = correlate(sparse, frame, x, y, MIN_SEEN * 0.9);
      if (score === null) continue;
      if (score <= (places[SNAP_PLACES - 1]?.score ?? -1)) continue;
      const at = places.findIndex((p) => p.score < score);
      places.splice(at === -1 ? places.length : at, 0, { x, y, score });
      if (places.length > SNAP_PLACES) places.pop();
    }
  }
  return places;
}

// Best place for the patch within `reach` pixels, to a fraction of a pixel.
export function snap(
  patch: Patch,
  frame: GrayFrame,
  near: Point,
  reach: number,
): Match | null {
  const cx = Math.round(near.x - patch.shift.x);
  const cy = Math.round(near.y - patch.shift.y);
  let best = -1;
  let bx = cx;
  let by = cy;
  const search = (x0: number, y0: number, around: number): void => {
    for (let y = y0 - around; y <= y0 + around; y++) {
      for (let x = x0 - around; x <= x0 + around; x++) {
        const score = correlate(patch, frame, x, y);
        if (score !== null && score > best) {
          best = score;
          bx = x;
          by = y;
        }
      }
    }
  };
  if (reach <= WIDE_REACH) search(cx, cy, reach);
  else {
    for (const p of likelyPlaces(patch, frame, cx, cy, reach)) {
      search(p.x, p.y, 1);
    }
  }
  if (best < 0) return null;
  const at = (x: number, y: number): number =>
    correlate(patch, frame, x, y) ?? best;
  return {
    x: bx + peak(at(bx - 1, by), best, at(bx + 1, by)) + patch.shift.x,
    y: by + peak(at(bx, by - 1), best, at(bx, by + 1)) + patch.shift.y,
    score: best,
  };
}

// Where a parabola through three samples peaks, from the middle one.
export function peak(before: number, top: number, after: number): number {
  const bend = before - 2 * top + after;
  if (bend >= -1e-9) return 0;
  return Math.max(-0.5, Math.min(0.5, (before - after) / (2 * bend)));
}

// The one place on the whole screen that shows the patch, if there is one.
export function findAnywhere(patch: Patch, scene: Scene): Match | null {
  const { half, full } = scene;
  const sparse = thin(patch, SCAN_POINTS, 0.5);
  const { left, right, top, bottom } = patch.extent;
  const midX = (left + right) >> 2;
  const midY = (top + bottom) >> 2;
  const candidates: Match[] = [];
  for (let y = -midY; y < half.height - midY; y++) {
    for (let x = -midX; x < half.width - midX; x++) {
      const score = correlate(sparse, half, x, y, 0.5);
      if (score !== null && score > 0.5) candidates.push({ x, y, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  // Text looks alike in a few points; more of them leave few places to try.
  const dense = thin(patch, patch.value.length, 0.5);
  const likely = candidates
    .slice(0, FIND_CANDIDATES)
    .map((c) => ({ ...c, score: correlate(dense, half, c.x, c.y) ?? 0 }))
    .sort((a, b) => b.score - a.score);
  const apart = (a: Point, b: Point): boolean =>
    Math.abs(a.x - b.x) > 6 || Math.abs(a.y - b.y) > 6;
  const places: Match[] = [];
  const tried: Point[] = [];
  for (const c of likely) {
    if (places.length === 8 || tried.length === FIND_TRIES) break;
    // Within reach of one already tried.
    if (tried.some((p) => Math.abs(p.x - c.x) < 2 && Math.abs(p.y - c.y) < 2)) {
      continue;
    }
    tried.push(c);
    const guess = { x: c.x * 2 + patch.shift.x, y: c.y * 2 + patch.shift.y };
    if (!places.every((p) => apart(p, guess))) continue;
    const found = snap(patch, full, guess, 3);
    if (!found || !sameLevels(patch, full, found)) continue;
    if (places.every((p) => apart(p, found))) places.push(found);
  }
  places.sort((a, b) => b.score - a.score);
  const [first, second] = places;
  if (!first || first.score < SURE_MATCH) return null;
  if (second && first.score - second.score < SURE_LEAD) return null;
  return first;
}

// The darkest and lightest each half-size pixel gets within one step, so a
// shift by part of a pixel still agrees.
export function nearbyRange(scene: Scene): Range {
  if (scene.range) return scene.range;
  const { width, height, data } = scene.half;
  const low = data.slice();
  const high = data.slice();
  for (let y = 1; y < height - 1; y++) {
    for (let o = y * width + 1; o < (y + 1) * width - 1; o++) {
      const a = data[o - 1]!;
      const b = data[o + 1]!;
      const c = data[o - width]!;
      const d = data[o + width]!;
      low[o] = Math.min(data[o]!, a, b, c, d);
      high[o] = Math.max(data[o]!, a, b, c, d);
    }
  }
  scene.range = { low, high };
  return scene.range;
}

// Mean difference in brightness, on a sample of the pixels.
export function frameDistance(a: GrayFrame, b: GrayFrame): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.data.length; i += 7, n++) {
    sum += Math.abs(a.data[i]! - b.data[i]!);
  }
  return n > 0 ? sum / n : 0;
}

export const isUnchanged = (a: GrayFrame, b: GrayFrame): boolean => {
  for (let i = 0; i < a.data.length; i += 3) {
    if (Math.abs(a.data[i]! - b.data[i]!) > 3) return false;
  }
  return true;
};
