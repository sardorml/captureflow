// Its typings exist but are not in its package's "exports", so TypeScript does
// not find them. Only what the text reader of the recording editor uses.

declare module "tesseract-wasm" {
  export type TextItem = {
    rect: { left: number; top: number; right: number; bottom: number };
    text: string;
  };
  export type OCREngine = {
    loadModel(model: ArrayBuffer): void;
    loadImage(image: ImageData): void;
    clearImage(): void;
    getTextBoxes(unit: "line" | "word"): TextItem[];
  };
  export function createOCREngine(options: {
    wasmBinary: ArrayBuffer;
  }): Promise<OCREngine>;
  export function supportsFastBuild(): boolean;
}
