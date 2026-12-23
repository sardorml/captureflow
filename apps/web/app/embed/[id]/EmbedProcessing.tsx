"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const POLL_MS = 5000;

// Stands in for the player until there is something viewers may see.
export function EmbedProcessing({
  slug,
  text,
}: {
  slug: string;
  text: string;
}) {
  const router = useRouter();
  useEffect(() => {
    const id = window.setInterval(async () => {
      const res = await fetch(`/api/r/state?slug=${slug}`, {
        cache: "no-store",
      }).catch(() => null);
      if (!res?.ok) return;
      const body = (await res.json()) as { processing?: boolean };
      if (!body.processing) router.refresh();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [slug, router]);
  return (
    <main className="grid min-h-screen place-items-center bg-black px-6 text-center text-sm text-white">
      {text}
    </main>
  );
}
