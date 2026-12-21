// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import schema from "convex/schema";
import { listResultsRange } from "convex/shared/marketingResults";
import { resortTodayIso } from "convex/shared/time";
import { dashboardRequest } from "@/components/admin/marketing/dashboard/dashboard-url";
import { DEFAULT_REQUEST } from "@/components/admin/marketing/dashboard/DashboardView";
import { presetRange } from "@/components/admin/marketing/dashboard/report-model";
import { resultsHref } from "@/components/admin/marketing/ListResults";
import { asTestOwner } from "../../convex/testing/staff.test-support";

// One 30-day window for every list's results: Coupons' "Net · 30 d" (computed on the server),
// Links' and Campaigns' "Bookings · Net · 30 d" (sent by the page) and the Dashboard's Last 30 days.

const modules = import.meta.glob("../../convex/**/*.ts");

beforeEach(() => {
  vi.useFakeTimers();
  // 18:00 UTC on Dec 20 is already Dec 21 in Bangkok.
  vi.setSystemTime(new Date("2026-12-20T18:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

it("Coupons, Links, Campaigns and the Dashboard read the same 30 Bangkok days, ending yesterday", async () => {
  const today = resortTodayIso(Date.now());
  expect(today).toBe("2026-12-21");
  const dashboard = presetRange("last30", today);
  expect(dashboard).toEqual({ from: "2026-11-21", to: "2026-12-20" });

  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: "owner@example.com", tokenIdentifier: "owner" });
  const coupons = await owner.query(api.marketing.couponResults.couponNet, { couponIds: [] });
  const links = listResultsRange(today);
  const read = await owner.query(api.marketing.listResults.listResults, links);

  expect({ from: coupons.from, to: coupons.to }).toEqual(dashboard);
  expect(links).toEqual(dashboard);
  expect({ from: read.from, to: read.to }).toEqual(dashboard);
  // A Results link opens the Dashboard on those days, named Last 30 days.
  const search = new URLSearchParams(resultsHref("campaign", today, "c1").split("?")[1]);
  expect(dashboardRequest(search, today, DEFAULT_REQUEST(today)).range).toEqual({ preset: "last30", ...dashboard });
});
