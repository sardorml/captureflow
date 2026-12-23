"use client";

import {
  Controls,
  Hotkey,
  PlaybackRateButton as PlaybackRateButtonPrimitive,
  SeekButton as SeekButtonPrimitive,
  Time,
  Tooltip,
  selectControls,
  selectFullscreen,
  selectPlayback,
  selectPlaybackRate,
  selectTime,
} from "@videojs/react";
import { SeekIcon } from "@videojs/react/icons";
import { usePlayer } from "@videojs/react/video";
import { Play, RotateCcw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { useAppMessages } from "@/components/app-i18n-provider";
import { AirPlayButton } from "@/components/videojs/ui/airplay-button";
import { BufferingIndicator } from "@/components/videojs/ui/buffering-indicator";
import { Button } from "@/components/videojs/ui/button";
import { ButtonTooltip } from "@/components/videojs/ui/button-tooltip";
import { CaptionsButton } from "@/components/videojs/ui/captions-button";
import { CastButton } from "@/components/videojs/ui/cast-button";
import { Container } from "@/components/videojs/ui/container";
import { ErrorDialog } from "@/components/videojs/ui/error-dialog";
import { FullscreenButton } from "@/components/videojs/ui/fullscreen-button";
import { PiPButton } from "@/components/videojs/ui/pip-button";
import { PlayButton } from "@/components/videojs/ui/play-button";
import { BlurLayer, VideoFrameBox } from "./BlurLayer";
import { PosterLayer } from "./PosterLayer";
import { TimeSlider } from "@/components/videojs/ui/time-slider";
import { VolumePopover } from "@/components/videojs/ui/volume-popover";
import { VideoGestures } from "@/components/videojs/video/behaviors/gestures";
import { VideoStatusIndicators } from "@/components/videojs/video/display/status-indicators";
import { AudioTrackMenu } from "@/components/videojs/ui/audio-track-menu";
import { PlaybackRateSubmenu } from "@/components/videojs/ui/playback-rate-submenu";
import { QualityMenu } from "@/components/videojs/ui/quality-menu";
import { SettingsMenu } from "@/components/videojs/ui/settings-menu";
import { CaptionsMenu } from "./CaptionsMenu";
import "./player.css";
import { cn } from "@/lib/utils";
import { formatTimestamp } from "@/lib/format";
import { type ChapterCue } from "@/lib/recording/chapter-cues";
import {
  hidesPicture,
  type PlacedBlurs,
  type RecordingBlur,
} from "@/lib/recording/blurs";
import {
  effectiveDurationMs,
  toEditedMs,
  toSourceMs,
  type RecordingCut,
} from "@/lib/recording/cuts";
import { EditedTimeSlider } from "./EditedTimeSlider";
import { FramePreview } from "./FramePreview";
import { useAfterLoad } from "./use-after-load";
import { useFitStage } from "./use-fit-stage";
import { useFrameStrip } from "./use-frame-strip";
import {
  recordingBackgroundStyle,
  recordingFrameStyle,
  type RecordingFrame,
} from "./layout";
import {
  WebcamBubble,
  webcamBubbleLayout,
  type RecordingWebcam,
} from "./WebcamBubble";
import type { CaptionPrefs } from "@/lib/recording/caption-prefs";

// Info handed to the progressOverlay slot, which covers the time slider so
// the public viewer can place reaction markers on it without forking the
// player. `toTimelineMs` maps a recording time onto whatever timeline the
// slider shows (the edited one in the viewer); `currentSeconds` is already
// on that timeline.
export type ProgressOverlayInfo = {
  durationSeconds: number;
  currentSeconds: number;
  controlsVisible: boolean;
  toTimelineMs: (sourceMs: number) => number;
};

export type { RecordingWebcam };

export type RecordingSkinProps = {
  children: ReactNode;
  className?: string;
  sizeStyle: CSSProperties;
  aspect: number;
  frame: RecordingFrame;
  captionPrefs: CaptionPrefs;
  onCaptionPrefs: (patch: Partial<CaptionPrefs>) => void;
  webcam: RecordingWebcam | null;
  webcamRef: RefObject<HTMLVideoElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  blurs: RecordingBlur[];
  stageOverlay?: ReactNode;
  onBlursPlaced?: (placed: PlacedBlurs) => void;
  syncingCamera: boolean;
  compact: boolean;
  alwaysVisible: boolean;
  serverDurationMs: number | null;
  cuts: RecordingCut[];
  showCuts: boolean;
  cues: ChapterCue[];
  videoUrl: string;
  posterUrl?: string;
  posterBlur?: string | null;
  // Shows the frame under the pointer above the time slider.
  framePreview: boolean;
  previewLoopUrl?: string;
  previewCaptions?: { url: string; lang: string };
  progressOverlay?: (info: ProgressOverlayInfo) => ReactNode;
  // Covers the whole player and stays put when the controls hide.
  floatingOverlay?: (info: ProgressOverlayInfo) => ReactNode;
  controlsExtra?: ReactNode;
};

type Timeline = Omit<ProgressOverlayInfo, "controlsVisible"> & {
  edited: boolean;
};

const SKIP_SECONDS = 5;
const identityMs = (ms: number): number => ms;
// Captions ride above the full-width bar while the controls show; the stock
// value only clears the stock pill.
const CAPTION_LIFT = {
  "--media-caption-controls-y": "calc(var(--media-spacing) * -22)",
} as CSSProperties;
// Top captions hang a little under the edge and stay put when the controls
// show; the size is read by globals.css off data-caption-size.
const CAPTION_TOP = {
  "--media-caption-track-y": "calc(var(--media-spacing) * 3)",
  "--media-caption-controls-y": "calc(var(--media-spacing) * 3)",
} as CSSProperties;
// Only the slider fill and the bottom line take the brand blue; the skin's
// accent would also tint the buttons.
const FILL_COLOR = "#2563eb";
const PREVIEW_LOOP_SECONDS = 4;
// How far the camera may lag the main picture before it is snapped back.
const PREVIEW_SYNC_SLOP_SECONDS = 0.25;

/*
 * The stock Video.js video skin (vendored under components/videojs) with the
 * recording-specific layers added: the background frame, the webcam PiP, the
 * reaction overlay slot above the time slider, extra controls, 5s seek steps
 * and a compact variant for embeds.
 */
export function RecordingSkin({
  children,
  className,
  sizeStyle,
  aspect,
  frame,
  captionPrefs,
  onCaptionPrefs,
  webcam,
  webcamRef,
  videoRef,
  blurs,
  stageOverlay,
  onBlursPlaced,
  syncingCamera,
  compact,
  alwaysVisible,
  serverDurationMs,
  cuts,
  showCuts,
  cues,
  videoUrl,
  posterUrl,
  posterBlur,
  framePreview,
  previewLoopUrl,
  previewCaptions,
  progressOverlay,
  floatingOverlay,
  controlsExtra,
}: RecordingSkinProps) {
  const isFullscreen = usePlayer(selectFullscreen)?.isFullscreen ?? false;
  const controlsVisible = usePlayer(selectControls)?.controlsVisible ?? true;
  const started = usePlayer(selectPlayback)?.started ?? false;
  const isEditor = !!onBlursPlaced;
  const previewing = !!previewLoopUrl && !started;
  // The loops wait for the page: the poster is the first paint, not them.
  const loopReady = useAfterLoad();
  const isLooping = previewing && loopReady && !stageOverlay;
  const previewMain = useRef<HTMLVideoElement | null>(null);
  const previewCam = useRef<HTMLVideoElement | null>(null);
  // The main loop is the clock: it rewinds at the mark and the camera loop,
  // which loaded on its own schedule, is kept on its time.
  const syncPreview = useCallback(() => {
    const main = previewMain.current;
    if (!main) return;
    if (main.currentTime >= PREVIEW_LOOP_SECONDS) main.currentTime = 0;
    const cam = previewCam.current;
    if (
      cam &&
      Math.abs(cam.currentTime - main.currentTime) > PREVIEW_SYNC_SLOP_SECONDS
    ) {
      cam.currentTime = main.currentTime;
    }
  }, []);
  const timeline = useTimeline(serverDurationMs, cuts, showCuts);
  const hasFrame = frame.background !== "transparent";
  const stage = useFitStage(hasFrame, aspect);

  return (
    <Container
      className={cn(
        "@container block max-sm:h-auto! max-sm:w-full!",
        (isFullscreen || compact) && "rounded-none",
        className,
      )}
      style={{
        ...(isFullscreen ? {} : sizeStyle),
        ...(captionPrefs.position === "top" ? CAPTION_TOP : CAPTION_LIFT),
      }}
      data-theme="default"
      data-preset="video"
      data-compact={compact || undefined}
      data-caption-size={captionPrefs.size}
      data-caption-position={captionPrefs.position}
    >
      {/* With a background the video shrinks by the frame's padding so the bg
          paints around it; `transparent` fills edge-to-edge. The stage
          keeps the video's aspect, centred, and carries the background, so
          the frame is the same in a box of another shape (fullscreen, the
          editor's stage) as on the share page. */}
      <div
        ref={stage.ref}
        className="absolute inset-0 m-auto rounded-[inherit] [container-type:inline-size]"
        style={{
          ...stage.style,
          ...recordingBackgroundStyle(frame.background, frame.imageUrl),
        }}
      >
        <div
          className={cn(
            "isolate",
            hasFrame ? "absolute overflow-hidden" : "absolute inset-0",
          )}
          style={hasFrame ? recordingFrameStyle(frame) : undefined}
        >
          {children}
          {/* The video's own poster paints as it downloads, strip by strip.
              Its blur covers that, and the sharp frame fades in whole; once
              playback starts the element's poster holds the gap to the first
              frame. */}
          {posterUrl && !started && !stageOverlay ? (
            <PosterLayer posterUrl={posterUrl} posterBlur={posterBlur} />
          ) : null}
          {previewing && loopReady ? (
            <LoopVideo
              url={previewLoopUrl}
              videoRef={previewMain}
              onTimeUpdate={syncPreview}
              className="pointer-events-none absolute inset-0 block h-full w-full object-contain"
            >
              {previewCaptions ? (
                <track
                  kind="captions"
                  src={previewCaptions.url}
                  srcLang={previewCaptions.lang}
                  default
                />
              ) : null}
            </LoopVideo>
          ) : null}
          <BlurLayer
            blurs={blurs}
            aspect={aspect}
            videoRef={isLooping ? previewMain : videoRef}
            onPoster={!started && !stageOverlay && !isLooping}
            drawsPicture={isEditor && !isLooping}
            onPlaced={onBlursPlaced}
          />
          {stageOverlay ? (
            <VideoFrameBox aspect={aspect}>{stageOverlay}</VideoFrameBox>
          ) : null}
        </div>
      </div>

      {webcam ? (
        <WebcamBubble
          webcam={webcam}
          videoRef={webcamRef}
          fluid={compact}
          concealed={previewing}
          preload={previewLoopUrl ? "metadata" : "auto"}
        />
      ) : null}
      {webcam && previewing && loopReady && !webcam.hidden ? (
        <LoopVideo
          url={webcam.url}
          videoRef={previewCam}
          {...webcamBubbleLayout(webcam, compact)}
        />
      ) : null}

      {isEditor ? <EditorBuffering /> : <BufferingIndicator />}
      <ErrorDialog />
      {stageOverlay ? null : <StartOverlay compact={compact} />}

      {syncingCamera ? (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <span className="block h-10 w-10 animate-spin rounded-full border-2 border-white/30 border-t-white" />
        </div>
      ) : null}

      {floatingOverlay ? (
        <div className="pointer-events-none absolute inset-0 z-20">
          {floatingOverlay({ ...timeline, controlsVisible })}
        </div>
      ) : null}

      {stageOverlay ? null : (
        <RecordingControls
          compact={compact}
          alwaysVisible={alwaysVisible}
          timeline={timeline}
          cuts={cuts}
          cues={cues}
          videoUrl={videoUrl}
          framePreview={framePreview}
          controlsVisible={controlsVisible}
          progressOverlay={progressOverlay}
          controlsExtra={controlsExtra}
          captionLook={{ prefs: captionPrefs, onChange: onCaptionPrefs }}
          blurs={blurs}
        />
      )}

      <BottomProgress timeline={timeline} hidden={controlsVisible} />
      <RecordingHotkeys canLeavePage={!hidesPicture(blurs)} />
      {stageOverlay ? null : <VideoGestures />}
      <VideoStatusIndicators />
    </Container>
  );
}

// A hairline along the bottom edge that stands in for the slider while the
// controls are hidden.
function BottomProgress({
  timeline,
  hidden,
}: {
  timeline: Timeline;
  hidden: boolean;
}) {
  const { currentSeconds, durationSeconds } = timeline;
  const fraction =
    durationSeconds > 0 ? Math.min(1, currentSeconds / durationSeconds) : 0;
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-0 z-20 h-1.5 transition-opacity duration-media-controls ease-out",
        hidden && "opacity-0",
      )}
      data-bottom-progress
      aria-hidden="true"
    >
      <div
        className="h-full"
        style={{ width: `${fraction * 100}%`, backgroundColor: FILL_COLOR }}
      />
    </div>
  );
}

// Compact players (embeds) loop the first seconds muted until the first
// play, in place of a static poster.
function LoopVideo({
  url,
  videoRef,
  onTimeUpdate,
  className,
  style,
  children,
}: {
  url: string;
  videoRef: RefObject<HTMLVideoElement | null>;
  onTimeUpdate?: () => void;
  className: string;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  return (
    <video
      ref={videoRef}
      src={url}
      className={className}
      style={style}
      muted
      autoPlay
      loop
      playsInline
      aria-hidden="true"
      onTimeUpdate={onTimeUpdate}
    >
      {children}
    </video>
  );
}

// Stops the container's tap gesture from also toggling playback.
function stopPropagation(e: SyntheticEvent): void {
  e.stopPropagation();
}

// It covers the whole picture, and dragging the timeline is not slow loading.
function EditorBuffering() {
  const isSeeking = usePlayer(selectTime)?.seeking ?? false;
  return isSeeking ? null : <BufferingIndicator />;
}

function StartOverlay({ compact }: { compact: boolean }) {
  const m = useAppMessages();
  const playback = usePlayer(selectPlayback);
  const time = usePlayer(selectTime);
  if (!playback) return null;

  if (playback.ended) {
    return (
      <button
        type="button"
        onPointerDown={stopPropagation}
        onPointerUp={stopPropagation}
        onClick={(e) => {
          e.stopPropagation();
          void time?.seek(0);
          void playback.play();
        }}
        className="absolute inset-0 z-20 flex cursor-pointer items-center justify-center bg-black/55 backdrop-blur-[1px] focus:outline-none"
        aria-label={m.player.overlay.watchAgain}
      >
        <span className="flex items-center gap-3 text-white">
          <RotateCcw className="h-7 w-7" />
          <span className="text-xl font-semibold">
            {m.player.overlay.watchAgain}
          </span>
        </span>
      </button>
    );
  }

  if (playback.started) return null;
  return (
    <button
      type="button"
      onPointerDown={stopPropagation}
      onPointerUp={stopPropagation}
      onClick={(e) => {
        e.stopPropagation();
        void playback.play();
      }}
      className="group absolute inset-0 z-20 flex cursor-pointer items-center justify-center bg-black/10 transition-colors hover:bg-black/20 focus:outline-none"
      aria-label={m.player.controls.buttons.play}
    >
      {/* The same button as the landing page's demo. */}
      {compact ? (
        <span className="flex h-20 w-20 items-center justify-center rounded-full bg-blue-600 shadow-2xl shadow-blue-950/40 ring-8 ring-blue-600/30 transition-transform duration-200 ease-out group-hover:scale-[1.06] motion-reduce:transition-none">
          <Play className="size-9 translate-x-0.5 fill-white text-white" />
        </span>
      ) : (
        <span className="flex h-24 w-24 items-center justify-center rounded-full bg-blue-600 shadow-2xl shadow-blue-950/40 ring-[10px] ring-blue-600/30 transition-transform duration-200 ease-out group-hover:scale-[1.06] motion-reduce:transition-none sm:h-28 sm:w-28">
          <Play className="size-10 translate-x-0.5 fill-white text-white sm:size-11" />
        </span>
      )}
    </button>
  );
}

// Players of the system's own (picture-in-picture, casting, an iPhone's full
// screen) get the bare file, without the blurs drawn over it.
function RecordingHotkeys({ canLeavePage }: { canLeavePage: boolean }) {
  return (
    <>
      <Hotkey keys="Space" action="togglePaused" />
      <Hotkey keys="k" action="togglePaused" />
      <Hotkey keys="m" action="toggleMuted" />
      <Hotkey keys="ArrowLeft" action="seekStep" value={-SKIP_SECONDS} />
      <Hotkey keys="j" action="seekStep" value={-SKIP_SECONDS} />
      <Hotkey keys="ArrowRight" action="seekStep" value={SKIP_SECONDS} />
      <Hotkey keys="l" action="seekStep" value={SKIP_SECONDS} />
      <Hotkey keys="ArrowUp" action="volumeStep" />
      <Hotkey keys="ArrowDown" action="volumeStep" />
      <Hotkey keys="0-9" action="seekToPercent" />
      <Hotkey keys="Home" action="seekToPercent" value={0} />
      <Hotkey keys="End" action="seekToPercent" value={100} />
      <Hotkey keys=">" action="speedUp" />
      <Hotkey keys="<" action="speedDown" />
      {canLeavePage || document.fullscreenEnabled ? (
        <Hotkey keys="f" action="toggleFullscreen" />
      ) : null}
      <Hotkey keys="c" action="toggleSubtitles" />
      {canLeavePage ? (
        <Hotkey keys="i" action="togglePictureInPicture" />
      ) : null}
    </>
  );
}

function SeekStepButton({ seconds }: { seconds: number }) {
  return (
    <ButtonTooltip side="top">
      <SeekButtonPrimitive
        seconds={seconds}
        render={<Button />}
        className="relative"
      >
        <SeekIcon
          className={cn(
            "size-media-icon drop-shadow-media-icon",
            seconds < 0 && "-scale-x-100",
          )}
        />
        <span className="pointer-events-none absolute mt-[1px] text-[8px] font-bold leading-none">
          {Math.abs(seconds)}
        </span>
      </SeekButtonPrimitive>
    </ButtonTooltip>
  );
}

// Hatched marks over the slider where the player will skip.
function CutGaps({
  cuts,
  durationSeconds,
}: {
  cuts: RecordingCut[];
  durationSeconds: number;
}) {
  if (cuts.length === 0 || durationSeconds <= 0) return null;
  const totalMs = durationSeconds * 1000;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2"
    >
      {cuts.map((cut) => (
        <span
          key={cut.startMs}
          className="absolute inset-y-0 rounded-media-pill bg-[repeating-linear-gradient(135deg,rgba(0,0,0,0.75)_0_2px,rgba(255,255,255,0.55)_2px_4px)]"
          style={{
            left: `${(cut.startMs / totalMs) * 100}%`,
            width: `${((cut.endMs - cut.startMs) / totalMs) * 100}%`,
          }}
        />
      ))}
    </div>
  );
}

const TIME_CLASS =
  "tabular-nums transition-opacity duration-media-slow ease-out data-unavailable:opacity-50";

// Current / total time, in place of Time.Value: it runs on the edited
// timeline and knows the duration before the media does.
function ClockTime({
  type,
  cuts,
  durationSeconds,
}: {
  type: "current" | "duration";
  cuts: RecordingCut[];
  durationSeconds: number;
}) {
  const m = useAppMessages();
  const currentTime = usePlayer(selectTime)?.currentTime ?? 0;
  const seconds =
    type === "current"
      ? toEditedMs(currentTime * 1000, cuts) / 1000
      : durationSeconds;
  return (
    <time
      className={TIME_CLASS}
      data-unavailable={durationSeconds > 0 ? undefined : ""}
      aria-label={
        type === "current"
          ? m.player.controls.time.current
          : m.player.controls.time.duration
      }
    >
      {formatTimestamp(seconds * 1000)}
    </time>
  );
}

// With cuts the editor keeps the real timeline and marks them; every other
// player runs its slider and clock on the edited timeline.
function useTimeline(
  serverDurationMs: number | null,
  cuts: RecordingCut[],
  showCuts: boolean,
): Timeline {
  const time = usePlayer(selectTime);
  const duration = time?.duration ?? 0;
  const sourceSeconds =
    duration > 0 ? duration : serverDurationMs ? serverDurationMs / 1000 : 0;
  const edited = !showCuts && cuts.length > 0;
  const toTimelineMs = useMemo(
    () => (edited ? (ms: number) => toEditedMs(ms, cuts) : identityMs),
    [edited, cuts],
  );
  return {
    edited,
    durationSeconds: edited
      ? effectiveDurationMs(sourceSeconds * 1000, cuts) / 1000
      : sourceSeconds,
    currentSeconds: toTimelineMs((time?.currentTime ?? 0) * 1000) / 1000,
    toTimelineMs,
  };
}

type RecordingControlsProps = {
  compact: boolean;
  alwaysVisible: boolean;
  timeline: Timeline;
  cuts: RecordingCut[];
  cues: ChapterCue[];
  videoUrl: string;
  framePreview: boolean;
  controlsVisible: boolean;
  progressOverlay?: (info: ProgressOverlayInfo) => ReactNode;
  controlsExtra?: ReactNode;
  captionLook: {
    prefs: CaptionPrefs;
    onChange: (patch: Partial<CaptionPrefs>) => void;
  };
  blurs: RecordingBlur[];
};

function RateButton() {
  const rate = usePlayer(selectPlaybackRate)?.playbackRate ?? 1;
  return (
    <ButtonTooltip side="top">
      <PlaybackRateButtonPrimitive
        render={<Button />}
        className="text-[13px] font-semibold tabular-nums"
      >
        {Number.isInteger(rate) ? rate : rate.toFixed(2).replace(/0$/, "")}×
      </PlaybackRateButtonPrimitive>
    </ButtonTooltip>
  );
}

/*
 * A bar along the bottom edge over the controls gradient: the time slider
 * runs edge to edge on top, then transport on the left, the clock in the
 * middle and the toggles on the right. The compact variant (embeds) keeps
 * play, volume, the slot for inline reactions and fullscreen.
 */
function RecordingControls({
  compact,
  alwaysVisible,
  timeline,
  cuts,
  cues,
  videoUrl,
  framePreview,
  controlsVisible,
  progressOverlay,
  controlsExtra,
  captionLook,
  blurs,
}: RecordingControlsProps) {
  const { edited, durationSeconds, currentSeconds, toTimelineMs } = timeline;
  const frames = useFrameStrip(framePreview ? videoUrl : null);
  const sourceSecondsAt = useCallback(
    (fraction: number) => {
      const seconds = fraction * durationSeconds;
      return edited ? toSourceMs(seconds * 1000, cuts) / 1000 : seconds;
    },
    [edited, durationSeconds, cuts],
  );
  const canLeavePage = !hidesPicture(blurs);
  const preview = framePreview ? (
    <FramePreview
      strip={frames}
      blurs={blurs}
      sourceSecondsAt={sourceSecondsAt}
    />
  ) : undefined;

  return (
    <Controls.Root visibility={alwaysVisible ? "always" : "auto"}>
      {/* Only the toolbar strip darkens; the picture above stays as it is. */}
      <Controls.Backdrop
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 z-10 h-36 rounded-b-[inherit]",
          "bg-[linear-gradient(to_top,rgba(0,0,0,0.6),rgba(0,0,0,0.25)_50%,transparent)]",
          "transition-opacity duration-media-controls ease-out not-data-visible:opacity-0",
        )}
      />
      <Controls.Content
        className={cn(
          "video-controls group/controls absolute inset-x-0 bottom-0 z-30 flex flex-col",
          "text-media-controls-foreground text-shadow-media",
          "transition-[opacity,translate] duration-media-controls-enter ease-out",
          "not-data-visible:pointer-events-none not-data-visible:translate-y-2 not-data-visible:opacity-0",
          "not-data-visible:duration-media-controls",
        )}
      >
        <Tooltip.Provider>
          <div
            className="group/bar relative flex items-center [--media-slider-height:--spacing(5)]"
            style={{ "--media-primary": FILL_COLOR } as CSSProperties}
          >
            {progressOverlay ? (
              <div className="pointer-events-none absolute inset-0 z-10">
                {progressOverlay({
                  durationSeconds,
                  currentSeconds,
                  controlsVisible,
                  toTimelineMs,
                })}
              </div>
            ) : null}
            {edited ? (
              <EditedTimeSlider
                cuts={cuts}
                cues={cues}
                durationSeconds={durationSeconds}
                preview={preview}
              />
            ) : (
              <>
                <TimeSlider
                  className="rounded-none"
                  previewOverflow="clamp"
                  preview={preview}
                />
                <CutGaps cuts={cuts} durationSeconds={durationSeconds} />
              </>
            )}
          </div>

          <Controls.Group className="relative flex items-center gap-0.5 px-1.5 pt-0.5 pb-1.5 rtl:flex-row-reverse media-lg:px-2 media-lg:pb-2">
            <ButtonTooltip side="top">
              <PlayButton />
            </ButtonTooltip>
            {compact ? null : (
              <>
                <SeekStepButton seconds={-SKIP_SECONDS} />
                <SeekStepButton seconds={SKIP_SECONDS} />
              </>
            )}
            <VolumePopover />

            {compact ? null : (
              <div className="pointer-events-none absolute inset-x-0 flex justify-center media-max-lg:hidden">
                <span className="flex items-center gap-1.5 text-sm font-medium tabular-nums">
                  <ClockTime
                    type="current"
                    cuts={edited ? cuts : []}
                    durationSeconds={durationSeconds}
                  />
                  <span className="opacity-60">/</span>
                  <ClockTime
                    type="duration"
                    cuts={edited ? cuts : []}
                    durationSeconds={durationSeconds}
                  />
                </span>
              </div>
            )}

            <div className="flex-1" />

            {controlsExtra}

            {compact ? null : (
              <>
                <ButtonTooltip side="top">
                  <CaptionsButton />
                </ButtonTooltip>
                <RateButton />
                <SettingsMenu>
                  <QualityMenu />
                  <AudioTrackMenu />
                  <PlaybackRateSubmenu />
                  <CaptionsMenu
                    prefs={captionLook.prefs}
                    onChange={captionLook.onChange}
                  />
                </SettingsMenu>
                {canLeavePage ? (
                  <>
                    <ButtonTooltip side="top">
                      <CastButton className="media-max-lg:hidden" />
                    </ButtonTooltip>
                    <ButtonTooltip side="top">
                      <AirPlayButton className="media-max-lg:hidden" />
                    </ButtonTooltip>
                    <ButtonTooltip side="top">
                      <PiPButton className="media-max-lg:hidden" />
                    </ButtonTooltip>
                  </>
                ) : null}
              </>
            )}
            {canLeavePage || document.fullscreenEnabled ? (
              <ButtonTooltip side="top">
                <FullscreenButton />
              </ButtonTooltip>
            ) : null}
          </Controls.Group>
        </Tooltip.Provider>
      </Controls.Content>
    </Controls.Root>
  );
}
