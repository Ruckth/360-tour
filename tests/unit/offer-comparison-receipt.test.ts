// @vitest-environment happy-dom
import type { Id } from "convex/_generated/dataModel";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildReceiptQuote, OfferComparisonReceipt } from "@/components/admin/marketing/OfferComparisonReceipt";
import type { MarketingProperty } from "@/components/admin/marketing/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const properties: MarketingProperty[] = [
  {
    _id: "pool" as Id<"properties">,
    name: "Tideglass Pool Residence",
    slug: "pool-villa",
    status: "active",
    pricePerNight: 850_000, // ฿8,500
    currency: "THB",
    maxGuests: 6,
    directDiscountPercent: 1500, // 15% = ฿1,275
  },
  {
    _id: "garden" as Id<"properties">,
    name: "Garden Villa",
    slug: "garden-villa",
    status: "active",
    pricePerNight: 420_000, // ฿4,200
    currency: "THB",
    maxGuests: 4,
    directDiscountPercent: 0,
  },
];

describe("OfferComparisonReceipt (92)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const today = "2026-11-12";
  const percent = (value: number) => ({ benefit: { kind: "percent" as const, percent: value * 100 }, scope: "accommodation" as const });
  const show = (code: string, rules: Parameters<typeof buildReceiptQuote>[0]["rules"], unsaved = false) => {
    act(() => root.render(createElement(OfferComparisonReceipt, { code, rules, properties, today, unsaved })));
    return host.querySelector('[data-slot="offer-comparison-receipt"]');
  };

  it("marks the code when it beats the direct offer, and strikes the direct offer through", () => {
    const { result } = buildReceiptQuote({ code: "SAVE20", rules: percent(20), properties, today })!;
    expect(result).toMatchObject({ subtotal: 850_000, directDiscount: 127_500, couponDiscount: 170_000, applied: "coupon", total: 680_000 });
    const receipt = show("SAVE20", percent(20), true)!;
    expect(receipt.textContent).toContain("Preview · not saved");
    expect(receipt.textContent).toContain("SAVE20Used−฿1,700");
    expect([...receipt.querySelectorAll("s")].map((node) => node.textContent)).toEqual(["−฿1,275"]);
    expect(receipt.textContent).toContain("Guest pays฿6,800");
  });

  it("marks the direct offer when the code saves less", () => {
    const receipt = show("SMALL10", percent(10))!;
    expect(receipt.textContent).toContain("Direct offer 15%Used−฿1,275");
    expect([...receipt.querySelectorAll("s")].map((node) => node.textContent)).toEqual(["−฿850"]);
    expect(receipt.textContent).toContain("Guest pays฿7,225");
  });

  it("every line adds up to what the guest pays, for every kind of code", () => {
    const kinds = [
      percent(20), percent(10), { ...percent(30), maxSaving: 100_000 }, { ...percent(20), minNights: 3 }, { ...percent(20), minEligibleSubtotal: 2_000_000 },
      { benefit: { kind: "fixed" as const, amount: 50_000 }, scope: "services" as const },
      { ...percent(20), scope: "accommodation_and_services" as const },
      { ...percent(20), bookFrom: "2026-12-01", stayFrom: "2026-12-20", stayTo: "2026-12-24" },
    ];
    for (const rules of kinds) {
      const quote = buildReceiptQuote({ code: "CODE", rules, properties, today })!;
      expect(quote.result.problem).toBeUndefined();
      expect(quote.stay + quote.service - quote.result.discount).toBe(quote.result.total);
    }
  });

  it("uses a villa the code is for, in that villa's money", () => {
    const abroad = [...properties, { ...properties[0]!, _id: "hill" as Id<"properties">, slug: "hill", name: "Hill House", currency: "EUR", pricePerNight: 20_000, directDiscountPercent: 0 }];
    const rules = { ...percent(20), propertySlugs: ["hill"] };
    act(() => root.render(createElement(OfferComparisonReceipt, { code: "HILL", rules, properties: abroad, today })));
    expect(host.textContent).toContain("Hill House · 1 night€200");
    expect(host.textContent).toContain("Guest pays€160");
    expect(host.textContent).not.toContain("฿");
  });

  it("says why a code whose dates are over gives nothing", () => {
    const receipt = show("OLD", { ...percent(20), bookTo: "2026-11-01" })!;
    expect(receipt.textContent).toContain("Expired");
    expect(receipt.textContent).toContain("Guest pays฿7,225");
  });

  it("shows nothing when no such bill can be made", () => {
    expect(show("X", { ...percent(20), propertySlugs: ["closed"] })).toBeNull();
    expect(show("X", { ...percent(20), scope: "services", eligibleKinds: ["product"] })).toBeNull();
    expect(show("X", { ...percent(20), minNights: 100_000_000 })).toBeNull();
    expect(show("X", { ...percent(20), minEligibleSubtotal: 8_000_000_000_000 })).toBeNull();
  });
});
