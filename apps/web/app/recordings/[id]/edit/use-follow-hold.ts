"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { RecordingPlayerHandle } from "@/app/_components/recording";
import { knownUntil } from "@/lib/recording/blur-path";
import type { RecordingBlur } from "@/lib/recording/blurs";
import type { RecordingCut } from "@/lib/recording/cuts";
import type { FollowState } from "./use-follow";

// Playback stops this long before a box's place is unknown, and goes on once
// there is a little more to play: twice as much each time that ran out, so a
// slow computer waits less often.
const LEAD_MS = 200;
const RESUME_MS = 400;
const MAX_RESUME_MS = 3200;
// How often a new place to work from is passed on, and how long the picture has
// to stand still before it is worth getting ready for a box on it.
const PLAYHEAD_MS = 100;
const STILL_MS = 150;

const NONE: ReadonlySet<string> = new Set();

const movingBlurs = ({ blurs, failedIds }: FollowState): RecordingBlur[] =>
  blurs.filter((blur) => blur.runs.length > 0 && !failedIds.has(blur.id));

const sameIds = (a: ReadonlySet<string>, b: readonly string[]): boolean =>
  a.size === b.length && b.every((id) => a.has(id));

/*
 * Keeps a box that is still being followed from showing in the wrong place:
 * playback waits for it, and after a jump to where it is not known yet its id
 * is in `unknownIds`.
 */
export function useFollowHold({
  playerRef,
  cuts,
  follow,
}: {
  playerRef: RefObject<RecordingPlayerHandle | null>;
  cuts: readonly RecordingCut[];
  follow: FollowState;
}): {
  isHolding: boolean;
  unknownIds: ReadonlySet<string>;
  pause: () => void;
  // The player's own, but it does not start before the boxes are ready.
  playbackRef: RefObject<Pick<RecordingPlayerHandle, "togglePlay">>;
} {
  const [isHolding, setIsHolding] = useState(false);
  const [unknownIds, setUnknownIds] = useState(NONE);
  const holdingRef = useRef(false);
  const unknownRef = useRef(NONE);
  const latest = { cuts, follow };
  const latestRef = useRef(latest);
  latestRef.current = latest;

  const resumeRef = useRef(RESUME_MS);

  // Whether the place of every box is known from the clock on.
  const isKnownFor = useCallback(
    (lead: number): boolean => {
      const { cuts, follow } = latestRef.current;
      const clockMs = (playerRef.current?.getCurrentTime() ?? 0) * 1000;
      let until = clockMs + lead;
      for (const cut of cuts) {
        if (cut.startMs <= until && cut.endMs > clockMs) {
          until = Math.max(until, cut.endMs + lead);
        }
      }
      return movingBlurs(follow).every((blur) => {
        const known = knownUntil(blur, clockMs);
        return known !== null && known >= until;
      });
    },
    [playerRef],
  );
  const hold = useCallback((on: boolean) => {
    holdingRef.current = on;
    setIsHolding(on);
  }, []);
  const pause = useCallback(() => {
    resumeRef.current = RESUME_MS;
    hold(false);
    if (playerRef.current?.isPlaying()) playerRef.current.togglePlay();
  }, [hold, playerRef]);
  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (holdingRef.current || player?.isPlaying()) pause();
    else if (isKnownFor(LEAD_MS)) player?.togglePlay();
    else hold(true);
  }, [playerRef, pause, hold, isKnownFor]);
  const playbackRef = useRef({ togglePlay });
  playbackRef.current = { togglePlay };

  // The player's own shortcuts start the video itself, and a frame shows before
  // that can be stopped.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.code !== "Space" && e.key.toLowerCase() !== "k") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const target = e.target as Element | null;
      if (!target?.closest("[data-recording-player]")) return;
      if (target.closest("button, input")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      togglePlay();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [togglePlay]);

  useEffect(() => {
    let raf = 0;
    let frameMs: number | null = null;
    let sentAt = 0;
    let shownMs = -1;
    let shownAt = 0;
    const stop = playerRef.current?.watchFrames((ms) => {
      frameMs = ms;
    });

    const tick = (now: number): void => {
      raf = window.requestAnimationFrame(tick);
      const player = playerRef.current;
      if (!player) return;
      const { follow } = latestRef.current;
      if (holdingRef.current) {
        // Play pressed on the player itself while it waits: stop waiting.
        if (player.isPlaying()) pause();
        else if (isKnownFor(resumeRef.current)) {
          hold(false);
          player.togglePlay();
        }
      } else if (player.isPlaying() && !isKnownFor(LEAD_MS)) {
        player.togglePlay();
        resumeRef.current = Math.min(MAX_RESUME_MS, resumeRef.current * 2);
        hold(true);
      }

      const pictureMs = Math.floor(
        (frameMs ?? player.getCurrentTime() * 1000) + 0.01,
      );
      if (pictureMs !== shownMs) {
        shownMs = pictureMs;
        shownAt = now;
      }
      const unknown = movingBlurs(follow)
        .filter((blur) => knownUntil(blur, pictureMs) === null)
        .map((blur) => blur.id);
      if (!sameIds(unknownRef.current, unknown)) {
        unknownRef.current = new Set(unknown);
        setUnknownIds(unknownRef.current);
      }
      const isDue = follow.progress.size
        ? now - sentAt >= PLAYHEAD_MS
        : !player.isPlaying() && now - shownAt >= STILL_MS;
      if (isDue) {
        sentAt = now;
        follow.setPlayhead(pictureMs);
      }
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(raf);
      stop?.();
    };
  }, [playerRef, hold, pause, isKnownFor]);

  return { isHolding, unknownIds, pause, playbackRef };
}
