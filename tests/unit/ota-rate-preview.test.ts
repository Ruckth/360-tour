// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { OtaRatePreview, PREVIEW_WORDS } from "@/components/admin/OtaRatePreview";
import en from "../../messages/en.json";

it("says what the guest's own card says, word for word", () => {
  expect(en.Pricing).toMatchObject(PREVIEW_WORDS);
});

it("has every word the card shows for one night", () => {
  const complaint = vi.spyOn(console, "error").mockImplementation(() => {});
  const html = renderToStaticMarkup(createElement(OtaRatePreview, {
    property: { currency: "THB", pricePerNight: 800000, directDiscountPercent: 1000, rangedPrice: undefined },
    platform: "agoda",
    rates: [{ platform: "agoda", nightlyRate: 900000, url: undefined, updatedAt: Date.UTC(2026, 10, 1) }],
  }));
  expect(html).toContain("Book direct vs OTAs");
  expect(html).toContain("You save up to");
  expect(html).not.toContain("Pricing.");
  expect(complaint).not.toHaveBeenCalled();
  complaint.mockRestore();
});
