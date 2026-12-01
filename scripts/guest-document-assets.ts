import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";

const require = createRequire(import.meta.url);
// Tesseract constructs language URLs by filename. Serve these pinned assets from the app origin.
export function prepareGuestDocumentAssets(directory: string) {
  mkdirSync(directory, { recursive: true });
  for (const source of [
    require.resolve("tesseract.js/dist/worker.min.js"),
    require.resolve("tesseract.js-core/tesseract-core-lstm.wasm.js"),
    require.resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"),
    require.resolve("@tesseract.js-data/tha/4.0.0_best_int/tha.traineddata.gz"),
  ])
    copyFileSync(source, join(directory, basename(source)));
  copyFileSync(
    require.resolve("tesseract.js/LICENSE.md"),
    join(directory, "tesseract-LICENSE.txt"),
  );
  copyFileSync(
    require.resolve("tesseract.js-core/LICENSE"),
    join(directory, "core-LICENSE.txt"),
  );
}
