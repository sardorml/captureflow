import {
  backgroundImageFileOf,
  backgroundImageKeyFor,
} from "@captureflow/shared/object-keys";
import { normalizeBlurs, type RecordingBlur } from "@/lib/recording/blurs";
import { normalizeCuts, type RecordingCut } from "@/lib/recording/cuts";

export type RecordingCameraCorner =
  | "bottom-right"
  | "bottom-left"
  | "top-right"
  | "top-left";

export type RecordingCameraSize = "small" | "medium" | "large";

// Where the bubble's centre sits, as fractions of the player box. Set by
// dragging; null keeps the bubble in its corner.
export type RecordingCameraPoint = { x: number; y: number };

// `background` is a gradient preset key, a '#hex' fill, a 'wallpaper:<group>/<name>', an uploaded 'image:<file>', or 'transparent'.
export type RecordingConfig = {
  background: string;
  padding: number;
  radius: number;
  shadow: number;
  cameraCorner: RecordingCameraCorner;
  cameraPoint: RecordingCameraPoint | null;
  cameraSize: RecordingCameraSize;
  cameraHidden: boolean;
  micMuted: boolean;
  systemMuted: boolean;
  cuts: RecordingCut[];
  blurs: RecordingBlur[];
};

export const DEFAULT_RECORDING_CONFIG: RecordingConfig = {
  background: "transparent",
  padding: 4,
  radius: 8,
  shadow: 50,
  cameraCorner: "top-right",
  cameraPoint: null,
  cameraSize: "medium",
  cameraHidden: false,
  micMuted: false,
  systemMuted: false,
  cuts: [],
  blurs: [],
};

export const RECORDING_GRADIENT_KEYS = [
  "violet",
  "sunset",
  "orchid",
  "forest",
  "flamingo",
  "citrus",
  "arctic",
  "ocean",
  "deep",
  "ember",
  "mint",
  "dusk",
  "peach",
  "midnight",
  "slate",
] as const;
export type RecordingGradientKey = (typeof RECORDING_GRADIENT_KEYS)[number];

export const RECORDING_GRADIENT_PRESETS: Record<
  RecordingGradientKey,
  { stops: { offset: number; color: string }[] }
> = {
  violet: {
    stops: [
      { offset: 0, color: "#6366f1" },
      { offset: 0.5, color: "#a855f7" },
      { offset: 1, color: "#e9d5ff" },
    ],
  },
  sunset: {
    stops: [
      { offset: 0, color: "#fcd5b5" },
      { offset: 0.55, color: "#f5946a" },
      { offset: 1, color: "#a47bd6" },
    ],
  },
  orchid: {
    stops: [
      { offset: 0, color: "#7c3aed" },
      { offset: 0.5, color: "#ec4899" },
      { offset: 1, color: "#fb923c" },
    ],
  },
  forest: {
    stops: [
      { offset: 0, color: "#022c22" },
      { offset: 0.5, color: "#15803d" },
      { offset: 1, color: "#86efac" },
    ],
  },
  flamingo: {
    stops: [
      { offset: 0, color: "#9d174d" },
      { offset: 0.5, color: "#db2777" },
      { offset: 1, color: "#fbcfe8" },
    ],
  },
  citrus: {
    stops: [
      { offset: 0, color: "#f59e0b" },
      { offset: 0.4, color: "#ec4899" },
      { offset: 0.8, color: "#3b82f6" },
      { offset: 1, color: "#1e3a8a" },
    ],
  },
  arctic: {
    stops: [
      { offset: 0, color: "#0ea5e9" },
      { offset: 0.5, color: "#a5f3fc" },
      { offset: 1, color: "#e0f2fe" },
    ],
  },
  ocean: {
    stops: [
      { offset: 0, color: "#0c4a6e" },
      { offset: 0.5, color: "#0e7490" },
      { offset: 1, color: "#67e8f9" },
    ],
  },
  deep: {
    stops: [
      { offset: 0, color: "#312e81" },
      { offset: 0.55, color: "#7c3aed" },
      { offset: 1, color: "#f472b6" },
    ],
  },
  ember: {
    stops: [
      { offset: 0, color: "#7f1d1d" },
      { offset: 0.5, color: "#ea580c" },
      { offset: 1, color: "#fde68a" },
    ],
  },
  mint: {
    stops: [
      { offset: 0, color: "#134e4a" },
      { offset: 0.5, color: "#2dd4bf" },
      { offset: 1, color: "#d9f99d" },
    ],
  },
  dusk: {
    stops: [
      { offset: 0, color: "#1e1b4b" },
      { offset: 0.55, color: "#475569" },
      { offset: 1, color: "#fda4af" },
    ],
  },
  peach: {
    stops: [
      { offset: 0, color: "#f9a8d4" },
      { offset: 0.5, color: "#fdba74" },
      { offset: 1, color: "#fef3c7" },
    ],
  },
  midnight: {
    stops: [
      { offset: 0, color: "#020617" },
      { offset: 0.6, color: "#1e293b" },
      { offset: 1, color: "#3730a3" },
    ],
  },
  slate: {
    stops: [
      { offset: 0, color: "#1f2937" },
      { offset: 0.5, color: "#64748b" },
      { offset: 1, color: "#e2e8f0" },
    ],
  },
};

/*
 * The frame around the video on a background, each in its own unit: padding
 * is a percentage of the frame per side, radius is pixels at a 1000px-wide
 * frame (it scales with the frame), shadow is a strength from 0 to 100.
 */
export const RECORDING_FRAME_LIMITS = {
  padding: { min: 0, max: 15 },
  radius: { min: 0, max: 40 },
  shadow: { min: 0, max: 100 },
} as const;

const numbered = (n: number) =>
  Array.from({ length: n }, (_, i) => String(i + 1));

export const RECORDING_WALLPAPERS = {
  general: [
    "aurora",
    "canopy",
    "canyon",
    "dawn",
    "dusk",
    "ember",
    "lagoon",
    "meadow",
    "midnight",
    "mist",
    "pasture",
    "petal",
    "poppy",
    "ripple",
    "sunburst",
    "twilight",
    "vineyard",
    "wave",
  ],
  cities: [
    "liverpool",
    "london",
    "miami",
    "monaco",
    "nyc",
    "rome",
    "santorini",
    "sf",
  ],
  blue: numbered(6),
  purple: numbered(6),
  orange: numbered(9),
  dark: numbered(6),
} as const satisfies Record<string, readonly string[]>;
export type RecordingWallpaperGroup = keyof typeof RECORDING_WALLPAPERS;
export const RECORDING_WALLPAPER_GROUPS = Object.keys(
  RECORDING_WALLPAPERS,
) as RecordingWallpaperGroup[];

export function recordingWallpaperKey(
  group: RecordingWallpaperGroup,
  name: string,
): string {
  return `wallpaper:${group}/${name}`;
}

export function recordingWallpaperUrl(
  background: string,
  size: "full" | "thumbnail" | "share" = "full",
): string | null {
  const match = /^wallpaper:([a-z]+)\/([a-z0-9]+)$/.exec(background);
  if (!match) return null;
  const [, group, name] = match;
  const names: readonly string[] | undefined =
    RECORDING_WALLPAPERS[group as RecordingWallpaperGroup];
  if (!names?.includes(name!)) return null;
  return `/wallpapers/${group}/${name}${size === "full" ? "" : `-${size}`}.jpg`;
}

// The uploaded file a background names, or null when it isn't an image.
export const recordingBackgroundImageFile = backgroundImageFileOf;
export const recordingBackgroundImageKey = backgroundImageKeyFor;

export function isRecordingGradientKey(v: string): v is RecordingGradientKey {
  return (RECORDING_GRADIENT_KEYS as readonly string[]).includes(v);
}

export function isRecordingHexColor(v: string): boolean {
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v);
}

export function recordingGradientCss(
  stops: { offset: number; color: string }[],
): string {
  const parts = stops.map((s) => `${s.color} ${s.offset * 100}%`);
  return `linear-gradient(135deg, ${parts.join(", ")})`;
}

export function parseRecordingConfigJson(json: string | null): RecordingConfig {
  if (!json) return DEFAULT_RECORDING_CONFIG;
  try {
    return hydrateRecordingConfig(JSON.parse(json));
  } catch {
    return DEFAULT_RECORDING_CONFIG;
  }
}

export function hydrateRecordingConfig(raw: unknown): RecordingConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_RECORDING_CONFIG;
  const obj = raw as Record<string, unknown>;
  const bg =
    typeof obj.background === "string" &&
    (obj.background === "transparent" ||
      isRecordingGradientKey(obj.background) ||
      isRecordingHexColor(obj.background) ||
      recordingWallpaperUrl(obj.background) !== null ||
      recordingBackgroundImageFile(obj.background) !== null)
      ? obj.background
      : DEFAULT_RECORDING_CONFIG.background;
  const corner = ((): RecordingCameraCorner => {
    const v = obj.cameraCorner;
    if (
      v === "bottom-right" ||
      v === "bottom-left" ||
      v === "top-right" ||
      v === "top-left"
    ) {
      return v;
    }
    return DEFAULT_RECORDING_CONFIG.cameraCorner;
  })();
  const size = ((): RecordingCameraSize => {
    const v = obj.cameraSize;
    if (v === "small" || v === "medium" || v === "large") return v;
    return DEFAULT_RECORDING_CONFIG.cameraSize;
  })();
  return {
    background: bg,
    padding: frameValue(obj.padding, "padding"),
    radius: frameValue(obj.radius, "radius"),
    shadow: frameValue(obj.shadow, "shadow"),
    cameraCorner: corner,
    cameraPoint: hydrateCameraPoint(obj.cameraPoint),
    cameraSize: size,
    cameraHidden: obj.cameraHidden === true,
    micMuted: obj.micMuted === true,
    systemMuted: obj.systemMuted === true,
    cuts: normalizeCuts(obj.cuts),
    blurs: normalizeBlurs(obj.blurs),
  };
}

function hydrateCameraPoint(raw: unknown): RecordingCameraPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const { x, y } = raw as Record<string, unknown>;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return null;
  }
  const unit = (v: number): number => Math.min(1, Math.max(0, v));
  return { x: unit(x), y: unit(y) };
}

function frameValue(
  raw: unknown,
  field: keyof typeof RECORDING_FRAME_LIMITS,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_RECORDING_CONFIG[field];
  }
  const { min, max } = RECORDING_FRAME_LIMITS[field];
  return Math.min(max, Math.max(min, Math.round(raw * 10) / 10));
}
