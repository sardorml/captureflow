import { describe, expect, it } from "vitest";
import {
  boxAt,
  extendPath,
  FOLLOW_VERSION,
  isCovered,
  isInFrame,
  knownUntil,
  lostSpans,
  neededSpan,
  normalizeRuns,
  pathFromSteps,
  placeAt,
  setFollowing,
  sweptBox,
  twinBoxesAt,
  type FollowRun,
  type PathStep,
} from "./blur-path";

const BOX = { x: 0.2, y: 0.4, width: 0.3, height: 0.1 };

const run = (patch: Partial<FollowRun> = {}): FollowRun => ({
  ...BOX,
  fromMs: 0,
  atMs: 1000,
  path: [900, 20000, 40000, 1000, 20000, 40000, 2000, 20000, 20000],
  lost: [],
  twins: [],
  version: FOLLOW_VERSION,
  ...patch,
});

const item = (runs: FollowRun[] = [run()]) => ({
  ...BOX,
  startMs: 1000,
  endMs: 2000,
  runs,
});

const step = (ms: number, y: number, lost = false): PathStep => ({
  ms,
  x: 0.2,
  y,
  lost,
});

describe("normalizeRuns", () => {
  it("keeps valid runs as they are", () => {
    const runs = [run(), run({ fromMs: 1500, atMs: 1500 })];
    expect(normalizeRuns(runs)).toEqual(runs);
  });

  it("reads anything else as a box that stays put", () => {
    expect(normalizeRuns(undefined)).toEqual([]);
    expect(normalizeRuns([null, 1, { x: 0.1 }])).toEqual([]);
  });

  it("drops a broken path, and runs out of order", () => {
    const [first, ...rest] = normalizeRuns([
      run({ path: [5, 1, 1, 4, 1, 1], lost: [3] }),
      run({ fromMs: 0 }),
    ]);
    expect(first).toMatchObject({ path: [], lost: [] });
    expect(rest).toEqual([]);
    expect(normalizeRuns([run({ path: [0, 1e12, 0] })])[0]!.path).toEqual([]);
  });
});

describe("boxAt", () => {
  it("moves along the path and rests at its ends", () => {
    expect(boxAt(item(), 1500).box.y).toBeCloseTo(0.3);
    expect(boxAt(item(), 0).box.y).toBeCloseTo(0.4);
    expect(boxAt(item(), 9000).box.y).toBeCloseTo(0.2);
  });

  it("stays where it was placed without a path", () => {
    expect(boxAt(item([]), 1500)).toEqual({ box: BOX, lost: false });
    expect(boxAt(item([run({ path: [] })]), 1500).box).toEqual(BOX);
  });

  it("tells when the content was not found", () => {
    const lost = item([run({ lost: [1200, 1400] })]);
    expect([1199, 1200, 1399, 1400].map((ms) => boxAt(lost, ms).lost)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});

describe("placeAt", () => {
  const moved = { ...BOX, x: 0.5 };

  it("moves a fixed box for its whole span", () => {
    expect(placeAt(item([]), 1500, moved)).toEqual({ ...item([]), ...moved });
  });

  it("corrects from that moment on and leaves the earlier part", () => {
    const placed = placeAt(item(), 1500, moved);
    expect(placed.runs).toHaveLength(2);
    expect(boxAt(placed, 1400)).toEqual(boxAt(item(), 1400));
    expect(boxAt(placed, 1500).box).toEqual(moved);
  });

  it("holds until it was next placed", () => {
    const later = placeAt(item(), 1800, moved);
    const both = placeAt(later, 1400, { ...BOX, x: 0.1 });
    expect(both.runs.map((r) => r.fromMs)).toEqual([0, 1400, 1800]);
    expect(boxAt(both, 1900).box.x).toBe(0.5);
  });

  it("replaces the placement of the same moment", () => {
    const once = placeAt(item(), 1500, moved);
    const twice = placeAt(once, 1510, { ...BOX, x: 0.6 });
    expect(twice.runs).toHaveLength(2);
    expect(twice.runs[1]).toMatchObject({ fromMs: 1500, x: 0.6, path: [] });
  });
});

describe("setFollowing", () => {
  it("starts from where the box is and stops where it got to", () => {
    const on = setFollowing(item([]), true, 1500);
    expect(on.runs).toEqual([run({ atMs: 1500, path: [] })]);
    const off = setFollowing(item(), false, 2000);
    expect(off.runs).toEqual([]);
    expect(off.y).toBeCloseTo(0.2);
  });

  it("stops inside the frame", () => {
    const away = item([run({ path: [0, 20000, -50000] })]);
    expect(setFollowing(away, false, 1500).y).toBe(0);
  });
});

describe("neededSpan", () => {
  it("asks again only when the box shows for longer than the path covers", () => {
    const covers = run({ path: [900, 0, 0, 2100, 0, 0] });
    const blur = item([covers]);
    expect(neededSpan(blur, 0)).toEqual({ fromMs: 900, toMs: 2100 });
    expect(isCovered(covers, neededSpan(blur, 0)!)).toBe(true);
    const longer = { ...blur, endMs: 2500 };
    expect(isCovered(covers, neededSpan(longer, 0)!)).toBe(false);
  });

  it("skips a part that never shows", () => {
    const blur = item([run(), run({ fromMs: 5000, atMs: 5000 })]);
    expect(neededSpan(blur, 1)).toBeNull();
  });
});

describe("pathFromSteps", () => {
  const span = { fromMs: 0, toMs: 400 };

  it("covers the span and keeps only the points it needs", () => {
    const steps = Array.from({ length: 11 }, (_, i) =>
      step(i * 33, 0.5 - i * 0.01),
    );
    const { path, lost } = pathFromSteps(steps, span);
    expect(path).toEqual([
      0, 20000, 50000, 330, 20000, 40000, 400, 20000, 40000,
    ]);
    expect(lost).toEqual([]);
    expect(normalizeRuns([run({ path })])[0]!.path).toEqual(path);
  });

  it("stays at the old place until the frame after a jump", () => {
    const steps = [step(0, 0.2), step(33, 0.2), step(66, 0.6), step(99, 0.6)];
    const { path } = pathFromSteps(steps, { fromMs: 0, toMs: 99 });
    expect(path).toEqual([
      0, 20000, 20000, 65, 20000, 20000, 66, 20000, 60000, 99, 20000, 60000,
    ]);
  });

  it("holds still while the picture did", () => {
    const { path } = pathFromSteps([step(0, 0.5), step(300, 0.1)], span);
    const held = item([run({ path })]);
    expect(boxAt(held, 290).box.y).toBeCloseTo(0.5);
    expect(boxAt(held, 300).box.y).toBeCloseTo(0.1);
  });

  it("closes a loss that lasts to the end", () => {
    const steps = [step(0, 0.5), step(33, 0.5, true), step(66, 0.5, true)];
    expect(pathFromSteps(steps, span).lost).toEqual([33, 400]);
  });

  it("keeps where the box was in every frame that shares a time", () => {
    const steps = [step(0, 0.5), step(33, 0.4), step(33, 0.3), step(66, 0.2)];
    const { path, twins } = pathFromSteps(steps, span);
    expect(twins).toEqual([33, 20000, 40000]);
    expect(boxAt(item([run({ path })]), 33).box.y).toBeCloseTo(0.3);
    expect(normalizeRuns([run({ path, twins })])[0]!.twins).toEqual(twins);
  });
});

describe("lostSpans", () => {
  it("lists what shows, without blinks", () => {
    const lost = [100, 1300, 1400, 1450, 1700, 9000];
    expect(lostSpans(item([run({ lost })]))).toEqual([
      { fromMs: 1000, toMs: 1300 },
      { fromMs: 1700, toMs: 2000 },
    ]);
  });
});

describe("sweptBox", () => {
  it("is the part of the frame the box passes over", () => {
    const swept = sweptBox(item())!;
    expect(swept.y).toBeCloseTo(0.2);
    expect(swept.height).toBeCloseTo(0.3);
  });

  it("is nothing for a box that is never in view", () => {
    const away = item([run({ path: [0, 20000, -50000] })]);
    expect(sweptBox(away)).toBeNull();
    expect(isInFrame({ ...BOX, y: -0.05 })).toBe(true);
  });
});

describe("knownUntil", () => {
  it("knows only the frame a new box was placed on", () => {
    const blur = item([run({ path: [] })]);
    expect(knownUntil(blur, 1000)).toBe(1020);
    expect(knownUntil(blur, 1100)).toBeNull();
  });

  it("goes as far as the path is worked out", () => {
    const part = item([run({ path: [1000, 0, 0, 1400, 0, 0] })]);
    expect(knownUntil(part, 1000)).toBe(1400);
    expect(knownUntil(part, 1500)).toBeNull();
    expect(knownUntil(item(), 1000)).toBe(Infinity);
  });

  it("does not mind what is outside the span of the box", () => {
    const part = item([run({ path: [1200, 0, 0, 2000, 0, 0] })]);
    expect(knownUntil(part, 500)).toBe(1000);
    expect(knownUntil(part, 1100)).toBeNull();
    expect(knownUntil(part, 2500)).toBe(Infinity);
  });

  it("goes on into the next run, up to where that is not known", () => {
    const next = run({ fromMs: 1500, atMs: 1500, path: [] });
    expect(knownUntil(item([run(), next]), 1000)).toBe(1520);
  });

  it("always knows a box that stays put", () => {
    expect(knownUntil(item([]), 0)).toBe(Infinity);
  });
});

describe("extendPath", () => {
  const version = FOLLOW_VERSION;
  const known = {
    path: [900, 1, 1, 1000, 2, 2, 1500, 3, 3],
    lost: [900, 950],
    twins: [700, 1, 1, 950, 1, 1, 1200, 2, 2],
    version,
  };

  it("keeps what was known past the ends of the new part", () => {
    const next = {
      path: [400, 7, 7, 1000, 2, 2],
      lost: [400, 500],
      twins: [600, 1, 1],
      version,
    };
    expect(extendPath(known, next)).toEqual({
      path: [400, 7, 7, 1000, 2, 2, 1500, 3, 3],
      lost: [400, 500],
      twins: [600, 1, 1, 1200, 2, 2],
      version,
    });
  });

  it("joins a stretch without the content that both know of", () => {
    const next = {
      path: [1000, 2, 2, 2000, 4, 4],
      lost: [1800, 2000],
      twins: [],
      version,
    };
    const before = { ...known, lost: [900, 1000, 2000, 2100] };
    expect(extendPath(before, next).lost).toEqual([900, 1000, 1800, 2100]);
  });

  it("is the one that has a path when the other has none", () => {
    const none = { path: [], lost: [], twins: [], version };
    expect(extendPath(none, known)).toBe(known);
    expect(extendPath(known, none)).toBe(known);
  });
});

describe("a path from an older way of following", () => {
  const old = run({ version: 1 });

  it("is what a run saved without a version has", () => {
    const { version: _, ...saved } = run();
    expect(normalizeRuns([saved])).toEqual([old]);
  });

  it("is worked out again from where the box was placed, all of it", () => {
    expect(isCovered(run(), { fromMs: 900, toMs: 2000 })).toBe(true);
    expect(isCovered(old, { fromMs: 900, toMs: 2000 })).toBe(false);
    expect(knownUntil(item([old]), 1500)).toBeNull();
    const next = {
      path: [1000, 1, 1, 1400, 2, 2],
      lost: [],
      twins: [],
      version: FOLLOW_VERSION,
    };
    expect(extendPath(old, next)).toEqual(next);
  });

  it("still says where the box is until then", () => {
    expect(boxAt(item([old]), 1500)).toEqual(boxAt(item(), 1500));
  });
});

describe("boxAt", () => {
  it("is right at a frame whose time is not a whole millisecond", () => {
    const fast = run({ path: [966, 0, 0, 999, 0, 0, 1000, 0, 100000] });
    expect(boxAt(item([fast]), 999.9).box.y).toBe(0);
  });
});

describe("twinBoxesAt", () => {
  it("works on runs saved before there were twins", () => {
    const { twins: _, ...saved } = run();
    const runs = normalizeRuns([saved]);
    expect(runs.map(({ twins }) => twins)).toEqual([[]]);
    expect(twinBoxesAt(item(runs), 1500)).toEqual([]);
  });
});
