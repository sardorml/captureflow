import { NextRequest, NextResponse } from "next/server";
import { isPrivateKey } from "@captureflow/shared/object-keys";
import { getAppWebEnv } from "@/lib/cf-env";
import { openMediaLink } from "@/lib/media-link";
import { serveObject } from "@/lib/serve-object";

// Streams private and workspace media behind an expiring link minted by the
// page that checked the viewer. Public media stays on the CDN.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const env = await getAppWebEnv();
  if (!env?.BUCKET || !env.BETTER_AUTH_SECRET) {
    return new NextResponse("Unavailable", { status: 503 });
  }
  const { token } = await params;
  const key = await openMediaLink(env.BETTER_AUTH_SECRET, token);
  if (!key) return new NextResponse("Link expired", { status: 403 });
  if (isPrivateKey(key)) return new NextResponse("Not found", { status: 404 });
  // Per-viewer link: never in a shared cache.
  return serveObject(req, env.BUCKET, key, "private, max-age=3600");
}
