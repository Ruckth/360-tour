import type { Given } from "@/components/admin/marketing/dashboard/GivenAway";

const row = (key: string, day: string, amount: number, title: string, by: string) => ({ key, day, amount, title, by, open: { kind: "order" as const, id: key } });

/** What GivenAwayView shows in the browser sample and in its unit test. */
export const GIVEN_AWAY: Given = {
  coupons: { amount: 540_000, count: 6, rows: [row("o1", "2026-11-04", 90_000, "Order #118 · SUNNY10", "mint@example.com")] },
  discounts: { amount: 312_500, count: 3, rows: [row("o2", "2026-11-05", 250_000, "Order #121", "mint@example.com"), row("o3", "2026-11-02", 62_500, "Order #104", "beam@example.com")] },
  customPrices: { amount: 80_000, count: 1, rows: [row("o4", "2026-11-01", 80_000, "Order #99", "beam@example.com")] },
  refunds: { amount: 1_207_000, count: 60, rows: [row("o5", "2026-11-06", 1_000_000, "Order #130", "mint@example.com"), { ...row("b1", "2026-10-30", 207_000, "Stay SEA-204", "owner@example.com"), open: { kind: "stay", id: "b1" } }] },
  goodwill: { amount: 120_000, count: 1, units: 1, rows: [{ key: "g1", day: "2026-10-20", amount: 120_000, title: "Package", by: "owner@example.com", units: 1 }] },
  villas: { list: 12_400_000, agreed: 10_500_000, count: 2, rows: [{ ...row("b2", "2026-11-03", 1_900_000, "Stay SEA-210", "owner@example.com"), open: { kind: "stay", id: "b2" }, list: 12_400_000, agreed: 10_500_000 }] },
  partial: false,
};
