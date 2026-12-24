import { describe, expect, it } from "vitest";
import { listResultsRange, summarizeListResults } from "convex/shared/marketingResults";
import { buildBreakdown, prepareReport, presetRange } from "@/components/admin/marketing/dashboard/report-model";
import { dashboardReport, FIXTURE_TODAY } from "../browser/marketing-dashboard-data";

// The Links and Campaigns "Bookings · Net · 30 d" column must say what the Dashboard says for the
// same row with its defaults: Last 30 days, sales by sale date, last touch, all properties.

const report = dashboardReport({ basis: "cohort" });
const dashboard = prepareReport(report, { property: "all", touch: "last" });
const rows = (view: "campaign" | "link") => buildBreakdown(dashboard, view, [], { key: "net", dir: "desc" }).rows;

describe("list results", () => {
  it("uses the Dashboard's Last 30 days", () => {
    expect(listResultsRange(FIXTURE_TODAY)).toEqual(presetRange("last30", FIXTURE_TODAY));
    expect(listResultsRange("2027-03-01")).toEqual(presetRange("last30", "2027-03-01"));
  });

  it("matches the Dashboard's campaign and link rows: paid stays and net", () => {
    const results = summarizeListResults(report);
    const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((item) => [item.id as string, item]));
    const campaigns = byId(results.campaigns);
    for (const row of rows("campaign")) {
      const id = row.key.replace(/^campaign:/, "");
      expect(campaigns.get(id) ?? { bookings: 0, net: 0 }, row.name).toMatchObject({ bookings: row.paid, net: row.net });
    }
    const links = byId(results.links);
    for (const row of rows("link")) {
      const id = row.key.replace(/^link:/, "");
      expect(links.get(id) ?? { bookings: 0, net: 0 }, row.name).toMatchObject({ bookings: row.paid, net: row.net });
    }
    // Every figure has a Dashboard row; nothing is credited that the Dashboard leaves out.
    expect(results.links.every((link) => rows("link").some((row) => row.key === `link:${link.id}`))).toBe(true);
    // A scanned QR at checkout counts in net, not in bookings (orders are not paid stays).
    expect(links.get("l-q1")).toMatchObject({ bookings: 0 });
    expect(links.get("l-q1")!.net).toBeGreaterThan(0);
  });

  it("leaves untracked, staff and messaging sales out of campaigns and links, keeps them in coupons, and passes truncation through", () => {
    const untracked = summarizeListResults({ ...report, sales: report.sales.filter((sale) => sale.bucket !== "tracked") });
    expect(untracked).toMatchObject({ campaigns: [], links: [] });
    const withStaffCoupon = summarizeListResults({
      ...report,
      sales: [{ id: "s1", label: "Walk-in", channel: "admin", bucket: "staff", kind: "stay", paid: true, collected: 50000, refunded: 0, customPrice: false, discount: 0, createdDay: FIXTURE_TODAY, coupon: { couponId: "c1" as never, code: "STAFF" } }],
    });
    expect(withStaffCoupon).toMatchObject({ campaigns: [], links: [], coupons: [{ id: "c1", bookings: 1, net: 50000 }] });
    expect(summarizeListResults({ ...report, truncated: true }).truncated).toBe(true);
    expect(() => summarizeListResults({ ...report, basis: "cash" })).toThrow();
  });
});
