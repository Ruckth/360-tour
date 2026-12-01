// Run with bun. The manifest and authorized photos stay outside version control.
// Manifest entries: { image, kind: "passport" | "thaiId", expected: { field: "value" } }.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { prepareGuestDocumentAssets } from "../guest-document-assets.ts";
import { createWorker, OEM, PSM } from "tesseract.js";
import {
  readDocumentFields,
  type DocumentKind,
} from "../../src/lib/intake/document-fields.ts";

type Sample = {
  image: string;
  kind: DocumentKind;
  expected: Record<string, string>;
};
const input = process.argv[2];
if (!input) throw new Error("Supply a local benchmark manifest path.");
const samples: unknown = JSON.parse(await readFile(input, "utf8"));
if (!Array.isArray(samples) || !samples.length)
  throw new Error("A nonempty manifest is required.");
const assets = await mkdtemp(path.join(tmpdir(), "guest-ocr-assets-"));
try {
  prepareGuestDocumentAssets(assets);
  for (const kind of ["thaiId", "passport"] as const) {
    const subset = samples.filter((s: Sample) => s.kind === kind);
    if (!subset.length) continue;
    const times: number[] = [];
    const accuracy: Record<string, { matched: number; total: number }> = {};
    let unreadable = 0;
    for (const sample of subset as Sample[]) {
      if (
        typeof sample.image !== "string" ||
        !sample.expected ||
        !Object.keys(sample.expected).length
      )
        throw new Error("Invalid benchmark record.");
      const start = performance.now();
      const worker = await createWorker(
        kind === "passport" ? "eng" : "eng+tha",
        OEM.LSTM_ONLY,
        { langPath: assets, cacheMethod: "none" },
      );
      try {
        await worker.setParameters({
          tessedit_pageseg_mode:
            kind === "passport" ? PSM.SINGLE_BLOCK : PSM.SPARSE_TEXT,
          ...(kind === "passport"
            ? {
                tessedit_char_whitelist:
                  "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<",
              }
            : {}),
        });
        const image = await readFile(
          path.resolve(path.dirname(input), sample.image),
        );
        const { data } = await worker.recognize(image);
        const { values } = readDocumentFields(
          kind,
          data.text,
          Object.keys(sample.expected),
        );
        times.push(performance.now() - start);
        if (!Object.keys(values).some((key) => key !== "documentType"))
          unreadable++;
        for (const [field, expected] of Object.entries(sample.expected)) {
          if (
            ![
              "legalName",
              "documentNumber",
              "nationality",
              "dateOfBirth",
              "documentType",
            ].includes(field)
          )
            throw new Error("Unrecognized benchmark field.");
          const count = (accuracy[field] ??= { matched: 0, total: 0 });
          count.total++;
          if (values[field] === expected) count.matched++;
        }
      } finally {
        await worker.terminate();
      }
    }
    times.sort((a, b) => a - b);
    const quantile = (p: number) =>
      Math.round(times[Math.ceil(times.length * p) - 1]);
    console.log(
      JSON.stringify({
        kind,
        samples: times.length,
        unreadable,
        coldReaderMs: { p50: quantile(0.5), p90: quantile(0.9) },
        accuracy,
      }),
    );
  }
} finally {
  await rm(assets, { recursive: true, force: true });
}
