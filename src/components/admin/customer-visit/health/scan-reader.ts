import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import { MAX_TILT, parseScan, tiltDegrees, type ScanRead, type Word } from "./scan-parse";

/**
 * Reads a body scan printout on this device with the reader guest documents already use (lib/intake).
 * The picture and its words never leave the browser: the worker and its language file come from this
 * site, and nothing is cached. Load this file only when someone reads a printout.
 */

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_EDGE = 2400;

export async function preparePhoto(file: File): Promise<HTMLCanvasElement> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || !file.size || file.size > MAX_BYTES) {
    throw new Error("Choose a JPEG, PNG or WebP photo under 10 MB.");
  }
  const image = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    image.close();
  }
}

export async function readScan(image: HTMLCanvasElement, signal: AbortSignal): Promise<ScanRead> {
  const assets = new URL("/guest-ocr-v1/", window.location.origin).href;
  let worker: Worker | undefined;
  const stopped = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true }));
  const task = async () => {
    signal.throwIfAborted();
    worker = await createWorker("eng", OEM.LSTM_ONLY, {
      langPath: assets, workerPath: `${assets}worker.min.js`, corePath: `${assets}tesseract-core-lstm.wasm.js`,
      workerBlobURL: false, cacheMethod: "none", errorHandler: () => {},
    });
    signal.throwIfAborted();
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    const { data } = await worker.recognize(image, {}, { blocks: true });
    const lines = (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines));
    const tilt = tiltDegrees(lines.map((line) => line.baseline));
    if (tilt === null || Math.abs(tilt) > MAX_TILT) throw new Error("Take it again, straight from above.");
    const words: Word[] = lines.flatMap((line) => line.words).map(({ text, confidence, bbox }) => ({ text, confidence, bbox }));
    return parseScan(rows(words, tilt));
  };
  try {
    return await Promise.race([stopped, task()]);
  } finally {
    await worker?.terminate();
  }
}

/** Words on one printed row, whatever blocks the reader put them in: a name and its number sit far apart. */
export function rows(words: readonly Word[], degrees = 0): Word[][] {
  // The small turn that is allowed is taken out first, so a row stays one row across the page.
  const slope = Math.tan(degrees * Math.PI / 180);
  const level = ({ x0, x1, y0, y1 }: Word["bbox"]) => {
    const drop = slope * (x0 + x1) / 2;
    return { top: y0 - drop, bottom: y1 - drop, middle: (y0 + y1) / 2 - drop };
  };
  const lines: Word[][] = [];
  for (const word of [...words].sort((a, b) => level(a.bbox).middle - level(b.bbox).middle)) {
    const { middle } = level(word.bbox);
    const line = lines.find((items) => middle > level(items[0].bbox).top && middle < level(items[0].bbox).bottom);
    if (line) line.push(word);
    else lines.push([word]);
  }
  return lines.map((line) => line.sort((a, b) => a.bbox.x0 - b.bbox.x0));
}
