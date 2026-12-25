import { printOnlyCss } from "@/lib/print-only-css";
import type { PaperSizeName } from "./PaperDocument";

/** CSS pixels in a millimetre. */
const PX = 96 / 25.4;
const A4 = printOnlyCss(".paper-doc", {
  page: "size: A4 portrait; margin: 12mm;", box: "width: 100% !important; padding: 0 !important; border: 0 !important;",
  // Signatures and notes at the foot of a page that isn't full, as on a printed form.
  extra: ".paper-doc .paper-page { min-height: 265mm; padding: 1px; } .paper-doc .paper-foot { margin-top: auto; } .paper-doc thead { display: table-header-group; }",
});

/**
 * Prints only the paper: A4, or the desk printer's roll cut to the paper's own length. The slip is on screen at its
 * real width, so its height there is its length.
 */
export function paperPrintCss(size: PaperSizeName, heightPx: number): string {
  if (size === "a4") return A4;
  const width = size === "58" ? 58 : 80;
  return printOnlyCss(".paper-doc", { page: `size: ${width}mm ${Math.max(60, Math.ceil(heightPx / PX) + 4)}mm; margin: 0;`, box: `width: ${width}mm !important; max-width: none !important; margin: 0 !important; padding: 3mm !important; border: 0 !important;` });
}
