import { describe, expect, it } from "vitest";
import { purchaseValue } from "convex/shared/commerce/stock";
import { balanceQuantity, invoiceVariance, parsePurchaseQuantity, purchaseDraft, purchaseQuantity } from "@/components/stock/stock-format";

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
      expect(parsePurchaseQuantity(purchaseDraft(units, line))).toEqual({ ok: true, value: units });
    }
    expect(parsePurchaseQuantity({ quantityText: "", looseText: "12", pack })).toEqual({ ok: true, value: 12 });
    expect(parsePurchaseQuantity({ quantityText: "2", looseText: "1", pack, maxQuantity: 1000 }).ok).toBe(false);
    expect(parsePurchaseQuantity({ quantityText: "2.5", pack }).ok).toBe(false);
    expect(parsePurchaseQuantity({ quantityText: "1", looseText: "-1", pack }).ok).toBe(false);
    expect(purchaseQuantity(1500, line)).toBe("3 Bottle (1,500 ml)");
    expect(purchaseQuantity(525, line)).toBe("1 Bottle + 25 ml (525 ml)");
    expect(balanceQuantity(1500, { stockUnit: "ml", purchasePack: pack })).toBe("1,500 ml (3 Bottle)");
    expect(balanceQuantity(7, {})).toBe("7");
  });
});
