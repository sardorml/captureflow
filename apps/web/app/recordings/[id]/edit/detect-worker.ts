import {
  ALL_FORMATS,
  Input,
  UrlSource,
  VideoSampleSink,
  type VideoSample,
} from "mediabunny";
import type { RecordingCut } from "@/lib/recording/cuts";
import {
  highlightItems,
  type HighlightReason,
  type Pointer,
} from "@/lib/recording/detect/highlight-items";
import {
  bandsOf,
  changedTiles,
  countChanged,
  mergeWords,
  type Look,
  type Page,
  type Tiles,
} from "@/lib/recording/detect/pages";
import { createPointerTrack } from "@/lib/recording/detect/pointer";
import {
  privateItems,
  type DetectedItem,
  type Size,
} from "@/lib/recording/detect/private-items";
import type { SensitiveType } from "@/lib/recording/detect/types";
import {
  findSpoken,
  spokenCues,
  type SpokenItem,
} from "@/lib/recording/detect/spoken";
import type { Word } from "@/lib/recording/detect/text";
import type { BlurKind } from "@/lib/recording/blurs";
import { makeScene } from "@/lib/recording/frames";
import { createPageTrack, type PagePlace } from "@/lib/recording/page-track";
import {
  onPage,
  pageMoves,
  type PageMove,
} from "@/lib/recording/detect/item-path";
import type { TranscriptSegment } from "@/lib/recording/types";
import type { OcrReply, OcrRequest } from "./ocr-worker";

export type DetectRequest = {
  kind: BlurKind;
  videoUrl: string;
  segments: TranscriptSegment[];
  cuts: RecordingCut[];
};
export type DetectReply =
  | { type: "progress"; progress: number }
  | {
      type: "done";
      items: DetectedItem<SensitiveType | HighlightReason>[];
      spoken: SpokenItem[];
    }
  | { type: "failed" };

type Read = {
  pages: Page[];
  pointer: Pointer[];
  moves: PageMove[];
  size: Size;
  durationMs: number;
};
type Pending = Omit<Page, "words"> & {
  tiles: Tiles | null;
  read: Promise<Word[]>[];
};

const LOOK_WIDTH = 480;
// Enough to see the page move by a fraction of a pixel of the full picture.
const TRACK_WIDTH = 640;
// Small text is read better enlarged, up to where that only takes longer.
const READ_WIDTH = 2880;
const MAX_ENLARGE = 2;
// While everything moves, one frame in this time is read; more in a long video.
const MOVING_MS = 250;
const MAX_MOVING_MS = 1000;
// A list of more than this is hard to check.
const MANY_BLURS = 50;
const MOVING_READS = 600;
const MAX_READERS = 4;
const MAX_RETRIES = 3;
const DARK = 110;

const reply = (message: DetectReply): void => self.postMessage(message);

function createReaders(count: number) {
  const waiting = new Map<number, (reply: OcrReply) => void>();
  const workers = Array.from({ length: count }, () => {
    const worker = new Worker(new URL("./ocr-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (e: MessageEvent<OcrReply>) => {
      waiting.get(e.data.id)?.(e.data);
      waiting.delete(e.data.id);
    };
    worker.onerror = () => {
      for (const [id, done] of waiting) done({ id, words: null });
      waiting.clear();
    };
    return { worker, queued: 0 };
  });
  let nextId = 0;
  return {
    read: async (request: Omit<OcrRequest, "id">): Promise<Word[]> => {
      const reader = workers.reduce((a, b) => (b.queued < a.queued ? b : a));
      const id = nextId++;
      reader.queued++;
      const { words } = await new Promise<OcrReply>((resolve) => {
        waiting.set(id, resolve);
        reader.worker.postMessage({ ...request, id }, [
          request.image.data.buffer,
        ]);
      });
      reader.queued--;
      if (!words) throw new Error("Text could not be read");
      return words;
    },
    close: () => workers.forEach(({ worker }) => worker.terminate()),
  };
}

function createCanvas(width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext("2d", {
    willReadFrequently: true,
  })!;
  ctx.imageSmoothingQuality = "medium";
  return ctx;
}

const lumaOf = (rgba: Uint8ClampedArray, o: number): number =>
  (rgba[o]! * 77 + rgba[o + 1]! * 151 + rgba[o + 2]! * 28) >> 8;

function lookOf(
  sample: VideoSample,
  ctx: OffscreenCanvasRenderingContext2D,
): Look {
  const { width, height } = ctx.canvas;
  sample.draw(ctx, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const data = new Uint8Array(width * height);
  for (let i = 0, o = 0; i < data.length; i++, o += 4)
    data[i] = lumaOf(rgba, o);
  return { width, height, data, scale: sample.displayWidth / width };
}

// Light text on a dark ground is read far better the other way round. A page can
// have both, so each block goes by its own ground.
function toInk(image: ImageData): ImageData {
  const { width, height, data } = image;
  const block = 64;
  for (let y0 = 0; y0 < height; y0 += block) {
    for (let x0 = 0; x0 < width; x0 += block) {
      const y1 = Math.min(height, y0 + block);
      const x1 = Math.min(width, x0 + block);
      let sum = 0;
      for (let y = y0; y < y1; y += 4) {
        for (let x = x0; x < x1; x += 4)
          sum += lumaOf(data, (y * width + x) * 4);
      }
      const isDark =
        sum / (Math.ceil((y1 - y0) / 4) * Math.ceil((x1 - x0) / 4)) < DARK;
      if (!isDark) continue;
      for (let y = y0; y < y1; y++) {
        for (let o = (y * width + x0) * 4; o < (y * width + x1) * 4; o += 4) {
          data[o] = 255 - data[o]!;
          data[o + 1] = 255 - data[o + 1]!;
          data[o + 2] = 255 - data[o + 2]!;
        }
      }
    }
  }
  return image;
}

async function readVideo(videoUrl: string): Promise<Read> {
  const input = new Input({
    source: new UrlSource(videoUrl, {
      getRetryDelay: (attempts) => (attempts < MAX_RETRIES ? 1 : null),
    }),
    formats: ALL_FORMATS,
  });
  const cores = navigator.hardwareConcurrency || 4;
  const count = Math.max(1, Math.min(MAX_READERS, cores >> 1));
  const readers = createReaders(count);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("Recording has no video track");
    const size = { width: track.displayWidth, height: track.displayHeight };
    const durationMs = (await track.computeDuration()) * 1000;
    const enlarge = Math.min(
      MAX_ENLARGE,
      READ_WIDTH / Math.max(size.width, size.height),
    );
    const small = createCanvas(
      LOOK_WIDTH,
      Math.max(2, Math.round((LOOK_WIDTH * size.height) / size.width)),
    );
    const medium = createCanvas(
      TRACK_WIDTH,
      Math.max(2, Math.round((TRACK_WIDTH * size.height) / size.width)),
    );
    const large = createCanvas(
      Math.round(size.width * enlarge),
      Math.round(size.height * enlarge),
    );
    const movingMs = Math.max(
      MOVING_MS,
      Math.min(MAX_MOVING_MS, durationMs / MOVING_READS),
    );
    const pages: Pending[] = [];
    const pointer = createPointerTrack();
    const places: { ms: number; place: PagePlace }[] = [];
    let page: ReturnType<typeof createPageTrack> | null = null;
    let isDue = true;
    let done = 0;
    let asked = 0;
    let watched = 0;
    let before: Look | null = null;
    let failed: unknown = null;
    let progress = 0;
    const report = (): void => {
      const read = asked === 0 ? 0 : done / asked;
      progress = Math.max(progress, watched * (0.1 + 0.9 * read));
      reply({ type: "progress", progress });
    };
    const open = (sample: VideoSample, ms: number, look: Look): void => {
      const last = pages.at(-1);
      const tiles = last ? changedTiles(last.look, look) : null;
      const bands = tiles
        ? bandsOf(tiles, look)
        : [{ top: 0, bottom: size.height }];
      const { width, height } = large.canvas;
      sample.draw(large, 0, 0, width, height);
      const read = bands.map(async ({ top, bottom }) => {
        const y = Math.round(top * enlarge);
        const image = toInk(
          large.getImageData(
            0,
            y,
            width,
            Math.min(height, Math.round(bottom * enlarge)) - y,
          ),
        );
        asked++;
        const words = await readers.read({ image, top, scale: enlarge });
        done++;
        report();
        return words;
      });
      for (const words of read) {
        words.catch((err: unknown) => {
          failed ??= err;
        });
      }
      pages.push({ ms, untilMs: ms, look, tiles, read });
    };
    for await (const sample of new VideoSampleSink(track).samples()) {
      const ms = Math.floor(sample.timestamp * 1000 + 0.01);
      const look = lookOf(sample, small);
      pointer.push(ms, look);
      const scene = makeScene(lookOf(sample, medium));
      const whole = { x: 0, width: TRACK_WIDTH };
      const place = page ? page.next(scene, whole) : null;
      page ??= createPageTrack(scene);
      places.push({ ms, place: place ?? page.start });
      const last = pages.at(-1);
      const isNew = !last || countChanged(changedTiles(last.look, look)) > 0;
      const isStill =
        !!before && countChanged(changedTiles(before, look)) === 0;
      isDue = !last || ms - last.ms >= movingMs;
      if (isNew && (isStill || isDue)) open(sample, ms, look);
      else if (!isNew) last.untilMs = ms;
      sample.close();
      before = look;
      watched = Math.min(1, ms / durationMs);
      // Frames wait here rather than pile up at the readers.
      while (asked - done > 2 * count && !failed) {
        await Promise.race(
          pages.slice(-3 * count).flatMap((page) => page.read),
        ).catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      if (failed) throw failed;
    }
    watched = 1;
    let words: Word[] = [];
    const read: Page[] = [];
    for (const { tiles, read: bands, ...page } of pages) {
      const found = (await Promise.all(bands)).flat();
      words = tiles ? mergeWords(words, found, tiles, page.look) : found;
      read.push({ ...page, words });
    }
    return {
      pages: read,
      pointer: pointer.moves,
      moves: pageMoves(places, medium.canvas),
      size,
      durationMs,
    };
  } finally {
    readers.close();
    input.dispose();
  }
}

// Kept for the other kind and for a second time, only in this worker's memory.
let known: { videoUrl: string; read: Promise<Read> } | null = null;

async function detect(request: DetectRequest): Promise<void> {
  const { kind, videoUrl, segments, cuts } = request;
  if (known?.videoUrl !== videoUrl) {
    known = { videoUrl, read: readVideo(videoUrl) };
  }
  const { pages, pointer, moves, size, durationMs } = await known.read;
  if (kind === "highlight") {
    const items = highlightItems(
      pages,
      pointer,
      segments,
      cuts,
      size,
      durationMs,
    );
    reply({ type: "done", items, spoken: [] });
    return;
  }
  const items = privateItems(
    pages,
    size,
    durationMs,
    spokenCues(segments),
    MANY_BLURS,
  );
  reply({
    type: "done",
    items: items.map((item) => onPage(item, moves)),
    spoken: findSpoken(segments),
  });
}

self.onmessage = (e: MessageEvent<DetectRequest>): void => {
  detect(e.data).catch(() => {
    known = null;
    reply({ type: "failed" });
  });
};
