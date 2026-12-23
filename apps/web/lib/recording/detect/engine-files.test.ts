import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(__dirname, "../../..");
const read = (path: string): Buffer => readFileSync(join(ROOT, path));

it("serves the engine files of the installed text recognition", () => {
  const { version } = JSON.parse(
    read("node_modules/tesseract-wasm/package.json").toString(),
  );
  for (const name of ["tesseract-core", "tesseract-core-fallback"]) {
    const served = read(`public/ocr/${name}-${version}.wasm`);
    const packaged = read(`node_modules/tesseract-wasm/dist/${name}.wasm`);
    expect(served.equals(packaged)).toBe(true);
  }
});
