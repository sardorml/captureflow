import { describe, expect, it } from "vitest";
import { createPartWriter, splitAt } from "./safe-copy-plan";

describe("splitAt", () => {
  it("cuts a held frame where a blur starts and ends", () => {
    expect(splitAt(0, 3, [1, 2])).toEqual([
      { from: 0, to: 1 },
      { from: 1, to: 2 },
      { from: 2, to: 3 },
    ]);
  });

  it("ignores edges outside the frame or right at its ends", () => {
    expect(splitAt(1, 2, [0, 1, 1.0001, 2, 5])).toEqual([{ from: 1, to: 2 }]);
  });
});

describe("createPartWriter", () => {
  const collect = (partBytes: number) => {
    const parts = new Map<number, Uint8Array>();
    const writer = createPartWriter(
      async (partNumber, bytes) => {
        parts.set(partNumber, bytes.slice());
        return { partNumber, etag: `e${partNumber}` };
      },
      2,
      partBytes,
    );
    const joined = () =>
      [...parts.keys()]
        .sort((a, b) => a - b)
        .flatMap((n) => [...parts.get(n)!]);
    return { writer, joined, parts };
  };

  it("puts the bytes back in order when the start is written last", async () => {
    const { writer, joined, parts } = collect(32);
    const file = Uint8Array.from({ length: 300 }, (_, i) => i % 251);
    await writer.write(file.subarray(0, 8), 0);
    // The index's space is skipped here and filled at the end.
    await writer.write(file.subarray(70, 180), 70);
    await writer.write(file.subarray(180), 180);
    expect(parts.size).toBeGreaterThan(0);
    await writer.write(file.subarray(70, 86), 70);
    await writer.write(file.subarray(8, 70), 8);
    const sent = await writer.finish();
    expect(sent.map((p) => p.partNumber)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    );
    expect(joined()).toEqual([...file]);
  });

  it("fails when a part can't be sent", async () => {
    const writer = createPartWriter(
      async () => {
        throw new Error("offline");
      },
      1,
      4,
    );
    await expect(
      (async () => {
        await writer.write(new Uint8Array(64), 0);
        await writer.finish();
      })(),
    ).rejects.toThrow("offline");
  });
});
