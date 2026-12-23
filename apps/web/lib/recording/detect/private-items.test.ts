import { describe, expect, it } from "vitest";
import type { Look, Page } from "./pages";
import { likeness, privateItems } from "./private-items";
import type { Word } from "./text";

const SIZE = { width: 1920, height: 1080 };
const EMAIL = "jamie.rowan@example.com";

// Each look has a brightness of its own, so nothing is taken for unchanged.
const look = (level: number): Look => ({
  width: 480,
  height: 270,
  data: new Uint8Array(480 * 270).fill(level),
  scale: 4,
});
const word = (text: string, y: number, x = 300): Word => ({
  text,
  x,
  y,
  width: text.length * 10,
  height: 18,
});
const page = (ms: number, untilMs: number, words: Word[]): Page => ({
  ms,
  untilMs,
  look: look((ms / 10) % 250),
  words,
});
const find = (pages: Page[], most = 50) =>
  privateItems(pages, SIZE, 10_000, [], most);

describe("privateItems", () => {
  it("covers one for all the time it can be on screen", () => {
    const [item, ...rest] = find([
      page(0, 900, []),
      page(1000, 3000, [word(EMAIL, 400)]),
      page(3100, 5000, []),
    ]);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ type: "email", sure: true });
    // From the last frame without it to the first one after it.
    expect(item!.startMs).toBeLessThanOrEqual(1000);
    expect(item!.startMs).toBeGreaterThanOrEqual(900);
    expect(item!.endMs).toBe(3100);
  });

  it("is one item while it scrolls", () => {
    const items = find([
      page(0, 900, [word(EMAIL, 800)]),
      page(1000, 1000, [word(EMAIL, 600)]),
      page(1300, 9000, [word(EMAIL, 300)]),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]!.seen).toHaveLength(3);
  });

  it("gives rows of one column a box together", () => {
    const rows = ["a.stone@example.org", "noor.h@example.net", EMAIL];
    const items = find([
      page(
        0,
        9000,
        rows.map((text, i) => word(text, 300 + i * 37)),
      ),
    ]);
    expect(items).toHaveLength(1);
    const { y, height } = items[0]!.rect;
    expect(y * SIZE.height).toBeLessThan(300);
    expect((y + height) * SIZE.height).toBeGreaterThan(300 + 2 * 37 + 18);
  });

  it("knows where all rows are when some scrolled out of view", () => {
    const rows = ["a.stone@example.org", "noor.h@example.net", EMAIL];
    const at = (y: number) => rows.map((text, i) => word(text, y + i * 37));
    const [item] = find([
      page(0, 0, at(1000).slice(0, 2)),
      page(300, 9000, at(500)),
    ]);
    const [first, second] = item!.seen;
    expect(second!.isWhole).toBe(true);
    expect((first!.rect.y - second!.rect.y) * SIZE.height).toBeCloseTo(500, 0);
  });

  it("does not take the next row for the one that was there", () => {
    const rows = ["(212) 555-0187", "(646) 555-0112", "(305) 555-0170"];
    const at = (y: number) => rows.map((text, i) => word(text, y + i * 37));
    const [item, ...rest] = find([
      page(0, 0, at(1000).slice(0, 2)),
      page(300, 300, at(963)),
      page(600, 9000, at(500)),
    ]);
    expect(rest).toEqual([]);
    const tops = item!.seen.map(({ rect }) => rect.y * SIZE.height);
    expect(tops[0]! - tops[1]!).toBeCloseTo(37, 0);
    expect(tops[1]! - tops[2]!).toBeCloseTo(463, 0);
  });

  it("keeps no text of what it found", () => {
    const items = find([page(0, 9000, [word(EMAIL, 400)])]);
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toContain("jamie");
  });

  it("finds nothing on a page without private data", () => {
    expect(find([page(0, 9000, [word("Settings", 100)])])).toEqual([]);
  });
});

describe("likeness", () => {
  it("allows for a letter that was misread", () => {
    expect(likeness("abcdefghij", "abcdefghij")).toBe(1);
    expect(likeness("abcdefghij", "abcdefgh1j")).toBeCloseTo(0.9);
    expect(likeness("abc", "xyz")).toBe(0);
  });
});
