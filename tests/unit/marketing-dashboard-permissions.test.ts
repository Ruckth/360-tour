// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { commerceIntl } from "../support/commerce-intl";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { marketingCapabilities } from 'convex/shared/marketingAccess';
import { MarketingAccessProvider, type MarketingRole } from "@/components/admin/marketing/MarketingAccess";
import { dashboardRequest, DashboardScreen } from "@/components/admin/marketing/dashboard/DashboardScreen";
import type { DashboardViewProps } from "@/components/admin/marketing/dashboard/DashboardView";
import { addDays } from "convex/shared/dates";
import { firstRunReport } from "../browser/marketing-dashboard-data";

const mocked = vi.hoisted(() => ({ client: { query: vi.fn() }, query: vi.fn(), mutate: vi.fn(), bookingSheet: vi.fn(), view: null as DashboardViewProps | null }));
vi.mock("convex/react", () => ({
  useConvex: () => mocked.client,
  useMutation: () => mocked.mutate,
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => { mocked.query(getFunctionName(ref), args); return undefined; },
}));
vi.mock("@/components/admin/BookingSheet", () => ({ BookingSheet: (props: unknown) => { mocked.bookingSheet(props); return null; } }));
vi.mock("@/components/admin/marketing/dashboard/DashboardView", () => ({
  DEFAULT_REQUEST: (today: string) => ({ basis: "cohort", range: { preset: "last30", from: `${today.slice(0, 7)}-01`, to: today } }),
  initialRequest: (today: string) => ({ basis: "cohort", range: { preset: "custom", from: today, to: today } }),
  DashboardView: (props: DashboardViewProps) => { mocked.view = props; return createElement("p", null, "Report"); },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); mocked.client.query.mockReset().mockResolvedValue(firstRunReport()); mocked.query.mockClear(); mocked.mutate.mockClear(); mocked.bookingSheet.mockClear(); mocked.view = null; });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; });
async function render(role: MarketingRole) {
  await act(async () => root.render(commerceIntl(createElement(MarketingAccessProvider, { value: { email: "person@example.com", role, capabilities: marketingCapabilities(role), pendingInvitation: null } }, createElement(DashboardScreen)))));
}
it.each(["manager", "marketer", "finance", "viewer"] as const)("keeps operational booking queries unmounted for Marketing %s", async role => {
  await render(role);
  await act(async () => mocked.view!.onOpenStay("booking"));
  expect(mocked.bookingSheet).not.toHaveBeenCalled();
  expect(mocked.query.mock.calls.filter(call => call[0] === "catalog/properties:adminList").every(call => call[1] === "skip")).toBe(true);
  if (role === "marketer" || role === "viewer") {
    await expect(mocked.view!.onSaveSpend({ campaignId: "campaign" as Parameters<DashboardViewProps["onSaveSpend"]>[0]["campaignId"], amount: 10000, from: "2026-11-09", to: "2026-11-09" })).rejects.toThrow("cannot manage spend");
    expect(mocked.mutate).not.toHaveBeenCalled();
  }
});
it("retains operational booking details for system administrators", async () => {
  await render("admin");
  await act(async () => mocked.view!.onOpenStay("booking"));
  expect(mocked.bookingSheet).toHaveBeenCalledWith(expect.objectContaining({ bookingId: "booking" }));
  expect(mocked.query).toHaveBeenCalledWith("catalog/properties:adminList", {});
});

it.each(["range", "basis"] as const)("keeps the previous figures as their own while a different %s loads", async (change) => {
  mocked.client.query.mockImplementationOnce((_ref, args) => Promise.resolve({ ...firstRunReport(), ...args }));
  await render("admin");
  const before = mocked.view!.state;
  expect(before.status).toBe("ready");
  const request = mocked.view!.request;
  let finish!: (report: ReturnType<typeof firstRunReport>) => void;
  mocked.client.query.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => mocked.view!.onRequestChange(change === "basis"
    ? { ...request, basis: "cash" }
    : { ...request, range: { preset: "custom", from: "2026-10-01", to: "2026-10-31" } }));
  // Still the report of the dates before, with its own dates in it: the page says whose figures these are.
  expect(mocked.view!.state).toEqual({ ...before, refreshing: true });
  const next = mocked.view!.request;
  await act(async () => finish({ ...firstRunReport(), from: next.range.from, to: next.range.to, basis: next.basis }));
  expect(mocked.view!.state).toMatchObject({ status: "ready", report: { from: next.range.from, to: next.range.to, basis: next.basis } });
});

it("retains figures for a same-scope refresh and preserves them on failure", async () => {
  mocked.client.query.mockImplementationOnce((_ref, args) => Promise.resolve({ ...firstRunReport(), ...args }));
  await render("admin");
  const initial = mocked.view!.state;
  expect(initial.status).toBe("ready");
  let fail!: (error: Error) => void;
  mocked.client.query.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  await act(async () => mocked.view!.onRetry());
  expect(mocked.view!.state).toMatchObject({ status: "ready", refreshing: true });
  if (initial.status === "ready") expect(mocked.view!.state).toHaveProperty("report", initial.report);
  await act(async () => fail(new Error("Refresh unavailable")));
  expect(mocked.view!.state).toMatchObject({ status: "ready", refreshError: "Refresh unavailable" });
});

it("reopens a validated copied scope and falls back safely for invalid fields", () => {
  const today = "2026-11-10";
  const fallback = { range: { preset: "custom", from: "2026-10-01", to: "2026-10-09" }, basis: "cohort" } as const;
  const property = "123456789abcdefghijklmnopqrstuvw";
  expect(dashboardRequest(new URLSearchParams(`from=2026-11-01&to=2026-11-09&basis=cash&property=${property}&touch=first&breakdown=campaign`), today, fallback)).toEqual({
    range: { preset: "custom", from: "2026-11-01", to: "2026-11-09" }, basis: "cash", property, touch: "first", breakdown: "campaign",
    path: [], sort: { key: "net", dir: "desc" },
  });
  expect(dashboardRequest(new URLSearchParams("from=invalid&basis=other&property=bad&touch=none&breakdown=unknown"), today, fallback)).toEqual({
    basis: "cohort", range: { preset: "last30", from: "2026-10-11", to: "2026-11-09" }, property: "all", touch: "last", breakdown: "source",
    path: [], sort: { key: "net", dir: "desc" },
  });
  expect(dashboardRequest(new URLSearchParams(), today, fallback).range).toEqual(fallback.range);
  expect(dashboardRequest(new URLSearchParams("from=2026-11-01&to=2026-11-09&preset=last7"), today, fallback).range.preset).toBe("custom");
  expect(dashboardRequest(new URLSearchParams("from=2026-11-03&to=2026-11-09&preset=last7"), today, fallback).range.preset).toBe("last7");
});

it("reads the previous period in parallel, waits for the current report to show it, and compares through yesterday for dates reaching today", async () => {
  mocked.client.query.mockImplementation((_ref, args) => Promise.resolve({ ...firstRunReport(), ...args }));
  await render("viewer");
  await act(async () => {});
  const today = mocked.view!.today;
  // Just today: no whole day to compare yet, so no second read.
  expect(mocked.client.query.mock.calls.map((call) => call[1])).toEqual([{ from: today, to: today, basis: "cohort" }]);
  expect(mocked.view!.previous).toBeUndefined();
  // A week to today: both reads start in parallel; a faster previous read stays hidden until current resolves.
  const from = addDays(today, -6);
  const before = { from: addDays(today, -12), to: addDays(today, -7), basis: "cohort" as const };
  let finishCurrent!: (report: ReturnType<typeof firstRunReport>) => void;
  let finishPrevious!: (report: ReturnType<typeof firstRunReport>) => void;
  mocked.client.query.mockImplementation((_ref, args: { from: string; to: string; basis: "cohort" | "cash" }) =>
    new Promise(resolve => {
      if (args.from === from) finishCurrent = resolve;
      else finishPrevious = resolve;
    }));
  await act(async () => mocked.view!.onRequestChange({ ...mocked.view!.request, range: { preset: "custom", from, to: today } }));
  expect(mocked.client.query.mock.calls.slice(1).map((call) => call[1])).toEqual([{ from, to: today, basis: "cohort" }, before]);
  await act(async () => finishPrevious({ ...firstRunReport(), ...before }));
  expect(mocked.view!.state).toMatchObject({ status: "ready", refreshing: true, report: { from: today, to: today } });
  expect(mocked.view!.previous).toBeUndefined();
  await act(async () => finishCurrent({ ...firstRunReport(), from, to: today, basis: "cohort" }));
  expect(mocked.view!.previous).toMatchObject(before);
  // A failed previous read shows no change; the figures stay.
  mocked.client.query.mockImplementation((_ref, args: { from: string }) => args.from === from ? Promise.resolve({ ...firstRunReport(), ...args }) : Promise.reject(new Error("busy")));
  await act(async () => mocked.view!.onRetry());
  await act(async () => {});
  expect(mocked.view!.state).toMatchObject({ status: "ready" });
  expect(mocked.view!.previous).toBeUndefined();
});


it("reads once more by itself while sales are still being added, then leaves it to Refresh", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const answer = (updating: number) => (_ref: unknown, args: object) => Promise.resolve({ ...firstRunReport(), ...args, health: { ready: true, updating, late: [], fixes: [] } });
    const reads = () => mocked.client.query.mock.calls.filter(call => (call[1] as { to: string }).to === mocked.view!.request.range.to).length;
    const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    mocked.client.query.mockImplementation(answer(2));
    await render("admin");
    expect(reads()).toBe(1);
    await wait();
    expect(reads()).toBe(2);
    // Still not in: no reading on and on.
    await wait();
    await wait();
    expect(reads()).toBe(2);
    await act(async () => mocked.view!.onRetry());
    expect(reads()).toBe(3);
    mocked.client.query.mockImplementation(answer(0));
    await wait();
    expect(reads()).toBe(4);
    expect(mocked.view!.state).toMatchObject({ status: "ready", report: { health: { updating: 0 } } });
    await wait();
    expect(reads()).toBe(4);
  } finally {
    vi.useRealTimers();
  }
});
