"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAppMessages } from "@/components/app-i18n-provider";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { fmt } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

type Phase =
  | { kind: "making"; percent: number }
  | { kind: "failed"; unsupported: boolean }
  | { kind: "limit" }
  | { kind: "elsewhere" };

const POLL_MS = 5000;

/*
 * Makes the blurred copy while its owner has the page open: over the empty
 * player when viewers have nothing to watch yet, or as a bar when an earlier
 * copy still hides everything. Opening the page again starts one that a closed
 * tab left behind.
 */
export function SafeCopyMaker({
  slug,
  failed,
  variant,
}: {
  slug: string;
  failed: boolean;
  variant: "player" | "bar";
}) {
  const t = useAppMessages().viewer.processing;
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>(
    failed
      ? { kind: "failed", unsupported: false }
      : { kind: "making", percent: 0 },
  );
  const running = useRef<AbortController | null>(null);

  const make = useCallback(async () => {
    const controller = new AbortController();
    running.current = controller;
    setPhase({ kind: "making", percent: 0 });
    const { makeSafeCopy } = await import("./make-safe-copy");
    try {
      const show = (fraction: number) => {
        const percent = Math.floor(fraction * 100);
        setPhase((now) =>
          now.kind === "making" && now.percent === percent
            ? now
            : { kind: "making", percent },
        );
      };
      let result = await makeSafeCopy(slug, show, controller.signal);
      while (result === "made") {
        result = await makeSafeCopy(slug, show, controller.signal);
      }
      if (controller.signal.aborted) return;
      if (result === "ready") router.refresh();
      else setPhase({ kind: result });
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("[safe-copy]", error);
      const { ExportUnsupportedError } = await import("./export-video");
      setPhase({
        kind: "failed",
        unsupported: error instanceof ExportUnsupportedError,
      });
    }
  }, [slug, router]);

  useEffect(() => {
    // Deferred, so an effect that is run twice starts one copy.
    const start = failed ? undefined : window.setTimeout(() => void make());
    return () => {
      window.clearTimeout(start);
      running.current?.abort();
    };
  }, [failed, make]);

  const making = phase.kind === "making";
  useEffect(() => {
    if (!making) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [making]);

  // Another tab took over, so this one waits for what it makes.
  const elsewhere = phase.kind === "elsewhere";
  useEffect(() => {
    if (!elsewhere) return;
    const id = window.setInterval(async () => {
      const res = await fetch(`/api/r/safe/${slug}`, {
        cache: "no-store",
      }).catch(() => null);
      if (!res?.ok) return;
      const status = (await res.json()) as { state: string; failed: boolean };
      if (status.failed) setPhase({ kind: "failed", unsupported: false });
      else if (status.state === "ready" || status.state === "none") {
        router.refresh();
      }
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [elsewhere, slug, router]);

  const bar = variant === "bar";
  const now = bar ? t.nowEarlier : t.nowNothing;
  const [title, description] = {
    making: [
      fmt(t.making, { percent: making ? phase.percent : 0 }),
      `${now} ${t.keepOpen}`,
    ],
    failed: [
      t.failed,
      phase.kind === "failed" && phase.unsupported
        ? `${now} ${t.unsupported}`
        : now,
    ],
    limit: [t.failed, `${now} ${t.limit}`],
    elsewhere: [t.elsewhere, now],
  }[phase.kind] as [string, string];

  return (
    <div
      role="status"
      className={cn(
        "flex gap-3",
        bar
          ? "items-center border-b border-line bg-panel px-6 py-3 max-sm:flex-col max-sm:items-start"
          : "flex-col items-center",
      )}
    >
      <div className={cn("min-w-0", bar ? "flex-1" : "max-w-sm")}>
        <p
          className={cn(
            "font-semibold text-fg tabular-nums",
            bar ? "text-sm" : "text-base",
          )}
        >
          {title}
        </p>
        <p className="mt-1 text-sm text-fg-muted">{description}</p>
      </div>
      {making ? (
        <Progress value={phase.percent} className="w-48 shrink-0" />
      ) : phase.kind === "elsewhere" ? null : (
        <Button variant="outline" onClick={() => void make()}>
          {t.retry}
        </Button>
      )}
    </div>
  );
}
