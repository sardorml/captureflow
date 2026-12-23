"use client";

import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import {
  blurOnPoster,
  blurOutline,
  placeBlur,
  blurRadius,
  fillColor,
  inPaintOrder,
  type BlurBox,
  type PlacedBlurs,
  type RecordingBlur,
} from "@/lib/recording/blurs";
import { createFrameCanvas, type FrameCanvas } from "./frame-canvas";
import { watchFrames } from "./watch-frames";

// The video's own picture inside a box it is letterboxed in.
export function VideoFrameBox({
  aspect,
  children,
}: {
  aspect: number;
  children: ReactNode;
}) {
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center [container-type:size]">
      <div
        className="relative shrink-0 [container-type:inline-size]"
        style={{
          width: `min(100cqw, calc(100cqh * ${aspect}))`,
          aspectRatio: aspect,
        }}
      >
        {children}
      </div>
    </div>
  );
}

const percent = (box: BlurBox) => ({
  left: `${box.x * 100}%`,
  top: `${box.y * 100}%`,
  width: `${box.width * 100}%`,
  height: `${box.height * 100}%`,
});

/*
 * The blurs and highlights over the picture. With a video they follow the frame
 * it shows; without one, or while the poster covers it, they go where the poster
 * needs them. With `drawsPicture` the frame itself is shown from a canvas, which
 * changes in the same paint as they do.
 */
export function BlurLayer({
  blurs,
  aspect,
  videoRef,
  onPoster = false,
  drawsPicture = false,
  onPlaced,
}: {
  blurs: readonly RecordingBlur[];
  aspect: number;
  videoRef?: RefObject<HTMLVideoElement | null>;
  // The poster is still over the video.
  onPoster?: boolean;
  drawsPicture?: boolean;
  onPlaced?: (placed: PlacedBlurs) => void;
}) {
  const boxesRef = useRef(new Map<string, HTMLDivElement>());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onPlacedRef = useRef(onPlaced);
  onPlacedRef.current = onPlaced;
  const onPosterRef = useRef(onPoster);
  onPosterRef.current = onPoster;
  const blursRef = useRef(blurs);
  blursRef.current = blurs;
  const drawRef = useRef<(() => void) | null>(null);
  const isIdle = blurs.length === 0 && !onPlaced;

  // Goes on through edits: which frame a paused video shows is only told once.
  useLayoutEffect(() => {
    if (!videoRef || isIdle) return;
    let raf = 0;
    let watched: HTMLVideoElement | null = null;
    let unwatch: (() => void) | null = null;
    let picture: FrameCanvas | null = null;
    let frameMs: number | null = null;
    // The clock when the frame came: during a seek it is ahead of the picture.
    let clockMs = 0;
    const watch = (video: HTMLVideoElement): (() => void) => {
      const canvas = canvasRef.current;
      const kept = canvas && createFrameCanvas(video, canvas);
      picture = kept;
      const forget = (): void => {
        frameMs = null;
        kept?.clear();
      };
      video.addEventListener("emptied", forget);
      const stop = watchFrames(video, (ms) => {
        frameMs = clockMs = ms;
        kept?.capture();
      });
      return () => {
        stop();
        video.removeEventListener("emptied", forget);
        forget();
      };
    };
    const show = (
      place: (blur: RecordingBlur) => BlurBox | null,
    ): PlacedBlurs["boxes"] => {
      const boxes = new Map<string, BlurBox>();
      for (const blur of blursRef.current) {
        const el = boxesRef.current.get(blur.id);
        if (!el) continue;
        const box = place(blur);
        el.style.visibility = box ? "visible" : "hidden";
        if (!box) continue;
        Object.assign(el.style, percent(box));
        boxes.set(blur.id, box);
      }
      return boxes;
    };
    const draw = (): void => {
      const video = videoRef.current;
      if (video !== watched) {
        unwatch?.();
        watched = video;
        unwatch = video && watch(video);
      }
      if (!video?.seeking) clockMs = (video?.currentTime ?? 0) * 1000;
      const isDrawn = picture?.show(!onPosterRef.current) ?? false;
      const isPlaying = !isDrawn && !!video && !video.paused && !video.seeking;
      const hasPicture =
        !!video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
      const boxes = show((blur) =>
        placeBlur(blur, {
          onPoster: onPosterRef.current,
          frameMs: frameMs ?? (hasPicture ? clockMs : null),
          clockMs,
          isPlaying,
        }),
      );
      onPlacedRef.current?.({ boxes, frameMs: frameMs ?? clockMs });
    };
    const tick = (): void => {
      draw();
      raf = window.requestAnimationFrame(tick);
    };
    tick();
    drawRef.current = draw;
    return () => {
      drawRef.current = null;
      window.cancelAnimationFrame(raf);
      unwatch?.();
      show(blurOnPoster);
    };
  }, [videoRef, isIdle, drawsPicture]);
  useLayoutEffect(() => drawRef.current?.(), [blurs]);

  if (isIdle) return null;
  return (
    <>
      {drawsPicture ? (
        <canvas
          ref={canvasRef}
          aria-hidden
          className="pointer-events-none invisible absolute inset-0 -z-10 h-full w-full object-contain"
        />
      ) : null}
      <VideoFrameBox aspect={aspect}>
        <div className="absolute inset-0 overflow-hidden">
          {inPaintOrder(blurs).map((blur) => {
            const softness = blurRadius(blur) * 100;
            const filter = softness > 0 ? `blur(${softness}cqw)` : undefined;
            const { radius, border } = blurOutline(blur, 100, 100 / aspect);
            const box = blurOnPoster(blur);
            return (
              <div
                key={blur.id}
                ref={(el) => {
                  if (el) boxesRef.current.set(blur.id, el);
                  else boxesRef.current.delete(blur.id);
                }}
                data-blur-box
                className="absolute"
                style={{
                  ...percent(box ?? blur),
                  visibility: box ? "visible" : "hidden",
                  backdropFilter: filter,
                  WebkitBackdropFilter: filter,
                  backgroundColor: fillColor(blur) ?? undefined,
                  borderRadius: `${radius}cqw`,
                  border: border
                    ? `${border}cqw solid ${blur.borderColor}`
                    : undefined,
                }}
              />
            );
          })}
        </div>
      </VideoFrameBox>
    </>
  );
}
