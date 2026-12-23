import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_RECORDING_CONFIG,
  hydrateRecordingConfig,
  parseRecordingConfigJson,
  RECORDING_WALLPAPERS,
  RECORDING_WALLPAPER_GROUPS,
  recordingBackgroundImageFile,
  recordingWallpaperKey,
  recordingWallpaperUrl,
} from "./recording-config";
import { DEFAULT_BLUR_STYLES } from "@/lib/recording/blurs";

const PUBLIC_DIR = new URL("../public", import.meta.url).pathname;

describe("hydrateRecordingConfig", () => {
  it("falls back to the defaults for junk", () => {
    expect(hydrateRecordingConfig(null)).toEqual(DEFAULT_RECORDING_CONFIG);
    expect(parseRecordingConfigJson("{oops")).toEqual(DEFAULT_RECORDING_CONFIG);
    expect(hydrateRecordingConfig({ background: "red" }).background).toBe(
      "transparent",
    );
  });

  it("keeps valid fields and normalizes cuts", () => {
    expect(
      hydrateRecordingConfig({
        background: "violet",
        cameraCorner: "top-left",
        cameraPoint: { x: 0.25, y: 1.4 },
        cameraSize: "large",
        cameraHidden: true,
        micMuted: true,
        systemMuted: "yes",
        cuts: [
          { startMs: 3000, endMs: 4000 },
          { startMs: 1000, endMs: 2000 },
          { startMs: 1500, endMs: 1200 },
        ],
      }),
    ).toEqual({
      background: "violet",
      padding: 4,
      radius: 8,
      shadow: 50,
      cameraCorner: "top-left",
      cameraPoint: { x: 0.25, y: 1 },
      cameraSize: "large",
      cameraHidden: true,
      micMuted: true,
      systemMuted: false,
      cuts: [
        { startMs: 1000, endMs: 2000 },
        { startMs: 3000, endMs: 4000 },
      ],
      blurs: [],
    });
  });

  it("reads a legacy config without cuts or a camera flag", () => {
    const legacy = parseRecordingConfigJson(
      JSON.stringify({ background: "#fff" }),
    );
    expect(legacy.cuts).toEqual([]);
    expect(legacy.blurs).toEqual([]);
    expect(legacy.cameraHidden).toBe(false);
    expect(legacy.cameraPoint).toBe(null);
  });

  it("keeps saved blurs and drops broken ones", () => {
    const blur = {
      ...DEFAULT_BLUR_STYLES.blur,
      id: "a",
      kind: "blur" as const,
      x: 0.1,
      y: 0.1,
      width: 0.3,
      height: 0.2,
      startMs: 0,
      endMs: 1000,
      strength: 70,
    };
    expect(
      hydrateRecordingConfig({ blurs: [blur, { id: "b" }] }).blurs,
    ).toEqual([blur]);
  });

  it("drops a camera point that isn't two finite numbers", () => {
    for (const bad of [{ x: "0.5", y: 0.5 }, { x: NaN, y: 0 }, [0.5, 0.5], 1]) {
      expect(hydrateRecordingConfig({ cameraPoint: bad }).cameraPoint).toBe(
        null,
      );
    }
  });

  it("clamps the frame to its limits and keeps the defaults for junk", () => {
    const config = hydrateRecordingConfig({
      padding: 40,
      radius: -3,
      shadow: "lots",
    });
    expect([config.padding, config.radius, config.shadow]).toEqual([15, 0, 50]);
    expect(hydrateRecordingConfig({ padding: 6.25 }).padding).toBe(6.3);
  });

  it("accepts an uploaded image background and nothing like a path", () => {
    const file = `${"a".repeat(32)}.webp`;
    expect(
      hydrateRecordingConfig({ background: `image:${file}` }).background,
    ).toBe(`image:${file}`);
    for (const bad of [
      "image:../secret.png",
      `image:${"a".repeat(32)}.svg`,
      `image:recordings/${file}`,
    ]) {
      expect(hydrateRecordingConfig({ background: bad }).background).toBe(
        "transparent",
      );
    }
    expect(recordingBackgroundImageFile("violet")).toBe(null);
  });

  it("accepts a known wallpaper and nothing else under that prefix", () => {
    expect(
      hydrateRecordingConfig({ background: "wallpaper:cities/london" })
        .background,
    ).toBe("wallpaper:cities/london");
    expect(recordingWallpaperUrl("wallpaper:blue/2", "thumbnail")).toBe(
      "/wallpapers/blue/2-thumbnail.jpg",
    );
    for (const bad of [
      "wallpaper:cities/paris",
      "wallpaper:../secret",
      "wallpaper:blue/2.jpg",
    ]) {
      expect(hydrateRecordingConfig({ background: bad }).background).toBe(
        "transparent",
      );
    }
  });

  it("names a wallpaper only when all its files ship", () => {
    for (const group of RECORDING_WALLPAPER_GROUPS) {
      for (const name of RECORDING_WALLPAPERS[group]) {
        const key = recordingWallpaperKey(group, name);
        for (const size of ["full", "thumbnail", "share"] as const) {
          const url = recordingWallpaperUrl(key, size)!;
          expect(existsSync(join(PUBLIC_DIR, url))).toBe(true);
        }
      }
    }
  });
});
