import { NextRequest, NextResponse } from "next/server";
import { runInBackground } from "@/lib/cf-env";
import { callerOwns } from "@/lib/recording/caller";
import { getRecording } from "@/lib/recording/db";
import { originalEnv } from "@/lib/recording/private-media";
import {
  hideOriginal,
  sweepStaleMedia,
  type OriginalEnv,
} from "@/lib/recording/private-original";
import {
  failSafeCopy,
  finishSafeCopy,
  putSafePart,
  putSafePoster,
  runningJob,
  safeStatusOf,
  startSafeCopy,
} from "@/lib/recording/safe-job";
import { SAFE_PART_BYTES } from "@/lib/recording/safe-copy-plan";
import { isValidSlug } from "@/lib/recording/slug";
import type { RecordingRow } from "@/lib/recording/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const fail = (code: string, status: number) =>
  NextResponse.json({ error: code }, { status });

async function owned(
  req: NextRequest,
  { params }: Params,
): Promise<{ row: RecordingRow; env: OriginalEnv } | NextResponse> {
  const { id } = await params;
  const row = isValidSlug(id) ? await getRecording(id) : null;
  if (!row || row.state !== "ready" || !(await callerOwns(req, row))) {
    return fail("not_found", 404);
  }
  const env = await originalEnv();
  return env ? { row, env } : fail("unavailable", 503);
}

// How the blurred copy of the owner's recording is doing.
export async function GET(req: NextRequest, ctx: Params) {
  const found = await owned(req, ctx);
  if (found instanceof NextResponse) return found;
  return NextResponse.json(safeStatusOf(found.row));
}

type Step =
  | { step: "start" }
  | { step: "fail"; job: string }
  | {
      step: "finish";
      job: string;
      parts: { partNumber: number; etag: string }[];
    };

function hydrateStep(body: unknown): Step | null {
  if (!body || typeof body !== "object") return null;
  const { step, job, parts } = body as Record<string, unknown>;
  if (step === "start") return { step };
  if (typeof job !== "string") return null;
  if (step === "fail") return { step, job };
  if (step !== "finish" || !Array.isArray(parts) || parts.length === 0) {
    return null;
  }
  const clean = parts.map((part) => ({
    partNumber: Number(part?.partNumber),
    etag: String(part?.etag ?? ""),
  }));
  return clean.every((p) => Number.isInteger(p.partNumber) && p.etag)
    ? { step, job, parts: clean }
    : null;
}

export async function POST(req: NextRequest, ctx: Params) {
  const found = await owned(req, ctx);
  if (found instanceof NextResponse) return found;
  const { row, env } = found;
  const body = hydrateStep(await req.json().catch(() => null));
  if (!body) return fail("invalid_body", 400);

  if (body.step === "start") {
    await runInBackground(hideOriginal(env, row.slug));
    return NextResponse.json(await startSafeCopy(env, row));
  }
  const job = runningJob(row, body.job);
  if (!job) return fail("superseded", 409);
  if (body.step === "fail") {
    await failSafeCopy(env, row, job);
    return NextResponse.json({ ok: true });
  }
  try {
    if (!(await finishSafeCopy(env, row, job, body.parts))) {
      return fail("superseded", 409);
    }
  } catch (err) {
    console.error(`[safe-copy] ${row.slug} not finished:`, err);
    await failSafeCopy(env, row, job);
    return fail("failed", 500);
  }
  await runInBackground(sweepStaleMedia(env));
  return NextResponse.json({ ok: true });
}

export async function PUT(req: NextRequest, ctx: Params) {
  const found = await owned(req, ctx);
  if (found instanceof NextResponse) return found;
  const { row, env } = found;
  const query = req.nextUrl.searchParams;
  const job = runningJob(row, query.get("job") ?? "");
  if (!job) return fail("superseded", 409);
  if (Number(req.headers.get("content-length")) > SAFE_PART_BYTES) {
    return fail("too_large", 413);
  }
  const body = await req.arrayBuffer();
  if (query.get("file") === "poster") {
    return (await putSafePoster(env, job, body))
      ? NextResponse.json({ ok: true })
      : fail("invalid_poster", 400);
  }
  const part = await putSafePart(
    env,
    row,
    job,
    Number(query.get("part")),
    body,
  );
  return part ? NextResponse.json(part) : fail("invalid_part", 400);
}
