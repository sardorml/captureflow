import { describe, expect, it } from "vitest";
import { highlightItems } from "./highlight-items";
import type { Look, Page } from "./pages";
import type { Word } from "./text";

const SIZE = { width: 1920, height: 1080 };

// A light page, with a dark dialog on it from tile-sized parts of the look.
function look(hasDialog: boolean): Look {
  const data = new Uint8Array(480 * 270).fill(240);
  if (hasDialog) {
    for (let y = 80; y < 160; y++) data.fill(40, y * 480 + 160, y * 480 + 320);
  }
  return { width: 480, height: 270, data, scale: 4 };
}
const word = (text: string, x: number, y: number): Word => ({
  text,
  x,
  y,
  width: text.length * 11,
  height: 20,
});
const BASE = ["Reports", "Weekly", "Numbers"].map((text, i) =>
  word(text, 100, 100 + i * 60),
);
const DIALOG = [word("Report", 720, 400), word("exported", 800, 400)];
const pages: Page[] = [
  { ms: 0, untilMs: 4000, look: look(false), words: BASE },
  { ms: 4100, untilMs: 9000, look: look(true), words: [...BASE, ...DIALOG] },
];
const find = (cuts: { startMs: number; endMs: number }[] = []) =>
  highlightItems(pages, [], [], cuts, SIZE, 10_000);

describe("highlightItems", () => {
  it("picks what appeared, where and when it did", () => {
    const found = find().find(({ type }) => type === "appeared")!;
    expect(found.startMs).toBeGreaterThanOrEqual(3000);
    expect(found.startMs).toBeLessThan(6000);
    const { x, y, width, height } = found.rect;
    expect(x).toBeLessThanOrEqual(0.34);
    expect(x + width).toBeGreaterThanOrEqual(0.66);
    expect(y).toBeLessThanOrEqual(0.3);
    expect(y + height).toBeGreaterThanOrEqual(0.59);
  });

  it("keeps them few and one at a time", () => {
    const found = find();
    expect(found.length).toBeLessThanOrEqual(2);
    found.slice(1).forEach((item, i) => {
      expect(item.startMs).toBeGreaterThanOrEqual(found[i]!.endMs);
    });
  });

  it("puts none in a part that is cut", () => {
    expect(find([{ startMs: 0, endMs: 10_000 }])).toEqual([]);
  });
});
