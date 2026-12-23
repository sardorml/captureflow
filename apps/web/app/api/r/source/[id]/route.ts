import { NextRequest, NextResponse } from "next/server";
import { getCloudflareEnv } from "@/lib/recording/cf-env";
import { callerUserId } from "@/lib/recording/caller";
import { getRecording } from "@/lib/recording/db";
import {
  hidesOriginal,
  sourceFileKey,
  type SourceFile,
} from "@/lib/recording/safe-copy";
import { isValidSlug } from "@/lib/recording/slug";
import { verifySessionOrNull } from "@/lib/recording/verify-session";
import { serveObject } from "@/lib/serve-object";
import { canViewResource } from "@/lib/visibility";

export const dynamic = "force-dynamic";

const FILES = new Set<SourceFile>(["video", "poster", "thumb"]);
const isSourceFile = (value: string): value is SourceFile =>
  FILES.has(value as SourceFile);

/*
 * A recording's own files, checked on every request rather than by a link that
 * keeps working: its owner always, and viewers only while no blur hides
 * anything, as after the last one was removed.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const file = req.nextUrl.searchParams.get("file") ?? "video";
  const notFound = () => new NextResponse("Not found", { status: 404 });
  if (!isValidSlug(id) || !isSourceFile(file)) return notFound();
  const row = await getRecording(id);
  if (!row || row.state !== "ready") return notFound();

  if (hidesOriginal(row.configJson)) {
    const caller = await callerUserId(req);
    if (!caller || caller !== row.userId) return notFound();
  } else if (row.visibility !== "public") {
    const visitor = await verifySessionOrNull(req.headers.get("cookie"));
    if (!canViewResource(visitor, row)) return notFound();
  }

  const key = sourceFileKey(row, file);
  if (!key) return notFound();
  const env = await getCloudflareEnv();
  if (!env?.BUCKET) return new NextResponse("Unavailable", { status: 503 });
  return serveObject(req, env.BUCKET, key, "private, no-cache");
}
