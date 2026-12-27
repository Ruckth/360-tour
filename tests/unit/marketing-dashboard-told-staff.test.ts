import { describe, expect, it } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import type { ReportData, ReportSale, ReportTouch } from "convex/shared/marketingReport";
import {
  buildBreakdown,
  businessTotals,
  chartData,
  prepareReport,
  stepName,
  TOLD,
  type ChartData,
  type DrillStep,
  type ReportFilters,
  type Sort,
} from "@/components/admin/marketing/dashboard/report-model";
import { salesCsvModel, summaryCsvModel } from "@/components/admin/marketing/dashboard/report-csv";

// D3: desk "Heard from" sales get their own pinned row, split by answer when drilled, and never
// touch tracked-link rows, Tracked total or ROAS.

const LAST: ReportFilters = { property: "all", touch: "last" };
const BY_NET: Sort = { key: "net", dir: "desc" };
const TOLD_PATH: DrillStep[] = [{ level: "told", id: TOLD }];
const cid = (s: string) => s as Id<"marketingCampaigns">;
const lid = (s: string) => s as Id<"marketingLinks">;
const A: ReportTouch = { linkId: lid("la"), campaignId: cid("ca"), slug: "la", campaignName: "ca", source: "facebook", medium: "social", entry: "link" };
let n = 0;
const sale = (patch: Partial<ReportSale>): ReportSale => ({
  kind: "stay", id: `s${++n}`, label: "Guest", channel: "admin", bucket: "staff", createdDay: "2026-10-10", paidDay: "2026-10-10",
  paid: true, collected: 100000, refunded: 0, discount: 0, ...patch,
});
const tracked = sale({ channel: "web", bucket: "tracked", evidence: "tracked", last: A, first: A, collected: 400000 });
const phone = sale({ bucket: "told", heardFrom: "phone", collected: 250000 });
const phoneRefunded = sale({ bucket: "told", heardFrom: "phone", collected: 150000, refunded: 50000 });
const walkIn = sale({ bucket: "told", heardFrom: "walk_in", collected: 120000 });
const lineChat = sale({ channel: "messaging", bucket: "told", heardFrom: "instagram", collected: 90000 });
const desk = sale({ collected: 70000 });

function report(sales: ReportSale[], patch: Partial<ReportData> = {}): ReportData {
  return {
    asOf: 0, from: "2026-10-01", to: "2026-10-31", basis: "cohort", timeZone: "Asia/Bangkok", currency: "THB", model: "last_touch_30d@1",
    sales, events: [], sessions: [{ day: "2026-10-10", linkId: lid("la"), count: 10 }],
    campaigns: [{ id: cid("ca"), name: "ca", source: "facebook", medium: "social", status: "active" }],
    links: [{ id: lid("la"), slug: "la", name: "A", campaignId: cid("ca"), entry: "link", status: "active" }],
    coupons: [], properties: [], spend: [{ id: "sp" as Id<"marketingSpend">, campaignId: cid("ca"), amount: 100000, from: "2026-10-01", to: "2026-10-31" }],
    excluded: { nonThb: 0 }, truncated: false, health: { ready: true, updating: 0, late: [], fixes: [] },
    ...patch,
  };
}

const withTold = prepareReport(report([tracked, phone, phoneRefunded, walkIn, lineChat, desk]), LAST);
// The same sales as before anyone recorded an answer: desk stays were Staff-entered, the chat one Messaging.
const before = prepareReport(report([tracked, ...[phone, phoneRefunded, walkIn].map((s) => ({ ...s, bucket: "staff" as const, heardFrom: undefined })), { ...lineChat, bucket: "messaging", heardFrom: undefined }, desk]), LAST);

describe("Told staff", () => {
  it("leaves tracked figures, ROAS and the business total exactly as they were", () => {
    const now = businessTotals(withTold);
    const then = businessTotals(before);
    expect(now.tracked).toEqual(then.tracked);
    expect(now.roas).toEqual(then.roas);
    expect(now.conv).toEqual(then.conv);
    expect(now.all).toEqual(then.all);
    expect(now.told).toMatchObject({ sales: 4, paid: 4, collected: 610000, refunded: 50000, net: 560000 });
    // Only the untracked rows the answers came from shrink, by exactly the Told staff figures.
    expect(then.staff.net + then.messaging.net).toBe(now.staff.net + now.messaging.net + now.told.net);
  });

  it("is its own pinned row, first under the tracked rows, and drills into its answers", () => {
    const b = buildBreakdown(withTold, "source", [], BY_NET);
    expect(b.rows.map((r) => r.key)).toEqual(["source:facebook"]);
    expect(b.pinned.map((r) => [r.kind, r.name, r.net])).toEqual([
      ["told", "Told staff", 560000],
      ["staff", "Staff-entered", 70000],
    ]);
    expect(b.pinned[0].drill).toEqual({ level: "told", id: TOLD });
    expect(b.pinned[0]).toMatchObject({ sessions: null, conv: null });
    expect(b.pinned[0].roas).toBeUndefined();
    expect(b.totals.map((r) => [r.key, r.net])).toEqual([["tracked", 400000], ["business", 1030000]]);
  });

  it("splits by answer when drilled, with no sessions or ROAS", () => {
    const b = buildBreakdown(withTold, "source", TOLD_PATH, BY_NET);
    expect(b.path).toEqual(TOLD_PATH);
    expect(b.rows.map((r) => [r.key, r.name, r.paid, r.net, r.kind, r.drill.level])).toEqual([
      ["heard:phone", "Phone", 2, 350000, "told", "sales"],
      ["heard:walk_in", "Walk-in", 1, 120000, "told", "sales"],
      ["heard:instagram", "Instagram", 1, 90000, "told", "sales"],
    ]);
    expect(b.pinned).toEqual([]);
    expect([b.showSessions, b.showRoas, b.canSortRoas]).toEqual([false, false, false]);
    expect(b.totals.map((r) => [r.name, r.net, r.sessions, r.roas])).toEqual([["Total for Told staff", 560000, null, undefined]]);
    expect(b.scopedLines.map((line) => line.sale.id)).toEqual([phone, phoneRefunded, walkIn, lineChat].map((s) => s.id));
    expect(stepName(withTold, TOLD_PATH[0])).toBe("Told staff");
    // The same drill from the Campaign and Link tabs.
    expect(buildBreakdown(withTold, "campaign", TOLD_PATH, BY_NET).rows).toHaveLength(3);
    expect(buildBreakdown(withTold, "link", TOLD_PATH, BY_NET).rows).toHaveLength(3);
  });

  it("drops the drill where there is nothing to show", () => {
    expect(buildBreakdown(before, "source", TOLD_PATH, BY_NET).path).toEqual([]);
    expect(buildBreakdown(withTold, "coupon", TOLD_PATH, BY_NET).path).toEqual([]);
    expect(buildBreakdown(withTold, "source", [{ level: "source", id: "facebook" }, ...TOLD_PATH], BY_NET).path).toEqual([{ level: "source", id: "facebook" }]);
    expect(buildBreakdown(withTold, "source", [...TOLD_PATH, { level: "campaign", id: "ca" }], BY_NET).path).toEqual(TOLD_PATH);
  });

  it("keeps its sales in a selected property and out of property-less totals", () => {
    const villa = "villa-1" as Id<"properties">;
    const p = prepareReport(report([{ ...phone, propertyId: villa }, walkIn], { properties: [{ id: villa, name: "Villa" }] }), { property: villa, touch: "last" });
    expect(businessTotals(p).told).toMatchObject({ sales: 1, net: 250000 });
    expect(buildBreakdown(p, "source", TOLD_PATH, BY_NET).rows.map((r) => r.name)).toEqual(["Phone"]);
  });

  it("labels its rows in the exports", () => {
    const top = summaryCsvModel(withTold, "All properties", buildBreakdown(withTold, "source", [], BY_NET), "");
    expect(top.rows.map((r) => [r[0], r[1]])).toEqual([["tracked", "Facebook"], ["told staff", "Told staff"], ["not tracked", "Staff-entered"], ["total", "Tracked total"], ["total", "Business total"]]);
    const drilled = summaryCsvModel(withTold, "All properties", buildBreakdown(withTold, "source", TOLD_PATH, BY_NET), "Told staff");
    expect(drilled.rows.map((r) => [r[0], r[1]])).toEqual([["told staff", "Phone"], ["told staff", "Walk-in"], ["told staff", "Instagram"], ["total", "Total for Told staff"]]);
    // The answer gets its own column at the end, so every existing column keeps its position and
    // Evidence keeps holding only tracking evidence.
    for (const identifiable of [true, false]) {
      const sales = salesCsvModel(withTold, "All properties", { identifiable });
      expect(sales.header.slice(-2)).toEqual(["Net", "Heard from"]);
      const tracking = sales.header.indexOf("Tracking");
      const evidence = sales.header.indexOf("Evidence");
      expect(sales.rows.map((r) => [r[tracking], r[evidence], r.at(-1)])).toEqual([
        ["tracked", "tracked", ""], ["told", "", "Phone"], ["told", "", "Phone"], ["told", "", "Walk-in"], ["told", "", "Instagram"], ["staff", "", ""],
      ]);
    }
    const cash = salesCsvModel({ ...withTold, cash: true }, "All properties");
    expect(cash.header.slice(-2)).toEqual(["Net", "Heard from"]);
  });

  it("has its own neutral chart series, out of Not tracked, as in the breakdown", () => {
    const sum = (data: ChartData, key: string) => data.buckets.reduce((total, bucket) => total + (bucket.values[key] ?? 0), 0);
    for (const metric of ["net", "paid"] as const) {
      const now = chartData(withTold, metric);
      const then = chartData(before, metric);
      expect(now.series.map((s) => s.label)).toEqual(["Facebook", "Told staff", "Not tracked"]);
      expect(now.series.find((s) => s.label === "Told staff")?.color).toBe("var(--muted-foreground)");
      // Tracked sources and every bar's total stay exactly as they were; only Not tracked gives up the answers.
      expect(sum(now, "facebook")).toBe(sum(then, "facebook"));
      expect(now.buckets.map((bucket) => bucket.total)).toEqual(then.buckets.map((bucket) => bucket.total));
      expect(sum(now, "__told") + sum(now, "__untracked")).toBe(sum(then, "__untracked"));
    }
    const net = chartData(withTold, "net");
    // The breakdown's Told staff and Staff-entered rows.
    expect([sum(net, "__told"), sum(net, "__untracked")]).toEqual([560000, 70000]);
    expect(sum(chartData(withTold, "paid"), "__told")).toBe(4);
    // No answers recorded: no Told staff series.
    expect(chartData(before, "net").series.map((s) => s.label)).toEqual(["Facebook", "Not tracked"]);
  });
});
