import type { SaleType } from "convex/shared/staffPay/programme";
import { resortMidnight } from "convex/shared/time";
import { createRoot } from "react-dom/client";
import { MyPay } from "@/components/staff-pay/MyPay";
import { registerFixtureFunctions } from "./convex-mock";
import "@/app.css";

/*
 * My pay in the first days of January 2027 (the spec sets the clock), with amounts up to seven figures. Query parameters:
 *   last=open|closed|paid  where December stands (closed)
 *   left                   someone archived: their last two months, nothing about now
 *   daily                  a day rate, which the total leaves out
 *   theme=dark             the dark theme
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const last = params.get("last") ?? "closed", left = params.has("left"), daily = params.has("daily");
const DEC = "2026-12", JAN = "2027-01";

const none = { kind: "none" } as const;
const pct = (bps: number) => ({ kind: "percent", bps }) as const;
const RATES = {
  groupId: "senior", groupName: "Senior rates",
  rates: { service: pct(1000), product: pct(1000), package: pct(500), session: { kind: "fixed", amount: 10_000 }, stayAddon: none },
  overrides: [
    { saleType: "service", label: "Signature lemongrass and warm sea salt ritual", rate: { kind: "fixed", amount: 35_000 } },
    { saleType: "product", label: "Gift cards", rate: none },
  ],
};
const LEVEL = {
  current: { id: "therapist", name: "Therapist", metal: "silver" }, since: "2025-06-01",
  ladder: [{ id: "therapist", name: "Therapist", metal: "silver" }, { id: "senior", name: "Senior", metal: "gold" }], heldIndex: 0,
  next: { id: "senior", name: "Senior", metal: "gold" }, monthsMet: 2, monthsNeeded: 3, settling: false,
  conditions: [{ id: "rebookRate", label: "Rebook rate", op: "gte", target: 4_000, now: 3_700, unit: "percent", met: false, info: "Guests you treated this month who had also seen you in the last 60 days." }],
  note: null, partial: false,
};
const salary = (monthFigure: number) => daily ? { kind: "daily", amount: 60_000, monthFigure: null } : { kind: "monthly", amount: 1_500_000, monthFigure };
const month = (key: string, commission: Record<SaleType, number>, counts: Record<SaleType, number>, more: { bonus?: number; topUp?: number; adjustments?: number } = {}) => {
  const pay = salary(1_500_000), commissionTotal = Object.values(commission).reduce((sum, amount) => sum + amount, 0);
  const { bonus = 0, topUp = 0, adjustments = 0 } = more;
  return { month: key, salary: pay, commission, commissionTotal, counts, bonus, topUp, adjustments, paySoFar: (pay.monthFigure ?? 0) + commissionTotal + bonus + topUp + adjustments,
    subtitles: { service: "", product: "", package: "", session: "", stayAddon: "" } };
};
const december = {
  ...month(DEC, { service: 123_456_789, product: 6_900, package: 112_500, session: 90_000, stayAddon: 0 }, { service: 44, product: 3, package: 1, session: 9, stayAddon: 0 }, { bonus: 100_000, adjustments: -37_655 }),
  status: last, ...(last === "open" ? {} : { closedAt: resortMidnight("2027-01-03") }), ...(last === "paid" ? { paidAt: resortMidnight("2027-01-04") } : {}),
};
const january = { ...month(JAN, { service: 32_000, product: -2_500, package: 0, session: 0, stayAddon: 0 }, { service: 2, product: 0, package: 0, session: 0, stayAddon: 0 }), status: "open" };
const months = [{ month: DEC, status: last }, { month: JAN, status: "open" }];

registerFixtureFunctions({
  queries: {
    "services/pay/me:available": () => true,
    "services/pay/me:summary": (args) => {
      const shown = (args as { month?: string }).month ?? (last === "paid" ? JAN : DEC);
      const about = { staffId: "fxstaff-kanya", name: "Kanya Srisuk", business: "Auralis Cove Retreat", today: "2027-01-04", months: left ? months.slice(0, 1) : months, celebrate: null, partial: false };
      const now = left ? { level: null } : { level: LEVEL };
      if (shown === DEC) {
        return { ...about, ...now, month: december, rates: null, challenge: [], leaderboard: null, payLines: [
          { id: "l1", kind: "bonus", label: "Sell five packages before the year ends", amount: 100_000, ...(last === "open" ? { atClose: true } : {}) },
          { id: "l2", kind: "adjustment", label: "Sunday cover", amount: 12_345 },
          { id: "l3", kind: "adjustment", label: "Advance on 20 December", amount: -50_000 },
        ] };
      }
      return { ...about, ...now, month: january, payLines: [], rates: RATES,
        challenge: [{ id: "jan", title: "Sell 5 packages", month: JAN, metric: "packagesSold", unit: "count", mode: "each", value: 3, target: 5, amount: 100_000, met: false, partial: false, final: false }],
        leaderboard: { mode: "top3", month: JAN, metric: "rebookRate", unit: "percent",
          top: ["Ying", "Malee", "Fah"].map((firstName, index) => ({ rank: index + 1, firstName, avatarUrl: null, color: "#336699", value: 4_800 - index * 300 })), own: { rank: 4, value: 3_700, gapToThird: 500 } } };
    },
    "services/pay/me:lines": (args) => ({ partial: false, lines: (args as { month: string }).month === DEC ? [
      { id: "e1", day: "2026-12-30", ref: 1207, label: "Thai massage · 90 min", base: 280_000, rate: pct(1000), amount: 28_000 },
      { id: "e2", day: "2026-12-12", ref: "SPA42", label: "Signature lemongrass and warm sea salt ritual · 120 min", base: 1_234_567_89, rate: pct(1000), amount: 12_345_679 },
    ] : [
      { id: "e3", day: "2027-01-02", ref: 1311, label: "Aromatherapy massage · 60 min", base: 160_000, rate: pct(1000), amount: 16_000, treated: "2026-12-30", counted: "2027-01-02" },
      { id: "e4", day: "2027-01-03", ref: 1207, label: "Thai massage · 90 min", base: -25_000, rate: pct(1000), amount: -2_500, from: DEC },
    ] }),
  },
});

createRoot(document.getElementById("root")!).render(
  <div className="min-h-dvh bg-background text-foreground">
    <main className="mx-auto grid w-full max-w-md gap-4 px-4 py-8 sm:py-12" data-fixture-ready=""><MyPay /></main>
  </div>,
);
