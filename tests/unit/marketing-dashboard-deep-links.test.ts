import type { HeardFrom } from "convex/shared/heardFrom";
import type { ReportData } from "convex/shared/marketingReport";
import { describe, expect, it, vi } from "vitest";
import { dashboardParams, dashboardRequest } from "@/components/admin/marketing/dashboard/dashboard-url";
import { DEFAULT_REQUEST, type ReportRequest } from "@/components/admin/marketing/dashboard/DashboardView";
import { buildBreakdown, prepareReport, presetRange, stepName, TOLD } from "@/components/admin/marketing/dashboard/report-model";
import { resultsHref } from "@/components/admin/marketing/ListResults";
import { dashboardReport, FIXTURE_TODAY } from "../browser/marketing-dashboard-data";

// Links from other pages open the routed dashboard already drilled: the route keeps the address's scope
// (validateSearch), the screen reads it (dashboardRequest) and the breakdown opens on that step.
vi.mock("@/components/admin/marketing/dashboard/DashboardScreen", () => ({ DashboardScreen: () => null }));

type Search = Record<string, unknown>;
async function validateSearch() {
  const { Route } = await import("@/start-app/routes/admin.marketing.dashboard");
  return (Route.options as unknown as { validateSearch: (search: Search) => Record<string, string> }).validateSearch;
}

/** What the route hands the screen for an address, read as the screen does. */
async function routed(address: string) {
  const scope = (await validateSearch())(Object.fromEntries(new URLSearchParams(address)));
  return { scope, request: dashboardRequest(new URLSearchParams(Object.entries(scope)), FIXTURE_TODAY, DEFAULT_REQUEST(FIXTURE_TODAY)) };
}

const open = (report: ReportData, request: ReportRequest) =>
  buildBreakdown(prepareReport(report, { property: request.property ?? "all", touch: request.touch ?? "last" }), request.breakdown!, request.path ?? [], request.sort!);

// The fixture's desk stays, three of them with a "Heard from" answer recorded (E's Told staff row).
const answers: HeardFrom[] = ["walk_in", "phone", "phone"];
const base = dashboardReport();
let given = 0;
const withTold: ReportData = {
  ...base,
  sales: base.sales.map((sale) => sale.kind === "stay" && sale.bucket === "staff" && given < answers.length ? { ...sale, bucket: "told" as const, heardFrom: answers[given++] } : sale),
};

describe("dashboard deep links on the route", () => {
  it("?breakdown=source&told=told opens the Told staff answers, and survives the address round trip", async () => {
    const { scope, request } = await routed("breakdown=source&told=told&utm_source=line");
    expect(scope).toEqual({ breakdown: "source", told: "told" });
    expect(request.path).toEqual([{ level: "told", id: TOLD }]);
    const b = open(withTold, request);
    expect(b.path).toEqual([{ level: "told", id: TOLD }]);
    expect(stepName(prepareReport(withTold, { property: "all", touch: "last" }), b.path[0]!)).toBe("Told staff");
    expect(b.rows.map((row) => [row.key, row.kind]).sort()).toEqual([["heard:phone", "told"], ["heard:walk_in", "told"]]);
    expect(b.rows.reduce((paid, row) => paid + row.paid, 0)).toBe(3);

    // A step on the dashboard writes the address back (onScopeChange); the route reads it the same way.
    const again = await routed(dashboardParams(request).toString());
    expect(again.scope.told).toBe("told");
    expect(open(withTold, again.request).path).toEqual(b.path);
    // With no answers recorded there is nothing to drill into: the breakdown opens at the top.
    expect(open(base, request).path).toEqual([]);
  });

  it("Results links open a campaign's links or a link's sales over Last 30 days", async () => {
    const { from, to } = presetRange("last30", FIXTURE_TODAY);
    const campaign = await routed(`preset=last30&from=${from}&to=${to}&breakdown=campaign&campaign=c-fb-nov`);
    expect(campaign.scope).toEqual({ preset: "last30", from, to, breakdown: "campaign", campaign: "c-fb-nov" });
    expect(campaign.request.range).toEqual({ preset: "last30", from, to });
    const drilled = open(withTold, campaign.request);
    expect(drilled.path).toEqual([{ level: "campaign", id: "c-fb-nov" }]);
    expect(drilled.rows.length).toBeGreaterThan(0);

    const link = await routed(`preset=last30&from=${from}&to=${to}&breakdown=link&link=l-a1`);
    expect(link.request).toMatchObject({ range: { preset: "last30", from, to }, breakdown: "link", path: [], link: "l-a1" });
    expect(base.links.some((row) => row.id === "l-a1")).toBe(true);
  });

  it("B's real Results links (resultsHref) open the same drilled views", async () => {
    const { from, to } = presetRange("last30", FIXTURE_TODAY);
    const query = (href: string) => href.slice(href.indexOf("?") + 1);
    const campaign = await routed(query(resultsHref("campaign", FIXTURE_TODAY, "c-fb-nov")));
    expect(campaign.scope).toEqual({ breakdown: "campaign", campaign: "c-fb-nov", preset: "last30", from, to });
    expect(open(withTold, campaign.request).path).toEqual([{ level: "campaign", id: "c-fb-nov" }]);
    const link = await routed(query(resultsHref("link", FIXTURE_TODAY, "l-a1")));
    expect(link.request).toMatchObject({ range: { preset: "last30", from, to }, breakdown: "link", path: [], link: "l-a1" });
    // The list's heading link opens the breakdown itself, undrilled.
    expect((await routed(query(resultsHref("campaign", FIXTURE_TODAY)))).request).toMatchObject({ breakdown: "campaign", path: [] });
  });
});
