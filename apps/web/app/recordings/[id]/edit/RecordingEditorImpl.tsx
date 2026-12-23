"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  RecordingPlayer,
  type RecordingPlayerHandle,
} from "@/app/_components/recording";
import {
  insideFrame,
  setFollowing,
  type FollowResult,
  type FollowRun,
} from "@/lib/recording/blur-path";
import {
  DEFAULT_BLUR_STYLES,
  MAX_BLURS,
  MIN_BLUR_MS,
  isBlurActive,
  retimeBlur,
  type BlurBox,
  type BlurKind,
  type PlacedBlurs,
  type RecordingBlur,
  blursEqual,
} from "@/lib/recording/blurs";
import { fmt } from "@/lib/i18n/format";
import { addCut, cutsEqual, type RecordingCut } from "@/lib/recording/cuts";
import type { TranscriptSegment } from "@/lib/recording/types";
import type { RecordingEditorProps } from "./RecordingEditor";
import { aspectFromPlaceholder } from "@/app/_components/recording/layout";
import { useSpaceTogglesPlayback } from "@/app/_components/recording/use-space-toggle";
import { useEditorConfig } from "./use-editor-config";
import { Spinner } from "@/components/ui/spinner";
import type { DetectedItem } from "@/lib/recording/detect/private-items";
import { useDetect } from "./use-detect";
import { useFollow } from "./use-follow";
import { useFollowHold } from "./use-follow-hold";
import { EditorBlurStage } from "./EditorBlurStage";
import { EditorInspector } from "./EditorInspector";
import { EditorTimeline, type TrimPreview } from "./EditorTimeline";
import { EditorTopBar } from "./EditorTopBar";
import { useAppMessages } from "@/components/app-i18n-provider";
import { recordingBackgroundImageFile } from "@/lib/recording-config";
import {
  deleteOriginalAction,
  uploadRecordingBackgroundAction,
} from "@/app/actions";

const NO_SEGMENTS: TranscriptSegment[] = [];
const TEXT_FIELD =
  "input:not([type=range],[type=checkbox],[type=radio],[type=color]), textarea, [contenteditable]:not([contenteditable=false])";

const NEW_BLUR_BOX: BlurBox = { x: 0.35, y: 0.4, width: 0.3, height: 0.2 };
const WHOLE_FRAME: RecordingBlur = {
  ...DEFAULT_BLUR_STYLES.blur,
  id: "whole-frame",
  kind: "blur",
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  startMs: 0,
  endMs: Number.MAX_SAFE_INTEGER,
};

// The recording editor. The preview uses the same RecordingPlayer as the
// public viewer, so it matches what /r/[id] renders pixel for pixel.
export function RecordingEditorImpl(props: RecordingEditorProps) {
  const router = useRouter();
  const {
    slug,
    initialTitle,
    videoUrl,
    posterUrl,
    webcamUrl,
    viewUrl,
    width,
    height,
    durationMs,
    sizeBytes,
    viewCount,
    createdAt,
    initialConfig,
    initialBackgroundImageUrl,
    initialTranscript,
    transcriptStatus,
    transcriptHasEdits,
  } = props;

  // Picked in the transcript or on the timeline, and only the side that picked
  // it shows it: a clip's words stay plain while the clip is selected.
  const [selected, setSelected] = useState<{
    span: RecordingCut;
    from: "words" | "clip";
  } | null>(null);
  const selectionSpan = selected?.span ?? null;
  const selectWords = useCallback((span: RecordingCut | null) => {
    setSelected(span && { span, from: "words" });
    if (span) setSelectedBlurId(null);
  }, []);
  const selectClip = useCallback((span: RecordingCut | null) => {
    setSelected(span && { span, from: "clip" });
    if (span) setSelectedBlurId(null);
  }, []);
  const [panel, setPanel] = useState("transcript");
  const [panelOpen, setPanelOpen] = useState(true);
  const [selectedBlurId, setSelectedBlurId] = useState<string | null>(null);
  // What a drag on the video draws.
  const [drawKind, setDrawKind] = useState<BlurKind>("blur");
  // A blur mid-drag: shown everywhere, saved once when the drag ends.
  const [blurPreview, setBlurPreview] = useState<RecordingBlur | null>(null);
  const [trimPreview, setTrimPreview] = useState<TrimPreview | null>(null);
  const t = useAppMessages().recordingEditor.blur;
  const failedUpload = useAppMessages().actions.backgroundFailed;
  const [backgroundImage, setBackgroundImage] = useState(() => ({
    url: initialBackgroundImageUrl,
    background: recordingBackgroundImageFile(initialConfig.background)
      ? initialConfig.background
      : null,
  }));
  // Bumped whenever the server's captions may differ (a transcript edit or
  // a saved config, since cut lines are dropped from the captions), so the
  // track refetches.
  const [captionsVersion, setCaptionsVersion] = useState(0);
  const refreshCaptions = useCallback(
    () => setCaptionsVersion((v) => v + 1),
    [],
  );
  const playerRef = useRef<RecordingPlayerHandle | null>(null);
  // The frame on the blur stage, which a playing clock is ahead of.
  const shownFrameMsRef = useRef(0);
  const placeFramesRef = useRef<((placed: PlacedBlurs) => void) | null>(null);
  const onBlursPlaced = useCallback((placed: PlacedBlurs) => {
    shownFrameMsRef.current = Math.floor(placed.frameMs + 0.01);
    placeFramesRef.current?.(placed);
  }, []);
  // Set by the transcript panel. A ref, because a state here would re-render
  // the player for every pixel the pointer moves over the timeline.
  const hoverWordAtRef = useRef<((ms: number | null) => void) | null>(null);
  const onTimelineHover = useCallback((ms: number | null) => {
    hoverWordAtRef.current?.(ms);
  }, []);

  const {
    config,
    update,
    amend,
    undo,
    redo,
    canUndo,
    canRedo,
    status,
    error,
    flushNow,
  } = useEditorConfig(slug, initialConfig);

  const captionedCutsRef = useRef(config.cuts);
  useEffect(() => {
    if (
      status !== "saved" ||
      cutsEqual(config.cuts, captionedCutsRef.current)
    ) {
      return;
    }
    captionedCutsRef.current = config.cuts;
    refreshCaptions();
  }, [status, config.cuts, refreshCaptions]);

  const isPlaying = useCallback(
    () => playerRef.current?.isPlaying() ?? false,
    [],
  );

  const seekToMs = useCallback((ms: number) => {
    playerRef.current?.seek(ms / 1000);
  }, []);

  const getCurrentMs = useCallback(() => {
    const seconds = playerRef.current?.getCurrentTime() ?? 0;
    return Math.max(0, Math.floor(seconds * 1000));
  }, []);

  // Outside a text field, which keeps its own undo: Escape drops the selection
  // whichever panel made it, and the undo shortcuts drive the editor's history.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as Element | null;
      if (target?.closest(TEXT_FIELD)) return;
      if (e.key === "Escape") {
        setSelected(null);
        setSelectedBlurId(null);
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (key === "y" && e.ctrlKey && !e.shiftKey) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  const onCutsChange = useCallback(
    (cuts: RecordingCut[]) => update({ cuts }),
    [update],
  );

  const onFollowed = useCallback(
    (run: FollowRun, result: FollowResult, posterMs: number | null) =>
      amend((c) =>
        c.blurs.some((blur) => blur.runs.includes(run))
          ? {
              ...c,
              blurs: c.blurs.map((blur) =>
                blur.runs.includes(run)
                  ? {
                      ...blur,
                      posterMs,
                      runs: blur.runs.map((r) =>
                        r === run ? { ...r, ...result } : r,
                      ),
                    }
                  : blur,
              ),
            }
          : c,
      ),
    [amend],
  );
  const onPoster = useCallback(
    (posterMs: number) =>
      amend((c) => ({
        ...c,
        blurs: c.blurs.map((blur) =>
          blur.runs.length > 0 ? { ...blur, posterMs } : blur,
        ),
      })),
    [amend],
  );
  const editingBlurs = panel === "blur" && panelOpen;
  const follow = useFollow({
    blurs: config.blurs,
    videoUrl,
    posterUrl,
    isEditing: editingBlurs,
    onFollowed,
    onPoster,
  });
  const { unshown } = follow;
  const segments = initialTranscript?.segments ?? NO_SEGMENTS;
  const detect = useDetect({
    videoUrl,
    segments,
    config,
    update,
  });
  // Something that may be private, outlined on the frame it was read in.
  const [maybe, setMaybe] = useState<DetectedItem | null>(null);
  const shownMaybe =
    detect.state.status === "done" &&
    maybe &&
    detect.state.maybes.includes(maybe)
      ? maybe
      : null;
  const {
    isHolding,
    unknownIds,
    pause: pausePlayback,
    playbackRef,
  } = useFollowHold({ playerRef, cuts: config.cuts, follow });

  useSpaceTogglesPlayback(playbackRef);
  const blurs = useMemo(
    () =>
      blurPreview
        ? follow.blurs.map((b) => (b.id === blurPreview.id ? blurPreview : b))
        : follow.blurs,
    [follow.blurs, blurPreview],
  );
  // One whose place is not known yet is not shown somewhere else: what it hides
  // is kept hidden by blurring everything.
  const placedBlurs = useMemo(
    () =>
      unknownIds.size > 0
        ? blurs.filter((b) => b.id === blurPreview?.id || !unknownIds.has(b.id))
        : blurs,
    [blurs, blurPreview, unknownIds],
  );
  const isCovered = blurs.some(
    (b) => b.kind === "blur" && !placedBlurs.includes(b),
  );
  const shownConfig = useMemo(
    () => ({
      ...config,
      blurs: isCovered ? [...placedBlurs, WHOLE_FRAME] : placedBlurs,
    }),
    [config, placedBlurs, isCovered],
  );
  const selectedBlur =
    config.blurs.find((b) => b.id === selectedBlurId) ?? null;

  // Until the first seek the browser shows the poster, which can be another
  // moment than the one the boxes are drawn on.
  useEffect(() => {
    if (editingBlurs && !isPlaying()) seekToMs(getCurrentMs());
  }, [editingBlurs, isPlaying, seekToMs, getCurrentMs]);

  const recordingMs = useCallback(
    () =>
      Math.round((playerRef.current?.getDuration() ?? 0) * 1000) ||
      (durationMs ?? 0),
    [durationMs],
  );

  const addBlur = useCallback(
    (box: BlurBox, kind: BlurKind) => {
      const endMs = recordingMs();
      if (endMs <= 0 || config.blurs.length >= MAX_BLURS) return;
      // The frame it was drawn on, which the clock can be ahead of.
      const atMs = shownFrameMsRef.current;
      const startMs = Math.min(atMs, endMs - MIN_BLUR_MS);
      const blur: RecordingBlur = setFollowing(
        {
          ...DEFAULT_BLUR_STYLES[kind],
          id: crypto.randomUUID(),
          kind,
          ...insideFrame(box),
          startMs: Math.max(0, startMs),
          endMs,
        },
        true,
        atMs,
      );
      update({ blurs: [...config.blurs, blur] });
      setSelected(null);
      setSelectedBlurId(blur.id);
    },
    [config.blurs, update, recordingMs],
  );

  const commitBlur = useCallback(
    (blur: RecordingBlur) => {
      setBlurPreview(null);
      const saved = unshown(blur);
      update({
        blurs: config.blurs.map((b) => (b.id === blur.id ? saved : b)),
      });
    },
    [config.blurs, update, unshown],
  );

  const removeBlurs = useCallback(
    (ids: string[]) => {
      setBlurPreview(null);
      setSelectedBlurId(null);
      update({ blurs: config.blurs.filter((b) => !ids.includes(b.id)) });
    },
    [config.blurs, update],
  );

  const following = follow.busy;
  const followingText = fmt(t.following, {
    percent: Math.round(Math.min(1, ...follow.progress.values()) * 100),
  });

  // Warn before leaving while a save is unfinished or failed — the only safety
  // net in an autosave-only model with no manual Save button.
  const unsaved = status === "saving" || status === "error" || following;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const selectBlur = useCallback((id: string | null) => {
    setSelectedBlurId(id);
    if (id) setSelected(null);
  }, []);

  // From the list or the timeline, where the blur may be off screen.
  const openBlur = useCallback(
    (id: string) => {
      selectBlur(id);
      setPanel("blur");
      setPanelOpen(true);
      const blur = config.blurs.find((b) => b.id === id);
      if (blur && !isPlaying() && !isBlurActive(blur, getCurrentMs())) {
        // One that goes along with the page can be out of view at its start.
        const seenMs = blur.runs[0]?.atMs ?? blur.startMs;
        seekToMs(isBlurActive(blur, seenMs) ? seenMs : blur.startMs);
      }
    },
    [config.blurs, selectBlur, isPlaying, getCurrentMs, seekToMs],
  );

  const deleteSelection = useMemo(() => {
    if (selectedBlur) return () => removeBlurs([selectedBlur.id]);
    if (!selectionSpan) return undefined;
    return () => {
      update({ cuts: addCut(config.cuts, selectionSpan) });
      setSelected(null);
    };
  }, [selectedBlur, removeBlurs, selectionSpan, config.cuts, update]);

  useEffect(() => {
    if (!deleteSelection) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      if ((e.target as Element | null)?.closest(TEXT_FIELD)) return;
      e.preventDefault();
      deleteSelection();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleteSelection]);

  // Leaving waits for boxes still being followed: until then they stand still.
  // One that fails meanwhile stops it, so a blur is not left off its content unseen.
  const [finishing, setFinishing] = useState<{ failures: number } | null>(null);
  const finish = (): void => setFinishing({ failures: follow.failedIds.size });
  const { failedIds } = follow;
  useEffect(() => {
    if (!finishing || following) return;
    if (failedIds.size > finishing.failures) {
      setFinishing(null);
      openBlur([...failedIds].at(-1)!);
      return;
    }
    void (async () => {
      const res = await flushNow();
      setFinishing(null);
      // Keep the user here if the final save failed; the error shows in the bar.
      if (res.error) return;
      router.push(viewUrl);
    })();
  }, [finishing, following, failedIds, openBlur, flushNow, router, viewUrl]);

  return (
    <main className="flex h-screen flex-col overflow-hidden bg-canvas text-fg">
      <EditorTopBar
        slug={slug}
        title={initialTitle ?? ""}
        onBack={() => (following ? finish() : router.push(viewUrl))}
        onFinish={finish}
        status={status}
        busy={following ? followingText : null}
        finishing={finishing !== null}
        saveError={error}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={undo}
        onRedo={redo}
      />

      <EditorInspector
        panel={panel}
        onPanel={setPanel}
        open={panelOpen}
        onOpen={setPanelOpen}
        config={config}
        onConfig={update}
        backgroundImage={{
          ...backgroundImage,
          upload: async (file) => {
            const form = new FormData();
            form.set("image", file);
            const result = await uploadRecordingBackgroundAction(
              slug,
              form,
            ).catch(() => null);
            if (!result) return failedUpload;
            if (result.error !== null) return result.error;
            setBackgroundImage({
              url: result.url,
              background: result.background,
            });
            update({ background: result.background });
            return null;
          },
        }}
        hasWebcam={!!webcamUrl}
        aspect={aspectFromPlaceholder(width, height)}
        details={{ slug, sizeBytes, durationMs, viewCount, createdAt }}
        transcript={{
          slug,
          initialTranscript,
          transcriptStatus,
          initialHasEdits: transcriptHasEdits,
          cuts: trimPreview?.cuts ?? config.cuts,
          focusMs: trimPreview?.edgeMs ?? null,
          hoverWordAtRef,
          onCutsChange,
          onSeek: seekToMs,
          getCurrentMs,
          isPlaying,
          selection: selected?.from === "words" ? selected.span : null,
          onSelectionChange: selectWords,
          onTranscriptSaved: refreshCaptions,
        }}
        blur={{
          blurs,
          selectedId: selectedBlurId,
          onSelect: openBlur,
          drawKind,
          onDrawKind: setDrawKind,
          onAdd: (kind) => {
            setDrawKind(kind);
            addBlur(NEW_BLUR_BOX, kind);
          },
          onRemove: removeBlurs,
          detect,
          onShowMaybe: (item) => {
            pausePlayback();
            selectBlur(null);
            setMaybe(item);
            seekToMs(item.atMs);
          },
          onPreview: setBlurPreview,
          onCommit: commitBlur,
          onRetime: (blur, edge, toMs = getCurrentMs()) =>
            commitBlur(retimeBlur(blur, edge, toMs, recordingMs())),
          onFollow: (blur, on) =>
            commitBlur(setFollowing(blur, on, shownFrameMsRef.current)),
          follow,
          onSeek: seekToMs,
          onTogglePlay: () => playbackRef.current.togglePlay(),
          originalDeleted: props.originalDeleted,
          canDeleteOriginal:
            props.canDeleteOriginal &&
            blursEqual(config.blurs, initialConfig.blurs),
          onDeleteOriginal: async () => {
            const saved = await flushNow();
            if (saved.error) return saved;
            const res = await deleteOriginalAction(slug);
            // The video itself changed, and no undo leads back past this.
            if (!res.error) window.location.reload();
            return res;
          },
        }}
        stage={
          <RecordingPlayer
            ref={playerRef}
            videoUrl={videoUrl}
            posterUrl={posterUrl}
            webcamUrl={webcamUrl ?? undefined}
            serverDurationMs={durationMs}
            serverWidth={width}
            serverHeight={height}
            config={shownConfig}
            backgroundImageUrl={backgroundImage.url}
            className="rounded-none"
            captionsUrl={
              initialTranscript
                ? `/api/r/transcript/${slug}/captions?v=${captionsVersion}`
                : undefined
            }
            captionsLang={initialTranscript?.language ?? undefined}
            showCuts
            parkInCuts
            framePreview={false}
            fill
            onBlursPlaced={onBlursPlaced}
            floatingOverlay={() =>
              isHolding || unknownIds.size > 0 ? (
                <p
                  role="status"
                  className="absolute top-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/75 px-3 py-1.5 text-sm text-white tabular-nums"
                >
                  <Spinner />
                  {followingText}
                </p>
              ) : null
            }
            stageOverlay={
              editingBlurs ? (
                <EditorBlurStage
                  placeFramesRef={placeFramesRef}
                  blurs={placedBlurs}
                  maybe={shownMaybe}
                  selectedId={selectedBlurId}
                  onSelect={selectBlur}
                  drawKind={drawKind}
                  onDraw={(box) => addBlur(box, drawKind)}
                  onPause={pausePlayback}
                  onPreview={setBlurPreview}
                  onCommit={commitBlur}
                />
              ) : undefined
            }
          />
        }
        timeline={
          <EditorTimeline
            playerRef={playerRef}
            slug={slug}
            hasWebcam={!!webcamUrl}
            durationMs={durationMs}
            sizeBytes={sizeBytes}
            cuts={config.cuts}
            selection={selected?.from === "clip" ? selected.span : null}
            onSelectSpan={selectClip}
            onDeleteSelection={deleteSelection}
            onCutsChange={onCutsChange}
            onTrimPreview={setTrimPreview}
            onHoverMs={onTimelineHover}
            blur={{
              blurs,
              selectedId: selectedBlurId,
              onSelect: openBlur,
              onPreview: setBlurPreview,
              onCommit: commitBlur,
            }}
          />
        }
      />
    </main>
  );
}
