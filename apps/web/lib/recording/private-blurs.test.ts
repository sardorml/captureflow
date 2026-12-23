import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { join } from "node:path";
import { encode } from "jpeg-js";
import { beforeEach, describe, expect, it } from "vitest";
import { createD1Db } from "./db-d1";
import {
  finishHiding,
  hideOriginal,
  type OriginalEnv,
} from "./private-original";
import {
  coversAll,
  parseSafeCopy,
  viewerRecording,
  type SafeCopy,
} from "./safe-copy";
import {
  MAX_STARTS_PER_HOUR,
  deleteOriginal,
  failSafeCopy,
  finishSafeCopy,
  putSafePart,
  putSafePoster,
  runningJob,
  safeStatusOf,
  startSafeCopy,
} from "./safe-job";
import type { RecordingRow } from "./types";

const SLUG = "abcdefgh23";
const VIDEO = "videos/public1.mp4";
const POSTER = "posters/public1.jpg";
const THUMB = "posters/public1.thumb2.jpg";

const MIGRATIONS = join(import.meta.dirname, "../../migrations");
const SCHEMA = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(join(MIGRATIONS, name), "utf8"));

const box = {
  kind: "blur",
  id: "a",
  x: 0.1,
  y: 0.1,
  width: 0.2,
  height: 0.2,
  startMs: 0,
  endMs: 1000,
  strength: 50,
  radius: 0,
};

let sqlite: DatabaseSync;
let objects: Map<string, Uint8Array>;
let env: OriginalEnv;

function d1(): D1Database {
  const prepare = (sql: string, params: SQLInputValue[] = []) => ({
    bind: (...next: SQLInputValue[]) => prepare(sql, next),
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    run: async () => {
      const r = sqlite.prepare(sql).run(...params);
      return { meta: { changes: Number(r.changes) } };
    },
  });
  const batch = async (statements: { run(): Promise<unknown> }[]) => {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  };
  return { prepare, batch } as unknown as D1Database;
}

function bucket(): R2Bucket {
  const uploads = new Map<string, Map<number, Uint8Array>>();
  const bytes = (body: ArrayBuffer | Uint8Array) =>
    body instanceof Uint8Array ? new Uint8Array(body) : new Uint8Array(body);
  const upload = (key: string, uploadId: string) => ({
    uploadId,
    uploadPart: async (n: number, body: ArrayBuffer) => {
      const parts = uploads.get(uploadId);
      if (!parts) throw new Error("no such upload");
      parts.set(n, bytes(body));
      return { partNumber: n, etag: `e${n}` };
    },
    complete: async (parts: { partNumber: number }[]) => {
      const stored = uploads.get(uploadId);
      if (!stored) throw new Error("no such upload");
      const all = parts.flatMap((p) => [...stored.get(p.partNumber)!]);
      objects.set(key, new Uint8Array(all));
      uploads.delete(uploadId);
      return { size: all.length };
    },
    abort: async () => void uploads.delete(uploadId),
  });
  return {
    head: async (key: string) => {
      const body = objects.get(key);
      return body ? { size: body.length, httpMetadata: {} } : null;
    },
    get: async (
      key: string,
      { range }: { range: { offset: number; length: number } },
    ) => {
      const body = objects.get(key);
      return body
        ? {
            arrayBuffer: async () =>
              body.slice(range.offset, range.offset + range.length).buffer,
          }
        : null;
    },
    put: async (key: string, body: ArrayBuffer | Uint8Array) =>
      void objects.set(key, bytes(body)),
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) objects.delete(key);
    },
    list: async ({ prefix }: { prefix: string }) => ({
      objects: [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key })),
      truncated: false,
    }),
    createMultipartUpload: async (key: string) => {
      const id = `u${uploads.size}-${key}`;
      uploads.set(id, new Map());
      return upload(key, id);
    },
    resumeMultipartUpload: upload,
  } as unknown as R2Bucket;
}

const text = (value: string) => new TextEncoder().encode(value);
const read = (key: string | null) =>
  key && objects.has(key) ? new TextDecoder().decode(objects.get(key)) : null;

const row = async (): Promise<RecordingRow> =>
  (await createD1Db(env.DB).getRecording(SLUG))!;

function save(blurs: object[]) {
  sqlite
    .prepare(
      `UPDATE recordings SET config_json = ?, hide_due_at = COALESCE(hide_due_at, 0)`,
    )
    .run(JSON.stringify({ blurs }));
}

const jpeg = new Uint8Array(
  encode({ width: 64, height: 36, data: new Uint8Array(64 * 36 * 4) }, 90).data,
);

async function makeCopy(contents = "COPY"): Promise<SafeCopy> {
  const started = await startSafeCopy(env, await row());
  if (started.kind !== "started") throw new Error(started.kind);
  const job = runningJob(await row(), started.job.id)!;
  const part = await putSafePart(
    env,
    await row(),
    job,
    1,
    text(contents).buffer as ArrayBuffer,
  );
  await putSafePoster(env, job, jpeg.buffer as ArrayBuffer);
  expect(await finishSafeCopy(env, await row(), job, [part!])).toBe(true);
  return parseSafeCopy((await row()).safeCopyJson)!;
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const sql of SCHEMA) sqlite.exec(sql);
  sqlite
    .prepare(
      `INSERT INTO recordings (slug, device_id, storage_key, poster_key, poster_thumb_key,
         size_bytes, duration_ms, source, preset, state, visibility, created_at,
         last_viewed_at, user_id)
       VALUES (?, 'device', ?, ?, ?, 8, 1000, 'instant', 'recording', 'ready',
         'public', 1, 1, 'owner')`,
    )
    .run(SLUG, VIDEO, POSTER, THUMB);
  objects = new Map([
    [VIDEO, text("ORIGINAL")],
    [POSTER, text("ORIGINAL")],
    [THUMB, text("ORIGINAL")],
  ]);
  env = { DB: d1(), BUCKET: bucket() };
});

describe("hideOriginal", () => {
  it("moves the original away from every address viewers had", async () => {
    save([box]);
    await hideOriginal(env, SLUG);
    const moved = await row();
    expect(moved.sourceKey).toMatch(/^originals\//);
    expect(moved.posterKey).toMatch(/^originals\//);
    expect(moved.posterThumbKey).toMatch(/^originals\//);
    expect(read(moved.sourceKey)).toBe("ORIGINAL");
    for (const key of [VIDEO, POSTER, THUMB]) {
      expect(objects.has(key)).toBe(false);
    }
    expect(moved.storageKey).toBe(VIDEO);
    expect(moved.hideDueAt).toBeNull();
    expect(sqlite.prepare("SELECT * FROM stale_media").all()).toEqual([]);
  });

  it("leaves a recording with only highlights where it is", async () => {
    save([{ ...box, kind: "highlight" }]);
    await hideOriginal(env, SLUG);
    expect((await row()).sourceKey).toBeNull();
    expect(read(VIDEO)).toBe("ORIGINAL");
  });

  it("keeps the original and tries again when storage fails", async () => {
    save([box]);
    const put = env.BUCKET.put;
    env.BUCKET.put = async () => {
      throw new Error("storage is down");
    };
    await hideOriginal(env, SLUG);
    expect((await row()).sourceKey).toBeNull();
    expect(read(VIDEO)).toBe("ORIGINAL");
    env.BUCKET.put = put;
    sqlite.exec("UPDATE recordings SET hide_due_at = 0");
    await finishHiding(env);
    expect(objects.has(VIDEO)).toBe(false);
  });

  it("deletes a copy at once when a new blur is not in it", async () => {
    save([box]);
    await hideOriginal(env, SLUG);
    const copy = await makeCopy();
    save([box, { ...box, id: "b", x: 0.6 }]);
    await hideOriginal(env, SLUG);
    expect((await row()).safeCopyJson).toBeNull();
    expect(objects.has(copy.key)).toBe(false);
    expect(objects.has(copy.posterKey!)).toBe(false);
  });

  it("keeps a copy that hides more than is asked now", async () => {
    save([box, { ...box, id: "b", x: 0.6 }]);
    await hideOriginal(env, SLUG);
    const copy = await makeCopy();
    save([box]);
    await hideOriginal(env, SLUG);
    expect(read(copy.key)).toBe("COPY");
    expect(safeStatusOf(await row()).state).toBe("outdated");
  });
});

describe("viewerRecording", () => {
  it("is nothing until a copy is ready, then the copy, then the original", async () => {
    save([box]);
    expect(viewerRecording(await row())).toBeNull();
    await hideOriginal(env, SLUG);
    expect(viewerRecording(await row())).toBeNull();

    const copy = await makeCopy();
    const shown = viewerRecording(await row())!;
    expect(shown.sourceKey).toBe(copy.key);
    expect(shown.posterKey).toBe(copy.posterKey);
    expect(shown.posterThumbKey).toBe(copy.thumbKey);
    expect(shown.posterBlur).toBeNull();
    expect(JSON.parse(shown.configJson!).blurs).toEqual([]);

    save([]);
    expect(read(viewerRecording(await row())!.sourceKey)).toBe("ORIGINAL");
  });
});

describe("coversAll", () => {
  const blurs = (...list: object[]) =>
    parseSafeCopy(JSON.stringify({ key: "k", blurs: list }))!.blurs;
  const painted = blurs(box);

  it.each([
    ["moved", { x: 0.3 }],
    ["made bigger", { width: 0.5 }],
    ["made longer", { endMs: 1500 }],
    ["made stronger", { strength: 90 }],
    ["filled", { filled: true }],
    [
      "given a track",
      {
        runs: [
          {
            fromMs: 0,
            atMs: 0,
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.2,
            path: [0, 10000, 10000, 500, 10000, 20000],
            lost: [],
            twins: [],
          },
        ],
      },
    ],
  ])("is false for one %s", (_name, change) => {
    const next = blurs({ ...box, ...change });
    expect(next).not.toEqual(painted);
    expect(coversAll(painted, next)).toBe(false);
  });

  it("is true for one made smaller, shorter or weaker, or removed", () => {
    expect(coversAll(painted, blurs({ ...box, width: 0.1 }))).toBe(true);
    expect(coversAll(painted, blurs({ ...box, endMs: 500 }))).toBe(true);
    expect(coversAll(painted, blurs({ ...box, strength: 20 }))).toBe(true);
    expect(coversAll(painted, [])).toBe(true);
  });
});

describe("making the copy", () => {
  beforeEach(async () => {
    save([box]);
    await hideOriginal(env, SLUG);
  });

  it("does not count toward the recording's size", async () => {
    await makeCopy("A LONGER COPY");
    expect((await row()).sizeBytes).toBe(8);
  });

  it("keeps only the latest copy", async () => {
    const first = await makeCopy();
    save([{ ...box, strength: 20 }]);
    const second = await makeCopy();
    await finishHiding(env);
    expect(objects.has(first.key)).toBe(false);
    expect(read(second.key)).toBe("COPY");
  });

  it("refuses the parts of a job another one took over", async () => {
    const first = await startSafeCopy(env, await row());
    const second = await startSafeCopy(env, await row());
    if (first.kind !== "started" || second.kind !== "started") {
      throw new Error("not started");
    }
    expect(runningJob(await row(), first.job.id)).toBeNull();
    expect(runningJob(await row(), second.job.id)).not.toBeNull();
  });

  it("stops after too many in an hour, and starts again later", async () => {
    for (let i = 0; i < MAX_STARTS_PER_HOUR; i++) {
      expect((await startSafeCopy(env, await row())).kind).toBe("started");
    }
    expect((await startSafeCopy(env, await row())).kind).toBe("limit");
    const later = Date.now() + 61 * 60 * 1000;
    expect((await startSafeCopy(env, await row(), later)).kind).toBe("started");
  });

  it("stays on processing after a failure, and can be tried again", async () => {
    const started = await startSafeCopy(env, await row());
    if (started.kind !== "started") throw new Error(started.kind);
    await failSafeCopy(
      env,
      await row(),
      runningJob(await row(), started.job.id)!,
    );
    expect(safeStatusOf(await row())).toEqual({
      state: "processing",
      failed: true,
    });
    await makeCopy();
    expect(safeStatusOf(await row())).toEqual({
      state: "ready",
      failed: false,
    });
  });

  it("has nothing to make once it is up to date", async () => {
    await makeCopy();
    expect((await startSafeCopy(env, await row())).kind).toBe("ready");
  });
});

describe("deleteOriginal", () => {
  beforeEach(async () => {
    save([box, { ...box, id: "h", kind: "highlight" }]);
    await hideOriginal(env, SLUG);
  });

  it("refuses until an up-to-date copy is ready", async () => {
    expect(await deleteOriginal(env, await row())).toBe(false);
    await makeCopy();
    save([{ ...box, strength: 20 }]);
    expect(await deleteOriginal(env, await row())).toBe(false);
    expect(read((await row()).sourceKey)).toBe("ORIGINAL");
  });

  it("leaves the copy as the only video, with its blurs gone from the settings", async () => {
    const copy = await makeCopy();
    expect(await deleteOriginal(env, await row())).toBe(true);
    const after = await row();
    expect(after.sourceKey).toBe(copy.key);
    expect(after.originalDeletedAt).not.toBeNull();
    expect(JSON.parse(after.configJson!).blurs).toMatchObject([
      { kind: "highlight" },
    ]);
    expect([...objects.keys()].sort()).toEqual(
      [copy.key, copy.posterKey, copy.thumbKey].sort(),
    );
    expect(viewerRecording(after)!.sourceKey).toBe(copy.key);
  });

  it("can hide more later, which moves the painted video", async () => {
    const copy = await makeCopy();
    await deleteOriginal(env, await row());
    save([{ ...box, id: "new", x: 0.6 }]);
    expect(viewerRecording(await row())).toBeNull();
    await hideOriginal(env, SLUG);
    expect(objects.has(copy.key)).toBe(false);
    expect(read((await row()).sourceKey)).toBe("COPY");
  });
});
