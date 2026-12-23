import { describe, expect, it, vi } from "vitest";
import { createFrameCanvas } from "./frame-canvas";

function setup(videoWidth = 1880) {
  const drawImage = vi.fn();
  const video = {
    videoWidth,
    videoHeight: 1080,
    style: { objectPosition: "" },
  };
  const canvas = {
    width: 300,
    height: 150,
    style: { visibility: "" },
    getContext: () => ({ drawImage }),
  };
  const picture = createFrameCanvas(
    video as unknown as HTMLVideoElement,
    canvas as unknown as HTMLCanvasElement,
  );
  const isVideoSeen = () => video.style.objectPosition === "";
  const isCanvasSeen = () => canvas.style.visibility === "visible";
  return { video, canvas, picture, drawImage, isVideoSeen, isCanvasSeen };
}

describe("createFrameCanvas", () => {
  it("swaps the video's own picture for the kept frame and back", () => {
    const { canvas, picture, drawImage, isVideoSeen, isCanvasSeen } = setup();
    picture.capture();
    expect(canvas).toMatchObject({ width: 1880, height: 1080 });
    expect(drawImage).toHaveBeenCalledOnce();
    expect([isVideoSeen(), isCanvasSeen()]).toEqual([true, false]);
    picture.show(true);
    expect([isVideoSeen(), isCanvasSeen()]).toEqual([false, true]);
    picture.show(false);
    expect([isVideoSeen(), isCanvasSeen()]).toEqual([true, false]);
  });

  it("leaves the video alone while it has no frame to show for it", () => {
    const { picture, isVideoSeen } = setup(0);
    picture.capture();
    expect(picture.show(true)).toBe(false);
    expect(isVideoSeen()).toBe(true);
  });

  it("gives the picture back to the video when its source changes", () => {
    const { picture, isVideoSeen, isCanvasSeen } = setup();
    picture.capture();
    picture.show(true);
    picture.clear();
    expect([isVideoSeen(), isCanvasSeen()]).toEqual([true, false]);
    picture.show(true);
    expect(isVideoSeen()).toBe(true);
  });
});
