"use client";

import {
  Droplet,
  Highlighter,
  MapPin,
  Move,
  PaintBucket,
  Play,
  Plus,
  Square,
  SquareDashed,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useState, useTransition } from "react";
import { useAppMessages } from "@/components/app-i18n-provider";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { formatTimestampTenths, parseTimestampInput } from "@/lib/format";
import { fmt } from "@/lib/i18n/format";
import { lostSpans } from "@/lib/recording/blur-path";
import {
  BLUR_KINDS,
  BLUR_LIMITS,
  DEFAULT_BLUR_STYLES,
  MAX_BLURS,
  blurNumbers,
  hidesPicture,
  minStrength,
  type BlurKind,
  type RecordingBlur,
} from "@/lib/recording/blurs";
import { cn } from "@/lib/utils";
import type { DetectedItem } from "@/lib/recording/detect/private-items";
import { EditorDetect } from "./EditorDetect";
import type { Detect } from "./use-detect";
import type { FollowState } from "./use-follow";
import { OptionRow, SolidSwatches, ToggleRow } from "./EditorControls";

type BlurEdits = {
  onPreview: (blur: RecordingBlur | null) => void;
  onCommit: (blur: RecordingBlur) => void;
  onRetime: (blur: RecordingBlur, edge: "start" | "end", toMs?: number) => void;
  onFollow: (blur: RecordingBlur, on: boolean) => void;
  onSeek: (ms: number) => void;
  follow: FollowState;
};

export type EditorBlurPanelProps = BlurEdits & {
  blurs: RecordingBlur[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  drawKind: BlurKind;
  onDrawKind: (kind: BlurKind) => void;
  onAdd: (kind: BlurKind) => void;
  onRemove: (ids: string[]) => void;
  detect: Detect;
  onShowMaybe: (item: DetectedItem) => void;
  onTogglePlay: () => void;
  originalDeleted: boolean;
  canDeleteOriginal: boolean;
  onDeleteOriginal: () => Promise<{ error: string | null }>;
};

const KIND_ICONS: Record<BlurKind, LucideIcon> = {
  blur: Droplet,
  highlight: Highlighter,
};

export function EditorBlurPanel({
  blurs,
  selectedId,
  onSelect,
  drawKind,
  onDrawKind,
  onAdd,
  onRemove,
  detect,
  onShowMaybe,
  onTogglePlay,
  originalDeleted,
  canDeleteOriginal,
  onDeleteOriginal,
  ...edits
}: EditorBlurPanelProps) {
  const t = useAppMessages().recordingEditor.blur;
  const numbers = blurNumbers(blurs);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
      <h3 className="text-[11px] font-semibold tracking-wider text-fg-muted uppercase">
        {t.title}
      </h3>
      <div className="flex flex-wrap gap-2">
        {BLUR_KINDS.map((kind) => (
          <Button
            key={kind}
            onClick={() => onAdd(kind)}
            disabled={blurs.length >= MAX_BLURS}
          >
            <Plus aria-hidden />
            {t.add[kind]}
          </Button>
        ))}
        <Button
          variant="outline"
          size="icon"
          aria-label={t.playPause}
          title={t.playPause}
          onClick={onTogglePlay}
        >
          <Play aria-hidden />
        </Button>
      </div>
      <EditorDetect
        detect={detect}
        blurs={blurs}
        disabled={edits.follow.busy}
        onRemove={onRemove}
        onSeek={edits.onSeek}
        onShowMaybe={onShowMaybe}
      />
      <OptionRow
        label={t.draw}
        value={drawKind}
        options={BLUR_KINDS.map((value) => ({ value, label: t.kinds[value] }))}
        onChange={onDrawKind}
      />
      <p className="text-xs text-fg-muted">{t.hint}</p>
      {blurs.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {blurs.map((blur, i) => {
            const selected = blur.id === selectedId;
            const Icon = KIND_ICONS[blur.kind];
            return (
              <li
                key={blur.id}
                className={cn(
                  "rounded-lg border border-line",
                  selected && "border-line-strong",
                )}
              >
                <div className="flex items-center gap-1 pr-1.5">
                  <button
                    type="button"
                    aria-expanded={selected}
                    onClick={() => onSelect(blur.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-sm text-fg"
                  >
                    <Icon
                      className="size-4 shrink-0 text-fg-muted"
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {fmt(t.items[blur.kind], { n: numbers[i]! })}
                      {blur.detected
                        ? ` · ${t.detect.types[blur.detected]}`
                        : null}
                    </span>
                    <span className="text-xs text-fg-muted tabular-nums">
                      {formatTimestampTenths(blur.startMs)} –{" "}
                      {formatTimestampTenths(blur.endMs)}
                    </span>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t.remove}
                    title={t.remove}
                    onClick={() => onRemove([blur.id])}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
                {selected ? <BlurSettings blur={blur} {...edits} /> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {hidesPicture(blurs) ? (
        <>
          <p className="rounded-lg bg-tint px-3 py-2 text-xs text-fg-muted">
            {t.privacyNote}
          </p>
          <DeleteOriginal
            enabled={canDeleteOriginal}
            onDelete={onDeleteOriginal}
          />
        </>
      ) : null}
      {originalDeleted ? (
        <p className="text-xs text-fg-muted">{t.original.deleted}</p>
      ) : null}
    </div>
  );
}

function DeleteOriginal({
  enabled,
  onDelete,
}: {
  enabled: boolean;
  onDelete: () => Promise<{ error: string | null }>;
}) {
  const t = useAppMessages().recordingEditor.blur.original;
  const [pending, startDelete] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-start gap-2 text-xs text-fg-muted">
      <p>{enabled ? t.kept : t.notReady}</p>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive"
            disabled={!enabled || pending}
          >
            {pending ? <Spinner /> : <Trash2 aria-hidden />}
            {t.delete}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t.confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{t.confirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                startDelete(async () => setError((await onDelete()).error))
              }
            >
              {t.delete}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function BlurSettings({
  blur,
  onPreview,
  onCommit,
  onRetime,
  onFollow,
  onSeek,
  follow,
}: BlurEdits & { blur: RecordingBlur }) {
  const m = useAppMessages().recordingEditor;
  const t = m.blur;
  const slider = (
    key: keyof typeof BLUR_LIMITS,
    label: string,
    min: number = BLUR_LIMITS[key].min,
  ) => (
    <label className="flex items-center gap-3">
      <span className="w-20 shrink-0 text-fg-muted">{label}</span>
      <input
        type="range"
        min={min}
        max={BLUR_LIMITS[key].max}
        value={blur[key]}
        onChange={(e) => onPreview({ ...blur, [key]: Number(e.target.value) })}
        onPointerUp={() => onCommit(blur)}
        onKeyUp={() => onCommit(blur)}
        onBlur={() => onCommit(blur)}
        className="h-1.5 min-w-0 flex-1 cursor-pointer accent-primary"
      />
      <span className="w-8 shrink-0 text-right text-xs text-fg-muted tabular-nums">
        {blur[key]}
      </span>
    </label>
  );
  const swatches = (key: "fill" | "borderColor", label: string) => (
    <SolidSwatches
      label={label}
      color={blur[key]}
      onChange={(hex) => onCommit({ ...blur, [key]: hex })}
      onPreview={(hex) => onPreview({ ...blur, [key]: hex })}
    />
  );
  // A box that only had its fill starts blurring when that goes.
  const fillWith = (filled: boolean): void =>
    onCommit({
      ...blur,
      filled,
      strength:
        filled || blur.strength > 0
          ? blur.strength
          : DEFAULT_BLUR_STYLES.blur.strength,
    });
  return (
    <div className="flex flex-col gap-3 px-3 pt-1 pb-3 text-sm">
      <ToggleRow
        label={t.follow}
        on={blur.runs.length > 0}
        onChange={(on) => onFollow(blur, on)}
        OnIcon={Move}
        OffIcon={MapPin}
        offText={t.off}
      />
      <FollowNote blur={blur} follow={follow} onSeek={onSeek} />
      {blur.kind === "blur" ? (
        <>
          {slider("strength", t.strength, minStrength(blur.filled))}
          <ToggleRow
            label={t.fill}
            on={blur.filled}
            onChange={fillWith}
            OnIcon={PaintBucket}
            OffIcon={SquareDashed}
            offText={t.off}
          />
          {blur.filled ? (
            <>
              {swatches("fill", t.fillColor)}
              {slider("fillOpacity", t.opacity)}
            </>
          ) : null}
          <ToggleRow
            label={t.border}
            on={blur.border}
            onChange={(border) => onCommit({ ...blur, border })}
            OnIcon={Square}
            OffIcon={SquareDashed}
            offText={t.off}
          />
        </>
      ) : null}
      {blur.border ? (
        <>
          {swatches("borderColor", t.borderColor)}
          {slider("borderWidth", t.borderWidth)}
        </>
      ) : null}
      {slider("radius", m.frame.corners)}
      {(["start", "end"] as const).map((edge) => (
        <TimeRow
          key={edge}
          label={t[edge]}
          ms={edge === "start" ? blur.startMs : blur.endMs}
          onTime={(ms) => onRetime(blur, edge, ms)}
          hereLabel={t.here[edge]}
          hereHint={t.hereHint[edge]}
          onHere={() => onRetime(blur, edge)}
        />
      ))}
    </div>
  );
}

// How following went, and the way to the moments that need a hand.
function FollowNote({
  blur,
  follow,
  onSeek,
}: Pick<BlurEdits, "follow" | "onSeek"> & { blur: RecordingBlur }) {
  const t = useAppMessages().recordingEditor.blur;
  const progress = follow.progress.get(blur.id);
  if (progress !== undefined) {
    return (
      <p className="text-xs text-fg-muted tabular-nums" role="status">
        {fmt(t.following, { percent: Math.round(progress * 100) })}
      </p>
    );
  }
  if (follow.failedIds.has(blur.id)) {
    return (
      <div className="flex items-center gap-3 text-xs text-destructive">
        <span className="flex-1">{t.followFailed}</span>
        <Button variant="outline" size="sm" onClick={follow.retry}>
          {t.retry}
        </Button>
      </div>
    );
  }
  const lost = lostSpans(blur);
  if (lost.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-tint px-3 py-2 text-xs text-fg-muted">
      <p>{t.lostHint[blur.kind]}</p>
      <div className="flex flex-wrap gap-1.5">
        {lost.map(({ fromMs, toMs }) => (
          <Button
            key={fromMs}
            variant="outline"
            size="sm"
            className="tabular-nums"
            onClick={() => onSeek(fromMs)}
          >
            {formatTimestampTenths(fromMs)} – {formatTimestampTenths(toMs)}
          </Button>
        ))}
      </div>
    </div>
  );
}

function TimeRow({
  label,
  ms,
  onTime,
  hereLabel,
  hereHint,
  onHere,
}: {
  label: string;
  ms: number;
  onTime: (ms: number) => void;
  hereLabel: string;
  hereHint: string;
  onHere: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (): void => {
    if (draft === null) return;
    const typed = parseTimestampInput(draft);
    if (typed !== null) onTime(typed);
    setDraft(null);
  };
  return (
    <div className="flex items-center gap-3">
      <label className="flex min-w-0 flex-1 items-center gap-3">
        <span className="w-20 shrink-0 text-fg-muted">{label}</span>
        <Input
          value={draft ?? formatTimestampTenths(ms)}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") setDraft(null);
          }}
          inputMode="decimal"
          autoComplete="off"
          className="h-7 max-w-24 tabular-nums"
        />
      </label>
      <Button variant="outline" size="sm" title={hereHint} onClick={onHere}>
        {hereLabel}
      </Button>
    </div>
  );
}
