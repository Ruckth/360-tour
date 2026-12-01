import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import { readDocumentFields, type DocumentKind } from "./document-fields";

/** Loads local static model assets. The captured pixels and result text stay on the operator's device. */
export async function readGuestDocument(
  image: HTMLCanvasElement,
  kind: DocumentKind,
  allowed: readonly string[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const assetBase = new URL("/guest-ocr-v1/", window.location.origin).href;
  let worker: Worker | undefined;
  let rejectAbort: (reason: unknown) => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const abort = () =>
    rejectAbort(new DOMException("Scan cancelled", "AbortError"));
  signal.addEventListener("abort", abort, { once: true });
  const task = async () => {
    const instance = await createWorker(
      kind === "thaiId" ? "eng+tha" : "eng",
      OEM.LSTM_ONLY,
      {
        langPath: assetBase,
        workerPath: assetBase + "worker.min.js",
        corePath: assetBase + "tesseract-core-lstm.wasm.js",
        workerBlobURL: false,
        cacheMethod: "none",
        errorHandler: () => {},
      },
    );
    if (signal.aborted) {
      await instance.terminate();
      signal.throwIfAborted();
    }
    worker = instance;
    await worker.setParameters({
      tessedit_pageseg_mode:
        kind === "passport" ? PSM.SINGLE_BLOCK : PSM.SPARSE_TEXT,
      ...(kind === "passport"
        ? { tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<" }
        : {}),
    });
    const { data } = await worker.recognize(image);
    return readDocumentFields(kind, data.text, allowed);
  };
  try {
    return await Promise.race([cancelled, task()]);
  } finally {
    signal.removeEventListener("abort", abort);
    if (worker) await worker.terminate();
  }
}
