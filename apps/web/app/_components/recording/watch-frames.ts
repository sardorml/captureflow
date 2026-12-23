// A seek shows the old frame until the new one is painted.
const SEEK_HOLD_MS = 150;
const SEEK_JUMP_SECONDS = 0.3;

/*
 * Reports the recording time of the frame on screen, each time it changes. The
 * element's own clock runs ahead of the picture, most of all while it seeks.
 */
export function watchFrames(
  video: HTMLVideoElement,
  onFrame: (ms: number) => void,
): () => void {
  if (
    video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    !video.seeking
  ) {
    onFrame(video.currentTime * 1000);
  }
  // Older Firefox has none.
  if (typeof video.requestVideoFrameCallback === "function") {
    const next: VideoFrameRequestCallback = (_, frame) => {
      onFrame(frame.mediaTime * 1000);
      handle = video.requestVideoFrameCallback(next);
    };
    let handle = video.requestVideoFrameCallback(next);
    return () => video.cancelVideoFrameCallback(handle);
  }
  let last = -1;
  let reported = -1;
  let holdUntil = 0;
  const tick = (now: number): void => {
    const seconds = video.currentTime;
    if (video.seeking || Math.abs(seconds - last) > SEEK_JUMP_SECONDS) {
      holdUntil = now + SEEK_HOLD_MS;
    }
    last = seconds;
    if (now >= holdUntil && seconds !== reported) {
      reported = seconds;
      onFrame(seconds * 1000);
    }
    raf = window.requestAnimationFrame(tick);
  };
  let raf = window.requestAnimationFrame(tick);
  return () => window.cancelAnimationFrame(raf);
}
