import type { DocumentKind } from "./document-fields";

const maxBytes = 10 * 1024 * 1024;
const maxPixels = 48_000_000;
export const guidePercent = 88;
export const documentAspect = { passport: 1.42, thaiId: 1.586 } as const;

function guideSize(width: number, height: number, kind: DocumentKind) {
  const w = Math.min(width, height * documentAspect[kind]) * guidePercent / 100;
  return { w, h: w / documentAspect[kind] };
}

export function captureFrame(
  source: CanvasImageSource,
  width: number,
  height: number,
  kind: DocumentKind,
  framed: boolean,
) {
  if (!width || !height || width * height > maxPixels)
    throw new Error("Unsupported image dimensions");
  const { w, h } = framed ? guideSize(width, height, kind) : { w: width, h: height };
  const scale = Math.min(1, 1900 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Image capture unavailable");
  ctx.drawImage(
    source,
    (width - w) / 2,
    (height - h) / 2,
    w,
    h,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  return canvas;
}

export class DocumentPhotoError extends Error {}

export async function readPhoto(
  file: File,
  kind: DocumentKind,
  signal: AbortSignal,
) {
  if (!file.size || file.size > maxBytes)
    throw new DocumentPhotoError("Choose a photo smaller than 10 MB.");
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const ascii = String.fromCharCode(...head);
  const supported =
    (head[0] === 255 && head[1] === 216 && head[2] === 255) ||
    (head[0] === 137 && ascii.slice(1, 4) === "PNG") ||
    (ascii.startsWith("RIFF") && ascii.endsWith("WEBP"));
  if (!supported) throw new DocumentPhotoError("Choose a JPEG, PNG or WebP photo.");
  signal.throwIfAborted();
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    return captureFrame(
      image,
      image.naturalWidth,
      image.naturalHeight,
      kind,
      false,
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A stationary, textured frame is eligible for hands-free capture after the operator aligns the card. */
export function watchSteadyFrame(video: HTMLVideoElement, kind: DocumentKind, onReady: () => void) {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 40;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return () => {};
  let previous: Uint8ClampedArray | undefined,
    steady = 0;
  const interval = window.setInterval(() => {
    if (video.readyState < 2 || !video.videoWidth) return;
    const { videoWidth, videoHeight } = video;
    const { w, h } = guideSize(videoWidth, videoHeight, kind);
    ctx.drawImage(video, (videoWidth - w) / 2, (videoHeight - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, 64, 40).data;
    let difference = 0,
      contrast = 0;
    for (let i = 4; i < pixels.length; i += 4) {
      if (previous) difference += Math.abs(pixels[i] - previous[i]);
      contrast += Math.abs(pixels[i] - pixels[i - 4]);
    }
    const count = pixels.length / 4;
    steady =
      previous && contrast / count > 9 && difference / count < 3
        ? steady + 1
        : 0;
    previous = pixels;
    if (steady >= 6) {
      window.clearInterval(interval);
      onReady();
    }
  }, 250);
  return () => window.clearInterval(interval);
}
