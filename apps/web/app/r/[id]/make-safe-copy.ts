import {
  ALL_FORMATS,
  CanvasSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  Input,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  UrlSource,
  VideoSampleSink,
  canEncodeVideo,
  type EncodedPacket,
  type InputAudioTrack,
} from "mediabunny";
import { createBlurPainter } from "@/lib/recording/blur-canvas";
import { blurOnPoster, type RecordingBlur } from "@/lib/recording/blurs";
import {
  blurEdges,
  copyBitrate,
  createPartWriter,
  splitAt,
} from "@/lib/recording/safe-copy-plan";
import type { StartResult } from "@/lib/recording/safe-job";
import { sourceUrl } from "@/lib/recording/safe-copy";
import { ExportUnsupportedError } from "./export-video";

const POSTER_QUALITY = 0.92;
const TRIES = 3;
const UPLOADS_AT_ONCE = 3;
// How far the copy may end from the original before it counts as cut short.
const LENGTH_SLACK_SEC = 0.5;

export class SupersededError extends Error {}

// "made" may be outdated already, so the caller asks again until it is "ready".
export type SafeCopyResult = "made" | "ready" | "limit" | "elsewhere";

type SendOptions = { method: string; body: BodyInit; signal: AbortSignal };

async function send(url: string, options: SendOptions): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, options).catch((err: unknown) => {
      if (options.signal.aborted || attempt === TRIES) throw err;
      return null;
    });
    if (res?.status === 409) throw new SupersededError();
    if (res?.ok) return res;
    if (res && (res.status < 500 || attempt === TRIES)) {
      throw new Error(`${options.method} ${url}: ${res.status}`);
    }
    await new Promise((r) => setTimeout(r, attempt * 1000));
  }
}

/*
 * Makes the video viewers of a blurred recording get: the original with the
 * blurs painted into its frames. Same size, length and frame times, so cuts,
 * captions, chapters and comments still line up, and the sound is copied as it
 * is. It is sent in parts as it is made, so its length is not held in memory.
 */
export async function makeSafeCopy(
  slug: string,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<SafeCopyResult> {
  if (
    typeof VideoEncoder === "undefined" ||
    typeof OffscreenCanvas === "undefined"
  ) {
    throw new ExportUnsupportedError();
  }
  const api = `/api/r/safe/${slug}`;
  const step = (body: object) =>
    send(api, { method: "POST", body: JSON.stringify(body), signal });

  const started = (await (await step({ step: "start" })).json()) as StartResult;
  if (started.kind === "ready") return "ready";
  if (started.kind === "limit") return "limit";
  if (started.kind === "busy") return "elsewhere";
  const { id: job, blurs } = started.job;
  try {
    const parts = await paintVideo(
      slug,
      blurs,
      async (partNumber, bytes) => {
        const res = await send(`${api}?job=${job}&part=${partNumber}`, {
          method: "PUT",
          body: bytes,
          signal,
        });
        return (await res.json()) as { partNumber: number; etag: string };
      },
      onProgress,
      signal,
    );
    const poster = await paintPoster(slug, blurs, signal);
    if (poster) {
      await send(`${api}?job=${job}&file=poster`, {
        method: "PUT",
        body: poster,
        signal,
      });
    }
    await step({ step: "finish", job, parts });
    return "made";
  } catch (error) {
    if (error instanceof SupersededError) return "elsewhere";
    if (!signal.aborted) {
      await step({ step: "fail", job }).catch(() => undefined);
    }
    throw error;
  }
}

type SendPart = (
  partNumber: number,
  bytes: Uint8Array<ArrayBuffer>,
) => Promise<{ partNumber: number; etag: string }>;

async function paintVideo(
  slug: string,
  blurs: readonly RecordingBlur[],
  sendPart: SendPart,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
) {
  const input = new Input({
    source: new UrlSource(sourceUrl(slug, "video")),
    formats: ALL_FORMATS,
  });
  let output: Output | null = null;
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error("Recording has no video track");
    const audio = await input.getPrimaryAudioTrack();
    const [duration, stats] = await Promise.all([
      video.computeDuration(),
      video.computePacketStats(),
    ]);
    const width = video.displayWidth - (video.displayWidth % 2);
    const height = video.displayHeight - (video.displayHeight % 2);
    const bitrate = copyBitrate(width, height, stats.averageBitrate);
    if (!(await canEncodeVideo("avc", { width, height, bitrate }))) {
      throw new ExportUnsupportedError();
    }

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new ExportUnsupportedError();
    const paint = createBlurPainter();
    const edges = blurEdges(blurs);

    const writer = createPartWriter(sendPart, UPLOADS_AT_ONCE);
    output = new Output({
      // The index goes first, so the video starts without reading its end.
      format: new Mp4OutputFormat({ fastStart: "reserve" }),
      target: new StreamTarget(
        new WritableStream({
          write: ({ data, position }) => writer.write(data, position),
        }),
      ),
    });
    const videoOut = new CanvasSource(canvas, {
      codec: "avc",
      bitrate,
      latencyMode: "quality",
      keyFrameInterval: 2,
    });
    output.addVideoTrack(videoOut, {
      maximumPacketCount: stats.packetCount + edges.length + 1,
    });
    const sound = audio ? await copySound(output, audio) : null;
    await output.start();

    let end = 0;
    for await (const sample of new VideoSampleSink(video).samples()) {
      try {
        if (signal.aborted) throw signal.reason;
        const from = Math.max(0, sample.timestamp);
        const to = sample.timestamp + sample.duration;
        // A frame can be held for seconds, with a blur starting or ending meanwhile.
        for (const piece of splitAt(from, to, edges)) {
          sample.draw(ctx, 0, 0, video.displayWidth, video.displayHeight);
          paint(
            ctx,
            blurs,
            ((piece.from + piece.to) / 2) * 1000,
            sample.timestamp * 1000,
          );
          await videoOut.add(piece.from, piece.to - piece.from);
        }
        end = Math.max(end, to);
      } finally {
        sample.close();
      }
      await sound?.upTo(end);
      onProgress(Math.min(1, end / duration));
    }
    if (Math.abs(end - duration) > LENGTH_SLACK_SEC) {
      throw new Error(`The video ended at ${end} of ${duration} seconds`);
    }
    await sound?.upTo(Infinity);
    videoOut.close();
    sound?.close();
    await output.finalize();
    return await writer.finish();
  } catch (error) {
    if (output && output.state !== "finalized") {
      await output.cancel().catch(() => {});
    }
    throw error;
  } finally {
    input.dispose();
  }
}

async function copySound(output: Output, track: InputAudioTrack) {
  const [decoderConfig, stats] = await Promise.all([
    track.getDecoderConfig(),
    track.computePacketStats(),
  ]);
  if (!track.codec || !decoderConfig) throw new ExportUnsupportedError();
  const source = new EncodedAudioPacketSource(track.codec);
  output.addAudioTrack(source, { maximumPacketCount: stats.packetCount });
  const packets = new EncodedPacketSink(track).packets();
  let held: EncodedPacket | null = null;
  return {
    async upTo(seconds: number): Promise<void> {
      for (;;) {
        held ??= (await packets.next()).value ?? null;
        if (!held || held.timestamp > seconds) return;
        // Before zero is only what an encoder needs to start up.
        if (held.timestamp >= 0) await source.add(held, { decoderConfig });
        held = null;
      }
    },
    close: () => source.close(),
  };
}

async function paintPoster(
  slug: string,
  blurs: readonly RecordingBlur[],
  signal: AbortSignal,
): Promise<Blob | null> {
  const res = await fetch(sourceUrl(slug, "poster"), { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`poster: ${res.status}`);
  const image = await createImageBitmap(await res.blob());
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new ExportUnsupportedError();
  ctx.drawImage(image, 0, 0);
  const placed = blurs.flatMap((blur) => {
    const onPoster = blurOnPoster(blur);
    return onPoster
      ? [{ ...onPoster, runs: [], startMs: 0, endMs: Infinity }]
      : [];
  });
  createBlurPainter()(ctx, placed, 0);
  return canvas.convertToBlob({ type: "image/jpeg", quality: POSTER_QUALITY });
}
