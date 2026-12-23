/*
 * How far the page has scrolled in every frame. Each frame is laid on the page
 * as it was seen before, not only on the frame before it, so errors do not add
 * up and scrolling back leads to exactly the same place.
 */

import {
  add,
  EDGE_LEVEL,
  isUnchanged,
  nearbyRange,
  peak,
  SAME_LEVEL,
  type GrayFrame,
  type Match,
  type Point,
  type Scene,
} from "./frames";

type Columns = { from: number; to: number };
type Shift = Point & { cost: number; seen: number };
type Motion =
  | { kind: "still" }
  | { kind: "moved"; shifts: Shift[] }
  | { kind: "unknown" };
type Edges = {
  // Edges that are not the same as at that place before, in half-size pixels.
  xs: number[];
  ys: number[];
  // Part of the columns that changed at all.
  changed: number;
  // Cells of the screen where many edges changed, and where most stood still.
  moved: number;
  still: number;
};
// A frame kept to lay later ones on, and where its page was.
type Key = { scene: Scene; at: Point };
// Frames that connect to each other. After a cut or a jump too far to follow a
// new sheet begins, until something on it is recognised from an older one.
type Sheet = { keys: Key[]; on: { sheet: Sheet; by: Point } | null };

// Where the page is: `at` counts from the first frame of its sheet.
export type PagePlace = { sheet: Sheet; at: Point };

const MOTION_POINTS = 1200;
const MIN_EDGES = 30;
// Part of the changed edges that agree on a shift for it to be the page's, and
// when no other shift comes near.
const AGREES = 0.75;
const AGREES_ALONE = 0.35;
const ALONE_BY = 0.15;
const MAX_COST = 24;
// Recognising a page anew, or a pane apart from it, takes a closer match than
// going on from a frame ago.
const SAME_PAGE_COST = 11;
const SAME_PAGE_SEEN = 0.3;
const CELL = 8;
// An edge that stood still this often while the page moved is in front of it.
const OVERLAY_TIMES = 3;
// The page has to go this far at once for that to tell.
const OVERLAY_SHIFT = 6;
// Part of the frame around a box that scrolls with it, as in a pane.
const PANE = 0.1;
const GOES_ALONG = 4;
// A new frame is kept when the nearest one is this part of the screen away.
const KEY_EVERY = 0.35;
const MAX_KEYS = 240;
const RECOGNISE_KEYS = 14;
const RECOGNISE_EVERY = 3;
const NOWHERE: Point = { x: 0, y: 0 };

const isCertain = (s: Shift): boolean =>
  s.cost <= SAME_PAGE_COST && s.seen >= SAME_PAGE_SEEN;
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const distance = (a: Point, b: Point): number =>
  Math.hypot(a.x - b.x, a.y - b.y);

// The same place counted from the oldest sheet it is known to be on.
export function onOldest({ sheet, at }: PagePlace): PagePlace {
  let place = { sheet, at };
  while (place.sheet.on) {
    const { sheet: older, by } = place.sheet.on;
    place = { sheet: older, at: add(place.at, by) };
  }
  return place;
}

// How far the page went between two places, or null when that is not known.
export function pageBetween(from: PagePlace, to: PagePlace): Point | null {
  const a = onOldest(from);
  const b = onOldest(to);
  return a.sheet === b.sheet ? minus(b.at, a.at) : null;
}

function edgesOf(
  before: Scene,
  after: Scene,
  columns: Columns,
  overlay: Uint8Array,
): Edges {
  const { width, height, data: cur } = after.half;
  const prev = before.half.data;
  const x0 = Math.max(1, columns.from);
  const x1 = Math.min(width - 1, columns.to);
  const across = Math.ceil(width / CELL);
  const moved = new Uint16Array(across * Math.ceil(height / CELL));
  const still = new Uint16Array(moved.length);
  const edges: Edges = { xs: [], ys: [], changed: 0, moved: 0, still: 0 };
  let changed = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = x0; x < x1; x++) {
      const o = y * width + x;
      const isEdge =
        Math.abs(cur[o + 1]! - cur[o - 1]!) +
          Math.abs(cur[o + width]! - cur[o - width]!) >
        EDGE_LEVEL;
      const cell = Math.floor(y / CELL) * across + Math.floor(x / CELL);
      if (Math.abs(cur[o]! - prev[o]!) <= SAME_LEVEL) {
        if (isEdge && overlay[o]! < OVERLAY_TIMES) still[cell]!++;
        continue;
      }
      changed++;
      if (!isEdge) continue;
      moved[cell]!++;
      edges.xs.push(x);
      edges.ys.push(y);
    }
  }
  for (let i = 0; i < moved.length; i++) {
    if (moved[i]! + still[i]! < 3) continue;
    if (moved[i]! > still[i]! / 2) edges.moved++;
    else edges.still++;
  }
  edges.changed = changed / Math.max(1, (x1 - x0) * height);
  return edges;
}

function thinned({ xs, ys }: Edges): { px: number[]; py: number[] } {
  const every = Math.max(1, xs.length / MOTION_POINTS);
  const px: number[] = [];
  const py: number[] = [];
  for (let i = 0; i < xs.length; i += every) {
    px.push(xs[Math.floor(i)]!);
    py.push(ys[Math.floor(i)]!);
  }
  return { px, py };
}

// How the part of these columns that moved did so. Only edges that changed vote,
// which leaves out whatever stands still in front of the page.
function motionIn(
  before: Scene,
  after: Scene,
  columns: Columns,
  overlay: Uint8Array,
  speed: Point,
): Motion {
  const { width, height, data: cur } = after.half;
  const { low, high } = nearbyRange(before);
  const edges = edgesOf(before, after, columns, overlay);
  if (edges.changed < 0.003) return { kind: "still" };
  const otherwise: Motion = {
    kind: edges.changed < 0.03 ? "still" : "unknown",
  };
  if (edges.xs.length < MIN_EDGES) return otherwise;
  const { px, py } = thinned(edges);

  const agreement = (sx: number, sy: number): number => {
    let hits = 0;
    let seen = 0;
    for (let i = 0; i < px.length; i++) {
      const x = px[i]! - sx;
      const y = py[i]! - sy;
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      seen++;
      const v = cur[py[i]! * width + px[i]!]!;
      const from = y * width + x;
      if (v >= low[from]! - SAME_LEVEL && v <= high[from]! + SAME_LEVEL) hits++;
    }
    if (seen < Math.max(25, px.length * 0.12)) return 0;
    return hits / seen - 0.1 * (1 - seen / px.length);
  };
  // Part of the edges that were on screen before as well.
  const overlap = (sx: number, sy: number): number => {
    let seen = 0;
    for (let i = 0; i < px.length; i++) {
      const x = px[i]! - sx;
      const y = py[i]! - sy;
      if (x >= 0 && y >= 0 && x < width && y < height) seen++;
    }
    return seen / px.length;
  };
  // The best few shifts, apart from each other: rows of a table repeat, and
  // only the full-size picture tells which row is which.
  const search = (shifts: Iterable<Point>): Point[] => {
    const all: Match[] = [];
    for (const s of shifts) all.push({ ...s, score: agreement(s.x, s.y) });
    all.sort((a, b) => b.score - a.score);
    const top = all[0]!;
    // Lines of text half agree with any others. With much on the page moving by
    // itself no shift does much better, but the right one stands alone.
    if (top.score < AGREES) {
      const next = all.find((s) => distance(s, top) > 4)?.score ?? 0;
      const isAlone = top.score >= AGREES_ALONE && top.score - next >= ALONE_BY;
      return isAlone && overlap(top.x, top.y) >= 0.5 ? [top] : [];
    }
    const best: Match[] = [];
    for (const s of all) {
      if (best.length === 6 || s.score < Math.max(AGREES, top.score - 0.2)) {
        break;
      }
      if (best.every((o) => Math.abs(o.x - s.x) + Math.abs(o.y - s.y) > 2)) {
        best.push(s);
      }
    }
    return best;
  };
  const along = function* (axis: "x" | "y", reach: number): Generator<Point> {
    for (let s = -reach; s <= reach; s++) {
      yield axis === "x" ? { x: s, y: 0 } : { x: 0, y: s };
    }
  };
  const around = function* (reach: number): Generator<Point> {
    for (let y = -reach; y <= reach; y++) {
      for (let x = -reach; x <= reach; x++) yield { x, y };
    }
  };
  // A small overlap agrees by chance, and scrolling rarely changes speed at once.
  const doubt = (s: Shift): number =>
    s.cost + 6 * (1 - s.seen) + Math.min(10, 0.05 * distance(s, speed));
  // A row that slides by itself moves its own edges only, a page nearly all.
  const isPage = (s: Point): boolean =>
    Math.abs(s.x) > Math.abs(s.y)
      ? edges.moved > 2 * edges.still
      : 2 * edges.moved >= edges.still;
  const coarse = [
    () => search(along("y", Math.floor(height * 0.88))),
    () => search(along("x", Math.floor(width * 0.6))),
    () => search(around(24)),
  ];
  let isPart = false;
  for (const attempt of coarse) {
    // Very slow scrolling is less than a pixel of the half-size picture.
    const all = attempt()
      .map((shift) => refine(before.full, after.full, px, py, shift))
      .filter((s) => s.cost <= MAX_COST);
    const shifts = all
      .filter(isPage)
      .sort((a, b) => doubt(a) - doubt(b))
      .filter((s, i, all) => all.findIndex((o) => distance(o, s) < 1) === i);
    if (all.length > 0 && shifts.length === 0) isPart = true;
    const best = shifts[0];
    if (best) {
      const most = doubt(best) * 2 + 2;
      return { kind: "moved", shifts: shifts.filter((s) => doubt(s) <= most) };
    }
  }
  return isPart || edges.still > edges.moved ? { kind: "still" } : otherwise;
}

// The same in both directions of time: when most of what came into view is new,
// what went out of it may still tell.
function motionBetween(
  before: Scene,
  after: Scene,
  columns: Columns,
  overlay: Uint8Array,
  speed: Point,
): Motion {
  const motion = motionIn(before, after, columns, overlay, speed);
  if (motion.kind !== "unknown") return motion;
  const back = minus(NOWHERE, speed);
  const undone = motionIn(after, before, columns, overlay, back);
  if (undone.kind !== "moved") return motion;
  const shifts = undone.shifts.map((s) => ({ ...s, ...minus(NOWHERE, s) }));
  return { kind: "moved", shifts };
}

// The half-size shift, to a fraction of a full-size pixel.
function refine(
  before: GrayFrame,
  after: GrayFrame,
  px: number[],
  py: number[],
  coarse: Point,
): Shift {
  const { width, height } = after;
  let share = 0;
  const cost = (sx: number, sy: number): number => {
    let sum = 0;
    let seen = 0;
    for (let i = 0; i < px.length; i++) {
      const x = 2 * px[i]!;
      const y = 2 * py[i]!;
      const fx = x - sx;
      const fy = y - sy;
      if (fx < 0 || fy < 0 || fx >= width || fy >= height) continue;
      const diff = after.data[y * width + x]! - before.data[fy * width + fx]!;
      sum += Math.min(40, Math.abs(diff));
      seen++;
    }
    share = seen / px.length;
    return seen ? sum / seen : 40;
  };
  const midX = Math.round(2 * coarse.x);
  const midY = Math.round(2 * coarse.y);
  let best = Infinity;
  let seen = 0;
  let bx = midX;
  let by = midY;
  for (let y = midY - 2; y <= midY + 2; y++) {
    for (let x = midX - 2; x <= midX + 2; x++) {
      const c = cost(x, y);
      if (c < best) {
        best = c;
        seen = share;
        bx = x;
        by = y;
      }
    }
  }
  return {
    x: bx + peak(-cost(bx - 1, by), -best, -cost(bx + 1, by)),
    y: by + peak(-cost(bx, by - 1), -best, -cost(bx, by + 1)),
    cost: best,
    seen,
  };
}

// Whether the edges of a pane fit the whole screen's shift about as well as
// their own.
function goesAlong(
  before: Scene,
  after: Scene,
  edges: Edges,
  own: Shift,
  whole: Shift,
): boolean {
  if (distance(own, whole) < 1.5) return true;
  const { px, py } = thinned(edges);
  const half = { x: whole.x / 2, y: whole.y / 2 };
  const { cost, seen } = refine(before.full, after.full, px, py, half);
  return seen > 0 && cost <= own.cost + GOES_ALONG;
}

/*
 * Starts at the first frame; `next` takes the one after it, in either direction
 * of time, and says where the page is in it. `box` is what to follow the page
 * for: the columns around it come first, since a pane can scroll by itself.
 */
export function createPageTrack(first: Scene): {
  start: PagePlace;
  next: (scene: Scene, box: { x: number; width: number }) => PagePlace;
} {
  const { width, height } = first.half;
  const wide: Columns = { from: 0, to: width };
  // How often each edge stood still while the page moved, like a sticky header.
  const overlay = new Uint8Array(width * height);
  const sheets: Sheet[] = [{ keys: [{ scene: first, at: NOWHERE }], on: null }];
  let sheet = sheets[0]!;
  let before = first;
  let at = NOWHERE;
  let speed = NOWHERE;
  let sinceNew = 0;

  // The pane may scroll by itself, but little in it shows less surely how far.
  const motionFor = (
    scene: Scene,
    pane: Columns,
  ): { motion: Motion; columns: Columns } => {
    const all = motionBetween(before, scene, wide, overlay, speed);
    if (pane === wide) return { motion: all, columns: wide };
    const near = motionBetween(before, scene, pane, overlay, speed);
    if (all.kind !== "moved") {
      const motion =
        all.kind === "still" && near.kind === "unknown" ? all : near;
      return { motion, columns: pane };
    }
    // One that seems to stand still may only have more in front of it. Whether
    // the box does is told by what it shows.
    const isApart =
      near.kind === "moved" &&
      isCertain(near.shifts[0]!) &&
      !goesAlong(
        before,
        scene,
        edgesOf(before, scene, pane, overlay),
        near.shifts[0]!,
        all.shifts[0]!,
      );
    return isApart
      ? { motion: near, columns: pane }
      : { motion: all, columns: wide };
  };

  const learnOverlay = (scene: Scene, { from, to }: Columns): void => {
    const cur = scene.half.data;
    const prev = before.half.data;
    for (let y = 1; y < height - 1; y++) {
      for (let x = Math.max(1, from); x < Math.min(width - 1, to); x++) {
        const o = y * width + x;
        const isEdge =
          Math.abs(cur[o + 1]! - cur[o - 1]!) +
            Math.abs(cur[o + width]! - cur[o - width]!) >
          EDGE_LEVEL;
        if (!isEdge) continue;
        const isStill = Math.abs(cur[o]! - prev[o]!) <= SAME_LEVEL;
        if (!isStill) overlay[o] = 0;
        else if (overlay[o]! < OVERLAY_TIMES) overlay[o]!++;
      }
    }
  };

  const nearestKey = (to: Point): Key =>
    sheet.keys.reduce((a, b) =>
      distance(b.at, to) < distance(a.at, to) ? b : a,
    );

  // Where the page is exactly, by the kept frame that shows most of the same.
  const settle = (scene: Scene, guess: Shift, columns: Columns): Shift => {
    const key = nearestKey(guess);
    const by = minus(guess, key.at);
    if (key.scene === before) return guess;
    const edges = edgesOf(key.scene, scene, columns, overlay);
    if (edges.xs.length < MIN_EDGES || edges.moved <= edges.still) {
      return Math.hypot(by.x, by.y) < 2 ? { ...guess, ...key.at } : guess;
    }
    const { px, py } = thinned(edges);
    const half = { x: by.x / 2, y: by.y / 2 };
    const found = refine(key.scene.full, scene.full, px, py, half);
    if (found.cost > MAX_COST || found.seen < SAME_PAGE_SEEN) return guess;
    return { ...found, ...add(key.at, found) };
  };

  const keep = (scene: Scene): void => {
    const gap = distance(nearestKey(at).at, at);
    if (gap < 2 * height * KEY_EVERY) return;
    sheet.keys.push({ scene, at });
    if (sheet.keys.length > MAX_KEYS) sheet.keys.splice(1, 1);
  };

  // Where on a sheet the page in this frame is, by the frames kept of it.
  const findOn = (
    scene: Scene,
    { keys }: Sheet,
    near?: Point,
  ): Point | null => {
    const likely = near
      ? keys.toSorted((a, b) => distance(a.at, near) - distance(b.at, near))
      : keys.toReversed();
    for (const key of likely.slice(0, RECOGNISE_KEYS)) {
      const motion = motionBetween(key.scene, scene, wide, overlay, NOWHERE);
      if (motion.kind === "still") return key.at;
      const best = motion.kind === "moved" ? motion.shifts[0]! : null;
      if (best && isCertain(best)) return add(key.at, best);
    }
    return null;
  };
  // Connects this sheet to one the page is recognised on, the first if it can.
  const recognise = (scene: Scene): void => {
    const here = onOldest({ sheet, at });
    const rootOf = (s: Sheet): Sheet => onOldest({ sheet: s, at }).sheet;
    const others = sheets.filter((s) => rootOf(s) !== here.sheet);
    for (const older of others.sort(
      (a, b) => sheets.indexOf(rootOf(a)) - sheets.indexOf(rootOf(b)),
    )) {
      const found = findOn(scene, older);
      if (!found) continue;
      const there = onOldest({ sheet: older, at: found });
      here.sheet.on = { sheet: there.sheet, by: minus(there.at, here.at) };
      return;
    }
  };

  const next = (scene: Scene, box: { x: number; width: number }): PagePlace => {
    if (isUnchanged(before.full, scene.full)) return { sheet, at };
    const pad = width * PANE;
    const pane = {
      from: Math.max(0, Math.round(box.x / 2 - pad)),
      to: Math.min(width, Math.round((box.x + box.width) / 2 + pad)),
    };
    const { motion, columns } = motionFor(
      scene,
      pane.to - pane.from < 16 ? wide : pane,
    );
    const jumpedTo =
      motion.kind === "unknown" ? findOn(scene, sheet, at) : null;
    if (jumpedTo) {
      at = jumpedTo;
      speed = NOWHERE;
    } else if (motion.kind === "unknown") {
      sheet = { keys: [{ scene, at: NOWHERE }], on: null };
      sheets.push(sheet);
      at = speed = NOWHERE;
      sinceNew = 0;
    } else {
      const shifts =
        motion.kind === "moved"
          ? motion.shifts
          : [{ ...NOWHERE, cost: 0, seen: 1 }];
      const was = at;
      // Rows that look alike are told apart by the page as it was seen before.
      const [place] = shifts
        .map((s, i) => ({
          shift: s,
          place: settle(scene, { ...s, ...add(was, s) }, columns),
          rank: i,
        }))
        .sort((a, b) => a.place.cost + a.rank - b.place.cost - b.rank);
      at = { x: place!.place.x, y: place!.place.y };
      speed = place!.shift;
      if (Math.hypot(speed.x, speed.y) > OVERLAY_SHIFT) {
        learnOverlay(scene, columns);
      }
      keep(scene);
    }
    before = scene;
    const isAdrift = onOldest({ sheet, at }).sheet !== sheets[0];
    if (isAdrift && sinceNew++ % RECOGNISE_EVERY === 0) recognise(scene);
    return { sheet, at };
  };
  return { start: { sheet, at }, next };
}
