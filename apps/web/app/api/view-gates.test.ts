import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { sealMediaLink } from "@/lib/media-link";
import { normalizeBlurs } from "@/lib/recording/blurs";

const getRecording = vi.fn();
const getScreenshot = vi.fn();
const recordingSession = vi.fn();
const screenshotSession = vi.fn();

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: "session=1" }),
}));
vi.mock("@/lib/recording/db", () => ({
  getRecording: (...a: unknown[]) => getRecording(...a),
  listComments: async () => [{ id: "c1" }],
  listReactions: async () => [{ id: "r1" }],
  countComments: async () => 0,
  countReactions: async () => 0,
  addComment: async (c: object) => ({ id: "c2", ...c }),
  addReaction: async (r: object) => ({ id: "r2", ...r }),
  updateRecording: vi.fn(),
  getTranscript: async () => ({
    slug: SLUG,
    status: "ready",
    language: "en-US",
    partCount: 1,
    autoJson: JSON.stringify({
      version: 1,
      language: "en-US",
      segments: [{ id: "s1", startMs: 0, endMs: 1000, text: "hi" }],
    }),
    editedJson: null,
    error: null,
    createdAt: 1,
    updatedAt: 1,
  }),
}));
vi.mock("@/lib/recording/verify-session", () => ({
  verifySessionOrNull: (...a: unknown[]) => recordingSession(...a),
}));
const stored = (key: string) => ({
  body: key,
  size: key.length,
  httpMetadata: {},
  writeHttpMetadata: () => {},
  arrayBuffer: async () => new TextEncoder().encode(key).buffer,
});
const env = {
  DB: {},
  BETTER_AUTH_SECRET: "secret",
  BUCKET: {
    get: async (key: string) => stored(key),
    head: async (key: string) => stored(key),
  },
};
vi.mock("@/lib/recording/cf-env", () => ({
  getCloudflareEnv: async () => env,
}));
vi.mock("@/lib/cf-env", () => ({
  getAppWebEnv: async () => env,
  getInjectedEnv: () => env,
  runInBackground: async () => {},
}));
vi.mock("@/lib/screenshot/db", () => ({
  getScreenshot: (...a: unknown[]) => getScreenshot(...a),
}));
vi.mock("@/lib/screenshot/r2", () => ({
  getScreenshotBody: async () => ({ body: "png", size: 3 }),
}));
vi.mock("@/lib/screenshot/verify-session", () => ({
  verifySessionOrNull: (...a: unknown[]) => screenshotSession(...a),
}));

const comments = await import("./r/comments/route");
const reactions = await import("./r/reactions/route");
const summary = await import("./r/summary-chapters/[id]/route");
const transcript = await import("./r/transcript/[id]/route");
const captions = await import("./r/transcript/[id]/captions/route");
const recordingDownload = await import("./r/download/route");
const source = await import("./r/source/[id]/route");
const safe = await import("./r/safe/[id]/route");
const og = await import("./r/og/[slug]/route");
const state = await import("./r/state/route");
const waveformAudio = await import("./r/waveform/[id]/audio/route");
const sealed = await import("./r/m/[token]/route");
const media = await import("./r/media/[...key]/route");
const selfHostedMedia = await import("../media/[...key]/route");
const screenshotDownload = await import("./s/download/route");

const SLUG = "abcdefgh23";
const BY_ID = { params: Promise.resolve({ id: SLUG }) };
const OWNER = { userId: "owner", workspaceIds: ["ws"], name: "O", email: "o" };
const MEMBER = {
  userId: "member",
  workspaceIds: ["ws"],
  name: "M",
  email: "m",
};
const STRANGER = { userId: "x", workspaceIds: [], name: "X", email: "x" };

function recording(visibility: string) {
  return {
    slug: SLUG,
    state: "ready",
    visibility,
    userId: "owner",
    workspaceId: "ws",
    storageKey: "videos/plain.mp4",
    durationMs: 10_000,
    summaryChaptersJson: null,
    captureJson: null,
  };
}

function req(path: string, body?: object): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
  });
}

const reads = [
  ["comments", () => comments.GET(req(`/api/r/comments?slug=${SLUG}`))],
  ["reactions", () => reactions.GET(req(`/api/r/reactions?slug=${SLUG}`))],
  ["summary", () => summary.GET(new Request("http://localhost"), BY_ID)],
  ["transcript", () => transcript.GET(new Request("http://localhost"), BY_ID)],
  ["captions", () => captions.GET(new Request("http://localhost"), BY_ID)],
  [
    "download",
    () => recordingDownload.GET(req(`/api/r/download?slug=${SLUG}`)),
  ],
] as const;

const writes = [
  [
    "comment",
    () => comments.POST(req(`/api/r/comments?slug=${SLUG}`, { body: "hi" })),
  ],
  [
    "reaction",
    () =>
      reactions.POST(
        req(`/api/r/reactions?slug=${SLUG}`, { emoji: "👍", timestampMs: 0 }),
      ),
  ],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(reads)("GET %s", (_name, call) => {
  it("serves a public recording to anyone", async () => {
    getRecording.mockResolvedValue(recording("public"));
    recordingSession.mockResolvedValue(null);
    expect((await call()).status).toBe(200);
  });

  it("hides a private recording from a signed-out visitor", async () => {
    getRecording.mockResolvedValue(recording("private"));
    recordingSession.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
  });

  it("hides a private recording from a workspace member", async () => {
    getRecording.mockResolvedValue(recording("private"));
    recordingSession.mockResolvedValue(MEMBER);
    expect((await call()).status).toBe(404);
  });

  it("serves a private recording to its owner", async () => {
    getRecording.mockResolvedValue(recording("private"));
    recordingSession.mockResolvedValue(OWNER);
    expect((await call()).status).toBe(200);
  });

  it("hides a workspace recording from someone outside it", async () => {
    getRecording.mockResolvedValue(recording("workspace"));
    recordingSession.mockResolvedValue(STRANGER);
    expect((await call()).status).toBe(404);
  });

  it("serves a workspace recording to a member", async () => {
    getRecording.mockResolvedValue(recording("workspace"));
    recordingSession.mockResolvedValue(MEMBER);
    expect((await call()).status).toBe(200);
  });

  it("answers 404 for a recording that doesn't exist", async () => {
    getRecording.mockResolvedValue(null);
    recordingSession.mockResolvedValue(OWNER);
    expect((await call()).status).toBe(404);
  });
});

describe.each(writes)("POST %s", (_name, call) => {
  it("requires sign-in", async () => {
    getRecording.mockResolvedValue(recording("public"));
    recordingSession.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
  });

  it("rejects a signed-in user who can't view the recording", async () => {
    getRecording.mockResolvedValue(recording("private"));
    recordingSession.mockResolvedValue(STRANGER);
    expect((await call()).status).toBe(404);
  });

  it("accepts a workspace member on a workspace recording", async () => {
    getRecording.mockResolvedValue(recording("workspace"));
    recordingSession.mockResolvedValue(MEMBER);
    expect((await call()).status).toBe(200);
  });
});

/*
 * Every route that serves a recording's picture, against storage whose objects
 * name themselves, so an answer that has the original in it gives itself away.
 */
describe("a blurred recording", () => {
  const blur = {
    id: "a",
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    startMs: 0,
    endMs: 1000,
    strength: 50,
  };
  const copy = {
    key: "videos/copy.mp4",
    sizeBytes: 4,
    posterKey: "posters/copy.jpg",
    thumbKey: "posters/copy.thumb2.jpg",
    blurs: normalizeBlurs([blur]),
  };
  const blurred = (over: object = {}) => ({
    ...recording("public"),
    storageKey: "videos/old.mp4",
    sourceKey: "originals/o1.mp4",
    posterKey: "originals/o1.jpg",
    posterThumbKey: "originals/o1.thumb2.jpg",
    posterBlur: "data:original",
    webcamStorageKey: null,
    webcamState: "none",
    sizeBytes: 8,
    width: 64,
    height: 36,
    configJson: JSON.stringify({ blurs: [blur], background: "#ffffff" }),
    safeCopyJson: null,
    safeJobJson: null,
    ...over,
  });

  const routes = {
    download: () => recordingDownload.GET(req(`/api/r/download?slug=${SLUG}`)),
    "source video": () => source.GET(req(`/api/r/source/${SLUG}`), BY_ID),
    "source poster": () =>
      source.GET(req(`/api/r/source/${SLUG}?file=poster`), BY_ID),
    "source thumb": () =>
      source.GET(req(`/api/r/source/${SLUG}?file=thumb`), BY_ID),
    "preview image": () =>
      og.GET(req(`/api/r/og/${SLUG}?v=1`), {
        params: Promise.resolve({ slug: SLUG }),
      }),
    "waveform audio": () =>
      waveformAudio.GET(req(`/api/r/waveform/${SLUG}/audio`), BY_ID),
    "copy status": () => safe.GET(req(`/api/r/safe/${SLUG}`), BY_ID),
    state: () => state.GET(req(`/api/r/state?slug=${SLUG}`)),
    "sealed link": async () =>
      sealed.GET(req("/api/r/m/x"), {
        params: Promise.resolve({
          token: await sealMediaLink("secret", "originals/o1.mp4"),
        }),
      }),
    "local media": () =>
      media.GET(req("/api/r/media/originals/o1.mp4"), {
        params: Promise.resolve({ key: ["originals", "o1.mp4"] }),
      }),
    "self-hosted media": () =>
      selfHostedMedia.GET(req("/media/originals/o1.mp4"), {
        params: Promise.resolve({ key: ["originals", "o1.mp4"] }),
      }),
  };
  const outsiders = [
    ["a signed-out visitor", null],
    ["a signed-in stranger", STRANGER],
    ["a workspace member", MEMBER],
  ] as const;
  const cases = Object.entries(routes).flatMap(([name, call]) =>
    outsiders.map(([who, visitor]) => [name, who, call, visitor] as const),
  );

  describe.each([
    ["without a copy", {}],
    ["with a copy", { safeCopyJson: JSON.stringify(copy) }],
    [
      "with a copy that misses a blur",
      {
        safeCopyJson: JSON.stringify({
          ...copy,
          blurs: normalizeBlurs([{ ...blur, id: "other" }]),
        }),
      },
    ],
  ])("%s", (_name, over) => {
    it.each(cases)(
      "%s never gives the original to %s",
      async (_r, _w, call, visitor) => {
        getRecording.mockResolvedValue(blurred(over));
        recordingSession.mockResolvedValue(visitor);
        const res = await call();
        expect(await res.text()).not.toContain("originals/");
      },
    );
  });

  it("downloads as the copy, for its owner too", async () => {
    getRecording.mockResolvedValue(
      blurred({ safeCopyJson: JSON.stringify(copy) }),
    );
    for (const visitor of [null, OWNER]) {
      recordingSession.mockResolvedValue(visitor);
      const res = await routes.download();
      expect(await res.text()).toBe("videos/copy.mp4");
    }
  });

  it("has no download until the copy is ready", async () => {
    getRecording.mockResolvedValue(blurred());
    recordingSession.mockResolvedValue(null);
    expect((await routes.download()).status).toBe(409);
    expect(await (await routes.state()).json()).toMatchObject({
      processing: true,
    });
  });

  it("gives its owner the original to edit", async () => {
    getRecording.mockResolvedValue(blurred());
    recordingSession.mockResolvedValue(OWNER);
    const res = await routes["source video"]();
    expect(await res.text()).toBe("originals/o1.mp4");
  });

  it("lets only its owner make the copy", async () => {
    getRecording.mockResolvedValue(blurred());
    for (const visitor of [null, STRANGER, MEMBER]) {
      recordingSession.mockResolvedValue(visitor);
      const res = await safe.POST(
        req(`/api/r/safe/${SLUG}`, { step: "start" }),
        BY_ID,
      );
      expect(res.status).toBe(404);
    }
  });

  it("is served again to those who may view it once no blur is left", async () => {
    const plain = { configJson: null };
    getRecording.mockResolvedValue(blurred(plain));
    recordingSession.mockResolvedValue(null);
    expect((await routes["source video"]()).status).toBe(200);
    getRecording.mockResolvedValue(
      blurred({ ...plain, visibility: "private" }),
    );
    expect((await routes["source video"]()).status).toBe(404);
  });

  it("downloads as it is when the boxes are only highlights", async () => {
    getRecording.mockResolvedValue({
      ...recording("public"),
      storageKey: "videos/old.mp4",
      configJson: JSON.stringify({ blurs: [{ ...blur, kind: "highlight" }] }),
    });
    recordingSession.mockResolvedValue(null);
    expect(await (await routes.download()).text()).toBe("videos/old.mp4");
  });
});

describe("GET screenshot download", () => {
  const call = () => screenshotDownload.GET(req(`/api/s/download?id=${SLUG}`));
  const screenshot = (visibility: string) => ({
    id: SLUG,
    state: "ready",
    visibility,
    userId: "owner",
    workspaceId: "ws",
  });

  it("serves a public screenshot to anyone", async () => {
    getScreenshot.mockResolvedValue(screenshot("public"));
    screenshotSession.mockResolvedValue(null);
    expect((await call()).status).toBe(200);
  });

  it("hides a private screenshot from a signed-out visitor", async () => {
    getScreenshot.mockResolvedValue(screenshot("private"));
    screenshotSession.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
  });

  it("hides a workspace screenshot from someone outside it", async () => {
    getScreenshot.mockResolvedValue(screenshot("workspace"));
    screenshotSession.mockResolvedValue(STRANGER);
    expect((await call()).status).toBe(404);
  });

  it("serves a private screenshot to its owner", async () => {
    getScreenshot.mockResolvedValue(screenshot("private"));
    screenshotSession.mockResolvedValue(OWNER);
    expect((await call()).status).toBe(200);
  });
});
