/// <reference types="@cloudflare/workers-types" />

import { NextResponse } from "next/server";
import { parseByteRange, resolveByteRange } from "./byte-range";
import { etagFromIfNoneMatch } from "./etag-match";

// One object from the bucket, whole, in part or as "not modified". The caller
// has checked who asks.
export async function serveObject(
  req: Request,
  bucket: R2Bucket,
  key: string,
  cacheControl: string,
): Promise<Response> {
  const range = parseByteRange(req.headers.get("range"));
  if (range === null) return unsatisfiable(bucket, key);

  /*
   * A whole-object request may be conditional: R2 compares the tags and
   * hands back the object without a body when one still matches. The
   * request's Headers can't cross the binding whole, so only the tags go.
   */
  const etagDoesNotMatch = etagFromIfNoneMatch(
    req.headers.get("if-none-match"),
  );
  let obj: R2Object | R2ObjectBody | null;
  try {
    obj = range
      ? await bucket.get(key, { range })
      : etagDoesNotMatch
        ? await bucket.get(key, { onlyIf: { etagDoesNotMatch } })
        : await bucket.get(key);
  } catch {
    return unsatisfiable(bucket, key);
  }
  if (!obj) return new NextResponse("Not found", { status: 404 });

  const headers = new Headers();
  headers.set(
    "content-type",
    obj.httpMetadata?.contentType ?? "application/octet-stream",
  );
  headers.set("accept-ranges", "bytes");
  headers.set("etag", obj.httpEtag);
  headers.set("cache-control", cacheControl);

  if (!hasBody(obj)) {
    return new NextResponse(null, { status: 304, headers });
  }
  if (!range) {
    headers.set("content-length", String(obj.size));
    return new Response(obj.body, { status: 200, headers });
  }
  const span = resolveByteRange(range, obj.size);
  if (!span) return unsatisfiable(bucket, key);
  headers.set("content-range", `bytes ${span.start}-${span.end}/${obj.size}`);
  headers.set("content-length", String(span.end - span.start + 1));
  return new Response(obj.body, { status: 206, headers });
}

function hasBody(obj: R2Object | R2ObjectBody): obj is R2ObjectBody {
  return "body" in obj;
}

async function unsatisfiable(bucket: R2Bucket, key: string) {
  const head = await bucket.head(key);
  if (!head) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(null, {
    status: 416,
    headers: { "content-range": `bytes */${head.size}` },
  });
}
