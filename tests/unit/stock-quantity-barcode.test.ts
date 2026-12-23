/*
 * The quantity rule, for every quantity box of Stock: more than seven characters is a barcode, not a number. It is
 * refused in one line, never cut down to a shorter number, leading zeros included.
 */
import { describe, expect, it } from "vitest";
import { parseCount } from "@/components/stock/count-display";
import { parsePackFields, parsePackQuantity } from "@/components/stock/purchase-pack";
import { parseWholeQuantity } from "@/components/stock/stock-format";

const LINE = "That looks like a barcode.";
const BARCODES = ["12345670", "036000291452", "8850000000024", "00000000000017", "00000012", "ABC-1234", "  8850000000024  "];

describe("more than seven characters in a quantity box", () => {
  it("is refused as a barcode by the whole-number rule, whatever the box allows", () => {
    for (const typed of BARCODES) {
      for (const options of [{}, { allowZero: true }, { allowBlank: true, allowZero: true }, { max: 5 }]) {
        expect(parseWholeQuantity(typed, options), typed).toEqual({ ok: false, error: LINE });
      }
    }
  });

  it("is never a count", () => {
    for (const typed of BARCODES) expect(parseCount(typed), typed).toEqual({ kind: "invalid", problem: "barcode" });
  });

  it("is refused in the packs box, the loose box and the units of a pack", () => {
    const line = { stockUnit: "bottle", pack: { label: "Case", size: 24 } };
    expect(parsePackQuantity({ quantityText: "00000012", looseText: "" }, line)).toEqual({ ok: false, error: LINE });
    expect(parsePackQuantity({ quantityText: "1", looseText: "8850000000024" }, line)).toEqual({ ok: false, error: LINE });
    expect(parsePackQuantity({ quantityText: "00000012" }, { stockUnit: "bottle" })).toEqual({ ok: false, error: LINE });
    expect(parsePackFields("Case", "00000012")).toMatchObject({ ok: false, field: "size" });
  });

  it("leaves seven characters and fewer as they were", () => {
    expect(parseWholeQuantity("1000000")).toEqual({ ok: true, value: 1_000_000 });
    expect(parseWholeQuantity("0000012")).toEqual({ ok: true, value: 12 });
    expect(parseCount("1000000")).toEqual({ kind: "value", value: 1_000_000 });
    expect(parseCount("1000001")).toEqual({ kind: "invalid", problem: "tooLarge" });
  });
});
