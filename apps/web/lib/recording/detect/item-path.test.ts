import { describe, expect, it } from "vitest";
import {
  boxAt,
  isCovered,
  neededSpan,
  normalizeRuns,
} from "@/lib/recording/blur-path";
import type { RecordingBlur } from "@/lib/recording/blurs";
import { onPage, type PageMove } from "./item-path";
import type { DetectedItem, Sighting } from "./private-items";
import { blurFrom } from "./to-blurs";

const FRAME_MS = 100;
const PAGE = {};

const seen = (ms: number, y: number, isWhole = true): Sighting => ({
  ms,
  untilMs: ms,
  rect: { x: 0.205, y: y + 0.005, width: 0.19, height: 0.02 },
  isWhole,
  isGuess: false,
});
const item = (
  sightings: Sighting[],
  patch: Partial<DetectedItem> = {},
): DetectedItem => ({
  type: "email",
  sure: true,
  startMs: 1000,
  endMs: 4000,
  atMs: sightings[0]!.ms,
  rect: { x: 0.2, y: sightings[0]!.rect.y - 0.005, width: 0.2, height: 0.03 },
  seen: sightings,
  ...patch,
});
// Where the page is every tenth of a second.
const moves = (
  y: (ms: number) => number,
  sheet: (ms: number) => object = () => PAGE,
): PageMove[] =>
  Array.from({ length: 51 }, (_, i) => i * FRAME_MS).map((ms) => ({
    ms,
    sheet: sheet(ms),
    x: 0,
    y: y(ms),
  }));
const blurOf = (found: DetectedItem, page: PageMove[]): RecordingBlur =>
  blurFrom(onPage(found, page), "blur", "a");
// What it hides, at this height.
const isHidden = (blur: RecordingBlur, ms: number, y: number): boolean => {
  const { box } = boxAt(blur, ms);
  return box.y <= y + 0.0051 && box.y + box.height >= y + 0.0249;
};
const scrolled = (ms: number): number =>
  -0.0002 * Math.min(Math.max(0, ms - 1000), 2000);

describe("onPage", () => {
  it("goes along with the page, with nothing left to follow", () => {
    const found = item([seen(1000, 0.8), seen(2000, 0.6), seen(3000, 0.4)]);
    const blur = blurOf(found, moves(scrolled));
    expect(blur.runs).toHaveLength(1);
    for (const ms of [1000, 1500, 2300, 3000, 3900]) {
      expect(boxAt(blur, ms).box.y).toBeCloseTo(0.8 + scrolled(ms), 3);
    }
    expect(isCovered(blur.runs[0]!, neededSpan(blur, 0)!)).toBe(true);
  });

  it("is not moved by text that is read a little off", () => {
    const found = item([seen(1000, 0.8), seen(2000, 0.603), seen(3000, 0.4)]);
    const blur = blurOf(found, moves(scrolled));
    expect(boxAt(blur, 2000).box.y).toBeCloseTo(0.6, 3);
  });

  it("covers all of the way where the page does not explain it", () => {
    const found = item([seen(1000, 0.4), seen(2000, 0.6), seen(3000, 0.6)]);
    const blur = blurOf(
      found,
      moves(() => 0),
    );
    expect(isHidden(blur, 1000, 0.4)).toBe(true);
    for (const y of [0.4, 0.5, 0.6]) {
      expect(isHidden(blur, 1500, y)).toBe(true);
    }
    expect(boxAt(blur, 2500).box.y).toBeCloseTo(0.6, 2);
    expect(boxAt(blur, 2500).box.height).toBeCloseTo(0.03, 3);
  });

  it("stays on what stands still over a page that moves", () => {
    const found = item([seen(1000, 0.1), seen(2000, 0.1), seen(3000, 0.1)]);
    const blur = blurOf(found, moves(scrolled));
    for (const ms of [1000, 1400, 2500, 3000]) {
      const { box } = boxAt(blur, ms);
      expect(box.y).toBeCloseTo(0.1, 2);
      expect(box.height).toBeCloseTo(0.03, 3);
    }
  });

  it("does not take what looks the same for it once the page has moved", () => {
    const guess = { ...seen(3000, 0.8, false), isGuess: true };
    const found = item([seen(1000, 0.8), guess]);
    const blur = blurOf(found, moves(scrolled));
    expect(blur.runs).toHaveLength(1);
    expect(boxAt(blur, 2000).box.y).toBeCloseTo(0.6, 3);
    expect(boxAt(blur, 3000).box.y).toBeCloseTo(0.4, 3);
  });

  it.each([1000, 2000, 3000, 4000])(
    "is not led astray by one that is read beside its place, at %i",
    (oddMs) => {
      const all = [1000, 1500, 2000, 2500, 3000, 3500, 4000].map((ms) =>
        seen(ms, 0.8 + scrolled(ms) - (ms === oddMs ? 0.012 : 0)),
      );
      const odd = all.find(({ ms }) => ms === oddMs)!;
      for (const atMs of [oddMs, 2500]) {
        const y = all.find(({ ms }) => ms === atMs)!.rect.y - 0.005;
        const found = item(all, {
          atMs,
          rect: { x: 0.2, y, width: 0.2, height: 0.03 },
        });
        const blur = blurOf(found, moves(scrolled));
        for (let ms = 1000; ms < 4000; ms += FRAME_MS) {
          expect(isHidden(blur, ms, 0.8 + scrolled(ms))).toBe(true);
        }
        expect(isHidden(blur, oddMs, odd.rect.y - 0.005)).toBe(true);
      }
    },
  );

  it("covers it from when the page brings it into view", () => {
    const y = (ms: number): number => 1.4 - 0.0004 * Math.min(ms, 3000);
    const page = moves(y);
    const found = item([seen(1500, y(1500)), seen(2000, y(2000))], {
      startMs: 1400,
    });
    expect(blurOf(found, page).startMs).toBeLessThanOrEqual(1000);
    expect(isHidden(blurOf(found, page), 1100, y(1100))).toBe(true);
  });

  it("does not go back in time over a page that stood still", () => {
    const found = item([seen(3000, 0.4)], { startMs: 2900 });
    expect(
      blurOf(
        found,
        moves(() => 0),
      ).startMs,
    ).toBe(2900);
  });

  it("goes on after a page that is not known", () => {
    const other = {};
    const found = item([seen(1000, 0.4), seen(2000, 0.5), seen(3000, 0.5)]);
    const blur = blurOf(
      found,
      moves(
        () => 0,
        (ms) => (ms < 1500 ? PAGE : other),
      ),
    );
    expect(isHidden(blur, 1700, 0.45)).toBe(true);
    expect(isHidden(blur, 2600, 0.5)).toBe(true);
  });

  it("covers what is only partly in view", () => {
    const partly = seen(3000, 0.7, false);
    const found = item([seen(1000, 0.4), seen(2000, 0.4), partly]);
    const blur = blurOf(
      found,
      moves(() => 0),
    );
    expect(isHidden(blur, 3000, 0.7)).toBe(true);
    expect(isHidden(blur, 2500, 0.55)).toBe(true);
  });

  it("stays within the number of runs a recording keeps", () => {
    const many = Array.from({ length: 300 }, (_, i) =>
      seen(1000 + i * 10, i % 2 ? 0.4 : 0.6),
    );
    const blur = blurOf(
      item(many),
      moves(() => 0),
    );
    expect(normalizeRuns(blur.runs)).toEqual(blur.runs);
    expect(isHidden(blur, 3000, 0.6)).toBe(true);
  });
});
