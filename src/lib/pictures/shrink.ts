import { IMAGE_TYPES, lighterWidths, MAX_UPLOAD_BYTES } from "convex/shared/imageUploads";
import { withoutHiddenData } from "convex/shared/pictureBytes";

/** A villa photo's long side before upload: enough for a full-screen gallery. */
const PHOTO_SIDE = 2560;

type Opened = { source: CanvasImageSource; width: number; height: number; close: () => void };

/** The picture, turned the right way up by what the camera recorded; null when this browser can't read it. */
async function decode(file: Blob): Promise<Opened | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  } catch {
    // Chrome 111 refuses that option for every photo. An <img> is turned the right way up there too.
    return openAsImage(file);
  }
}

async function openAsImage(file: Blob): Promise<Opened | null> {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  const loaded = await image.decode().then(() => image.naturalWidth > 0, () => false);
  if (loaded) return { source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) };
  URL.revokeObjectURL(url);
  return null;
}

/**
 * The same picture without what the camera wrote beside it (where, when, with what). Nothing is drawn again, so it
 * stays as sharp as it was. The server checks for the same.
 */
export async function cleanPicture(file: File): Promise<File> {
  const found = withoutHiddenData(new Uint8Array(await file.arrayBuffer()));
  if (!found) throw new Error(`${file.name} is not a JPEG, PNG or WebP picture, or it is damaged. It was not uploaded.`);
  if (!found.clean && found.type === file.type) return file;
  return new File([found.clean ? new Uint8Array(found.clean) : file], file.name, { type: found.type });
}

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
 * A villa photo made ready to upload: at most 2560 on its long side and without the camera's notes. One this browser
 * can't make smaller goes at full size, when it is not too big, and `onFullSize` hears of it.
 */
export async function shrinkPhoto(file: File, onFullSize?: () => void): Promise<File> {
  const picture = await decode(file);
  let canvas: HTMLCanvasElement | undefined;
  try {
    if (picture) {
      const scale = Math.min(1, PHOTO_SIDE / Math.max(picture.width, picture.height));
      if (scale === 1 && file.size <= MAX_UPLOAD_BYTES.photo && (IMAGE_TYPES as readonly string[]).includes(file.type)) {
        // One with a small fault that this browser shows all the same is drawn again below, not refused.
        const clean = await cleanPicture(file).catch(() => null);
        if (clean) return clean;
      }
      canvas = draw(picture.source, picture.width * scale, picture.height * scale);
      const smaller = await encode(canvas, file.name);
      if (smaller) return smaller;
    }
  } finally {
    picture?.close();
    // Frees the pixels at once: several photos are on their way at the same time.
    if (canvas) canvas.width = canvas.height = 0;
  }
  const whole = await cleanPicture(file);
  if (whole.size > MAX_UPLOAD_BYTES.photo) {
    throw new Error(`${file.name} is over 8 MB and this browser can’t make it smaller. Save it as a smaller JPEG, or use another browser.`);
  }
  onFullSize?.();
  return whole;
}

/** The lighter copies of a 360 picture, widest first, and how wide the picture itself is. */
export async function lighterCopies(source: Blob, name: string) {
  const picture = await decode(source);
  if (!picture) throw new Error(`${name} could not be read by this browser. Try a JPEG, or another computer.`);
  const canvases: HTMLCanvasElement[] = [];
  try {
    const copies: { width: 4096 | 2048; file: File }[] = [];
    let from = picture.source;
    for (const width of lighterWidths(picture.width)) {
      const canvas = draw(from, width, width * picture.height / picture.width);
      canvases.push(canvas);
      const file = await encode(canvas, `${name.replace(/\.[^.]*$/, "")}-${width}`);
      if (!file) throw new Error(`This browser could not make the copies of ${name}. Try a different browser.`);
      copies.push({ width, file });
      from = canvas;
    }
    return { width: picture.width, copies };
  } finally {
    picture.close();
    for (const canvas of canvases) canvas.width = canvas.height = 0;
  }
}
