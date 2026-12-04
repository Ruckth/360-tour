import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import {
  analyzePassport,
  MISSING_PASSPORT_NAME,
  type PassportMrz,
  readDocumentFields,
  type DocumentKind,
} from "./document-fields";
import { readPrintedPassportName } from "./passport-printed-name";

// Leave time to display the checked fields and release the worker before the UI timeout.
async function printedNameBefore(
  worker: Worker,
  image: HTMLCanvasElement,
  evidence: PassportMrz,
  signal: AbortSignal,
  deadline: number,
) {
  const remaining = deadline - performance.now();
  if (remaining <= 0) return;
  let endOptionalRead = () => {};
  const timeout = new Promise<undefined>(resolve => {
    endOptionalRead = () => resolve(undefined);
  });
  const timer = window.setTimeout(endOptionalRead, remaining);
  signal.addEventListener("abort", endOptionalRead, { once: true });
  async function recognize() {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, tessedit_char_whitelist: "" });
    signal.throwIfAborted();
    if (performance.now() >= deadline) return;
    const { data } = await worker.recognize(image, {}, { blocks: true });
    signal.throwIfAborted();
    return readPrintedPassportName(data.blocks, evidence, data.text);
  }
  try {
    return await Promise.race([recognize(), timeout]);
  } finally {
    signal.removeEventListener("abort", endOptionalRead);
    window.clearTimeout(timer);
  }
}

/** Loads local static model assets. The captured pixels and result text stay on the operator's device. */
export async function readGuestDocument(
  image: HTMLCanvasElement,
  kind: DocumentKind,
  allowed: readonly string[],
  signal: AbortSignal,
  printedNameDeadline = performance.now() + 29_000,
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
    signal.throwIfAborted();
    const { data } = await worker.recognize(image);
    signal.throwIfAborted();
    if (kind !== "passport") return readDocumentFields(kind, data.text, allowed);

    const { nameEvidence, ...read } = analyzePassport(data.text, allowed);
    if (!nameEvidence) return read;

    try {
      const legalName = await printedNameBefore(worker, image, nameEvidence, signal, printedNameDeadline);
      signal.throwIfAborted();
      if (legalName) {
        return {
          values: { ...read.values, legalName },
          warnings: read.warnings.map(warning =>
            warning === MISSING_PASSPORT_NAME
              ? "Check the suggested name against the printed passport."
              : warning,
          ),
        };
      }
    } catch {
      signal.throwIfAborted();
    }
    return read;
  };
  try {
    return await Promise.race([cancelled, task()]);
  } finally {
    signal.removeEventListener("abort", abort);
    if (worker) await worker.terminate();
  }
}
