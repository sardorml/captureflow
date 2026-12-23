import { describe, expect, it } from "vitest";
import type { TranscriptSegment } from "@/lib/recording/types";
import { findSpoken, joinSpokenDigits, spokenCues } from "./spoken";

const segment = (text: string, startMs = 2000): TranscriptSegment => ({
  id: String(startMs),
  text,
  startMs,
  endMs: startMs + 3000,
  words: [],
});

describe("findSpoken", () => {
  it("tells when a number was read out, and not what it was", () => {
    const found = findSpoken([
      segment("Hello and welcome.", 0),
      segment("You can call me at 415 555 0134.", 4000),
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ type: "phone" });
    expect(found[0]!.startMs).toBeGreaterThanOrEqual(4000);
    expect(JSON.stringify(found)).not.toContain("0134");
  });
  it("finds nothing in ordinary talk", () => {
    expect(findSpoken([segment("We grew by 38 percent in 2026.")])).toEqual([]);
  });
});

it("reads digits said as words", () => {
  expect(joinSpokenDigits("four one five")).toContain("415");
});

it("takes a cue from what the speaker names", () => {
  expect(spokenCues([segment("Here is my API key")])).toEqual([
    expect.objectContaining({ type: "key" }),
  ]);
});
