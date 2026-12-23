import { EDGE_SLACK_MS, type RecordingBlur } from "./blurs";

// The numbers behind making a blurred copy (app/r/[id]/make-safe-copy.ts).
export const SAFE_PART_BYTES = 8 * 1024 * 1024;

const FPS = 30;
// Small text needs far more than the usual web rate to come through again.
const MAX_BITS_PER_PIXEL = 0.2;
const MIN_BITS_PER_PIXEL = 0.08;

export function copyBitrate(
  width: number,
  height: number,
  originalBitrate: number,
): number {
  const perBit = width * height * FPS;
  return Math.round(
    Math.min(
      perBit * MAX_BITS_PER_PIXEL,
      Math.max(perBit * MIN_BITS_PER_PIXEL, originalBitrate * 2),
    ),
  );
}

// The seconds at which some blur appears or goes, in order.
export function blurEdges(blurs: readonly RecordingBlur[]): number[] {
  const edges = blurs.flatMap((blur) => [
    (blur.startMs - EDGE_SLACK_MS) / 1000,
    (blur.endMs + EDGE_SLACK_MS) / 1000,
  ]);
  return [...new Set(edges)].sort((a, b) => a - b);
}

export type Piece = { from: number; to: number };

// Shorter than this, a piece would share its frame's time in the file.
const MIN_PIECE_SEC = 0.002;

export function splitAt(
  from: number,
  to: number,
  edges: readonly number[],
): Piece[] {
  const pieces: Piece[] = [];
  let at = from;
  for (const edge of edges) {
    if (edge - at < MIN_PIECE_SEC || to - edge < MIN_PIECE_SEC) continue;
    pieces.push({ from: at, to: edge });
    at = edge;
  }
  if (to > at) pieces.push({ from: at, to });
  return pieces;
}

type SentPart = { partNumber: number; etag: string };

/*
 * Turns the muxer's writes into equal upload parts. It leaves a gap at the
 * start for the index and fills it in last, so the parts up to the first byte
 * after the gap wait for the end; the rest go out once they are full.
 */
export function createPartWriter(
  send: (
    partNumber: number,
    bytes: Uint8Array<ArrayBuffer>,
  ) => Promise<SentPart>,
  atOnce: number,
  partBytes = SAFE_PART_BYTES,
) {
  const open = new Map<number, Uint8Array<ArrayBuffer>>();
  const sent: SentPart[] = [];
  const sending = new Set<Promise<void>>();
  let failure: unknown = null;
  let size = 0;
  let held = 0;
  let gone = -1;

  const dispatch = async (index: number): Promise<void> => {
    const bytes = open.get(index) ?? new Uint8Array(partBytes);
    open.delete(index);
    const length = Math.min(partBytes, size - index * partBytes);
    const task = send(index + 1, bytes.subarray(0, length)).then(
      (part) => void sent.push(part),
      (error: unknown) => void (failure ??= error),
    );
    sending.add(task);
    void task.then(() => sending.delete(task));
    if (sending.size >= atOnce) await Promise.race(sending);
    if (failure) throw failure;
  };

  return {
    async write(data: Uint8Array, position: number): Promise<void> {
      if (failure) throw failure;
      if (position > size && held === 0) {
        held = Math.floor((position + 16) / partBytes);
      }
      for (let done = 0; done < data.byteLength; ) {
        const index = Math.floor((position + done) / partBytes);
        const offset = position + done - index * partBytes;
        const length = Math.min(partBytes - offset, data.byteLength - done);
        if (index > held && index <= gone) {
          throw new Error("A part was written to after it was sent");
        }
        let part = open.get(index);
        if (!part) open.set(index, (part = new Uint8Array(partBytes)));
        part.set(data.subarray(done, done + length), offset);
        done += length;
      }
      size = Math.max(size, position + data.byteLength);
      for (
        let next = Math.max(gone, held) + 1;
        (next + 1) * partBytes <= size;
        next++
      ) {
        gone = next;
        await dispatch(next);
      }
    },
    async finish(): Promise<SentPart[]> {
      const count = Math.ceil(size / partBytes);
      for (let index = 0; index < count; index++) {
        if (index <= held || index > gone) await dispatch(index);
      }
      await Promise.all(sending);
      if (failure) throw failure;
      return sent.sort((a, b) => a.partNumber - b.partNumber);
    },
  };
}
