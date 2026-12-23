import { describe, expect, it } from "vitest";
import {
  blurInFrame,
  blurNumbers,
  blurOnPoster,
  blurOutline,
  blurOverPlayer,
  placeBlur,
  blurRadius,
  blurRows,
  blurToDraw,
  DEFAULT_BLUR_STYLES,
  fillColor,
  hidesPicture,
  inPaintOrder,
  blursEqual,
  boxFromDrag,
  isBlurActive,
  MAX_BLURS,
  moveBox,
  normalizeBlurs,
  resizeBox,
  retimeBlur,
  type RecordingBlur,
} from "./blurs";

const blur = (patch: Partial<RecordingBlur> = {}): RecordingBlur => ({
  ...DEFAULT_BLUR_STYLES.blur,
  id: "a",
  kind: "blur",
  x: 0.2,
  y: 0.2,
  width: 0.4,
  height: 0.2,
  startMs: 1000,
  endMs: 3000,
  ...patch,
});

const highlight = (patch: Partial<RecordingBlur> = {}): RecordingBlur =>
  blur({ ...DEFAULT_BLUR_STYLES.highlight, kind: "highlight", ...patch });

describe("normalizeBlurs", () => {
  it("keeps valid blurs as they are", () => {
    expect(normalizeBlurs([blur(), blur({ id: "b" })])).toEqual([
      blur(),
      blur({ id: "b" }),
    ]);
  });

  it("keeps what kind of data was detected, and nothing else", () => {
    const [kept, other] = normalizeBlurs([
      blur({ detected: "email" }),
      { ...blur({ id: "b" }), detected: "jamie@example.com" },
    ]);
    expect(kept!.detected).toBe("email");
    expect(other!.detected).toBeNull();
  });

  it("drops junk, empty spans and repeated ids", () => {
    expect(
      normalizeBlurs([
        null,
        1,
        blur({ id: "<b>" }),
        blur({ id: "x", x: NaN }),
        blur({ id: "y", endMs: 1000 }),
        blur(),
        blur(),
      ]),
    ).toEqual([blur()]);
    expect(normalizeBlurs("nope")).toEqual([]);
  });

  it("pulls boxes inside the frame and strength inside its limits", () => {
    const [b] = normalizeBlurs([
      blur({ x: 0.9, y: -1, width: 0.5, height: 9, strength: 900 }),
    ]);
    expect(b).toMatchObject({ x: 0.5, y: 0, width: 0.5, height: 1 });
    expect(b?.strength).toBe(100);
  });

  it("reads a blur saved before fills and borders as it was", () => {
    const { id, x, y, width, height, startMs, endMs } = blur();
    const box = { id, x, y, width, height, startMs, endMs };
    expect(normalizeBlurs([{ ...box, strength: 69 }])).toEqual([
      blur({ strength: 69, kind: "blur", border: false, radius: 0 }),
    ]);
  });

  it("leaves a box saved before following where it is", () => {
    const { runs, posterMs, ...saved } = blur();
    const [b] = normalizeBlurs([saved]);
    expect(b).toMatchObject({ runs: [], posterMs: null, x: 0.2, y: 0.2 });
    expect([runs, posterMs]).toEqual([[], null]);
  });

  it("reads a mask as a blur with only its fill", () => {
    const mask = { ...blur({ fillOpacity: 40, radius: 20 }), kind: "mask" };
    const [b] = normalizeBlurs([mask]);
    expect(b).toEqual(
      blur({ filled: true, strength: 0, fillOpacity: 40, radius: 20 }),
    );
    expect(blurRadius(b!)).toBe(0);
    expect(normalizeBlurs([b])).toEqual([b]);
  });

  it("keeps a blur's settings and drops ones it can't draw", () => {
    const filled = blur({
      filled: true,
      fill: "#FF0000",
      fillOpacity: 0,
      border: true,
      borderColor: "#00ff00",
      borderWidth: 9,
      radius: 40,
    });
    expect(normalizeBlurs([filled])).toEqual([filled]);
    expect(
      normalizeBlurs([
        { ...filled, kind: "x", fill: "red;", borderWidth: 99, radius: "1" },
      ]),
    ).toEqual([
      {
        ...filled,
        fill: DEFAULT_BLUR_STYLES.blur.fill,
        borderWidth: 20,
        radius: 0,
      },
    ]);
  });

  it("never lets a blur without a fill cover nothing", () => {
    expect(normalizeBlurs([blur({ strength: 0 })])[0]?.strength).toBe(1);
  });

  it("keeps a highlight to its border", () => {
    expect(normalizeBlurs([highlight()])).toEqual([highlight()]);
    expect(
      normalizeBlurs([
        highlight({ border: false, filled: true, borderColor: "x" }),
      ]),
    ).toEqual([highlight()]);
  });

  it("caps how many it keeps", () => {
    const many = Array.from({ length: MAX_BLURS + 10 }, (_, i) =>
      blur({ id: `b${i}` }),
    );
    expect(normalizeBlurs(many)).toHaveLength(MAX_BLURS);
  });
});

describe("blur boxes", () => {
  it("draws the same box whichever way the pointer went", () => {
    const a = boxFromDrag({ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.6 });
    expect(boxFromDrag({ x: 0.5, y: 0.6 }, { x: 0.1, y: 0.2 })).toEqual(a);
    expect(a.width).toBeCloseTo(0.4);
    expect(boxFromDrag({ x: 0.9, y: 0.9 }, { x: 2, y: 2 }).width).toBeCloseTo(
      0.1,
    );
  });

  it("stops at the edges when moved", () => {
    expect(moveBox(blur(), 5, -5)).toMatchObject({ x: 0.6, y: 0 });
  });

  it("keeps the opposite corner still when resized", () => {
    const box = resizeBox(blur(), "nw", 0.1, 0.1);
    expect(box.x + box.width).toBeCloseTo(0.6);
    expect(box.y + box.height).toBeCloseTo(0.4);
    expect(resizeBox(blur(), "se", -5, -5).width).toBeCloseTo(0.02);
  });
});

describe("blur timing", () => {
  it("covers a little more than its span", () => {
    expect(isBlurActive(blur(), 950)).toBe(true);
    expect(isBlurActive(blur(), 3050)).toBe(true);
    expect(isBlurActive(blur(), 800)).toBe(false);
    expect(isBlurActive(blur(), 3200)).toBe(false);
  });

  it("moves an end or the whole span inside the recording", () => {
    expect(retimeBlur(blur(), "start", 9000, 5000).startMs).toBe(2800);
    expect(retimeBlur(blur(), "end", 9000, 5000).endMs).toBe(5000);
    expect(retimeBlur(blur(), "end", 0, 5000).endMs).toBe(1200);
    expect(retimeBlur(blur(), "both", 9000, 5000)).toMatchObject({
      startMs: 3000,
      endMs: 5000,
    });
  });

  it("puts overlapping blurs on their own rows", () => {
    expect(
      blurRows([
        blur({ startMs: 2000, endMs: 4000 }),
        blur({ startMs: 0, endMs: 3000 }),
        blur({ startMs: 3000, endMs: 5000 }),
      ]),
    ).toEqual([1, 0, 0]);
  });
});

describe("blur looks", () => {
  it("scales the outline with the frame", () => {
    const b = blur({ border: true, borderWidth: 10, radius: 50 });
    expect(blurOutline(b, 1000, 500)).toEqual({ radius: 25, border: 10 });
    expect(blurOutline(b, 2000, 1000)).toEqual({ radius: 50, border: 20 });
    expect(blurOutline({ ...b, border: false }, 1000, 500).border).toBe(0);
  });

  it("never draws a border thicker than the box", () => {
    const thin = blur({ border: true, borderWidth: 20, height: 0.02 });
    expect(blurOutline(thin, 1000, 500).border).toBe(5);
  });

  it("writes the fill with its opacity", () => {
    const filled = blur({ filled: true, fill: "#102030" });
    expect(fillColor(filled)).toBe("#102030ff");
    expect(fillColor({ ...filled, fillOpacity: 0 })).toBe("#10203000");
    expect(fillColor(blur())).toBeNull();
  });

  it("covers nothing with a highlight", () => {
    expect(blurRadius(highlight())).toBe(0);
    expect(fillColor(highlight())).toBeNull();
    expect(hidesPicture([highlight()])).toBe(false);
    expect(hidesPicture([highlight(), blur()])).toBe(true);
  });

  it("paints highlights over blurs", () => {
    const list = [highlight(), blur(), highlight({ id: "b" })];
    expect(inPaintOrder(list)).toEqual([list[1], list[0], list[2]]);
  });

  it("numbers blurs and highlights separately", () => {
    expect(blurNumbers([blur(), highlight(), blur(), highlight()])).toEqual([
      1, 1, 2, 2,
    ]);
  });
});

it("compares blurs by value", () => {
  expect(blursEqual([blur()], [blur()])).toBe(true);
  expect(blursEqual([blur()], [blur({ x: 0.3 })])).toBe(false);
  expect(blursEqual([blur()], [highlight()])).toBe(false);
  expect(blursEqual([blur()], [])).toBe(false);
});

describe("a followed item", () => {
  const run = {
    fromMs: 0,
    atMs: 1000,
    x: 0.2,
    y: 0.2,
    width: 0.4,
    height: 0.2,
    path: [900, 20000, 20000, 3100, 20000, 60000],
    lost: [2000, 2500],
    twins: [],
    version: 2,
  };
  const followed = { runs: [run], posterMs: 1000 };

  it("keeps a blur over lost content and takes a highlight away", () => {
    expect(blurInFrame(blur(followed), 2200)).not.toBeNull();
    expect(blurInFrame(highlight(followed), 2200)).toBeNull();
    expect(blurInFrame(highlight(followed), 2600)).not.toBeNull();
  });

  it("goes on the poster where it is at the poster's moment", () => {
    expect(blurOnPoster(blur(followed))!.y).toBeCloseTo(0.218, 2);
    expect(blurOnPoster(blur({ ...followed, posterMs: 0 }))).toBeNull();
  });

  it("covers everywhere it goes when the poster's moment is unknown", () => {
    const swept = blurOnPoster(blur({ ...followed, posterMs: null }))!;
    expect(swept.y).toBeLessThan(0.23);
    expect(swept.y + swept.height).toBeGreaterThan(0.77);
    const unknown = highlight({ ...followed, posterMs: null });
    expect(blurOnPoster(unknown)).toBeNull();
  });
});

describe("blurOverPlayer", () => {
  // Content that scrolls up by a tenth of the frame every 100 ms.
  const run = {
    fromMs: 0,
    atMs: 1000,
    x: 0.2,
    y: 0.8,
    width: 0.4,
    height: 0.2,
    path: [900, 20000, 90000, 2100, 20000, -30000],
    lost: [],
    twins: [],
    version: 2,
  };
  const moving = { startMs: 1000, endMs: 2000, runs: [run] };

  it("is exactly the blur of the frame while nothing runs", () => {
    for (const item of [blur(moving), highlight(moving)]) {
      const { x, y, width, height } = blurInFrame(item, 1500)!;
      expect(blurOverPlayer(item, 1500, 1500, false)).toMatchObject({
        x,
        y,
        width,
        height,
      });
    }
  });

  it("covers the next frame too while it plays, for a blur only", () => {
    const covered = blurOverPlayer(blur(moving), 1500, 1600, true)!;
    expect(covered.y).toBeCloseTo(0.2);
    expect(covered.height).toBeCloseTo(0.3);
    expect(blurOverPlayer(highlight(moving), 1500, 1600, true)).toMatchObject({
      y: 0.3,
      height: 0.2,
    });
  });

  it("stays with the picture during a seek, whatever the clock says", () => {
    const shown = blurOverPlayer(blur(moving), 1200, 1200, false);
    for (const clockMs of [1000, 1500, 1900]) {
      expect(blurOverPlayer(blur(moving), 1200, clockMs, false)).toEqual(shown);
    }
  });

  it("still covers the last frame when the playhead rests at the end", () => {
    const item = blur({ startMs: 1000, endMs: 3000 });
    for (const [frameMs, clockMs] of [
      [2960, 3000],
      [2960, 3049],
      [3000, 3000],
    ] as const) {
      expect(blurOverPlayer(item, frameMs, clockMs, false)).not.toBeNull();
      expect(isBlurActive(item, clockMs)).toBe(true);
    }
  });

  it("has no box where a lost blur is out of view, and keeps one in view", () => {
    const lost = (y: number) =>
      blur({
        ...moving,
        runs: [
          { ...run, path: [900, 20000, y, 2100, 20000, y], lost: [900, 2100] },
        ],
      });
    expect(blurOverPlayer(lost(-98769), 1950, 2000, false)).toBeNull();
    expect(blurOverPlayer(lost(10000), 1950, 2000, false)).toMatchObject({
      y: 0.1,
    });
  });

  const item = blur({ ...moving, posterMs: 1000 });
  const paused = { onPoster: false, clockMs: 1500, isPlaying: false };

  it("follows the frame still on screen while a seek has no new one yet", () => {
    const shown = placeBlur(item, { ...paused, frameMs: 1500 });
    expect(shown).toMatchObject({ y: 0.3 });
    expect(shown).not.toMatchObject({ y: blurOnPoster(item)!.y });
  });

  it("goes on the poster while that is all there is to see", () => {
    const poster = blurOnPoster(item);
    expect(placeBlur(item, { ...paused, frameMs: null })).toEqual(poster);
    expect(
      placeBlur(item, { ...paused, frameMs: 1500, onPoster: true }),
    ).toEqual(poster);
  });
});

describe("blurToDraw", () => {
  // Two frames at 1000 ms: a player shows either, and does not say which.
  const runs = [
    {
      fromMs: 0,
      atMs: 0,
      x: 0.2,
      y: 0.2,
      width: 0.3,
      height: 0.2,
      path: [0, 20000, 20000, 1000, 20000, 50000, 2000, 20000, 50000],
      lost: [],
      twins: [1000, 20000, 40000],
      version: 3,
    },
  ];
  const box = blur({ runs, startMs: 0, endMs: 2000 });

  it("covers the content in each of the frames that share a time", () => {
    const drawn = blurToDraw(box, 1000)!;
    expect(drawn.y).toBeCloseTo(0.4);
    expect(drawn.height).toBeCloseTo(0.3);
    expect(blurToDraw(box, 1033)!.height).toBeCloseTo(0.2);
  });

  it("leaves the box itself, which is what gets edited, as it is", () => {
    expect(blurInFrame(box, 1000)!.height).toBeCloseTo(0.2);
  });
});
