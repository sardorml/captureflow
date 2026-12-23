import { describe, expect, it } from "vitest";
import {
  boxAt,
  FOLLOW_VERSION,
  normalizeRuns,
} from "@/lib/recording/blur-path";
import type { RecordingBlur } from "@/lib/recording/blurs";
import type { DetectedItem, Sighting } from "./private-items";
import { blurFrom, isTaken } from "./to-blurs";

const rect = (y: number) => ({ x: 0.2, y, width: 0.2, height: 0.03 });
const seen = (ms: number, y: number, isWhole = true): Sighting => ({
  ms,
  untilMs: ms,
  rect: { x: 0.205, y: y + 0.005, width: 0.19, height: 0.02 },
  isWhole,
  isGuess: false,
});
const item = (patch: Partial<DetectedItem> = {}): DetectedItem => ({
  type: "email",
  sure: true,
  startMs: 1000,
  endMs: 4000,
  atMs: 1000,
  rect: rect(0.4),
  seen: [seen(1000, 0.4), seen(2000, 0.4), seen(3000, 0.4)],
  ...patch,
});

describe("blurFrom", () => {
  it("makes a blur that follows, with the kind of data and no text", () => {
    const blur = blurFrom(item(), "blur", "a");
    expect(blur).toMatchObject({
      id: "a",
      kind: "blur",
      detected: "email",
      startMs: 1000,
      endMs: 4000,
      filled: false,
    });
    expect(blur.runs).toHaveLength(1);
  });

  it("paints over what could be guessed from a blur", () => {
    for (const type of ["password", "key"]) {
      expect(blurFrom(item({ type }), "blur", "a").filled).toBe(true);
    }
  });

  it("does not call a highlight private data", () => {
    const blur = blurFrom(item({ type: "clicked" }), "highlight", "a");
    expect(blur).toMatchObject({ kind: "highlight", detected: null });
  });
});

describe("isTaken", () => {
  const blur = blurFrom(item(), "blur", "a");

  it("knows what an earlier run covered", () => {
    expect(isTaken(item(), "blur", [blur])).toBe(true);
    expect(isTaken(item(), "blur", [])).toBe(false);
  });
  it("wants it covered every time it was seen", () => {
    const longer = item({ seen: [...item().seen, seen(5000, 0.4)] });
    expect(isTaken(longer, "blur", [blur])).toBe(false);
  });
  it("does not count a highlight as cover", () => {
    const highlight = blurFrom(item(), "highlight", "b");
    expect(isTaken(item(), "blur", [highlight])).toBe(false);
  });
});
