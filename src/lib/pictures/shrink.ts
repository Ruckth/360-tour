import { IMAGE_TYPES, lighterWidths, MAX_UPLOAD_BYTES } from "convex/shared/imageUploads";
import { inspectFile } from "convex/shared/pictureBytes";

/** A villa photo's long side before upload: enough for a full-screen gallery. */
export const PHOTO_SIDE = 2560;

/** The picture, turned the right way up by what the camera recorded; null when this browser can't read it. */
const decode = (file: Blob) => createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);

function draw(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not make the picture smaller. Try a different browser.");
  context.imageSmoothingQuality = "high";
  // JPEG has no transparency: without this, transparent areas turn black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** A new file without the camera's notes (where and when): WebP, or JPEG where WebP can't be written. */
async function encode(canvas: HTMLCanvasElement, name: string): Promise<File | null> {
  for (const [type, extension] of [["image/webp", "webp"], ["image/jpeg", "jpg"]] as const) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.86));
    if (blob?.type === type) return new File([blob], `${name.replace(/\.[^.]*$/, "")}.${extension}`, { type });
  }
  return null;
}

/**
 * A villa photo made ready to upload. A picture already small enough goes as it is, unless it still says where
 * it was taken. A file the browser can't read goes as it is too, and the upload rules answer for it.
 */
export async function shrinkPhoto(file: File): Promise<File> {
  const bitmap = await decode(file);
  if (!bitmap) return file;
  let canvas: HTMLCanvasElement | undefined;
  try {
    const scale = Math.min(1, PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= MAX_UPLOAD_BYTES.photo && (IMAGE_TYPES as readonly string[]).includes(file.type)) {
      const seen = inspectFile(new Uint8Array(await file.arrayBuffer()));
      if (seen.ok && !seen.clean) return file;
    }
    canvas = draw(bitmap, bitmap.width * scale, bitmap.height * scale);
    return await encode(canvas, file.name) ?? file;
  } finally {
    bitmap.close();
    // Frees the pixels at once: several photos are on their way at the same time.
    if (canvas) canvas.width = canvas.height = 0;
  }
}

/** The lighter copies of a 360 picture, widest first, and how wide the picture itself is. */
export async function lighterCopies(source: Blob, name: string) {
  const bitmap = await decode(source);
  if (!bitmap) throw new Error(`${name} could not be read by this browser. Try a JPEG, or another computer.`);
  const canvases: HTMLCanvasElement[] = [];
  try {
    const copies: { width: 4096 | 2048; file: File }[] = [];
    let from: CanvasImageSource = bitmap;
    for (const width of lighterWidths(bitmap.width)) {
      const canvas = draw(from, width, width * bitmap.height / bitmap.width);
      canvases.push(canvas);
      const file = await encode(canvas, `${name.replace(/\.[^.]*$/, "")}-${width}`);
      if (!file) throw new Error(`This browser could not make the copies of ${name}. Try a different browser.`);
      copies.push({ width, file });
      from = canvas;
    }
    return { width: bitmap.width, copies };
  } finally {
    bitmap.close();
    for (const canvas of canvases) canvas.width = canvas.height = 0;
  }
}
