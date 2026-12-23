"use client";

import { ScanEye, ScanSearch, Trash2, X, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useAppMessages } from "@/components/app-i18n-provider";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatTimestampTenths } from "@/lib/format";
import { fmt } from "@/lib/i18n/format";
import {
  BLUR_KINDS,
  MAX_BLURS,
  type BlurKind,
  type RecordingBlur,
} from "@/lib/recording/blurs";
import type { DetectedItem } from "@/lib/recording/detect/private-items";
import type { SensitiveType } from "@/lib/recording/detect/types";
import type { Detect, DetectState } from "./use-detect";

type Props = {
  detect: Detect;
  blurs: readonly RecordingBlur[];
  // What is there has to be followed first, to tell what is new.
  disabled: boolean;
  onRemove: (ids: string[]) => void;
  onSeek: (ms: number) => void;
  onShowMaybe: (item: DetectedItem) => void;
};
type Done = Extract<DetectState, { status: "done" }>;

const ICONS: Record<BlurKind, LucideIcon> = {
  blur: ScanEye,
  highlight: ScanSearch,
};

export function EditorDetect({ detect, disabled, ...results }: Props) {
  const m = useAppMessages().recordingEditor.blur;
  const t = m.detect;
  const { state, start, close } = detect;
  const isRunning = state.status === "running";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {BLUR_KINDS.map((kind) => {
          const Icon = ICONS[kind];
          return (
            <Button
              key={kind}
              variant="outline"
              disabled={disabled || isRunning}
              onClick={() => start(kind)}
            >
              <Icon aria-hidden />
              {t.start[kind]}
            </Button>
          );
        })}
      </div>
      {state.status === "idle" ? (
        <p className="text-xs text-fg-muted">{t.hint}</p>
      ) : null}
      {isRunning ? (
        <Card>
          <div className="flex items-center gap-2" role="status">
            <Spinner />
            <span className="flex-1 tabular-nums">
              {fmt(t.running, { percent: Math.round(state.progress * 100) })}
            </span>
            <Button variant="outline" size="sm" onClick={close}>
              {t.cancel}
            </Button>
          </div>
        </Card>
      ) : null}
      {state.status === "failed" ? (
        <Card>
          <div
            className="flex items-center gap-2 text-destructive"
            role="alert"
          >
            <span className="flex-1">{t.failed}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => start(state.kind)}
            >
              {m.retry}
            </Button>
          </div>
        </Card>
      ) : null}
      {state.status === "done" ? (
        <Results state={state} detect={detect} {...results} />
      ) : null}
    </div>
  );
}

const Card = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col gap-2 rounded-lg bg-tint px-3 py-2 text-xs text-fg-muted">
    {children}
  </div>
);

function Results({
  state,
  detect,
  blurs,
  onRemove,
  onSeek,
  onShowMaybe,
}: Omit<Props, "disabled"> & { state: Done }) {
  const t = useAppMessages().recordingEditor.blur.detect;
  const { kind, addedIds, maybes, spoken, taken, left } = state;
  // Undone or deleted since then, they no longer count.
  const present = addedIds.filter((id) => blurs.some((blur) => blur.id === id));
  const isGone = addedIds.length > 0 && present.length === 0;
  if (isGone && maybes.length === 0 && spoken.length === 0) return null;
  const isEmpty = addedIds.length === 0 && maybes.length === 0;
  const headline = isEmpty
    ? taken > 0
      ? t.nothingNew
      : t.none[kind]
    : fmt(t.added[kind], { n: present.length });
  return (
    <Card>
      <div className="flex items-center gap-2">
        <p className="flex-1 font-medium text-fg" role="status">
          {headline}
        </p>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t.close}
          title={t.close}
          onClick={detect.close}
        >
          <X aria-hidden />
        </Button>
      </div>
      <p>{t.check[kind]}</p>
      {left > 0 ? <p>{fmt(t.left, { n: left, max: MAX_BLURS })}</p> : null}
      {present.length > 0 ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => onRemove(present)}
        >
          <Trash2 aria-hidden />
          {t.removeAll}
        </Button>
      ) : null}
      {maybes.length > 0 ? (
        <>
          <p className="pt-1 text-fg">{t.maybes}</p>
          <ul className="flex flex-col gap-1">
            {maybes.map((item) => (
              <li
                key={`${item.type}-${item.atMs}-${item.rect.x}-${item.rect.y}`}
                className="flex items-center gap-1"
              >
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-w-0 flex-1 justify-start tabular-nums"
                  onClick={() => onShowMaybe(item)}
                >
                  <span className="truncate">
                    {t.types[item.type as SensitiveType]}{" "}
                    {formatTimestampTenths(item.startMs)}
                  </span>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={blurs.length >= MAX_BLURS}
                  onClick={() => detect.accept(item)}
                >
                  {t.accept}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => detect.dismiss(item)}
                >
                  {t.dismiss}
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {spoken.length > 0 ? (
        <>
          <p className="pt-1 text-fg">{t.spoken}</p>
          <div className="flex flex-wrap gap-1.5">
            {spoken.map(({ type, startMs }) => (
              <Button
                key={`${type}-${startMs}`}
                variant="outline"
                size="sm"
                className="tabular-nums"
                onClick={() => onSeek(startMs)}
              >
                {t.types[type]} {formatTimestampTenths(startMs)}
              </Button>
            ))}
          </div>
        </>
      ) : null}
    </Card>
  );
}
