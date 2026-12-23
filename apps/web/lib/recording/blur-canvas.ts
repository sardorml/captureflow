import {
  blurOutline,
  blurRadius,
  fillColor,
  inPaintOrder,
  blurToDraw,
  isBlurActive,
  type RecordingBlur,
} from "./blurs";
import type { Rect } from "./export-plan";

type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/*
 * Draws the blurs and highlights over a picture already on a canvas. A blur
 * shrinks its box to a few pixels and stretches it back. Not ctx.filter: Safari
 * ignores it, and the export would come out sharp there without an error.
 */
export function createBlurPainter() {
  const scratch = [new OffscreenCanvas(1, 1), new OffscreenCanvas(1, 1)];

  const paint = (ctx: Canvas2D, box: Rect, cell: number): void => {
    const cols = Math.max(1, Math.round(box.width / cell));
    const rows = Math.max(1, Math.round(box.height / cell));
    let source: CanvasImageSource = ctx.canvas;
    let from = box;
    let turn = 0;
    // Halving each time averages every pixel; one big step would skip most.
    do {
      const width = Math.max(cols, Math.ceil(from.width / 2));
      const height = Math.max(rows, Math.ceil(from.height / 2));
      const step = scratch[turn % 2]!;
      step.width = width;
      step.height = height;
      const sctx = step.getContext("2d")!;
      sctx.imageSmoothingQuality = "high";
      sctx.drawImage(
        source,
        from.x,
        from.y,
        from.width,
        from.height,
        0,
        0,
        width,
        height,
      );
      source = step;
      from = { x: 0, y: 0, width, height };
      turn++;
    } while (from.width > cols || from.height > rows);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      source,
      0,
      0,
      from.width,
      from.height,
      box.x,
      box.y,
      box.width,
      box.height,
    );
  };

  // `frameMs` is when the picture is from, which can be well before `ms`.
  return (
    ctx: Canvas2D,
    blurs: readonly RecordingBlur[],
    ms: number,
    frameMs = ms,
  ): void => {
    const { width, height } = ctx.canvas;
    for (const item of inPaintOrder(blurs)) {
      const blur = isBlurActive(item, ms) ? blurToDraw(item, frameMs) : null;
      if (!blur) continue;
      const x = Math.floor(blur.x * width);
      const y = Math.floor(blur.y * height);
      const box = {
        x,
        y,
        width: Math.ceil((blur.x + blur.width) * width) - x,
        height: Math.ceil((blur.y + blur.height) * height) - y,
      };
      const left = Math.max(0, x);
      const top = Math.max(0, y);
      const seen = {
        x: left,
        y: top,
        width: Math.min(width, x + box.width) - left,
        height: Math.min(height, y + box.height) - top,
      };
      if (seen.width <= 0 || seen.height <= 0) continue;
      const { radius, border } = blurOutline(blur, width, height);
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.width, box.height, radius);
      const softness = blurRadius(blur) * width;
      const fill = fillColor(blur);
      if (softness > 0) {
        ctx.save();
        ctx.clip();
        paint(ctx, seen, Math.max(2, softness * 2));
        ctx.restore();
      }
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      ctx.restore();
      if (border > 0) paintBorder(ctx, box, radius, border, blur.borderColor);
    }
  };
}

function paintBorder(
  ctx: Canvas2D,
  box: Rect,
  radius: number,
  border: number,
  color: string,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.width, box.height, radius);
  ctx.roundRect(
    box.x + border,
    box.y + border,
    Math.max(0, box.width - 2 * border),
    Math.max(0, box.height - 2 * border),
    Math.max(0, radius - border),
  );
  ctx.fillStyle = color;
  ctx.fill("evenodd");
  ctx.restore();
}
