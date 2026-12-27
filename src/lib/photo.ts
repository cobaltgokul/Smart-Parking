import type { FoundBay } from "./detect";

/** Opens a photo, or the first frame of a video, at a sensible size. */
export async function openPhoto(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    if (file.type.startsWith("video/")) {
      const video = await firstFrame(url);
      return draw(video, video.videoWidth, video.videoHeight, 1400);
    }
    const img = new Image();
    img.src = url;
    await img.decode();
    return draw(img, img.naturalWidth, img.naturalHeight, 1400);
  } catch {
    throw new Error("This file can't be opened. Use a JPG, PNG or WebP photo, or an MP4 video.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Finds the bays in a photo. */
export function scanPhoto(photo: HTMLCanvasElement): Promise<FoundBay[]> {
  const small = draw(photo, photo.width, photo.height, 900);
  const { data, width, height } = small.getContext("2d")!.getImageData(0, 0, small.width, small.height);
  const worker = new Worker(new URL("./scan.worker.ts", import.meta.url), { type: "module" });
  return new Promise<FoundBay[]>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<FoundBay[]>) => resolve(e.data);
    worker.onerror = () => reject(new Error("The scan stopped. Reload the page and try again."));
    worker.postMessage({ data, width, height });
  }).finally(() => worker.terminate());
}

function draw(source: CanvasImageSource, w: number, h: number, maxSide: number): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const c = canvas.getContext("2d")!;
  c.imageSmoothingQuality = "high";
  c.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function firstFrame(url: string) {
  return new Promise<HTMLVideoElement>((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.onloadeddata = () => resolve(video);
    video.onerror = reject;
    video.src = url;
  });
}
