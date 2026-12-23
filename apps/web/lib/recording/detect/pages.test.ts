import { describe, expect, it } from "vitest";
import {
  bandsOf,
  changedTiles,
  countChanged,
  looksSame,
  mergeWords,
  type Look,
} from "./pages";
import type { Rect, Word } from "./text";

const WIDTH = 480;
const HEIGHT = 270;

// A light page with stripes, as of text, in these parts of the look.
function look(...parts: Rect[]): Look {
  const data = new Uint8Array(WIDTH * HEIGHT).fill(240);
  for (const { x, y, width, height } of parts) {
    for (let v = y; v < y + height; v++) {
      for (let u = x; u < x + width; u += 2) data[v * WIDTH + u] = 20;
    }
  }
  return { width: WIDTH, height: HEIGHT, data, scale: 4 };
}
const PART = { x: 40, y: 80, width: 60, height: 8 };
const word = (text: string, x: number, y: number): Word => ({
  text,
  x,
  y,
  width: 100,
  height: 20,
});

describe("changedTiles", () => {
  it("sees what is new and nothing else", () => {
    expect(countChanged(changedTiles(look(PART), look(PART)))).toBe(0);
    const tiles = changedTiles(look(), look(PART));
    expect(countChanged(tiles)).toBeGreaterThan(0);
    const [band, ...rest] = bandsOf(tiles, look());
    expect(rest).toEqual([]);
    expect(band!.top).toBeLessThanOrEqual(80 * 4);
    expect(band!.bottom).toBeGreaterThanOrEqual(88 * 4);
  });
});

describe("mergeWords", () => {
  it("keeps words that did not change and takes the new ones", () => {
    const tiles = changedTiles(look(), look(PART));
    const kept = word("kept", 160, 40);
    const old = word("old", 170, 322);
    const added = word("new", 170, 322);
    const merged = mergeWords([kept, old], [added], tiles, look());
    expect(merged.map(({ text }) => text)).toEqual(["kept", "new"]);
  });
});

describe("looksSame", () => {
  const rect = { x: 160, y: 320, width: 240, height: 32 };
  it("allows for a pointer over part of it", () => {
    const covered = look({ ...PART, width: 44 });
    expect(looksSame(look(PART), covered, rect)).toBe(true);
  });
  it("tells when it is gone", () => {
    expect(looksSame(look(PART), look(), rect)).toBe(false);
  });
});
