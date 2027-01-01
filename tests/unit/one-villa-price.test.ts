import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it, vi } from "vitest";
import type { BookingProperty } from "@/lib/booking/booking";
import { formatMoney } from "../../convex/bookings/private/guestEmailLayout";
import { formatMoney as pageMoney } from "@/shared/format";
import { shownPrice } from "convex/shared/pricing";
import en from "../../messages/en.json";

const facts = vi.hoisted(() => ({ allInRates: false }));
vi.mock("@/lib/booking/use-guest-facts", () => ({ useGuestFacts: () => facts }));
vi.mock("@/components/pricing/OtaRateComparison", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/pricing/OtaRateComparison")>()),
  useOtaComparison: () => ({
    currency: "THB", pricePerNight: 850000, directDiscountPercent: 1500,
    rates: [{ platform: "airbnb", nightlyRate: 950000, updatedAt: 1_800_000_000_000 }],
  }),
}));
vi.mock("@/components/property/PropertyImage", () => ({ PropertyImage: () => null }));

const { BookingPriceSummary } = await import("@/components/booking/BookingPriceSummary");
const { VillaSelector } = await import("@/components/booking/VillaSelector");

const villa = { _id: "v", slug: "villa", name: "Villa", tagline: "", images: [], pricePerNight: 850000, directDiscountPercent: 1500, currency: "THB", maxGuests: 2 } as unknown as BookingProperty;
const intl = { locale: "en", messages: en, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
const text = (element: ReactElement) => renderToStaticMarkup(createElement(IntlProvider, intl, element))
  .replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const summary = (props: Partial<Parameters<typeof BookingPriceSummary>[0]>) => text(createElement(BookingPriceSummary, {
  property: villa, nights: 2, subtotal: 1700000, lines: [{ kind: "direct", amount: 255000 }], total: 1445000, ...props,
}));

describe("one villa price on every page", () => {
  it("is one pair: the direct price, and the full price only when it is higher", () => {
    expect(shownPrice(villa)).toEqual({ price: 722500, fullPrice: 850000 });
    expect(shownPrice(villa, 2)).toEqual({ price: 1445000, fullPrice: 1700000 });
    expect(shownPrice({ ...villa, directDiscountPercent: 0 })).toEqual({ price: 850000 });
  });

  it("shows the booking page's villa picker the home card's pair", () => {
    const html = renderToStaticMarkup(createElement(IntlProvider, intl,
      createElement(VillaSelector, { properties: [villa], selectedId: "villa", availablePropertyIds: new Set(["villa"]), onSelect: () => {} })));
    expect(html).toContain("<s>฿8,500</s>");
    expect(html).toContain("฿7,225");
  });

  it("compares with the total on the card, coupon included", () => {
    const shown = summary({ lines: [{ kind: "coupon", code: "STAY", amount: 500000 }], total: 1200000 });
    expect(shown).toContain("Total ฿12,000");
    expect(shown).toContain("Direct on our site ฿12,000");
    expect(shown).toContain("฿7,000");
    expect(shown).not.toContain("฿14,450");
    // Without a coupon nothing moves.
    expect(summary({})).toContain("Direct on our site ฿14,450");
  });

  it("says the total includes VAT and service charge only when the owner confirmed it", () => {
    expect(summary({})).not.toMatch(/VAT/);
    facts.allInRates = true;
    expect(summary({})).toContain("Includes VAT and service charge");
    facts.allInRates = false;
  });

  it("prints satang in emails as pages and receipts do", () => {
    for (const amount of [259450, 259405, 1200000, 5, 0]) expect(formatMoney(amount, "THB")).toBe(pageMoney(amount, "THB"));
    expect(formatMoney(259450, "THB")).toBe("฿2,594.50");
    expect(formatMoney(30050, "USD")).toBe("USD 300.50");
  });
});
