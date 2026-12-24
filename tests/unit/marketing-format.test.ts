import { describe, expect, it } from "vitest";
import type { OfferResult } from "convex/shared/offers";
import {
  benefitLabel,
  couponRulesLine,
  couponState,
  generatedTerms,
  normalizeSlugInput,
  quoteVerdict,
  scopeLabel,
  shortUrl,
  slugCheckMessage,
} from "@/components/admin/marketing/marketing-format";
import { nightsBetweenIso } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import { formatDateRange } from "@/shared/format";
import { buildQrCard, qrCardSvg, wrap } from "@/components/admin/marketing/qr-card";
import type { CouponRow } from "@/components/admin/marketing/types";

const F1 = {
  benefit: { kind: "percent", percent: 2000 },
  scope: "accommodation",
  bookFrom: "2026-11-01",
  bookTo: "2026-11-30",
  stayFrom: "2026-11-01",
  stayTo: "2026-12-20",
  minNights: 2,
  maxSaving: 300000,
  usageLimit: 500,
  discountBudget: 8000000,
} as const;

const quote = (overrides: Partial<OfferResult>): OfferResult => ({
  subtotal: 900000,
  applied: "none",
  couponStatus: "none",
  directDiscount: 0,
  couponDiscount: 0,
  capped: false,
  discount: 0,
  total: 900000,
  allocation: [],
  ...overrides,
});

describe("marketing labels", () => {
  it("formats date ranges like the sample data", () => {
    expect(formatDateRange("2026-11-01", "2026-11-30")).toBe("1–30 Nov 2026");
    expect(formatDateRange("2026-11-01", "2026-12-20")).toBe("1 Nov–20 Dec 2026");
    expect(formatDateRange("2025-12-20", "2026-01-05")).toBe("20 Dec 2025–5 Jan 2026");
    expect(formatDateRange("2026-11-15")).toBe("from 15 Nov 2026");
    expect(formatDateRange(undefined, "2026-11-30")).toBe("until 30 Nov 2026");
    expect(formatDateRange()).toBe("Ongoing");
  });

  it("summarises benefit, scope and rules", () => {
    expect(benefitLabel({ kind: "percent", percent: 2000 })).toBe("20% off");
    expect(benefitLabel({ kind: "fixed", amount: 50000 })).toBe("฿500 off");
    const name = (slug: string) => ({ "mossbell-garden-suite": "Mossbell Garden Suite" })[slug] ?? slug;
    expect(scopeLabel("accommodation", undefined, name)).toBe("Stays, all villas");
    expect(scopeLabel("accommodation", ["mossbell-garden-suite"], name)).toBe("Stays, Mossbell Garden Suite");
    expect(scopeLabel("services", undefined, name)).toBe("Spa");
    expect(couponRulesLine(F1, { includeDates: false })).toBe("Min 2 nights · max saving ฿3,000");
    expect(couponRulesLine(F1)).toBe("Book 1–30 Nov 2026 · stay 1 Nov–20 Dec 2026 · min 2 nights · max saving ฿3,000");
    expect(couponRulesLine({ benefit: { kind: "percent", percent: 10 } })).toBe("No minimum");
    expect(generatedTerms(F1)).toBe(
      "Book by 30 Nov 2026 · Stay 1 Nov–20 Dec 2026 · Min 2 nights · Max saving ฿3,000 · While codes last · One code per booking",
    );
  });

  it("derives what a live coupon does today", () => {
    const row = (over: Partial<CouponRow>) =>
      ({ status: "active", used: 38, discountGranted: 6645000, rules: { ...F1 }, ...over }) as unknown as CouponRow;
    expect(couponState(row({}), "2026-11-07")).toBe("active");
    expect(couponState(row({}), "2026-12-01")).toBe("expired");
    expect(couponState(row({}), "2026-10-20")).toBe("scheduled");
    expect(couponState(row({ used: 500 }), "2026-11-07")).toBe("sold_out");
    expect(couponState(row({ discountGranted: 8000000 }), "2026-11-07")).toBe("budget_used");
    expect(couponState(row({ status: "paused" }), "2026-11-07")).toBe("paused");
  });

  it("builds short links and slug messages", () => {
    expect(shortUrl("https://book.auralis.example/", "/f1")).toEqual({ full: "https://book.auralis.example/f1", display: "book.auralis.example/f1" });
    expect(normalizeSlugInput(" /Spa Week")).toBe("spa-week");
    expect(normalizeSlugInput("/Spa Week")).toBe("spa-week");
    expect(slugCheckMessage({ ok: true, slug: "f2" })).toBeNull();
    expect(slugCheckMessage({ ok: false, slug: "f1", reason: "taken" }, "Facebook · November post")).toBe("Already used by Facebook · November post");
    expect(slugCheckMessage({ ok: false, slug: "tourScenes", reason: "reserved" })).toBe("Reserved by the site");
    expect(slugCheckMessage({ ok: false, slug: "F_1", reason: "invalid" })).toBe("Use lower-case letters, numbers and dashes");
  });

  it("counts nights and today's date in Bangkok", () => {
    expect(nightsBetweenIso("2026-11-12", "2026-11-14")).toBe(2);
    expect(nightsBetweenIso("2026-11-14", "2026-11-12")).toBe(0);
    // 7 Nov 2026 18:00 UTC is already 8 Nov in Bangkok.
    expect(resortTodayIso(Date.UTC(2026, 10, 7, 18))).toBe("2026-11-08");
  });
});

describe("test-quote verdict", () => {
  it("says the coupon wins and by how much (Mossbell 2 nights)", () => {
    const verdict = quoteVerdict(quote({ applied: "coupon", couponStatus: "applied", directDiscount: 135000, couponDiscount: 180000, discount: 180000, total: 720000 }));
    expect(verdict).toEqual({ tone: "success", title: "Coupon wins", detail: "It saves ฿450 more than the direct offer, so it replaces it." });
  });

  it("says the direct offer wins over a capped coupon (Canopy 3 nights)", () => {
    const verdict = quoteVerdict(
      quote({ subtotal: 3600000, applied: "direct", couponStatus: "coupon_worse", directDiscount: 540000, couponDiscount: 300000, capped: true, discount: 540000, total: 3060000 }),
    );
    expect(verdict.title).toBe("Direct offer wins");
    expect(verdict.detail).toBe("฿5,400 direct vs ฿3,000 with the code (capped). The code isn’t used.");
  });

  it("explains a failed rule and what the guest keeps (Tideglass 1 night)", () => {
    const verdict = quoteVerdict(
      quote({
        subtotal: 850000,
        applied: "direct",
        couponStatus: "invalid",
        problem: { code: "min_nights", minNights: 2, missingNights: 1 },
        directDiscount: 127500,
        discount: 127500,
        total: 722500,
      }),
    );
    expect(verdict).toEqual({
      tone: "warning",
      title: "Minimum nights",
      detail: "Add 1 more night to use this offer. The guest keeps the direct offer: ฿7,225.",
    });
  });
});

describe("QR offer card", () => {
  it("encodes the full short link and prints the code and terms", () => {
    const content = {
      url: "https://book.auralis.example/f1",
      displayUrl: "book.auralis.example/f1",
      brand: "Auralis Cove Retreat",
      place: "Koh Samui, Thailand",
      eyebrow: "Direct booking offer",
      head: "Save 20%",
      sub: "on villa stays booked direct",
      code: "DCNT-F1-20",
      terms: "Book by 30 Nov 2026 · Min 2 nights",
      expiry: "Book by 30 Nov 2026",
    };
    for (const format of ["square", "story", "a6"] as const) {
      const spec = buildQrCard(content, format);
      const svg = qrCardSvg(spec, { standalone: true });
      expect(svg.startsWith("<svg")).toBe(true);
      expect(svg).toContain(">DCNT-F1-20<");
      expect(svg).toContain(">book.auralis.example/f1<");
      expect(svg).toContain("Min 2 nights");
      expect(spec.matrix.count).toBeGreaterThanOrEqual(21);
    }
  });

  it("wraps typed terms between words when they have no \" · \" to break at", () => {
    const terms = "15% off villas and spa for stays 10–20 April 2027. Minimum 2 nights. One code per booking.";
    const lines = wrap(terms, 20, 560, 2);
    expect(lines).toEqual(["15% off villas and spa for stays 10–20 April 2027.", "Minimum 2 nights. One code per booking."]);
    for (const line of lines) expect(line.length * 20 * 0.55).toBeLessThanOrEqual(560);
    // The Square post's terms come out as those two lines, not one running under the short link.
    const spec = buildQrCard({ url: "https://auraliscove.co/songkran15", displayUrl: "auraliscove.co/songkran15", brand: "Auralis Cove", place: "", eyebrow: "", head: "", sub: "", code: "SONGKRAN15", terms, expiry: "" }, "square");
    expect(qrCardSvg(spec)).toContain('<tspan x="64" y="928">15% off villas and spa for stays 10–20 April 2027.</tspan><tspan x="64" y="956">Minimum 2 nights. One code per booking.</tspan>');
  });

  it("still breaks at \" · \" first, and marks terms it cuts with …", () => {
    expect(wrap("Book by 30 Nov 2026 · Stay 1–20 Dec 2026 · Min 2 nights · One code per booking", 20, 560, 2)).toEqual([
      "Book by 30 Nov 2026 · Stay 1–20 Dec 2026",
      "Min 2 nights · One code per booking",
    ]);
    const cut = wrap(`${"Not valid with other offers or group bookings. ".repeat(4)}Subject to availability.`, 20, 560, 2);
    expect(cut).toHaveLength(2);
    expect(cut[1]).toMatch(/…$/);
    for (const line of cut) expect(line.length * 20 * 0.55).toBeLessThanOrEqual(560);
  });

  it("escapes names it prints", () => {
    const spec = buildQrCard(
      { url: "https://x.example/a", displayUrl: "x.example/a", brand: "Ben & <Co>", place: "", eyebrow: "", head: "", sub: "", terms: "", expiry: "" },
      "square",
    );
    expect(qrCardSvg(spec)).toContain("Ben &amp; &lt;Co&gt;");
  });
});

describe('quoteVerdict for a services-only coupon on a stay', () => {
  it('says both offers apply', async () => {
    const { quoteVerdict } = await import('../../src/components/admin/marketing/marketing-format');
    const v = quoteVerdict({ subtotal: 1080000, applied: 'coupon', couponStatus: 'applied', directDiscount: 135000, couponDiscount: 50000, capped: false, discount: 185000, total: 895000, allocation: [] });
    expect(v.title).toBe('Both apply');
    expect(v.detail).toContain('฿1,350');
  });
});
