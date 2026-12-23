import { SENSITIVE_TYPES, type SensitiveType } from "./detect/types";
import {
  boxAt,
  isInFrame,
  normalizeRuns,
  sweptBox,
  twinBoxesAt,
  type FollowRun,
  unionBox,
} from "./blur-path";

export const BLUR_KINDS = ["blur", "highlight"] as const;
export type BlurKind = (typeof BLUR_KINDS)[number];

/*
 * Boxes drawn over part of a recording by the player and the exports. A blur
 * covers what is under it, with a fill on top if it has one; a highlight is
 * only a border. The box is in fractions of the video frame and the span in
 * recording milliseconds. Border width is in thousandths of the frame's width
 * and radius in percent of the roundest the box can be. With runs the box
 * follows the content and they say where it is; without, it stays put. posterMs
 * is the moment the poster shows, once known. detected says what was found under a
 * blur that was not drawn by hand, and never what it reads. The original MP4 is untouched;
 * viewers get a copy with the blurs painted in (safe-copy.ts).
 */
export type RecordingBlur = {
  id: string;
  kind: BlurKind;
  x: number;
  y: number;
  width: number;
  height: number;
  startMs: number;
  endMs: number;
  strength: number;
  filled: boolean;
  fill: string;
  fillOpacity: number;
  border: boolean;
  borderColor: string;
  borderWidth: number;
  radius: number;
  runs: readonly FollowRun[];
  posterMs: number | null;
  detected: SensitiveType | null;
};

export type BlurBox = Pick<RecordingBlur, "x" | "y" | "width" | "height">;
export type BlurHandle = "nw" | "ne" | "sw" | "se";

export const MAX_BLURS = 200;
export const MIN_BLUR_SIZE = 0.02;
export const MIN_BLUR_MS = 200;
export const BLUR_LIMITS = {
  strength: { min: 0, max: 100 },
  fillOpacity: { min: 0, max: 100 },
  borderWidth: { min: 1, max: 20 },
  radius: { min: 0, max: 100 },
} as const;
// Also what a blur saved before it had these settings gets, so it looks the same.
const BLUR_STYLE = {
  strength: 50,
  filled: false,
  fill: "#0f172a",
  fillOpacity: 100,
  border: false,
  borderColor: "#2563eb",
  borderWidth: 4,
  radius: 0,
  runs: [] as readonly FollowRun[],
  posterMs: null as number | null,
  detected: null as SensitiveType | null,
};
export const DEFAULT_BLUR_STYLES: Record<BlurKind, typeof BLUR_STYLE> = {
  blur: BLUR_STYLE,
  highlight: {
    ...BLUR_STYLE,
    border: true,
    borderColor: "#dc2626",
    borderWidth: 5,
    radius: 15,
  },
};
// The blur starts early and ends late by this much, so a frame painted before
// the clock is read never shows what the box hides.
export const EDGE_SLACK_MS = 100;

const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v));

function levelOf(
  raw: unknown,
  key: keyof typeof BLUR_LIMITS,
  fallback: number,
): number {
  const { min, max } = BLUR_LIMITS[key];
  return typeof raw === "number" && Number.isFinite(raw)
    ? clamp(Math.round(raw), min, max)
    : fallback;
}

function colorOf(raw: unknown, fallback: string): string {
  return typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw)
    ? raw
    : fallback;
}

// Without a fill, strength 0 would leave the box covering nothing.
export const minStrength = (filled: boolean): number => (filled ? 0 : 1);

// A mask, saved before blurs had a fill, is a filled box that blurs nothing.
function coverOf(
  raw: Record<string, unknown>,
  kind: BlurKind,
): Pick<RecordingBlur, "filled" | "strength"> {
  if (raw.kind === "mask") return { filled: true, strength: 0 };
  const filled = kind === "blur" && raw.filled === true;
  const strength = levelOf(raw.strength, "strength", BLUR_STYLE.strength);
  return { filled, strength: Math.max(minStrength(filled), strength) };
}

export function normalizeBlurs(value: unknown): RecordingBlur[] {
  if (!Array.isArray(value)) return [];
  const blurs: RecordingBlur[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    if (blurs.length === MAX_BLURS) break;
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const { id, x, y, width, height, startMs, endMs } = raw;
    if (typeof id !== "string" || !/^[\w-]{1,40}$/.test(id) || ids.has(id)) {
      continue;
    }
    if (![x, y, width, height, startMs, endMs].every(Number.isFinite)) continue;
    const start = Math.max(0, Math.round(startMs as number));
    const end = Math.round(endMs as number);
    if (end <= start) continue;
    const w = clamp(width as number, MIN_BLUR_SIZE, 1);
    const h = clamp(height as number, MIN_BLUR_SIZE, 1);
    const kind = raw.kind === "highlight" ? "highlight" : "blur";
    const style = DEFAULT_BLUR_STYLES[kind];
    ids.add(id);
    blurs.push({
      id,
      kind,
      x: clamp(x as number, 0, 1 - w),
      y: clamp(y as number, 0, 1 - h),
      width: w,
      height: h,
      startMs: start,
      endMs: end,
      ...coverOf(raw, kind),
      fill: colorOf(raw.fill, style.fill),
      fillOpacity: levelOf(raw.fillOpacity, "fillOpacity", style.fillOpacity),
      border: kind === "highlight" || raw.border === true,
      borderColor: colorOf(raw.borderColor, style.borderColor),
      borderWidth: levelOf(raw.borderWidth, "borderWidth", style.borderWidth),
      radius: levelOf(raw.radius, "radius", style.radius),
      runs: normalizeRuns(raw.runs),
      posterMs:
        typeof raw.posterMs === "number" && raw.posterMs >= 0
          ? Math.round(raw.posterMs)
          : null,
      detected: SENSITIVE_TYPES.find((type) => type === raw.detected) ?? null,
    });
  }
  return blurs;
}

export function blursEqual(
  a: readonly RecordingBlur[],
  b: readonly RecordingBlur[],
): boolean {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((blur, i) => {
        const other = b[i]!;
        return (Object.keys(blur) as (keyof RecordingBlur)[]).every(
          (key) => blur[key] === other[key],
        );
      }))
  );
}

export function isBlurActive(blur: RecordingBlur, ms: number): boolean {
  return ms >= blur.startMs - EDGE_SLACK_MS && ms < blur.endMs + EDGE_SLACK_MS;
}

// The blur where it is in the frame shown at `ms`, or null when nothing of it is
// to be drawn. Lost content keeps its blur, and a highlight goes.
export function blurInFrame(
  blur: RecordingBlur,
  ms: number,
): RecordingBlur | null {
  const { box, lost } = boxAt(blur, ms);
  if (lost && blur.kind === "highlight") return null;
  return isInFrame(box) ? { ...blur, ...box } : null;
}

/*
 * As it is drawn over the frame from `ms`. Of frames that share a time it is not
 * known which one shows, so a blur covers its place in each.
 */
export function blurToDraw(
  blur: RecordingBlur,
  ms: number,
): RecordingBlur | null {
  const inFrame = blurInFrame(blur, ms);
  if (blur.kind === "highlight") return inFrame;
  const twins = twinBoxesAt(blur, ms).filter(isInFrame);
  if (twins.length === 0) return inFrame;
  const box = (inFrame ? [inFrame, ...twins] : twins).reduce(unionBox);
  return { ...blur, ...box };
}

// What the drawing over the player last put where, for the frames of the editor.
// A blur that is not drawn has no box. `frameMs` is when the picture is from.
export type PlacedBlurs = {
  boxes: ReadonlyMap<string, BlurBox>;
  frameMs: number;
};

/*
 * Where a blur goes over the frame from `frameMs` while the clock says `clockMs`.
 * While that plays, the next frame can appear before this is painted, so a moving
 * blur covers both places; a highlight belongs to the frame. A seek is not
 * playing: the clock is at the new time long before the picture is.
 */
export function blurOverPlayer(
  blur: RecordingBlur,
  frameMs: number,
  clockMs: number,
  playing: boolean,
): BlurBox | null {
  if (!isBlurActive(blur, clockMs) && !isBlurActive(blur, frameMs)) return null;
  const inFrame = blurToDraw(blur, frameMs);
  if (!playing || blur.runs.length === 0 || blur.kind === "highlight") {
    return inFrame;
  }
  const next = blurToDraw(blur, clockMs);
  return inFrame && next ? unionBox(inFrame, next) : (inFrame ?? next);
}

// The blur as it goes on the poster. One that stays put is drawn whatever its
// time. One that follows is only right at the poster's own moment, so when that
// is unknown a blur covers everywhere it goes.
export function blurOnPoster(blur: RecordingBlur): RecordingBlur | null {
  if (blur.runs.length === 0) return blur;
  if (blur.posterMs !== null) {
    return isBlurActive(blur, blur.posterMs)
      ? blurToDraw(blur, blur.posterMs)
      : null;
  }
  const swept = blur.kind === "blur" ? sweptBox(blur) : null;
  return swept && { ...blur, ...swept };
}

/*
 * Where a blur goes on what the player shows: its poster, or the frame from
 * `frameMs`. That is null only while no frame has come yet. A seek takes the
 * video's data away, but the frame before it stays on screen until the next.
 */
export function placeBlur(
  blur: RecordingBlur,
  shown: {
    onPoster: boolean;
    frameMs: number | null;
    clockMs: number;
    isPlaying: boolean;
  },
): BlurBox | null {
  const { onPoster, frameMs, clockMs, isPlaying } = shown;
  if (onPoster || frameMs === null) return blurOnPoster(blur);
  return blurOverPlayer(blur, frameMs, clockMs, isPlaying);
}

// Whether any of them covers the picture, which a highlight does not.
export function hidesPicture(blurs: readonly RecordingBlur[]): boolean {
  return blurs.some((blur) => blur.kind === "blur");
}

// Highlights go on top, or a blur they overlap would smear their border.
export function inPaintOrder(blurs: readonly RecordingBlur[]): RecordingBlur[] {
  return [
    ...blurs.filter((blur) => blur.kind === "blur"),
    ...blurs.filter((blur) => blur.kind === "highlight"),
  ];
}

// The blur's radius as a fraction of the video's width, so it hides as much at
// any player size. Even the lightest one is past reading small text.
export function blurRadius(blur: RecordingBlur): number {
  if (blur.kind === "highlight" || blur.strength === 0) return 0;
  return 0.005 + (blur.strength / BLUR_LIMITS.strength.max) * 0.025;
}

// Corner radius and border width in the units the frame's size is given in.
export function blurOutline(
  blur: RecordingBlur,
  frameWidth: number,
  frameHeight: number,
): { radius: number; border: number } {
  const half = Math.min(blur.width * frameWidth, blur.height * frameHeight) / 2;
  return {
    radius: (blur.radius / BLUR_LIMITS.radius.max) * half,
    border: blur.border
      ? Math.min((blur.borderWidth / 1000) * frameWidth, half)
      : 0,
  };
}

// The fill as #rrggbbaa, or null without one.
export function fillColor(blur: RecordingBlur): string | null {
  if (!blur.filled) return null;
  const alpha = Math.round((blur.fillOpacity / 100) * 255);
  return `${blur.fill}${alpha.toString(16).padStart(2, "0")}`;
}

// Each one's number in its label: blurs and highlights count separately.
export function blurNumbers(blurs: readonly RecordingBlur[]): number[] {
  const counts: Record<BlurKind, number> = { blur: 0, highlight: 0 };
  return blurs.map((blur) => ++counts[blur.kind]);
}

export function boxFromDrag(
  from: { x: number; y: number },
  to: { x: number; y: number },
): BlurBox {
  const x0 = clamp(Math.min(from.x, to.x), 0, 1 - MIN_BLUR_SIZE);
  const y0 = clamp(Math.min(from.y, to.y), 0, 1 - MIN_BLUR_SIZE);
  return {
    x: x0,
    y: y0,
    width: Math.max(MIN_BLUR_SIZE, clamp(Math.max(from.x, to.x), 0, 1) - x0),
    height: Math.max(MIN_BLUR_SIZE, clamp(Math.max(from.y, to.y), 0, 1) - y0),
  };
}

// A box already partly out of view, after what it follows, may stay so.
export function moveBox(box: BlurBox, dx: number, dy: number): BlurBox {
  return {
    ...box,
    x: clamp(box.x + dx, Math.min(0, box.x), Math.max(1 - box.width, box.x)),
    y: clamp(box.y + dy, Math.min(0, box.y), Math.max(1 - box.height, box.y)),
  };
}

// Drags one corner; the opposite one stays where it is.
export function resizeBox(
  box: BlurBox,
  handle: BlurHandle,
  dx: number,
  dy: number,
): BlurBox {
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const x = handle.endsWith("w")
    ? clamp(box.x + dx, Math.min(0, box.x), right - MIN_BLUR_SIZE)
    : box.x;
  const y = handle.startsWith("n")
    ? clamp(box.y + dy, Math.min(0, box.y), bottom - MIN_BLUR_SIZE)
    : box.y;
  const toX = handle.endsWith("e")
    ? clamp(right + dx, box.x + MIN_BLUR_SIZE, Math.max(1, right))
    : right;
  const toY = handle.startsWith("s")
    ? clamp(bottom + dy, box.y + MIN_BLUR_SIZE, Math.max(1, bottom))
    : bottom;
  return { x, y, width: toX - x, height: toY - y };
}

// Moves one end of the span, or the whole of it, inside the recording.
export function retimeBlur(
  blur: RecordingBlur,
  part: "start" | "end" | "both",
  toMs: number,
  durationMs: number,
): RecordingBlur {
  const to = Math.round(toMs);
  if (part === "start") {
    return { ...blur, startMs: clamp(to, 0, blur.endMs - MIN_BLUR_MS) };
  }
  if (part === "end") {
    return {
      ...blur,
      endMs: Math.max(blur.startMs + MIN_BLUR_MS, Math.min(durationMs, to)),
    };
  }
  const length = blur.endMs - blur.startMs;
  const start = clamp(to, 0, Math.max(0, durationMs - length));
  return { ...blur, startMs: start, endMs: start + length };
}

// The timeline row of each blur, in order: the first one free at its start.
export function blurRows(blurs: readonly RecordingBlur[]): number[] {
  const rows = new Array<number>(blurs.length).fill(0);
  const ends: number[] = [];
  const byStart = blurs
    .map((blur, index) => ({ blur, index }))
    .sort((a, b) => a.blur.startMs - b.blur.startMs);
  for (const { blur, index } of byStart) {
    const free = ends.findIndex((end) => end <= blur.startMs);
    const row = free === -1 ? ends.length : free;
    ends[row] = blur.endMs;
    rows[index] = row;
  }
  return rows;
}
