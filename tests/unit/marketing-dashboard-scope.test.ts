import { describe, expect, it } from "vitest";
import { dashboardParams, dashboardRequest } from "@/components/admin/marketing/dashboard/dashboard-url";
import { DASHBOARD_SCOPE_FIELDS } from "@/components/admin/marketing/dashboard/scope-fields";
import { DEFAULT_REQUEST } from "@/components/admin/marketing/dashboard/DashboardView";
import { comparisonWindow, figureChange, headlineChanges, previousRange, reportThrough } from "@/components/admin/marketing/dashboard/period-change";
import { businessTotals, prepareReport, presetRange } from "@/components/admin/marketing/dashboard/report-model";
import { dashboardReport, FIXTURE_TODAY, previousPeriodReport } from "../browser/marketing-dashboard-data";

const today = FIXTURE_TODAY;
const fallback = DEFAULT_REQUEST(today);
const read = (search: string) => dashboardRequest(new URLSearchParams(search), today, fallback);

describe("dashboard address", () => {
  it("opens a campaign's links from ?breakdown=campaign&campaign=", () => {
    expect(read("breakdown=campaign&campaign=k57abc")).toMatchObject({
      range: fallback.range,
      breakdown: "campaign",
      path: [{ level: "campaign", id: "k57abc" }],
      sort: { key: "net", dir: "desc" },
    });
  });

  it("opens a link's sales from ?breakdown=link&link=", () => {
    const request = read("breakdown=link&link=j97xyz");
    expect(request).toMatchObject({ breakdown: "link", path: [], link: "j97xyz" });
    // A link only means something on the Link tab.
    expect(read("breakdown=source&link=j97xyz").link).toBeUndefined();
  });

  it("reads a source drill, its campaign and the sort, and drops what doesn't fit the tab", () => {
    expect(read("breakdown=source&source=facebook&campaign=c1&sort=paid&dir=asc")).toMatchObject({
      path: [{ level: "source", id: "facebook" }, { level: "campaign", id: "c1" }],
      sort: { key: "paid", dir: "asc" },
    });
    // A campaign without its source can't be drilled from the Source tab.
    expect(read("breakdown=source&campaign=c1").path).toEqual([]);
    expect(read("breakdown=coupon&campaign=c1&source=facebook").path).toEqual([]);
    expect(read("sort=name").sort).toEqual({ key: "name", dir: "asc" });
    expect(read("sort=bogus&dir=up").sort).toEqual({ key: "net", dir: "desc" });
    expect(read("breakdown=campaign&campaign=" + encodeURIComponent("<script>")).path).toEqual([]);
  });

  it("keeps a free-text campaign source through the address: spaces, Thai and slashes", () => {
    for (const source of ["line oa", "google ads", "ไลน์", "partner/agoda"]) {
      const request = read("breakdown=source&source=" + encodeURIComponent(source) + "&campaign=c-1");
      expect(request.path).toEqual([{ level: "source", id: source }, { level: "campaign", id: "c-1" }]);
      expect(dashboardRequest(dashboardParams(request), today, fallback).path).toEqual(request.path);
    }
    // Only matched against the report's rows, but not unbounded.
    expect(read("breakdown=source&source=" + "x".repeat(101)).path).toEqual([]);
    expect(read("breakdown=source&source=" + "x".repeat(100)).path).toEqual([{ level: "source", id: "x".repeat(100) }]);
  });

  it("opens the Told staff answers from ?breakdown=source&told=told, on any tab but Coupon", () => {
    expect(DASHBOARD_SCOPE_FIELDS).toContain("told");
    expect(read("breakdown=source&told=told").path).toEqual([{ level: "told", id: "told" }]);
    expect(read("breakdown=campaign&told=told").path).toEqual([{ level: "told", id: "told" }]);
    expect(read("breakdown=coupon&told=told").path).toEqual([]);
    expect(read("breakdown=source&told=yes").path).toEqual([]);
    const params = dashboardParams(read("breakdown=source&told=told"));
    expect(params.get("told")).toBe("told");
    expect(dashboardRequest(params, today, fallback).path).toEqual([{ level: "told", id: "told" }]);
  });

  it("opens drilled from a Results link that names Last 30 days with its dates", () => {
    const { from, to } = presetRange("last30", today);
    const request = read(`preset=last30&from=${from}&to=${to}&breakdown=campaign&campaign=k57abc`);
    expect(request).toMatchObject({ range: { preset: "last30", from, to }, breakdown: "campaign", path: [{ level: "campaign", id: "k57abc" }] });
    expect(read(`preset=last30&from=${from}&to=${to}&breakdown=link&link=j97xyz`)).toMatchObject({ range: { preset: "last30" }, breakdown: "link", link: "j97xyz" });
  });

  it("writes the drill, a non-default sort and the open link back, and reads them again", () => {
    const request = read("from=2026-10-01&to=2026-10-31&breakdown=source&source=line&campaign=c-line&sort=roas&dir=desc");
    const params = dashboardParams(request);
    expect(params.get("source")).toBe("line");
    expect(params.get("campaign")).toBe("c-line");
    expect(params.get("sort")).toBe("roas");
    expect(dashboardRequest(params, today, fallback)).toEqual(request);
    // The default sort and an empty drill add nothing.
    const plain = dashboardParams({ ...request, path: [], sort: { key: "net", dir: "desc" } });
    expect([...plain.keys()]).toEqual(["from", "to", "preset", "basis", "property", "touch", "breakdown"]);
    expect(dashboardParams({ ...read("breakdown=link&link=l-f1") }).get("link")).toBe("l-f1");
  });
});

describe("change against the previous period", () => {
  it("compares with the same number of days just before", () => {
    expect(previousRange("2026-10-08", "2026-11-06")).toEqual({ from: "2026-09-08", to: "2026-10-07" });
    expect(previousRange("2026-11-02", "2026-11-08")).toEqual({ from: "2026-10-26", to: "2026-11-01" });
    expect(previousRange("2026-11-06", "2026-10-08")).toBeNull();
  });

  it("shows a signed percentage with its direction and whether that is good", () => {
    expect(figureChange(112, 100)).toEqual({ direction: "up", text: "+12%", spoken: "Up 12% from the previous period", tone: "good" });
    expect(figureChange(80, 100)).toMatchObject({ direction: "down", text: "−20%", tone: "bad" });
    expect(figureChange(100.4, 100)).toMatchObject({ text: "+<1%", spoken: "Up less than 1% from the previous period" });
    // Refunds going down is good; discounts are neither good nor bad.
    expect(figureChange(50, 100, "relative", "down")).toMatchObject({ direction: "down", tone: "good" });
    expect(figureChange(150, 100, "relative", "none")).toMatchObject({ direction: "up", tone: "neutral" });
  });

  it("handles nothing before, no change and unavailable figures", () => {
    expect(figureChange(5, 0)).toMatchObject({ direction: "up", text: "New", tone: "good" });
    // From nothing the direction still follows the difference: a net below zero is down, not "New".
    expect(figureChange(-30, 0)).toMatchObject({ direction: "down", text: "Below 0", tone: "bad" });
    expect(figureChange(-30, 0)?.spoken).toMatch(/^Down /);
    expect(figureChange(5, 0, "relative", "down")).toMatchObject({ direction: "up", text: "New", tone: "bad" });
    expect(figureChange(0, 0)).toMatchObject({ direction: "flat", text: "No change" });
    expect(figureChange(null, 4)).toBeNull();
    expect(figureChange(4, null)).toBeNull();
    // A negative net that improves is an improvement.
    expect(figureChange(-50, -100)).toMatchObject({ direction: "up", text: "+50%", tone: "good" });
  });

  it("compares through yesterday when the range reaches today, so no part day meets whole ones", () => {
    // Rolling ranges end yesterday: compared as they are.
    expect(comparisonWindow("2026-10-08", "2026-11-06", today)).toEqual({
      latest: { from: "2026-10-08", to: "2026-11-06" }, previous: { from: "2026-09-08", to: "2026-10-07" }, throughYesterday: false,
    });
    // This month (1–7 Nov on the 7th): 1–6 Nov against the six days before.
    expect(comparisonWindow("2026-11-01", today, today)).toEqual({
      latest: { from: "2026-11-01", to: "2026-11-06" }, previous: { from: "2026-10-26", to: "2026-10-31" }, throughYesterday: true,
    });
    // Just today: no whole day to compare yet.
    expect(comparisonWindow(today, today, today)).toBeNull();
  });

  it("cuts a report at a day: sale dates by each sale's day, cash by its dated money", () => {
    const cohort = dashboardReport();
    const cut = reportThrough(cohort, "2026-10-31");
    expect(cut.to).toBe("2026-10-31");
    expect(cut.sales.length).toBeGreaterThan(0);
    expect(cut.sales.length).toBeLessThan(cohort.sales.length);
    expect(cut.sales.every((sale) => sale.createdDay <= "2026-10-31")).toBe(true);
    const cutTotals = businessTotals(prepareReport(cut, { property: "all", touch: "last" }));
    const whole = businessTotals(prepareReport(cohort, { property: "all", touch: "last" }));
    expect(cutTotals.trackedSessions).toBeLessThan(whole.trackedSessions ?? 0);
    // Cash: the sales stay; prepareReport counts only the money dated up to the new end.
    const cash = dashboardReport({ basis: "cash" });
    const cashCut = reportThrough(cash, "2026-10-31");
    expect(cashCut.sales).toBe(cash.sales);
    expect(businessTotals(prepareReport(cashCut, { property: "all", touch: "last" })).all.collected)
      .toBeLessThan(businessTotals(prepareReport(cash, { property: "all", touch: "last" })).all.collected);
    // Nothing to cut.
    expect(reportThrough(cohort, cohort.to)).toBe(cohort);
  });

  it("shows rates in points and ROAS in ×", () => {
    expect(figureChange(0.0121, 0.0109, "points")).toMatchObject({ text: "+0.12 pts", spoken: "Up 0.12 points from the previous period" });
    expect(figureChange(0.01, 0.01, "points")).toMatchObject({ direction: "flat" });
    expect(figureChange(8.01, 6.5, "ratio")).toMatchObject({ direction: "up", text: "+1.51×" });
  });

  it("compares each headline figure on the same view and filters", () => {
    const current = businessTotals(prepareReport(dashboardReport(), { property: "all", touch: "last" }));
    const before = businessTotals(prepareReport(previousPeriodReport(), { property: "all", touch: "last" }));
    const changes = headlineChanges(current, before, false);
    expect(before.tracked.net).toBeLessThan(current.tracked.net);
    expect(changes.hero).toMatchObject({ direction: "up", tone: "good" });
    expect(changes.paid).toMatchObject({ direction: "up" });
    expect(changes.visits?.direction).toBe("up");
    expect(changes.rate?.text).toMatch(/pts$/);
    expect(changes.discounts?.tone).toBe("neutral");
    // A property is chosen: visits, rate and ROAS exist for All properties only.
    const one = (r: ReturnType<typeof dashboardReport>) => businessTotals(prepareReport(r, { property: "prop-canopy", touch: "last" }));
    const scoped = headlineChanges(one(dashboardReport()), one(previousPeriodReport()), false);
    expect(scoped.visits).toBeNull();
    expect(scoped.rate).toBeNull();
    expect(scoped.roas).toBeNull();
    expect(scoped.hero).not.toBeNull();
  });
});
