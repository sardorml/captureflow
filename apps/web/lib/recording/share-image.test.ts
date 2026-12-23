import { describe, expect, it } from "vitest";
import {
  composeShareImage,
  decodeJpeg,
  hexToRgb,
  resizeInto,
  roundedRectDistance,
  shareImageSize,
  shareImageVersion,
  type Rgba,
} from "./share-image";
import { DEFAULT_BLUR_STYLES } from "./blurs";

function solid(
  width: number,
  height: number,
  rgb: [number, number, number],
): Rgba {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data.set([...rgb, 255], i);
  }
  return { width, height, data };
}

const at = (img: Rgba, x: number, y: number) =>
  Array.from(
    img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3),
  );

describe("share image", () => {
  it("sizes the picture to the video's aspect", () => {
    expect(shareImageSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(shareImageSize(null, null)).toEqual({ width: 1280, height: 720 });
  });

  it("measures distance to a rounded rect", () => {
    const rect = { x: 0, y: 0, width: 100, height: 50 };
    expect(roundedRectDistance(50, 25, rect, 10)).toBeLessThan(0);
    expect(roundedRectDistance(150, 25, rect, 10)).toBeCloseTo(50);
    expect(roundedRectDistance(0, 0, rect, 10)).toBeGreaterThan(0);
  });

  it("averages when shrinking and letterboxes in black", () => {
    const img = resizeInto(
      solid(400, 100, [200, 100, 50]),
      100,
      100,
      "contain",
    );
    expect(at(img, 50, 50)).toEqual([200, 100, 50]);
    expect(at(img, 50, 0)).toEqual([0, 0, 0]);
  });

  it("frames the poster on its background with rounded corners", () => {
    const jpeg = composeShareImage({
      poster: solid(160, 90, [255, 255, 255]),
      frame: { background: "#ff0000", padding: 10, radius: 100, shadow: 0 },
      blurs: [],
      backgroundImage: null,
      width: 160,
      height: 90,
    });
    const out = decodeJpeg(jpeg)!;
    const near = (a: number[], b: number[]) =>
      a.every((v, i) => Math.abs(v - b[i]!) < 24);
    expect(near(at(out, 2, 2), [255, 0, 0])).toBe(true);
    expect(near(at(out, 80, 45), [255, 255, 255])).toBe(true);
    expect(near(at(out, 17, 10), [255, 0, 0])).toBe(true);
  });

  it("refuses an image over the megapixel limit instead of decoding it", () => {
    const jpeg = composeShareImage({
      poster: solid(8, 8, [255, 255, 255]),
      frame: { background: "#ff0000", padding: 0, radius: 0, shadow: 0 },
      blurs: [],
      backgroundImage: null,
      width: 160,
      height: 90,
    });
    expect(decodeJpeg(jpeg, 0.01)).toBeNull();
    expect(decodeJpeg(jpeg, 0.02)?.width).toBe(160);
  });

  it("changes version when the frame changes", async () => {
    const base = {
      posterKey: "posters/a.jpg",
      posterThumbKey: null,
      sizeBytes: 1,
      width: 1280,
      height: 720,
      frame: { background: "violet", padding: 4, radius: 8, shadow: 50 },
      blurs: [],
    };
    const a = await shareImageVersion(base);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await shareImageVersion(base)).toBe(a);
    expect(
      await shareImageVersion({ ...base, frame: { ...base.frame, radius: 9 } }),
    ).not.toBe(a);
  });

  it("blurs its boxes and nothing around them", () => {
    const poster = solid(160, 90, [255, 255, 255]);
    for (let y = 0; y < 90; y++) {
      for (let x = 0; x < 160; x++) {
        if ((x >> 1) % 2) poster.data.set([0, 0, 0], (y * 160 + x) * 4);
      }
    }
    const blur = {
      ...DEFAULT_BLUR_STYLES.blur,
      id: "a",
      kind: "blur" as const,
      x: 0,
      y: 0,
      width: 0.5,
      height: 1,
      startMs: 5000,
      endMs: 6000,
      strength: 100,
    };
    const out = decodeJpeg(
      composeShareImage({
        poster,
        frame: { background: "transparent", padding: 0, radius: 0, shadow: 0 },
        blurs: [blur],
        backgroundImage: null,
        width: 160,
        height: 90,
      }),
    )!;
    const contrast = (x0: number) => {
      const row = Array.from({ length: 24 }, (_, i) => at(out, x0 + i, 45)[0]!);
      return Math.max(...row) - Math.min(...row);
    };
    expect(contrast(24)).toBeLessThan(40);
    expect(contrast(112)).toBeGreaterThan(180);
  });

  it("covers with a fill, its border on top", () => {
    const filled = {
      ...DEFAULT_BLUR_STYLES.blur,
      id: "a",
      kind: "blur" as const,
      filled: true,
      x: 0.25,
      y: 0.25,
      width: 0.5,
      height: 0.5,
      startMs: 5000,
      endMs: 6000,
      fill: "#ff0000",
      border: true,
      borderColor: "#0000ff",
      borderWidth: 20,
      radius: 100,
    };
    const out = decodeJpeg(
      composeShareImage({
        poster: solid(800, 450, [255, 255, 255]),
        frame: { background: "transparent", padding: 0, radius: 0, shadow: 0 },
        blurs: [filled],
        backgroundImage: null,
        width: 800,
        height: 450,
      }),
    )!;
    const near = (x: number, y: number, want: number[]) =>
      at(out, x, y).forEach((v, i) => {
        if (i < 3) expect(Math.abs(v - want[i]!)).toBeLessThan(25);
      });
    near(400, 225, [255, 0, 0]);
    near(400, 120, [0, 0, 255]);
    near(204, 117, [255, 255, 255]);
    near(100, 225, [255, 255, 255]);
  });

  it("only draws the border of a highlight", () => {
    const highlight = {
      ...DEFAULT_BLUR_STYLES.highlight,
      id: "a",
      kind: "highlight" as const,
      x: 0.25,
      y: 0.25,
      width: 0.5,
      height: 0.5,
      startMs: 0,
      endMs: 1000,
      borderColor: "#0000ff",
      borderWidth: 20,
    };
    const poster = solid(800, 450, [255, 255, 255]);
    for (let y = 200; y < 250; y++) {
      for (let x = 380; x < 420; x++) {
        poster.data.set([0, 0, 0], (y * 800 + x) * 4);
      }
    }
    const out = decodeJpeg(
      composeShareImage({
        poster,
        frame: { background: "transparent", padding: 0, radius: 0, shadow: 0 },
        blurs: [highlight],
        backgroundImage: null,
        width: 800,
        height: 450,
      }),
    )!;
    expect(at(out, 208, 225)[2]).toBeGreaterThan(200);
    expect(at(out, 208, 225)[0]).toBeLessThan(40);
    expect(at(out, 300, 225)[0]).toBeGreaterThan(230);
    expect(at(out, 400, 225)[0]).toBeLessThan(25);
    expect(at(out, 100, 225)[0]).toBeGreaterThan(230);
  });

  it("changes version when a blur is added", async () => {
    const base = {
      posterKey: "posters/a.jpg",
      posterThumbKey: null,
      sizeBytes: 1,
      width: 1280,
      height: 720,
      frame: { background: "violet", padding: 4, radius: 8, shadow: 50 },
    };
    const blur = {
      ...DEFAULT_BLUR_STYLES.blur,
      id: "a",
      kind: "blur" as const,
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      startMs: 0,
      endMs: 1,
      strength: 1,
    };
    expect(await shareImageVersion({ ...base, blurs: [] })).not.toBe(
      await shareImageVersion({ ...base, blurs: [blur] }),
    );
  });

  it("parses short and long hex", () => {
    expect(hexToRgb("#fff")).toEqual([255, 255, 255]);
    expect(hexToRgb("#102030")).toEqual([16, 32, 48]);
  });
});
