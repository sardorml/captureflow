import {
  ALL_FORMATS,
  CanvasSink,
  Input,
  UrlSource,
  type InputVideoTrack,
  type WrappedCanvas,
} from "mediabunny";
import {
  pathFromSteps,
  type FollowResult,
  type PathBox,
  type PathStep,
  type Span,
} from "@/lib/recording/blur-path";
import { followBox } from "@/lib/recording/follow";
import {
  frameDistance,
  makeScene,
  type GrayFrame,
  type Scene,
} from "@/lib/recording/frames";

export type FollowJob = {
  id: number;
  box: PathBox;
  atMs: number;
  // May change while it is worked on.
  span: Span;
};
// All there is to do now: jobs no longer named are dropped. `posterUrl` is the
// poster to find in the video, or null if there is no need to.
export type FollowRequest = {
  videoUrl: string;
  posterUrl: string | null;
  jobs: FollowJob[];
  playheadMs: number;
};
export type FollowReply =
  | {
      type: "path";
      id: number;
      result: FollowResult;
      progress: number;
      done: boolean;
    }
  | { type: "failed"; id: number; message: string }
  | { type: "poster"; ms: number | null };

type Frame = { ms: number; scene: Scene };
type Frames = AsyncGenerator<Frame, void>;

// Enough to follow text to a fraction of a pixel of the full picture.
const WIDTH = 640;
// Video only decodes forwards, so going back is done a piece at a time.
const BACK_MS = 2000;
// Recorders take the poster from one of the first frames.
const POSTER_SEARCH_MS = 10_000;
const SAME_PICTURE = 4;
// What is kept of the frames just read, for others that need the same.
const SHARED_FRAMES = 120;
const SHARED_PIECES = 2;
// Going along with one that is this far behind is quicker than starting anew.
const SKIPPED_MS = 1000;
// Every one of them may keep a decoder busy, and a browser has few.
const TASKS_AT_ONCE = 6;
const MAX_RETRIES = 3;
const REPORT_MS = 60;
// Building a report takes at most one part in this many of the time.
const REPORT_SHARE = 10;

const reply = (message: FollowReply): void => self.postMessage(message);

// Whole milliseconds, as the player's clock is read.
const frameMs = (frame: WrappedCanvas): number =>
  Math.floor(frame.timestamp * 1000 + 0.01);

function toGray(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  width: number,
  height: number,
): GrayFrame {
  const ctx = canvas.getContext("2d", {
    willReadFrequently: true,
  }) as OffscreenCanvasRenderingContext2D;
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const data = new Uint8Array(width * height);
  for (let i = 0, o = 0; i < data.length; i++, o += 4) {
    data[i] = (rgba[o]! * 77 + rgba[o + 1]! * 151 + rgba[o + 2]! * 28) >> 8;
  }
  return { width, height, data };
}

function frameReader(track: InputVideoTrack) {
  const height = Math.max(
    2,
    Math.round((WIDTH * track.displayHeight) / track.displayWidth),
  );
  const sink = new CanvasSink(track, {
    width: WIDTH,
    height,
    fit: "fill",
    poolSize: 1,
  });
  const read = async function* (fromMs: number, toMs: number): Frames {
    // The clock's milliseconds are cut short, so look just past them.
    for await (const frame of sink.canvases(
      (fromMs + 0.98) / 1000,
      toMs / 1000,
    )) {
      const gray = toGray(frame.canvas, WIDTH, height);
      yield { ms: frameMs(frame), scene: makeScene(gray) };
    }
  };
  // From the frame on screen at `fromMs` up to, not including, `toMs`. Frames can
  // share a time.
  const frames = async function* (fromMs: number, toMs: number): Frames {
    let last = -1;
    let doneMs = -1;
    for (let failed = false; ; ) {
      try {
        for await (const frame of read(Math.max(fromMs, last), toMs)) {
          if (frame.ms <= doneMs) continue;
          last = frame.ms;
          failed = false;
          yield frame;
        }
        return;
      } catch (err) {
        // A browser may take back a decoder that sat idle; a new one goes on.
        if (failed) throw err;
        failed = true;
        doneMs = last;
      }
    }
  };
  return { height, frames: shareAhead(frames), piece: sharePieces(frames) };
}

type Read = (fromMs: number, toMs: number) => Frames;
type Pass = {
  frames: Frames;
  // The last it read, in order.
  recent: Frame[];
  // Of every frame it read, how many came before those.
  dropped: number;
  users: number;
  end: { error: unknown } | "reached" | null;
  reading: Promise<void> | null;
};

/*
 * Many boxes are followed over the same frames, and a browser has only so many
 * decoders. Whoever starts within what another pass has just read, or a little
 * after it, goes along with that one.
 */
function shareAhead(read: Read): Read {
  const passes = new Set<Pass>();
  const advance = (pass: Pass): Promise<void> =>
    (pass.reading ??= pass.frames
      .next()
      .then(({ value: frame }) => {
        if (!frame) {
          pass.end = "reached";
          return;
        }
        pass.recent.push(frame);
        if (pass.recent.length > SHARED_FRAMES) {
          pass.recent.shift();
          pass.dropped++;
        }
      })
      .catch((error: unknown) => {
        pass.end = { error };
      })
      .finally(() => {
        pass.reading = null;
      }));
  const find = (fromMs: number): Pass | undefined =>
    [...passes].find(({ recent }) => {
      const [first] = recent;
      const last = recent.at(-1);
      return (
        first && last && first.ms <= fromMs && last.ms > fromMs - SKIPPED_MS
      );
    });
  return async function* (fromMs, toMs) {
    let pass = find(fromMs);
    if (!pass) {
      pass = {
        frames: read(fromMs, Infinity),
        recent: [],
        dropped: 0,
        users: 0,
        end: null,
        reading: null,
      };
      passes.add(pass);
    }
    const shared = pass;
    shared.users++;
    try {
      let at = shared.dropped;
      let isFound = false;
      // How many at `fromMs` were passed on: some share a time.
      let given = 0;
      for (;;) {
        // Left behind by more than is kept, it goes on alone.
        if (at < shared.dropped) {
          for await (const frame of read(fromMs, toMs)) {
            if (frame.ms === fromMs && given-- > 0) continue;
            yield frame;
          }
          return;
        }
        const frame = shared.recent[at - shared.dropped];
        const next = shared.recent[at - shared.dropped + 1];
        // The frame on screen at `fromMs` is the last one not after it.
        const isEarly = !isFound && !!frame && frame.ms < fromMs;
        if (!frame || (isEarly && !next)) {
          if (!shared.end) {
            await advance(shared);
            continue;
          }
          if (shared.end !== "reached") throw shared.end.error;
          if (!frame) return;
        }
        if (!isFound && next && next.ms <= fromMs) {
          at++;
          continue;
        }
        if (frame.ms >= toMs) return;
        isFound = true;
        given = frame.ms === fromMs ? given + 1 : 1;
        fromMs = frame.ms;
        at++;
        yield frame;
      }
    } finally {
      if (--shared.users === 0) {
        passes.delete(shared);
        void shared.frames.return().catch(() => {});
      }
    }
  };
}

// The same pieces of video for all that go back through them.
function sharePieces(read: Read): (fromMs: number) => Promise<Frame[]> {
  const pieces = new Map<number, Promise<Frame[]>>();
  const readAll = async (fromMs: number): Promise<Frame[]> => {
    const all: Frame[] = [];
    for await (const frame of read(fromMs, fromMs + BACK_MS + 1)) {
      all.push(frame);
    }
    return all;
  };
  return (fromMs) => {
    const piece = pieces.get(fromMs) ?? readAll(fromMs);
    pieces.delete(fromMs);
    pieces.set(fromMs, piece);
    const [oldest] = pieces.keys();
    if (pieces.size > SHARED_PIECES) pieces.delete(oldest!);
    piece.catch(() => pieces.delete(fromMs));
    return piece;
  };
}

type Reader = ReturnType<typeof frameReader> & { close: () => void };

async function openReader(videoUrl: string): Promise<Reader> {
  const input = new Input({
    source: new UrlSource(videoUrl, {
      // Left alone it retries for good, and following would never end.
      getRetryDelay: (attempts) => (attempts < MAX_RETRIES ? 1 : null),
    }),
    formats: ALL_FORMATS,
  });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("Recording has no video track");
    return { ...frameReader(track), close: () => input.dispose() };
  } catch (err) {
    input.dispose();
    throw err;
  }
}

type Direction = "ahead" | "back";
type Task = {
  job: FollowJob;
  // What to do next for playback from `ms`, the lowest `rank` first.
  next: (ms: number) => { direction: Direction; rank: number } | null;
  step: (direction: Direction) => Promise<void>;
  report: () => void;
  close: () => void;
};

// Follows one box both ways from the frame it was placed on, a frame a step.
// `ahead` starts at that frame.
function createTask(job: FollowJob, reader: Reader, ahead: Frames): Task {
  const { height, piece: readPiece } = reader;
  const { box, atMs } = job;
  const start = {
    x: box.x * WIDTH,
    y: box.y * height,
    width: box.width * WIDTH,
    height: box.height * height,
  };
  const ways = {
    ahead: { ms: [] as number[], box: null as Following | null },
    back: { ms: [] as number[], box: null as Following | null },
  };
  // How far each way is done.
  let aheadMs = -Infinity;
  let backMs = Infinity;
  let piece: Frame[] = [];
  let reportAt = 0;

  const push = (way: Direction, frame: Frame): void => {
    const { ms, box } = ways[way];
    ms.push(frame.ms);
    if (box) box.push(frame.scene);
    else ways[way].box = followBox(frame.scene, start);
  };
  const stepAhead = async (): Promise<void> => {
    const { value: frame } = await ahead.next();
    if (!frame) {
      if (!ways.ahead.box) throw new Error("No frame where the box was placed");
      aheadMs = Infinity;
      return;
    }
    if (!ways.ahead.box) {
      push("back", frame);
      backMs = frame.ms;
    }
    push("ahead", frame);
    aheadMs = frame.ms;
  };
  const stepBack = async (): Promise<void> => {
    if (piece.length === 0) {
      const from = Math.max(0, Math.ceil(backMs / BACK_MS) - 1) * BACK_MS;
      const isFirst = ways.back.ms.length === 1;
      const end = backMs + (isFirst ? 1 : 0);
      piece = (await readPiece(from)).filter(({ ms }) => ms < end);
      // The frame it was placed on is there already, but not one at its time.
      if (piece.at(-1)?.ms === backMs) piece.pop();
      // Reading may have begun between two that share a time.
      const [head] = piece;
      const rest = piece.filter((frame) => frame.ms !== head?.ms);
      if (from > 0 && rest.length > 0) piece = rest;
      if (piece.length === 0) backMs = -Infinity;
    }
    const frame = piece.pop();
    if (!frame) return;
    push("back", frame);
    backMs = frame.ms;
  };
  // The part of what was followed that later frames do not change.
  const settled = (way: Direction, isDone: boolean): PathStep[] => {
    const { ms, box } = ways[way];
    if (!box) return [];
    return box.steps
      .slice(0, isDone ? undefined : box.settled())
      .map(({ x, y, lost }, i) => ({
        x: x / WIDTH,
        y: y / height,
        lost,
        ms: ms[i]!,
      }));
  };

  return {
    job,
    next: (ms) => {
      const { fromMs, toMs } = job.span;
      const isAheadLeft = aheadMs < toMs;
      const isBackLeft = backMs > fromMs;
      if (isBackLeft && aheadMs >= atMs && ms < backMs && ms < atMs) {
        return { direction: "back", rank: ms - backMs };
      }
      if (isAheadLeft) {
        const rank = ms > toMs ? Number.MAX_VALUE : Math.max(aheadMs, 0) - ms;
        return { direction: "ahead", rank };
      }
      return isBackLeft ? { direction: "back", rank: Number.MAX_VALUE } : null;
    },
    step: (direction) => (direction === "ahead" ? stepAhead() : stepBack()),
    report: () => {
      const { fromMs, toMs } = job.span;
      const isAheadDone = aheadMs >= toMs;
      const isBackDone = backMs <= fromMs;
      const isDone = isAheadDone && isBackDone;
      const began = performance.now();
      if (!isDone && began < reportAt) return;
      const steps = [
        ...settled("back", isBackDone).slice(1).reverse(),
        ...settled("ahead", isAheadDone),
      ];
      const [first] = steps;
      const last = steps.at(-1);
      if (!first || !last) return;
      const known = {
        fromMs: isBackDone ? fromMs : first.ms,
        toMs: isAheadDone ? toMs : Math.max(last.ms, atMs),
      };
      const done =
        Math.min(aheadMs, toMs) - Math.max(Math.min(backMs, atMs), fromMs);
      reply({
        type: "path",
        id: job.id,
        result: pathFromSteps(steps, known),
        progress: Math.max(0, Math.min(1, done / Math.max(1, toMs - fromMs))),
        done: isDone,
      });
      const now = performance.now();
      reportAt = now + Math.max(REPORT_MS, REPORT_SHARE * (now - began));
    },
    close: () => void ahead.return().catch(() => {}),
  };
}

type Following = ReturnType<typeof followBox>;

// Goes over the first frames for the one the poster was taken from.
async function* findPoster(
  url: string,
  { height, frames }: Reader,
): AsyncGenerator<undefined, number | null> {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) return null;
  const image = await createImageBitmap(await res.blob()).catch(() => null);
  if (!image) return null;
  const canvas = new OffscreenCanvas(WIDTH, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, WIDTH, height);
  const poster = toGray(canvas, WIDTH, height);
  let best = SAME_PICTURE;
  let ms: number | null = null;
  for await (const frame of frames(0, POSTER_SEARCH_MS)) {
    const distance = frameDistance(poster, frame.scene.full);
    if (distance < best) {
      best = distance;
      ms = frame.ms;
    }
    yield;
  }
  return ms;
}

let wanted: FollowRequest | null = null;
let opened: { videoUrl: string; reader: Promise<Reader> } | null = null;
const tasks = new Map<number, Task>();
// The frame on screen, decoded before a box is drawn on it: getting to it can
// take longer than all that follows.
let ready: { atMs: number; frames: Frames; first: Frame } | null = null;
let poster: ReturnType<typeof findPoster> | null = null;
let isWorking = false;

function closeAll(): void {
  for (const task of tasks.values()) task.close();
  tasks.clear();
  void ready?.frames.return().catch(() => {});
  ready = null;
  poster = null;
  void opened?.reader.then((reader) => reader.close()).catch(() => {});
  opened = null;
}

async function getReady(reader: Reader, atMs: number): Promise<void> {
  void ready?.frames.return().catch(() => {});
  ready = null;
  const frames = reader.frames(atMs, Infinity);
  const { value: first } = await frames.next();
  if (first) ready = { atMs, frames, first };
}

function framesFrom(reader: Reader, atMs: number): Frames {
  if (ready?.atMs !== atMs) return reader.frames(atMs, Infinity);
  const { first, frames } = ready;
  ready = null;
  return (async function* (): Frames {
    try {
      yield first;
      yield* frames;
    } finally {
      await frames.return();
    }
  })();
}

// How long until playback from `ms` gets there; what it is past comes last.
const waitFor = ({ fromMs, toMs }: Span, ms: number): number =>
  ms > toMs ? Number.MAX_SAFE_INTEGER - toMs : Math.max(0, fromMs - ms);

// Does the most urgent thing, and says whether there was any.
async function workOnce(request: FollowRequest): Promise<boolean> {
  const { videoUrl, posterUrl, jobs, playheadMs } = request;
  if (opened && opened.videoUrl !== videoUrl) closeAll();
  opened ??= { videoUrl, reader: openReader(videoUrl) };
  const reader = await opened.reader;
  for (const [id, task] of tasks) {
    const job = jobs.find((j) => j.id === id);
    if (job) task.job.span = job.span;
    else {
      task.close();
      tasks.delete(id);
    }
  }
  const soonest = jobs.toSorted(
    (a, b) => waitFor(a.span, playheadMs) - waitFor(b.span, playheadMs),
  );
  for (const job of soonest.slice(0, TASKS_AT_ONCE)) {
    if (tasks.has(job.id)) continue;
    tasks.set(
      job.id,
      createTask({ ...job }, reader, framesFrom(reader, job.atMs)),
    );
  }
  let first: { task: Task; direction: Direction; rank: number } | null = null;
  for (const task of tasks.values()) {
    const next = task.next(playheadMs);
    if (next && (!first || next.rank < first.rank)) first = { task, ...next };
  }
  if (first) {
    const { task, direction } = first;
    try {
      await task.step(direction);
      task.report();
    } catch (err) {
      task.close();
      tasks.delete(task.job.id);
      drop(task.job.id);
      reply({ type: "failed", id: task.job.id, message: messageOf(err) });
      return true;
    }
    if (!task.next(playheadMs)) {
      task.close();
      tasks.delete(task.job.id);
      drop(task.job.id);
    }
    return true;
  }
  if (posterUrl) {
    poster ??= findPoster(posterUrl, reader);
    const { done, value } = await poster.next();
    if (done) {
      poster = null;
      if (wanted) wanted = { ...wanted, posterUrl: null };
      reply({ type: "poster", ms: value });
    }
    return true;
  }
  if (ready?.atMs === playheadMs) return false;
  await getReady(reader, playheadMs);
  return ready !== null;
}

const messageOf = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

// Finished or failed: not to be done again unless it is asked for anew.
function drop(id: number): void {
  if (!wanted) return;
  wanted = { ...wanted, jobs: wanted.jobs.filter((job) => job.id !== id) };
}

async function work(): Promise<void> {
  if (isWorking) return;
  isWorking = true;
  try {
    while (wanted && (await workOnce(wanted)));
  } catch (err) {
    // Nothing can be read: opened anew when asked again.
    const { jobs = [], posterUrl = null } = wanted ?? {};
    wanted = null;
    closeAll();
    for (const { id } of jobs) {
      reply({ type: "failed", id, message: messageOf(err) });
    }
    if (posterUrl) reply({ type: "poster", ms: null });
  } finally {
    isWorking = false;
  }
}

self.onmessage = (e: MessageEvent<FollowRequest>): void => {
  wanted = e.data;
  void work();
};
