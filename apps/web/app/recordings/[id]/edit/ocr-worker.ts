import {
  createOCREngine,
  supportsFastBuild,
  type OCREngine,
} from "tesseract-wasm";
import type { Word } from "@/lib/recording/detect/text";

export type OcrRequest = {
  id: number;
  // `scale` is how many of its pixels make one of the frame, from `top` down.
  image: ImageData;
  top: number;
  scale: number;
};
export type OcrReply =
  | { id: number; words: Word[] }
  | { id: number; words: null };

// The engine prints something for every image it is given.
console.log = console.warn = () => {};

let engine: Promise<OCREngine> | null = null;

// Copies of the engine's own files, see public/ocr/README.txt.
const load = async (file: string): Promise<Response> => {
  const res = await fetch(new URL(`/ocr/${file}`, self.location.origin));
  if (!res.ok) throw new Error(`Text recognition did not load: ${res.status}`);
  return res;
};

// Both come from this site, and only once something is to be detected.
async function createEngine(): Promise<OCREngine> {
  const [wasm, model] = await Promise.all([
    load(
      supportsFastBuild()
        ? "tesseract-core-0.11.0.wasm"
        : "tesseract-core-fallback-0.11.0.wasm",
    ).then((res) => res.arrayBuffer()),
    load("eng.bin").then((res) =>
      new Response(
        res.body!.pipeThrough(new DecompressionStream("gzip")),
      ).arrayBuffer(),
    ),
  ]);
  const created = await createOCREngine({ wasmBinary: wasm });
  created.loadModel(model);
  return created;
}

self.onmessage = async (e: MessageEvent<OcrRequest>): Promise<void> => {
  const { id, image, top, scale } = e.data;
  const reply = (message: OcrReply): void => self.postMessage(message);
  try {
    engine ??= createEngine();
    const ocr = await engine;
    ocr.loadImage(image);
    const words = ocr.getTextBoxes("word").map(({ text, rect }) => ({
      text,
      x: rect.left / scale,
      y: top + rect.top / scale,
      width: (rect.right - rect.left) / scale,
      height: (rect.bottom - rect.top) / scale,
    }));
    ocr.clearImage();
    reply({ id, words });
  } catch {
    // What was being read is no part of any message.
    reply({ id, words: null });
  }
};
