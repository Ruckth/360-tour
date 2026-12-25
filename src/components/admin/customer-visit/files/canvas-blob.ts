/** Above this many pixels, encoding would hold the page up long enough to notice. */
const SMALL = 1_000_000;

/**
 * A canvas as a file. Chrome's `toBlob` first waits for the page to be idle, up to 1 s for each picture and 4 s
 * on a phone, and saving one signature makes three. A small picture is encoded at once instead.
 */
export function canvasBlob(canvas: HTMLCanvasElement, type: "image/png" | "image/jpeg", quality?: number): Promise<Blob | null> {
  if (canvas.width * canvas.height > SMALL) return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  // An empty canvas answers "data:,".
  const data = canvas.toDataURL(type, quality).split(",")[1];
  return Promise.resolve(data ? new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type }) : null);
}
