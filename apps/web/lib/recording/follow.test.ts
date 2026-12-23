import { describe, expect, it } from "vitest";
import { followBox, type FollowStep } from "./follow";
import { makeScene, type GrayFrame } from "./frames";

const WIDTH = 320;
const HEIGHT = 180;
const HEADER = 24;

function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

// A tall page of lines of "words": dark bars of random length on white.
function page(seed: number, height = 900): GrayFrame {
  const random = noise(seed);
  const data = new Uint8Array(WIDTH * height).fill(250);
  for (let top = 6; top + 8 < height; top += 14) {
    for (let x = 10; x < WIDTH - 30; ) {
      const length = 4 + Math.floor(random() * 22);
      const level = Math.floor(random() * 120);
      for (let y = top; y < top + 7; y++) {
        for (let i = 0; i < length; i++) {
          if ((i + y * 3) % 5 !== 0) data[y * WIDTH + x + i] = level;
        }
      }
      x += length + 3 + Math.floor(random() * 8);
    }
  }
  return { width: WIDTH, height, data };
}

const PAGE = page(7);
const BAR = page(99, HEADER);

// The page scrolled to `top`, under a header that stays.
function screen(top: number, source = PAGE, header = true): GrayFrame {
  const data = source.data.slice(top * WIDTH, (top + HEIGHT) * WIDTH);
  if (header) data.set(BAR.data);
  return { width: WIDTH, height: HEIGHT, data };
}

function follow(
  frames: readonly GrayFrame[],
  box: { x: number; y: number; width: number; height: number },
): FollowStep[] {
  const [first, ...rest] = frames.map(makeScene);
  const following = followBox(first!, box);
  rest.forEach(following.push);
  return following.steps.slice(1);
}

function run(
  tops: readonly number[],
  box: { x: number; y: number; width: number; height: number },
  frameAt: (top: number) => GrayFrame = screen,
): FollowStep[] {
  return follow(
    tops.map((top) => frameAt(top)),
    box,
  );
}

const HEADING = { x: 40, y: 90, width: 120, height: 24 };

describe("followBox", { timeout: 20_000 }, () => {
  it("stays on content through slow and fast scrolling", () => {
    const tops = [100, 100, 101, 103, 107, 115, 130, 150, 138, 120, 100, 80];
    run(tops, HEADING).forEach((step, i) => {
      expect(step.lost).toBe(false);
      expect(Math.abs(step.x - HEADING.x)).toBeLessThan(1);
      const y = HEADING.y - (tops[i + 1]! - tops[0]!);
      expect(Math.abs(step.y - y)).toBeLessThan(1);
    });
  });

  it("keeps a box on a header that stays put", () => {
    const box = { x: 60, y: 4, width: 80, height: 16 };
    for (const step of run([100, 104, 112, 130, 160, 190], box)) {
      expect(step.lost).toBe(false);
      expect(Math.abs(step.x - box.x)).toBeLessThan(1);
      expect(Math.abs(step.y - box.y)).toBeLessThan(1);
    }
  });

  it("goes off the screen with its content and comes back to it", () => {
    const down = Array.from({ length: 16 }, (_, i) => 100 + i * 14);
    const tops = [...down, ...down.toReversed()];
    const steps = run(tops, HEADING);
    const furthest = steps[down.length - 2]!;
    expect(furthest.y + HEADING.height).toBeLessThan(0);
    const back = steps.at(-1)!;
    expect(back.lost).toBe(false);
    expect(Math.abs(back.y - HEADING.y)).toBeLessThan(1);
  });

  it("is lost on another page, and back as soon as its own returns", () => {
    const other = page(1234);
    const away = [300, 305, 310, 315].map((top) => screen(top, other, false));
    // Comes in from below: at first only its top edge shows.
    const tops = [20, 24, 28, 34, 42, 52, 64, 78, 92, 100];
    const steps = follow(
      [screen(100), screen(104), ...away, ...tops.map((top) => screen(top))],
      { ...HEADING, y: 90 },
    );
    expect(steps.slice(1, 5).every((step) => step.lost)).toBe(true);
    steps.slice(5).forEach((step, i) => {
      const y = HEADING.y + 100 - tops[i]!;
      if (y >= HEIGHT - 4) return;
      expect(step.lost).toBe(false);
      expect(Math.abs(step.y - y)).toBeLessThan(1);
    });
  });

  it("comes out from under a header with its content, not at its edge", () => {
    const down = Array.from({ length: 30 }, (_, i) => 100 + i * 9);
    const tops = [...down, ...down.toReversed()];
    run(tops, HEADING).forEach((step, i) => {
      const y = HEADING.y - (tops[i + 1]! - tops[0]!);
      if (y + HEADING.height <= HEADER) return;
      expect(step.lost).toBe(false);
      expect(Math.abs(step.y - y)).toBeLessThan(2);
    });
  });

  it("knows a box that jumps back with only its lower part out of the header", () => {
    const box = { x: 40, y: 60, width: 160, height: 90 };
    const down = [100, 104, 110, 125, 150, 190, 240, 300, 330];
    // One jump back, and then it rests there while only a ticker moves.
    const tops = [...down, 190, 190, 190, 190];
    let frames = 0;
    const steps = run(tops, box, (top) => {
      const frame = screen(top);
      const n = frames++;
      for (let x = 0; x < WIDTH; x++) {
        frame.data[170 * WIDTH + x] = (x + n * 9) % 40 < 20 ? 40 : 240;
      }
      return frame;
    });
    steps.slice(down.length - 1).forEach((step) => {
      expect(step.lost).toBe(false);
      expect(Math.abs(step.x - box.x)).toBeLessThan(3);
      expect(Math.abs(step.y - (box.y - 90))).toBeLessThan(2);
    });
  });

  it("does not take a plain area for a part of the box", () => {
    const blank = (): GrayFrame => {
      const data = new Uint8Array(WIDTH * HEIGHT).fill(250);
      data.fill(235, 120 * WIDTH);
      data.set(BAR.data);
      return { width: WIDTH, height: HEIGHT, data };
    };
    const box = { x: 40, y: 60, width: 160, height: 90 };
    const steps = follow(
      [screen(100), screen(104), blank(), blank(), blank()],
      box,
    );
    for (const step of steps.slice(1)) {
      expect(step.lost || step.y + box.height <= 0).toBe(true);
    }
  });

  // A card of soft shades: its top edge against white looks like the bottom edge
  // of a white header against any other part of the card.
  const cards = (() => {
    const source = page(21);
    for (let y = 130; y < 280; y++) {
      for (let x = 60; x < 220; x++) {
        const face = 60 * Math.exp(-((x - 140) ** 2 + (y - 190) ** 2) / 900);
        source.data[y * WIDTH + x] = 110 - (y - 130) / 5 + face;
      }
    }
    return source;
  })();
  const whiteHeader = (top: number): GrayFrame => {
    const frame = screen(top, cards, false);
    frame.data.fill(250, 0, HEADER * WIDTH);
    return frame;
  };

  it("lets a card go under a header instead of holding on to its edge", () => {
    const box = { x: 55, y: 45, width: 170, height: 40 };
    const down = [80, 82, 86, 92, 100, 110, 122, 136, 152, 170, 190, 215, 240];
    const tops = [80, ...down, ...down.toReversed()];
    run(tops, box, whiteHeader).forEach((step, i) => {
      expect(step.lost).toBe(false);
      expect(Math.abs(step.x - box.x)).toBeLessThan(1);
      expect(Math.abs(step.y - (box.y + 80 - tops[i + 1]!))).toBeLessThan(1.5);
    });
  });

  it("keeps a plain box on its place on the page", () => {
    const plain = page(5);
    for (let y = 150; y < 260; y++) {
      plain.data.fill(250, y * WIDTH + 100, y * WIDTH + 300);
    }
    const box = { x: 150, y: 90, width: 80, height: 30 };
    const tops = [100, 106, 115, 130, 160, 210, 270, 330, 250, 160, 100];
    run(tops, box, (top) => screen(top, plain)).forEach((step, i) => {
      expect(step.lost).toBe(false);
      expect(Math.abs(step.y - (box.y + 100 - tops[i + 1]!))).toBeLessThan(1.5);
    });
  });

  it("is not held back by stripes that look the same further down", () => {
    const striped = page(5);
    for (let y = 140; y < 270; y++) {
      for (let x = 90; x < 280; x++) {
        const isDark = Math.floor((x * x) / 900) % 2 === 0;
        striped.data[y * WIDTH + x] = (isDark ? 40 : 130) + (y - 140) / 3;
      }
    }
    const box = { x: 150, y: 66, width: 60, height: 24 };
    const tops = [100, 110, 120, 156, 165, 200, 260, 200, 150, 120, 100];
    run(tops, box, (top) => screen(top, striped)).forEach((step, i) => {
      expect(step.lost).toBe(false);
      expect(Math.abs(step.y - (box.y + 100 - tops[i + 1]!))).toBeLessThan(1.5);
    });
  });

  it("goes with the page next to a panel that stands still", () => {
    const panel = page(31, 120);
    const box = { x: 62, y: 60, width: 40, height: 20 };
    const tops = [100, 137, 174, 210, 174, 137, 100];
    const steps = run(tops, box, (top) => {
      const frame = screen(top, page(5));
      for (let y = 40; y < 150; y++) {
        frame.data.fill(250, y * WIDTH, y * WIDTH + 110);
        const row = panel.data.subarray((y - 40) * WIDTH, (y - 39) * WIDTH);
        frame.data.set(row.subarray(10, 60), y * WIDTH);
      }
      const at = 170 - top;
      for (let y = Math.max(HEADER, at); y < Math.min(HEIGHT, at + 3); y++) {
        frame.data.fill(20, y * WIDTH + 64, y * WIDTH + 100);
      }
      return frame;
    });
    steps.forEach((step, i) => {
      expect(Math.abs(step.y - (box.y + 100 - tops[i + 1]!))).toBeLessThan(1.5);
    });
  });

  it("goes along with a row that slides over the page by itself", () => {
    const row = page(77, 16);
    const box = { x: 160, y: 122, width: 70, height: 14 };
    const tops = [100, 100, 100, 100, 100, 104, 110, 118, 126, 130, 130, 130];
    let frames = 0;
    const steps = run(tops, box, (top) => {
      const frame = screen(top);
      const n = frames++;
      for (let y = 0; y < 14; y++) {
        for (let x = 0; x < WIDTH; x++) {
          const from = (x + 2 * n) % WIDTH;
          frame.data[(222 - top + y) * WIDTH + x] = row.data[y * WIDTH + from]!;
        }
      }
      return frame;
    });
    steps.forEach((step, i) => {
      expect(step.lost).toBe(false);
      expect(Math.abs(step.x - (box.x - 2 * (i + 1)))).toBeLessThan(1);
      expect(Math.abs(step.y - (box.y + 100 - tops[i + 1]!))).toBeLessThan(1);
    });
  });

  it("does not change a step once it is settled", () => {
    const down = Array.from({ length: 30 }, (_, i) => 100 + i * 14);
    const frames = [...down, ...down.toReversed()].map((top) => screen(top));
    const [first, ...rest] = frames.map(makeScene);
    const following = followBox(first!, HEADING);
    const settled: FollowStep[] = [];
    for (const scene of rest) {
      following.push(scene);
      settled.push(
        ...following.steps.slice(settled.length, following.settled()),
      );
    }
    expect(settled).toHaveLength(frames.length);
    expect(following.steps).toEqual(settled);
  });
});
