import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatDateRange,
  formatDateTime,
  formatMoney,
  formatMoneyRange,
  formatNumber,
} from "@/shared/format";

describe("formatMoney", () => {
  it("formats THB integer minor units (satang) matching checkout/receipt output", () => {
    expect(formatMoney(1_200_000, "THB")).toBe("฿12,000");
    expect(formatMoney(259_450)).toBe("฿2,594.50");
    expect(formatMoney(60_000, "THB", { locale: "en" })).toBe("฿600");
    expect(formatMoney(2_167_550, "THB", { locale: "en" })).toBe("฿21,675.50");
    expect(formatMoney(5_000, "thb", { decimals: "always" })).toBe("฿50.00");
    expect(formatMoney(2_167_500, "THB", { locale: "en", decimals: "always", currencyDisplay: "code" })).toBe("21,675.00 THB");
  });

  it("formats non-THB currencies with known symbols or ISO code prefixes", () => {
    expect(formatMoney(9_950, "USD")).toBe("$99.50");
    expect(formatMoney(12_000, "USD")).toBe("$120");
    expect(formatMoney(50_000, "EUR")).toBe("€500");
    expect(formatMoney(12_345, "GBP")).toBe("£123.45");
    expect(formatMoney(150_000, "SGD")).toBe("SGD 1,500");
    expect(formatMoney(150_075, "SGD")).toBe("SGD 1,500.75");
  });

  it("supports en and th locales consistently", () => {
    expect(formatMoney(1_200_000, "THB", { locale: "en" })).toBe("฿12,000");
    expect(formatMoney(1_200_000, "THB", { locale: "th" })).toBe("฿12,000");
    expect(formatMoney(259_450, "THB", { locale: "th" })).toBe("฿2,594.50");
    expect(formatMoney(9_950, "USD", { locale: "th" })).toBe("$99.50");
    expect(formatMoney(150_000, "SGD", { locale: "th" })).toBe("SGD 1,500");
  });

  it("handles zero, negative zero, and negative refund amounts", () => {
    expect(formatMoney(0)).toBe("฿0");
    expect(formatMoney(-0)).toBe("฿0");
    expect(formatMoney(0, "USD")).toBe("$0");
    expect(formatMoney(0, "THB", { decimals: "always" })).toBe("฿0.00");
    expect(formatMoney(-50_000, "THB")).toBe("-฿500");
    expect(formatMoney(-50_050, "THB")).toBe("-฿500.50");
    expect(formatMoney(-9_950, "USD")).toBe("-$99.50");
    expect(formatMoney(-150_000, "SGD")).toBe("-SGD 1,500");
  });

  it("rounds non-integer minor inputs away from zero like convex/shared/money", () => {
    expect(formatMoney(100.4, "THB")).toBe("฿1");
    expect(formatMoney(100.5, "THB")).toBe("฿1.01");
    expect(formatMoney(-100.5, "THB")).toBe("-฿1.01");
    expect(formatMoney(-0.4, "THB")).toBe("฿0");
    expect(formatMoney(99.5, "THB")).toBe("฿1");
  });

  it("formats compact chart ticks from satang", () => {
    expect(formatMoney(500_000, "THB", { decimals: "compact" })).toBe("฿5,000");
    expect(formatMoney(1_000_000, "THB", { decimals: "compact" })).toBe("฿10K");
    expect(formatMoney(100_000_000, "THB", { decimals: "compact" })).toBe("฿1M");
    expect(formatMoney(150_000_000, "THB", { decimals: "compact" })).toBe("฿1.5M");
    expect(formatMoney(-1_000_000, "THB", { decimals: "compact" })).toBe("−฿10K");
  });
});

describe("formatMoneyRange", () => {
  it("formats ranges and collapses equal endpoints", () => {
    expect(formatMoneyRange(100_000, 200_000, "THB")).toBe("฿1,000 – ฿2,000");
    expect(formatMoneyRange(100_000, 100_000, "THB")).toBe("฿1,000");
    expect(formatMoneyRange(9_950, 15_000, "USD", { locale: "en" })).toBe("$99.50 – $150");
  });
});

describe("formatNumber", () => {
  it("formats decimals and percentages with locale awareness", () => {
    expect(formatNumber(500_000)).toBe("500,000");
    expect(formatNumber(1_240, { locale: "th" })).toBe("1,240");
    expect(formatNumber(0.425, { style: "percent", maximumFractionDigits: 1 })).toBe("42.5%");
  });
});

describe("formatDate, formatDateTime, and formatDateRange", () => {
  it("formats ISO dates in UTC without timezone drift and applies Buddhist era for th", () => {
    expect(formatDate("2026-11-01")).toBe("1 Nov 2026");
    expect(formatDate("2026-11-14", { locale: "en" })).toBe("Nov 14, 2026");
    expect(formatDate("2026-11-14", { locale: "th" })).toContain("2569");
    expect(formatDate("2027-01-12", { locale: "en", style: "long" })).toContain("Tue");
    expect(formatDate("2026-11-14", { locale: "en", style: "short" })).toBe("Nov 14");
    expect(formatDate("bad", { fallback: "Select date" })).toBe("Select date");
    expect(formatDate("bad")).toBe("bad");
  });

  it("formats epoch instants in Asia/Bangkok time regardless of host zone", () => {
    // 2026-11-14T18:30:00Z is 2026-11-15 01:30 in Asia/Bangkok.
    const lateUtc = Date.parse("2026-11-14T18:30:00Z");
    expect(formatDate(lateUtc)).toBe("15 Nov 2026");
    expect(formatDate(lateUtc, { style: "monthYear" })).toBe("November 2026");
    expect(formatDateTime(lateUtc)).toBe("15 Nov 2026, 01:30");
    expect(formatDateTime(lateUtc, { locale: "th" })).toContain("2569");
  });

  it("formats inclusive and open-ended date ranges", () => {
    expect(formatDateRange("2026-11-01", "2026-11-30")).toBe("1–30 Nov 2026");
    expect(formatDateRange("2026-11-01", "2026-11-01")).toBe("1 Nov 2026");
    expect(formatDateRange("2026-11-01", "2026-12-20")).toBe("1 Nov–20 Dec 2026");
    expect(formatDateRange("2025-12-20", "2026-01-05")).toBe("20 Dec 2025–5 Jan 2026");
    expect(formatDateRange("2026-11-15")).toBe("from 15 Nov 2026");
    expect(formatDateRange(undefined, "2026-11-30")).toBe("until 30 Nov 2026");
    expect(formatDateRange()).toBe("Ongoing");
    expect(formatDateRange("2026-11-01", "2026-11-05", { locale: "en" })).toContain("Nov");
  });
});

it("keeps admin month names, chart minus signs and bad amounts readable", () => {
  expect(formatDate("2026-09-30")).toBe("30 Sep 2026");
  expect(formatDateTime(Date.UTC(2026, 8, 1, 3, 5))).toBe("1 Sep 2026, 10:05");
  expect(formatMoney(-1_000_000, "THB", { decimals: "compact" })).toBe("−฿10K");
  expect(formatMoney(Number.NaN, "THB")).toBe("—");
});
