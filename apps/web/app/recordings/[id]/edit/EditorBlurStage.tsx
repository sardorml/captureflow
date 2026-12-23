"use client";

import { Move } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useAppMessages } from "@/components/app-i18n-provider";
import { Button } from "@/components/ui/button";
import { fmt } from "@/lib/i18n/format";
import { boxAt, insideFrame, placeAt } from "@/lib/recording/blur-path";
import {
  DEFAULT_BLUR_STYLES,
  blurInFrame,
  blurNumbers,
  boxFromDrag,
  isBlurActive,
  moveBox,
  resizeBox,
  type BlurBox,
  type BlurHandle,
  type BlurKind,
  type PlacedBlurs,
  type RecordingBlur,
} from "@/lib/recording/blurs";
import { cn } from "@/lib/utils";

type Props = {
  // Takes where the blurs were just drawn, so their frames go there too.
  placeFramesRef: RefObject<((placed: PlacedBlurs) => void) | null>;
  blurs: RecordingBlur[];
  // Outlined while its frame shows, to decide about it.
  maybe: { atMs: number; rect: BlurBox } | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  drawKind: BlurKind;
  onDraw: (box: BlurBox) => void;
  // Placing a box on a moving picture would put it somewhere else.
  onPause: () => void;
  onPreview: (blur: RecordingBlur | null) => void;
  onCommit: (blur: RecordingBlur) => void;
};

const HANDLES: { handle: BlurHandle; className: string }[] = [
  { handle: "nw", className: "-top-1.5 -left-1.5 cursor-nwse-resize" },
  { handle: "ne", className: "-top-1.5 -right-1.5 cursor-nesw-resize" },
  { handle: "sw", className: "-bottom-1.5 -left-1.5 cursor-nesw-resize" },
  { handle: "se", className: "-right-1.5 -bottom-1.5 cursor-nwse-resize" },
];
// A press that travels less than this is a click, not a box.
const DRAW_SLOP_PX = 6;
const KEY_STEP = 0.01;

const percent = (box: BlurBox) => ({
  left: `${box.x * 100}%`,
  top: `${box.y * 100}%`,
  width: `${box.width * 100}%`,
  height: `${box.height * 100}%`,
});

// Draws, moves and resizes the boxes right on the picture.
export function EditorBlurStage({
  placeFramesRef,
  blurs,
  maybe,
  selectedId,
  onSelect,
  drawKind,
  onDraw,
  onPause,
  onPreview,
  onCommit,
}: Props) {
  const t = useAppMessages().recordingEditor.blur;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const endDragRef = useRef<(() => void) | null>(null);
  const numbers = blurNumbers(blurs);
  const [drawing, setDrawing] = useState<BlurBox | null>(null);

  useEffect(() => () => endDragRef.current?.(), []);

  const framesRef = useRef(new Map<string, HTMLDivElement>());
  const maybeRef = useRef<HTMLDivElement | null>(null);
  const placedRef = useRef<PlacedBlurs>({ boxes: new Map(), frameMs: 0 });
  // Selected, but lost out of view: there is nothing on the picture to drag back.
  const [isGone, setIsGone] = useState(false);
  const selected = blurs.find((blur) => blur.id === selectedId);

  const placeFrames = useCallback(
    (placed: PlacedBlurs): void => {
      placedRef.current = placed;
      for (const [id, el] of framesRef.current) {
        const box = placed.boxes.get(id);
        el.style.visibility = box ? "visible" : "hidden";
        if (box) Object.assign(el.style, percent(box));
      }
      if (maybeRef.current && maybe) {
        const isShown = Math.floor(placed.frameMs + 0.01) === maybe.atMs;
        maybeRef.current.style.visibility = isShown ? "visible" : "hidden";
      }
      setIsGone(
        !!selected &&
          !placed.boxes.has(selected.id) &&
          isBlurActive(selected, placed.frameMs) &&
          boxAt(selected, placed.frameMs).lost,
      );
    },
    [selected, maybe],
  );
  // On every render, for frames that are new. The blurs are drawn before this
  // runs, so the one from the last render has to stay until it is replaced.
  useLayoutEffect(() => {
    placeFramesRef.current = placeFrames;
    placeFrames(placedRef.current);
  });
  useEffect(
    () => () => {
      placeFramesRef.current = null;
    },
    [placeFramesRef],
  );

  const frameMs = (): number => Math.floor(placedRef.current.frameMs + 0.01);
  // Playing, a blur is drawn a little larger than it is.
  const boxOf = (blur: RecordingBlur): BlurBox =>
    blurInFrame(blur, frameMs()) ?? insideFrame(boxAt(blur, frameMs()).box);

  const drag = (
    e: ReactPointerEvent,
    onMove: (dx: number, dy: number, moved: boolean) => void,
    onEnd: (moved: boolean) => void,
    onCancel: () => void,
  ): void => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (e.button !== 0 || !rect) return;
    e.preventDefault();
    e.stopPropagation();
    const { clientX, clientY } = e;
    let moved = false;
    const move = (ev: PointerEvent): void => {
      const x = ev.clientX - clientX;
      const y = ev.clientY - clientY;
      if (Math.hypot(x, y) > DRAW_SLOP_PX) moved = true;
      onMove(x / rect.width, y / rect.height, moved);
    };
    const stop = (): void => {
      endDragRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
    const up = (): void => {
      stop();
      onEnd(moved);
    };
    const cancel = (): void => {
      stop();
      onCancel();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    endDragRef.current = stop;
  };

  const startDraw = (e: ReactPointerEvent): void => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    onPause();
    const from = {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    };
    let box: BlurBox | null = null;
    onSelect(null);
    drag(
      e,
      (dx, dy, moved) => {
        if (!moved) return;
        box = boxFromDrag(from, { x: from.x + dx, y: from.y + dy });
        setDrawing(box);
      },
      () => {
        setDrawing(null);
        if (box) onDraw(box);
      },
      () => setDrawing(null),
    );
  };

  const startEdit = (
    e: ReactPointerEvent,
    blur: RecordingBlur,
    change: (box: BlurBox, dx: number, dy: number) => BlurBox,
  ): void => {
    let next: RecordingBlur | null = null;
    // Taken at the first move: until the pause is through, the box can go on.
    let from: { ms: number; box: BlurBox } | null = null;
    onPause();
    onSelect(blur.id);
    drag(
      e,
      (dx, dy) => {
        from ??= { ms: frameMs(), box: boxOf(blur) };
        next = placeAt(blur, from.ms, change(from.box, dx, dy));
        onPreview(next);
      },
      () => {
        if (next) onCommit(next);
      },
      () => onPreview(null),
    );
  };

  // Arrows move the box; with Shift they pull its bottom right corner.
  const onKeyDown = (e: ReactKeyboardEvent, blur: RecordingBlur): void => {
    const step = {
      ArrowLeft: [-KEY_STEP, 0],
      ArrowRight: [KEY_STEP, 0],
      ArrowUp: [0, -KEY_STEP],
      ArrowDown: [0, KEY_STEP],
    }[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const [dx, dy] = step as [number, number];
    onPause();
    const box = boxOf(blur);
    onCommit(
      placeAt(
        blur,
        frameMs(),
        e.shiftKey ? resizeBox(box, "se", dx, dy) : moveBox(box, dx, dy),
      ),
    );
  };

  return (
    <div
      ref={rootRef}
      data-blur-stage
      onPointerDown={startDraw}
      className="pointer-events-auto absolute inset-0 cursor-crosshair touch-none select-none"
    >
      {blurs.map((blur, i) => (
        <div
          key={blur.id}
          ref={(el) => {
            if (el) framesRef.current.set(blur.id, el);
            else framesRef.current.delete(blur.id);
          }}
          role="button"
          tabIndex={0}
          aria-label={fmt(t.items[blur.kind], { n: numbers[i]! })}
          aria-pressed={blur.id === selectedId}
          onFocus={() => onSelect(blur.id)}
          onKeyDown={(e) => onKeyDown(e, blur)}
          onPointerDown={(e) => startEdit(e, blur, moveBox)}
          className={cn(
            "invisible absolute cursor-move rounded-xs outline-2 outline-accent-bg",
            blur.id === selectedId ? "z-10 outline-solid" : "outline-dashed",
          )}
        >
          {blur.id === selectedId
            ? HANDLES.map(({ handle, className }) => (
                <span
                  key={handle}
                  data-blur-handle={handle}
                  onPointerDown={(e) =>
                    startEdit(e, blur, (box, dx, dy) =>
                      resizeBox(box, handle, dx, dy),
                    )
                  }
                  className={cn(
                    "absolute size-3 rounded-full border-2 border-white bg-accent-bg",
                    className,
                  )}
                />
              ))
            : null}
        </div>
      ))}
      {isGone && selected ? (
        <Button
          variant="outline"
          size="sm"
          className="absolute bottom-4 left-1/2 -translate-x-1/2"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            onPause();
            onCommit(placeAt(selected, frameMs(), boxOf(selected)));
          }}
        >
          <Move aria-hidden />
          {t.putBack}
        </Button>
      ) : null}
      {maybe ? (
        <div
          ref={maybeRef}
          data-maybe
          className="pointer-events-none invisible absolute rounded-xs bg-amber-400/20 outline-2 outline-amber-500 outline-dashed"
          style={percent(maybe.rect)}
        />
      ) : null}
      {drawing ? (
        <div
          className={cn(
            "pointer-events-none absolute rounded-xs",
            drawKind === "blur"
              ? "bg-accent-bg/20 outline-2 outline-accent-bg"
              : "border-4",
          )}
          style={{
            ...percent(drawing),
            borderColor: DEFAULT_BLUR_STYLES[drawKind].borderColor,
          }}
        >
          <span className="absolute top-1 left-1 rounded-sm bg-black/75 px-1.5 py-0.5 text-[11px] whitespace-nowrap text-white">
            {t.kinds[drawKind]}
          </span>
        </div>
      ) : null}
    </div>
  );
}
