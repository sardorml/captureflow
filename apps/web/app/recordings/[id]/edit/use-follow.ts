"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  extendPath,
  isCovered,
  neededSpan,
  type FollowResult,
  type FollowRun,
  type Span,
} from "@/lib/recording/blur-path";
import type { RecordingBlur } from "@/lib/recording/blurs";
import type { FollowReply, FollowRequest } from "./follow-worker";

// `blurs` have as much of their paths as is worked out so far. An edit of one is
// saved with `unshown`, or that part would count as a new run to follow.
export type FollowState = {
  blurs: RecordingBlur[];
  unshown: (blur: RecordingBlur) => RecordingBlur;
  busy: boolean;
  progress: ReadonlyMap<string, number>;
  failedIds: ReadonlySet<string>;
  retry: () => void;
  // Work continues from what plays next.
  setPlayhead: (ms: number) => void;
};

type Job = { id: number; run: FollowRun; span: Span };
type Partial = { result: FollowResult; progress: number };

const absolute = (url: string): string =>
  new URL(url, window.location.href).href;

// The side of the frame a run was placed on that has its path is left alone.
function missingSpan(run: FollowRun, span: Span): Span {
  const { atMs } = run;
  const covers = (side: Span): boolean => isCovered(run, side);
  return {
    fromMs: covers({ fromMs: span.fromMs, toMs: atMs }) ? atMs : span.fromMs,
    toMs: covers({ fromMs: atMs, toMs: span.toMs }) ? atMs : span.toMs,
  };
}

// Works out, off the main thread, the path of every box that follows and has
// none yet for all of its span. `isEditing` gets it ready for a new box.
export function useFollow({
  blurs,
  videoUrl,
  posterUrl,
  isEditing,
  onFollowed,
  onPoster,
}: {
  blurs: RecordingBlur[];
  videoUrl: string;
  posterUrl: string | undefined;
  isEditing: boolean;
  onFollowed: (
    run: FollowRun,
    result: FollowResult,
    posterMs: number | null,
  ) => void;
  onPoster: (ms: number) => void;
}): FollowState {
  const [failed, setFailed] = useState<ReadonlySet<FollowRun>>(new Set());
  const [partial, setPartial] = useState<ReadonlyMap<FollowRun, Partial>>(
    new Map(),
  );
  // The poster is looked for once, after the first box was followed.
  const [poster, setPoster] = useState<
    "unasked" | "wanted" | { ms: number | null }
  >("unasked");
  const [ids] = useState(() => new WeakMap<FollowRun, number>());
  const nextIdRef = useRef(1);
  const workerRef = useRef<Worker | null>(null);
  const playheadRef = useRef(0);

  const jobs = useMemo(() => {
    const all: Job[] = [];
    for (const blur of blurs) {
      for (const [i, run] of blur.runs.entries()) {
        const span = neededSpan(blur, i);
        if (!span || failed.has(run) || isCovered(run, span)) continue;
        let id = ids.get(run);
        if (id === undefined) ids.set(run, (id = nextIdRef.current++));
        all.push({ id, run, span: missingSpan(run, span) });
      }
    }
    return all;
  }, [blurs, failed, ids]);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  // What came with its path has no job, but may be in the poster as well.
  const [savedIds] = useState(() => new Set(blurs.map(({ id }) => id)));
  const isAsked =
    jobs.length > 0 ||
    blurs.some((blur) => blur.runs.length > 0 && !savedIds.has(blur.id));
  const wantsPoster =
    !!posterUrl &&
    (poster === "wanted" || (poster === "unasked" && isAsked)) &&
    blurs.some((blur) => blur.runs.length > 0) &&
    blurs.every((blur) => blur.posterMs === null);
  if (wantsPoster && poster === "unasked") setPoster("wanted");

  const send = useCallback(() => {
    const worker = workerRef.current;
    if (!worker) return;
    const request: FollowRequest = {
      videoUrl: absolute(videoUrl),
      posterUrl: wantsPoster && posterUrl ? absolute(posterUrl) : null,
      jobs: jobs.map(({ id, run, span }) => ({
        id,
        box: { x: run.x, y: run.y, width: run.width, height: run.height },
        atMs: run.atMs,
        span,
      })),
      playheadMs: playheadRef.current,
    };
    worker.postMessage(request);
  }, [videoUrl, posterUrl, wantsPoster, jobs]);
  const sendRef = useRef(send);
  sendRef.current = send;

  const onReply = (reply: FollowReply): void => {
    if (reply.type === "poster") {
      setPoster({ ms: reply.ms });
      if (reply.ms !== null) onPoster(reply.ms);
      return;
    }
    const run = jobsRef.current.find((job) => job.id === reply.id)?.run;
    if (!run) return;
    if (reply.type === "failed") {
      console.warn("[follow] failed:", reply.message);
      setFailed((all) => new Set(all).add(run));
      return;
    }
    const result = extendPath(run, reply.result);
    if (reply.done) {
      const known = typeof poster === "object" ? poster.ms : null;
      const others = blurs.find((blur) => blur.posterMs !== null);
      onFollowed(run, result, known ?? others?.posterMs ?? null);
    }
    setPartial((all) => {
      const next = new Map(all);
      if (reply.done) next.delete(run);
      else next.set(run, { result, progress: reply.progress });
      return next;
    });
  };
  const onReplyRef = useRef(onReply);
  onReplyRef.current = onReply;

  const isNeeded = isEditing || jobs.length > 0 || wantsPoster;
  const [isStarted, setIsStarted] = useState(false);
  if (isNeeded && !isStarted) setIsStarted(true);
  useEffect(() => {
    if (!isStarted) return;
    const worker = new Worker(new URL("./follow-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (e: MessageEvent<FollowReply>) =>
      onReplyRef.current(e.data);
    worker.onerror = (e) => {
      console.warn("[follow] failed:", e.message);
      setFailed(
        (all) => new Set([...all, ...jobsRef.current.map(({ run }) => run)]),
      );
      setPoster({ ms: null });
    };
    workerRef.current = worker;
    sendRef.current();
    return () => {
      workerRef.current = null;
      worker.terminate();
    };
  }, [isStarted]);
  useEffect(() => {
    if (isNeeded) send();
  }, [isNeeded, send]);

  const setPlayhead = useCallback((ms: number) => {
    if (ms === playheadRef.current) return;
    playheadRef.current = ms;
    sendRef.current();
  }, []);

  const [savedRuns] = useState(() => new WeakMap<FollowRun, FollowRun>());
  const shown = useMemo(() => {
    const withPartial = (run: FollowRun): FollowRun => {
      const known = partial.get(run);
      if (!known) return run;
      const copy = { ...run, ...known.result };
      savedRuns.set(copy, run);
      return copy;
    };
    return blurs.map((blur) =>
      blur.runs.some((run) => partial.has(run))
        ? { ...blur, runs: blur.runs.map(withPartial) }
        : blur,
    );
  }, [blurs, partial, savedRuns]);
  const unshown = useCallback(
    (blur: RecordingBlur): RecordingBlur =>
      blur.runs.some((run) => savedRuns.has(run))
        ? { ...blur, runs: blur.runs.map((run) => savedRuns.get(run) ?? run) }
        : blur,
    [savedRuns],
  );
  const progress = useMemo(() => {
    const all = new Map<string, number>();
    for (const blur of blurs) {
      const mine = jobs.filter(({ run }) => blur.runs.includes(run));
      if (mine.length === 0) continue;
      const least = mine.map(({ run }) => partial.get(run)?.progress ?? 0);
      all.set(blur.id, Math.min(...least));
    }
    return all;
  }, [blurs, jobs, partial]);
  const failedIds = useMemo(
    () =>
      new Set(
        blurs
          .filter((blur) => blur.runs.some((r) => failed.has(r)))
          .map((blur) => blur.id),
      ),
    [blurs, failed],
  );
  const retry = useCallback(() => setFailed(new Set()), []);
  return {
    blurs: shown,
    unshown,
    busy: jobs.length > 0 || wantsPoster,
    progress,
    failedIds,
    retry,
    setPlayhead,
  };
}
