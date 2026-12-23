export type FrameCanvas = {
  // Keeps the frame the video shows now.
  capture: () => void;
  // Shows the kept frame in place of the video's own. False while there is none.
  show: (isWanted: boolean) => boolean;
  clear: () => void;
};

/*
 * The browser puts a video's next frame on screen by itself, up to a refresh
 * before anything on the page can move with it. A canvas changes along with the
 * page, so it stands in for the video, playing or not: the two differ a little in
 * colour, which would show at every swap. It lies behind the element, whose own
 * picture is moved out of its box, so the captions stay.
 */
export function createFrameCanvas(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): FrameCanvas {
  const ctx = canvas.getContext("2d", { alpha: false });
  let hasFrame = false;
  let isShown = false;
  const show = (isWanted: boolean): boolean => {
    const next = isWanted && hasFrame;
    if (next === isShown) return isShown;
    isShown = next;
    canvas.style.visibility = next ? "visible" : "hidden";
    video.style.objectPosition = next ? "-100000px 0" : "";
    return isShown;
  };
  return {
    capture: () => {
      const { videoWidth, videoHeight } = video;
      if (!ctx || !videoWidth || !videoHeight) return;
      if (canvas.width !== videoWidth || canvas.height !== videoHeight) {
        canvas.width = videoWidth;
        canvas.height = videoHeight;
      }
      ctx.drawImage(video, 0, 0);
      hasFrame = true;
    },
    show,
    clear: () => {
      show(false);
      hasFrame = false;
    },
  };
}
