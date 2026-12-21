import { describe, expect, it } from "vitest";
import { dashboardParams, dashboardRequest } from "@/components/admin/marketing/dashboard/dashboard-url";
import { DEFAULT_REQUEST } from "@/components/admin/marketing/dashboard/DashboardView";
import { figureChange, headlineChanges, previousRange } from "@/components/admin/marketing/dashboard/period-change";
import { businessTotals, prepareReport } from "@/components/admin/marketing/dashboard/report-model";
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
    expect(figureChange(5, 0)).toMatchObject({ direction: "up", text: "New" });
    expect(figureChange(0, 0)).toMatchObject({ direction: "flat", text: "No change" });
    expect(figureChange(null, 4)).toBeNull();
    expect(figureChange(4, null)).toBeNull();
    // A negative net that improves is an improvement.
    expect(figureChange(-50, -100)).toMatchObject({ direction: "up", text: "+50%", tone: "good" });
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
