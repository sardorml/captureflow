"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RecordingConfig } from "@/lib/recording-config";
import { MAX_BLURS, type BlurKind } from "@/lib/recording/blurs";
import type { DetectedItem } from "@/lib/recording/detect/private-items";
import type { SpokenItem } from "@/lib/recording/detect/spoken";
import { blurFrom, isTaken } from "@/lib/recording/detect/to-blurs";
import type { TranscriptSegment } from "@/lib/recording/types";
import type { DetectReply, DetectRequest } from "./detect-worker";

export type DetectState =
  | { status: "idle" }
  | { status: "running"; kind: BlurKind; progress: number }
  | { status: "failed"; kind: BlurKind }
  | {
      status: "done";
      kind: BlurKind;
      addedIds: string[];
      // Found, but effects of before are on it already.
      taken: number;
      // Too many for one recording.
      left: number;
      maybes: DetectedItem[];
      spoken: SpokenItem[];
    };
export type Detect = {
  state: DetectState;
  start: (kind: BlurKind) => void;
  // Cancels it while it runs, and puts away what came of it after.
  close: () => void;
  accept: (item: DetectedItem) => void;
  dismiss: (item: DetectedItem) => void;
};

const IDLE: DetectState = { status: "idle" };

const absolute = (url: string): string =>
  new URL(url, window.location.href).href;

/*
 * Looks for private data or for moments to highlight, off the main thread and in
 * this browser only. What it finds is added in one step, as effects like any
 * other.
 */
export function useDetect({
  videoUrl,
  segments,
  config,
  update,
}: {
  videoUrl: string;
  segments: TranscriptSegment[];
  config: RecordingConfig;
  update: (patch: Partial<RecordingConfig>) => void;
}): Detect {
  const [state, setState] = useState<DetectState>(IDLE);
  const workerRef = useRef<Worker | null>(null);
  const configRef = useRef(config);
  configRef.current = config;

  const stop = useCallback(() => {
    workerRef.current?.terminate();
    workerRef.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  const add = useCallback(
    (items: DetectedItem[], kind: BlurKind): string[] => {
      const { blurs } = configRef.current;
      const known = blurs.find((blur) => blur.posterMs !== null);
      const added = items.map((item) => ({
        ...blurFrom(item, kind, crypto.randomUUID()),
        posterMs: known?.posterMs ?? null,
      }));
      if (added.length === 0) return [];
      update({ blurs: [...blurs, ...added] });
      return added.map(({ id }) => id);
    },
    [update],
  );

  const onReply = useCallback(
    (reply: DetectReply, kind: BlurKind) => {
      if (reply.type === "progress") {
        setState({ status: "running", kind, progress: reply.progress });
        return;
      }
      if (reply.type === "failed") {
        stop();
        setState({ status: "failed", kind });
        return;
      }
      const { blurs } = configRef.current;
      const fresh = reply.items.filter((item) => !isTaken(item, kind, blurs));
      const sure = fresh.filter((item) => item.sure);
      const room = Math.max(0, MAX_BLURS - blurs.length);
      setState({
        status: "done",
        kind,
        addedIds: add(sure.slice(0, room), kind),
        taken: reply.items.length - fresh.length,
        left: Math.max(0, sure.length - room),
        maybes: fresh.filter((item) => !item.sure),
        spoken: reply.spoken,
      });
    },
    [add, stop],
  );

  const start = useCallback(
    (kind: BlurKind) => {
      const worker = (workerRef.current ??= new Worker(
        new URL("./detect-worker.ts", import.meta.url),
        { type: "module" },
      ));
      worker.onmessage = (e: MessageEvent<DetectReply>) =>
        onReply(e.data, kind);
      worker.onerror = () => onReply({ type: "failed" }, kind);
      const request: DetectRequest = {
        kind,
        videoUrl: absolute(videoUrl),
        segments,
        cuts: configRef.current.cuts,
      };
      worker.postMessage(request);
      setState({ status: "running", kind, progress: 0 });
    },
    [videoUrl, segments, onReply],
  );

  const close = useCallback(() => {
    if (state.status === "running") stop();
    setState(IDLE);
  }, [state.status, stop]);

  const dismiss = useCallback((item: DetectedItem) => {
    setState((s) =>
      s.status === "done"
        ? { ...s, maybes: s.maybes.filter((maybe) => maybe !== item) }
        : s,
    );
  }, []);
  const accept = useCallback(
    (item: DetectedItem) => {
      if (configRef.current.blurs.length >= MAX_BLURS) return;
      const ids = add([item], "blur");
      setState((s) =>
        s.status === "done"
          ? {
              ...s,
              addedIds: [...s.addedIds, ...ids],
              maybes: s.maybes.filter((maybe) => maybe !== item),
            }
          : s,
      );
    },
    [add],
  );

  return { state, start, close, accept, dismiss };
}
