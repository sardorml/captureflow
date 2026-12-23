"use client";

import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAppMessages } from "@/components/app-i18n-provider";
import { formatTimestampTenths } from "@/lib/format";
import { fmt } from "@/lib/i18n/format";
import {
  blurNumbers,
  blurRows,
  retimeBlur,
  type RecordingBlur,
} from "@/lib/recording/blurs";
import { cn } from "@/lib/utils";

export type EditorBlurLaneProps = {
  blurs: RecordingBlur[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPreview: (blur: RecordingBlur | null) => void;
  onCommit: (blur: RecordingBlur) => void;
};

export const BLUR_ROW_PX = 24;
const KEY_STEP_MS = 250;

export const blurLaneRows = (blurs: readonly RecordingBlur[]): number =>
  blurs.length ? Math.max(...blurRows(blurs)) + 1 : 0;

// One bar per blur or highlight under the clip: drag it to move that in time,
// or its ends to change when it starts and stops.
export function EditorBlurLane({
  blurs,
  selectedId,
  onSelect,
  onPreview,
  onCommit,
  totalMs,
}: EditorBlurLaneProps & { totalMs: number }) {
  const t = useAppMessages().recordingEditor.blur;
  const laneRef = useRef<HTMLDivElement | null>(null);
  const endDragRef = useRef<(() => void) | null>(null);
  useEffect(() => () => endDragRef.current?.(), []);
  if (blurs.length === 0 || totalMs <= 0) return null;
  const rows = blurRows(blurs);
  const numbers = blurNumbers(blurs);

  const startDrag = (
    e: ReactPointerEvent,
    blur: RecordingBlur,
    part: "start" | "end" | "both",
  ): void => {
    const width = laneRef.current?.getBoundingClientRect().width ?? 0;
    if (e.button !== 0 || width <= 0) return;
    e.preventDefault();
    e.stopPropagation();
    onSelect(blur.id);
    const { clientX } = e;
    const from = part === "end" ? blur.endMs : blur.startMs;
    let next: RecordingBlur | null = null;
    const move = (ev: PointerEvent): void => {
      const ms = ((ev.clientX - clientX) / width) * totalMs;
      next = retimeBlur(blur, part, from + ms, totalMs);
      onPreview(next);
    };
    const stop = (): void => {
      endDragRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
    const up = (): void => {
      stop();
      if (next) onCommit(next);
    };
    const cancel = (): void => {
      stop();
      onPreview(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    endDragRef.current = stop;
  };

  const onKeyDown = (
    e: ReactKeyboardEvent,
    blur: RecordingBlur,
    part: "start" | "end" | "both",
  ): void => {
    const step = { ArrowLeft: -KEY_STEP_MS, ArrowRight: KEY_STEP_MS }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const from = part === "end" ? blur.endMs : blur.startMs;
    onCommit(retimeBlur(blur, part, from + step, totalMs));
  };

  return (
    <div
      ref={laneRef}
      data-blur-lane
      className="relative mt-1.5 touch-none select-none"
      style={{ height: (Math.max(...rows) + 1) * BLUR_ROW_PX }}
    >
      {blurs.map((blur, i) => {
        const label = fmt(t.items[blur.kind], { n: numbers[i]! });
        return (
          <div
            key={blur.id}
            className={cn(
              "absolute h-5 rounded-md border border-line-strong bg-tint-strong text-fg",
              blur.id === selectedId &&
                "border-accent-bg ring-1 ring-accent-bg",
            )}
            style={{
              top: rows[i]! * BLUR_ROW_PX,
              left: `${(blur.startMs / totalMs) * 100}%`,
              width: `calc(${((blur.endMs - blur.startMs) / totalMs) * 100}% - 2px)`,
            }}
          >
            <button
              type="button"
              aria-pressed={blur.id === selectedId}
              onClick={() => onSelect(blur.id)}
              onPointerDown={(e) => startDrag(e, blur, "both")}
              onKeyDown={(e) => onKeyDown(e, blur, "both")}
              className="absolute inset-0 cursor-grab truncate rounded-md px-3 text-left text-[11px] leading-none outline-none focus-visible:ring-2 focus-visible:ring-accent-ring active:cursor-grabbing"
            >
              {label}
            </button>
            {(["start", "end"] as const).map((edge) => {
              const ms = edge === "start" ? blur.startMs : blur.endMs;
              return (
                <span
                  key={edge}
                  data-blur-edge={edge}
                  role="slider"
                  tabIndex={0}
                  aria-label={`${label}: ${t[edge]}`}
                  aria-valuemin={0}
                  aria-valuemax={Math.round(totalMs)}
                  aria-valuenow={ms}
                  aria-valuetext={formatTimestampTenths(ms)}
                  onPointerDown={(e) => startDrag(e, blur, edge)}
                  onKeyDown={(e) => onKeyDown(e, blur, edge)}
                  className={cn(
                    "absolute inset-y-0 w-2 cursor-ew-resize rounded-md bg-accent-bg/70 outline-none hover:bg-accent-bg focus-visible:ring-2 focus-visible:ring-accent-ring",
                    edge === "start" ? "left-0" : "right-0",
                  )}
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
