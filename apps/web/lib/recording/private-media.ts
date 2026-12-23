import { getCloudflareEnv } from "./cf-env";
import { hideOriginal, type OriginalEnv } from "./private-original";

// Null outside the Workers runtime and the Docker server, which both have storage.
export async function originalEnv(): Promise<OriginalEnv | null> {
  const env = await getCloudflareEnv();
  if (!env?.DB || !env.BUCKET) return null;
  return { ...env, DB: env.DB, BUCKET: env.BUCKET };
}

export async function hideRecordingOriginal(slug: string): Promise<void> {
  const env = await originalEnv();
  if (env) await hideOriginal(env, slug);
}
