import { describe, expect, it } from "vitest";
import { purchaseValue } from "convex/shared/commerce/stock";
import { invoiceVariance } from "@/components/stock/stock-format";
import {
  describePack, formatPackQuantity, formatTotalUnits, formatUnitCost, formatUnits, packBreakdown, packDraft, packTextChanged,
  parsePackFields, parsePackQuantity, unitCostLabel,
} from "@/components/stock/purchase-pack";

const pack = { label: "Bottle", size: 500 };
const line = { pack, item: { stockUnit: "ml" }, unitCost: 45_000 };

describe("purchase packs", () => {
  it("quotes whole packs and computes invoice variance in satang", () => {
    expect(purchaseValue(1500, line)).toEqual({ value: 135_000, remainder: 0 });
    expect(invoiceVariance(135_000, purchaseValue(1500, line).value)).toEqual({ difference: 0, flagged: false });
    expect(invoiceVariance(140_000, purchaseValue(1500, line).value)).toEqual({ difference: 5000, flagged: true });
    expect(purchaseValue(3, { unitCost: 101 }).value).toBe(303);
    expect(purchaseValue(1_000_000, { pack, unitCost: 9_999_999_999 }).value).toBe(19_999_999_998_000);
  });

  it("carries half-satang rounding through split receipts and signed corrections", () => {
    const price = { pack: { label: "Pair", size: 2 }, unitCost: 101 };
    const first = purchaseValue(1, price);
    expect(first).toEqual({ value: 51, remainder: -1 });
    expect(purchaseValue(1, { ...price, valueRemainder: first.remainder })).toEqual({ value: 50, remainder: 0 });
    expect(purchaseValue(-1, { ...price, valueRemainder: first.remainder })).toEqual({ value: -51, remainder: 0 });
    expect(purchaseValue(-1, price)).toEqual({ value: -50, remainder: -1 });
  });

  it("round trips mixed, loose and whole quantities with base-unit bounds", () => {
    for (const units of [1, 499, 500, 501, 1500]) {
      expect(parsePackQuantity(packDraft(units, line), line)).toEqual({ ok: true, value: units });
    }
    expect(parsePackQuantity({ quantityText: "", looseText: "12" }, line)).toEqual({ ok: true, value: 12 });
    expect(parsePackQuantity({ quantityText: "2", looseText: "1" }, line, { max: 1000 }))
      .toEqual({ ok: false, error: "Quantity cannot exceed 2 × Bottle (1,000 ml)." });
    expect(parsePackQuantity({ quantityText: "2.5" }, line)).toEqual({ ok: false, error: "Bottle count must be a whole number." });
    expect(parsePackQuantity({ quantityText: "1", looseText: "-1" }, line)).toEqual({ ok: false, error: "Loose ml must be a whole number." });
    expect(parsePackQuantity({ quantityText: "", looseText: "" }, line)).toEqual({ ok: false, error: "Quantity is required." });
    expect(parsePackQuantity({ quantityText: "0" }, line, { allowZero: true })).toEqual({ ok: true, value: 0 });
    // Unpacked lines parse exactly as before packs.
    expect(parsePackQuantity({ quantityText: "7", looseText: "3" }, {})).toEqual({ ok: true, value: 7 });
    expect(packDraft(7, { stockUnit: "kg" })).toEqual({ pack: undefined, stockUnit: "kg", quantityText: "7", looseText: "" });
    expect(packTextChanged({ quantityText: " 2 ", looseText: "" }, { quantityText: "2" })).toBe(false);
    expect(packTextChanged({ quantityText: "2", looseText: "5" }, { quantityText: "2" })).toBe(true);
  });

  it("formats every quantity with one grammar and never pluralises pack labels", () => {
    expect(formatPackQuantity(1500, line)).toBe("3 × Bottle (1,500 ml)");
    expect(formatPackQuantity(1050, line)).toBe("2 × Bottle + 50 ml (1,050 ml)");
    expect(formatPackQuantity(50, line)).toBe("50 ml");
    expect(formatPackQuantity(3000, { pack: { label: "ขวด", size: 1000 }, item: { stockUnit: "มล." } })).toBe("3 × ขวด (3,000 มล.)");
    // No stock unit still reads naturally.
    expect(formatPackQuantity(25, { pack: { label: "Box", size: 12 } })).toBe("2 × Box + 1 unit (25 units)");
    // Plain items keep a bare number unless a unit word is asked for.
    expect(formatPackQuantity(7, {})).toBe("7");
    expect(formatUnits(1, {}, true)).toBe("1 unit");
    expect(formatUnits(1500, { stockUnit: "ml", purchasePack: pack })).toBe("1,500 ml");
    expect(packBreakdown(1500, { stockUnit: "ml", purchasePack: pack })).toBe("3 × Bottle");
    expect(packBreakdown(-500, { purchasePack: pack })).toBeUndefined();
    expect(describePack(pack, line)).toBe("1 × Bottle = 500 ml");
  });

  it("says what each price prices and refuses to add up different units", () => {
    expect(formatUnitCost(45_000, line)).toBe("฿450 per Bottle");
    expect(formatUnitCost(90, { stockUnit: "ml" })).toBe("฿0.90 per ml");
    expect(formatUnitCost(1200, {})).toBe("฿12");
    expect(unitCostLabel(line)).toBe("Price per Bottle (THB)");
    expect(unitCostLabel({})).toBe("Unit cost (THB)");
    expect(formatTotalUnits([[1500, line], [500, { stockUnit: "ml" }]])).toBe("2,000 ml");
    expect(formatTotalUnits([[4, {}], [2, {}]])).toBe("6 units");
    expect(formatTotalUnits([[1500, line], [12, {}]])).toBeUndefined();
  });

  it("validates the product editor pack fields as one conversion", () => {
    expect(parsePackFields(" ", "")).toEqual({ ok: true, pack: null });
    expect(parsePackFields(" Bottle ", " 500 ")).toEqual({ ok: true, pack: { label: "Bottle", size: 500 } });
    expect(parsePackFields("", "500")).toMatchObject({ ok: false, field: "label" });
    for (const size of ["", "1", "2.5", "1000001"]) expect(parsePackFields("Bottle", size)).toMatchObject({ ok: false, field: "size" });
  });
});
