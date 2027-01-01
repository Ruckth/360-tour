import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EXAMPLE, packageLife, usedWorth } from "@/components/admin/checkout-rules/package-life";
import { PackageLifeTimeline } from "@/components/admin/checkout-rules/PackageLifeTimeline";
import { DEFAULT_TERMS } from "@/components/admin/checkout-rules/TermsForm";

const at = (terms: Partial<typeof DEFAULT_TERMS> = {}) => packageLife({ ...DEFAULT_TERMS, ...terms });
const back = (terms?: Partial<typeof DEFAULT_TERMS>) => at(terms).map(({ id, day, back: money }) => [id, day, money]);

describe("a package's life under the checkout rules", () => {
  it("gives all of it back unused, then the unused share, and what was used makes the rest of the price", () => {
    expect(back()).toEqual([["sold", 0, 0], ["unused", 7, 540_000], ["used", 180, 324_000], ["ended", 180, 324_000]]);
    expect(usedWorth() + 324_000).toBe(EXAMPLE.price);
  });

  it("follows each rule as it is typed", () => {
    expect(back({ unusedFullRefundDays: 14, packageValidityDays: 90 })).toEqual([["sold", 0, 0], ["unused", 14, 540_000], ["used", 90, 324_000], ["ended", 90, 324_000]]);
    expect(back({ preserveExpiredPackageValue: false }).at(-1)).toEqual(["ended", 180, 0]);
    expect(at({ preserveExpiredPackageValue: false }).at(-1)!.sessions).toEqual(["used", "used", "lost", "lost", "lost"]);
  });

  it("leaves out a refund window that is switched off, and a number still being typed", () => {
    expect(back({ unusedFullRefundDays: null }).map(([id]) => id)).toEqual(["sold", "used", "ended"]);
    expect(back({ packageValidityDays: Number.NaN }).map(([id]) => id)).toEqual(["sold", "unused"]);
    expect(back({ packageValidityDays: 0, unusedFullRefundDays: 1.5 }).map(([id]) => id)).toEqual(["sold"]);
  });

  it("reads as a list with the day, what is left and the money", () => {
    const lines = (terms: typeof DEFAULT_TERMS) => renderToStaticMarkup(createElement(PackageLifeTimeline, { terms })).split("<li").slice(1).map((item) => item.replace(/^[^>]*>|<[^>]+>/g, ""));
    expect(lines(DEFAULT_TERMS)).toEqual(["Day 0 · Sold฿5,400 paid", "To day 7 · Nothing used฿5,400 back", "To day 180 · 2 used฿3,240 back", "After day 180 · 3 left over฿3,240 kept"]);
    expect(lines({ ...DEFAULT_TERMS, preserveExpiredPackageValue: false }).at(-1)).toBe("After day 180 · 3 lost฿0 back");
  });
});
