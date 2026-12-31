// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import { resortMidnight } from "convex/shared/time";

const state = vi.hoisted(() => ({
  results: {} as Record<string, unknown>,
  calls: [] as { name: string; args: unknown }[],
  auth: { isAuthenticated: true, isLoading: false },
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    state.calls.push({ name, args });
    const result = state.results[name];
    return typeof result === "function" ? result(args) : result;
  },
  useConvexAuth: () => state.auth,
  useQueries: () => ({}),
  useMutation: () => vi.fn(),
  useConvex: () => ahead.client,
}));
vi.mock("@clerk/tanstack-react-start", () => ({
  SignInButton: ({ children }: { children: ReactNode }) => children,
  SignOutButton: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
}));

import { askedAhead } from "../support/asked-ahead";
import { CashierAccountMenu } from "@/components/admin/CashierAccountMenu";
import { MyPay } from "@/components/staff-pay/MyPay";
import { Route as MyPayRoute } from "@/start-app/routes/my-pay";

const none = { kind: "none" } as const;
const SUMMARY = {
  staffId: "k57kanya0001", name: "Kanya Srisuk", business: "Auralis Cove Retreat", today: "2026-12-16",
  level: {
    current: { id: "therapist", name: "Therapist", metal: "silver" }, since: "2025-06-01",
    ladder: [{ id: "therapist", name: "Therapist", metal: "silver" }, { id: "senior", name: "Senior", metal: "gold" }], heldIndex: 0,
    next: { id: "senior", name: "Senior", metal: "gold" }, monthsMet: 2, monthsNeeded: 3, settling: false,
    conditions: [{ id: "rebookRate", label: "Rebook rate", op: "gte", target: 4_000, now: 3_700, unit: "percent", met: false,
      info: "Guests you treated this month who had also seen you in the last 60 days." }],
    note: null, partial: false,
  },
  celebrate: null as null | { levelId: string; since: string; rates: string | null; salary: { kind: string; amount: number } | null },
  months: [{ month: "2026-11", status: "paid" }, { month: "2026-12", status: "open" }],
  month: {
    month: "2026-12", status: "open" as string, closedAt: undefined as number | undefined, paidAt: undefined as number | undefined, salary: { kind: "monthly", amount: 1_500_000, monthFigure: 1_500_000 },
    commission: { service: 1_014_000, product: 6_900, package: 0, session: 90_000, stayAddon: 0 },
    commissionTotal: 1_110_900, counts: { service: 44, product: 1, package: 0, session: 9, stayAddon: 0 },
    bonus: 0, topUp: 0, adjustments: 0, paySoFar: 2_610_900,
    subtitles: { service: "", product: "", package: "", session: "", stayAddon: "" },
  },
  rates: { groupId: "therapist", groupName: "Therapist rates", rates: { service: { kind: "percent", bps: 1000 }, product: { kind: "percent", bps: 1000 }, package: { kind: "percent", bps: 500 }, session: { kind: "fixed", amount: 10_000 }, stayAddon: none }, overrides: [] },
  payLines: [] as { id: string; kind: string; label: string; amount: number; atClose?: true }[],
  challenge: [{ id: "dec", title: "Sell 5 packages", month: "2026-12", metric: "packagesSold", unit: "count", mode: "each", value: 3, target: 5, amount: 100_000, met: false, partial: false, final: false }],
  leaderboard: { mode: "top3", month: "2026-12", metric: "rebookRate", unit: "percent",
    top: [{ rank: 1, firstName: "Ying", avatarUrl: null, color: "#336699", value: 4_800 }, { rank: 2, firstName: "Malee", avatarUrl: null, color: "#336699", value: 4_500 }, { rank: 3, firstName: "Fah", avatarUrl: null, color: "#336699", value: 4_000 }],
    own: { rank: 4, value: 3_700, gapToThird: 300 } } as unknown,
  partial: false,
};

/** November as the owner closed it: ฿15,000, ฿8,000 of commission and a ฿1,000 bonus. */
const NOVEMBER = {
  ...SUMMARY, rates: null, challenge: [], leaderboard: null,
  month: { ...SUMMARY.month, month: "2026-11", status: "closed", closedAt: resortMidnight("2026-12-05"), commission: { service: 800_000, product: 0, package: 0, session: 0, stayAddon: 0 },
    commissionTotal: 800_000, counts: { service: 31, product: 0, package: 0, session: 0, stayAddon: 0 }, bonus: 100_000, paySoFar: 2_400_000 },
  months: [{ month: "2026-11", status: "closed" }, { month: "2026-12", status: "open" }],
  payLines: [{ id: "b1", kind: "bonus", label: "Sell 5 packages", amount: 100_000 }],
};

const ahead = askedAhead();
let root: Root;
let animate: ReturnType<typeof vi.fn>;
const originalAnimate = HTMLElement.prototype.animate;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: resortMidnight("2026-12-16") + 12 * 3_600_000 });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  animate = vi.fn(() => ({ cancel: () => {}, finished: Promise.resolve() }));
  HTMLElement.prototype.animate = animate as never;
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList));
  state.results = { "services/pay/me:available": true, "services/pay/me:summary": SUMMARY };
  state.calls = [];
  ahead.asked.length = 0;
  state.auth = { isAuthenticated: true, isLoading: false };
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  HTMLElement.prototype.animate = originalAnimate;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = (node: ReactNode) => act(async () => root.render(node));
const text = () => document.body.textContent ?? "";
const flips = () => animate.mock.calls.filter(([keyframes]) => JSON.stringify(keyframes).includes("rotateY"));
const steps = () => [...document.querySelectorAll('ol[aria-label$="where it stands"] > li')].map((step) => [...step.querySelectorAll("p")].map((line) => line.textContent).concat("").slice(0, 2).join("|"));
const tab = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((item) => item.textContent === name)!;
const routeComponent = () => (MyPayRoute as unknown as { options: { component: () => ReactNode } }).options.component;

describe("My pay", () => {
  it("asks for the numbers together with whether it is on, in one wait", async () => {
    delete state.results["services/pay/me:available"];
    await render(createElement(MyPay));
    expect(state.calls.map((call) => call.name)).toEqual(["services/pay/me:available"]);
    expect(ahead.asked).toEqual([["services/pay/me:summary", { seenOn: "2026-12-16" }]]);
    // The part itself then asks the same thing, so the answer is already there.
    state.results["services/pay/me:available"] = true;
    await render(createElement(MyPay));
    expect(state.calls.find((call) => call.name === "services/pay/me:summary")?.args).toEqual({ seenOn: "2026-12-16" });
  });

  it("says when My pay isn't turned on, and asks a signed-out visitor to sign in", async () => {
    state.results["services/pay/me:available"] = false;
    await render(createElement(MyPay));
    expect(document.querySelector("h1")?.textContent).toBe("My pay");
    expect(text()).toContain("My pay isn’t turned on. Ask the owner.");
    expect(state.calls.some((call) => call.name === "services/pay/me:summary")).toBe(false);
    state.auth = { isAuthenticated: false, isLoading: false };
    await render(createElement(routeComponent()));
    expect(text()).toContain("Sign in with your staff account");
    delete state.results["services/pay/me:available"];
    state.auth = { isAuthenticated: true, isLoading: false };
    await render(createElement(routeComponent()));
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Loading My pay");
  });

  it("shows the card, pay so far, where the month stands, the road, this month, the challenge and the leaderboard", async () => {
    await render(createElement(MyPay));
    expect(document.querySelector("h1")?.textContent).toBe("My pay");
    expect(text()).toContain("December so far · 1–16 Dec");
    expect(document.querySelector('[data-testid="staff-level-card"]')?.textContent).toContain("Therapist since 1 Jun 2025");
    const strip = [...document.querySelectorAll('[data-slot="stat-strip"] dl > div')].map((item) => item.textContent);
    expect(strip).toEqual([expect.stringContaining("฿26,109"), expect.stringContaining("฿11,109"), expect.stringMatching(/^Salary฿15,000/)]);
    expect(steps()).toEqual(["Counting, now|Each sale counts on the day it’s paid, until 31 Dec", "Closed, not yet|", "Paid, not yet|"]);
    expect(text()).toContain("Road to Senior");
    expect(text()).toContain("Rebook rate: Guests you treated this month who had also seen you in the last 60 days.");
    const month = document.querySelector('ul[aria-label="Commission by type"]')!;
    expect([...month.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Services44 treatments · 10%฿10,140", "Products1 items · 10%฿69", "Sessions9 sessions · ฿100฿900",
    ]);
    expect(text()).toContain("Sell 5 packages");
    expect(text()).toContain("3 of 5 sold · ends 31 Dec");
    const board = document.querySelector('ul[aria-label="Leaderboard"]')!;
    expect([...board.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Y1. Ying48%", "M2. Malee45%", "F3. Fah40%", "4. You3% from 3rd place37%",
    ]);
    expect(board.textContent).not.toContain("฿");
    expect(flips()).toHaveLength(0);
  });

  it("adds own bonuses and deductions to So far and lists them", async () => {
    await render(createElement(MyPay));
    expect(document.querySelector('section[aria-labelledby="my-pay-lines"]')).toBeNull();
    expect(document.querySelector('[data-slot="stat-strip"] dl > div')?.textContent).toContain("Salary + commission");
    state.results["services/pay/me:summary"] = {
      ...SUMMARY,
      month: { ...SUMMARY.month, adjustments: 50_000, paySoFar: 2_660_900 },
      payLines: [{ id: "l1", kind: "adjustment", label: "Sunday cover", amount: 50_000 }],
    };
    await render(createElement(MyPay));
    const soFar = document.querySelector('[data-slot="stat-strip"] dl > div')?.textContent;
    expect(soFar).toContain("฿26,609");
    expect(soFar).toContain("Salary + commission + bonus");
    const lines = document.querySelector('ul[aria-label="Bonuses and deductions"]')!;
    expect([...lines.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Sunday coverBonus฿500"]);
  });

  it("opens on last month until it is paid, as the owner closed it, and goes to this month and back", async () => {
    state.results["services/pay/me:summary"] = (args: { month?: string }) => (args.month === "2026-12" ? { ...SUMMARY, months: NOVEMBER.months } : NOVEMBER);
    await render(createElement(MyPay));
    expect([...document.querySelectorAll('[role="tab"]')].map((item) => [item.textContent, item.getAttribute("aria-selected")])).toEqual([["November", "true"], ["December", "false"]]);
    expect(document.querySelector("header")?.textContent).toBe("My payNovember 2026");
    expect([...document.querySelectorAll('[data-slot="stat-strip"] dl > div')].map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Total฿24,000Salary \+ commission \+ bonus$/), expect.stringMatching(/^Commission฿8,00031 treatments/), expect.stringMatching(/^Salary฿15,000/)]);
    expect(steps()).toEqual(["Counted, done|To 30 Nov", "Closed, done|5 Dec 2026", "Paid, not yet|Not paid yet"]);
    expect(document.querySelector('ul[aria-label="Commission by type"]')?.textContent).toBe("Services31 treatments฿8,000");
    expect(document.querySelector('ul[aria-label="Bonuses and deductions"]')?.textContent).toBe("Sell 5 packagesChallenge bonus฿1,000");
    // What is about now stays with this month.
    for (const part of ["Road to Senior", "My rates", "Leaderboard"]) expect(text()).not.toContain(part);
    expect(document.querySelector('[data-testid="staff-level-card"]')).toBeNull();

    await act(async () => tab("December").click());
    expect(state.calls.at(-1)?.args).toEqual({ month: "2026-12", seenOn: "2026-12-16" });
    expect(text()).toContain("December so far · 1–16 Dec");
    expect(text()).toContain("Road to Senior");
    await act(async () => tab("November").click());
    expect(text()).toContain("Not paid yet");
  });

  it("stays on last month when it is marked paid meanwhile, and keeps the switch while a month loads", async () => {
    let paid = false;
    const months = [{ month: "2026-11", status: "paid" }, { month: "2026-12", status: "open" }];
    const PAID = { ...NOVEMBER, months, month: { ...NOVEMBER.month, status: "paid", paidAt: resortMidnight("2026-12-16") } };
    state.results["services/pay/me:summary"] = (args: { month?: string }) => (args.month === "2026-11" ? PAID : args.month ? undefined : paid ? { ...SUMMARY, months } : NOVEMBER);
    await render(createElement(MyPay));
    expect(text()).toContain("Not paid yet");
    paid = true;
    await render(createElement(MyPay));
    expect(tab("November").getAttribute("aria-selected")).toBe("true");
    expect(steps().at(-1)).toBe("Paid, done|16 Dec 2026");
    await act(async () => tab("December").click());
    expect(tab("December").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector('[role="tabpanel"] [role="status"]')?.textContent).toBe("Loading December");
  });

  it("has no switch for someone with one month, and says what closing adds while it is open", async () => {
    state.results["services/pay/me:summary"] = { ...NOVEMBER, months: [{ month: "2026-11", status: "open" }], month: { ...NOVEMBER.month, status: "open", closedAt: undefined },
      payLines: [{ id: "b1", kind: "bonus", label: "Sell 5 packages", amount: 100_000, atClose: true }] };
    await render(createElement(MyPay));
    expect(document.querySelector('[role="tab"]')).toBeNull();
    expect(steps()[0]).toBe("Counting, now|November has ended. The owner checks it, then closes it.");
    expect(document.querySelector('ul[aria-label="Bonuses and deductions"]')?.textContent).toBe("Sell 5 packagesChallenge bonus, added when November is closed฿1,000");
  });

  it("keeps rates on one line under this month, with packages, add-ons and exceptions inside", async () => {
    state.results["services/pay/me:summary"] = { ...SUMMARY, rates: { ...SUMMARY.rates, overrides: [{ saleType: "service", label: "Signature ritual", rate: { kind: "fixed", amount: 35_000 } }] } };
    await render(createElement(MyPay));
    const rates = document.querySelector<HTMLDetailsElement>('section[aria-labelledby="my-pay-month"] details')!;
    expect(rates.open).toBe(false);
    expect(rates.querySelector("summary")?.textContent).toBe("My rates · Services 10%, products 10%");
    expect([...rates.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      expect.stringMatching(/^Services10%$/), expect.stringMatching(/^Products10%$/), expect.stringMatching(/^Packages.*5%$/), expect.stringMatching(/^Prepaid sessions.*฿100$/), expect.stringMatching(/^Stay add-ons/), "Signature ritualServices฿350"]);
  });

  it("hides the leaderboard when it's off, and shows team totals only in team mode", async () => {
    state.results["services/pay/me:summary"] = { ...SUMMARY, leaderboard: null };
    await render(createElement(MyPay));
    expect(text()).not.toContain("Rebook rate · December");
    state.results["services/pay/me:summary"] = { ...SUMMARY, leaderboard: { mode: "team", month: "2026-12", metric: "rebookRate", unit: "percent", count: 6, total: 24_000, average: 4_000 } };
    await render(createElement(MyPay));
    expect(document.querySelector('ul[aria-label="Team totals"]')?.textContent).toBe("Team average6 people40%");
    expect(document.querySelector('ul[aria-label="Leaderboard"]')).toBeNull();
  });

  it("flips the card once for a new level and says what changed", async () => {
    const promoted = {
      ...SUMMARY,
      level: { ...SUMMARY.level, current: { id: "senior", name: "Senior", metal: "gold" }, since: "2026-12-16", heldIndex: 1, next: null, monthsNeeded: 0, monthsMet: 0, conditions: [] },
      celebrate: { levelId: "senior", since: "2026-12-16", rates: "Services now earn 12%.", salary: null },
    };
    state.results["services/pay/me:summary"] = promoted;
    await render(createElement(MyPay));
    await act(async () => { await Promise.resolve(); });
    expect(flips()).toHaveLength(1);
    expect(text()).toContain("You’re Senior from today 🎉");
    expect(text()).toContain("Services now earn 12%.");
    expect(text()).not.toContain("salary");
    expect(localStorage.getItem("staff-pay:level-card:k57kanya0001")).toBe(String(resortMidnight("2026-12-16")));
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render(createElement(MyPay));
    expect(flips()).toHaveLength(1);

    state.results["services/pay/me:summary"] = { ...promoted, celebrate: { ...promoted.celebrate, salary: { kind: "monthly", amount: 1_800_000 } } };
    await render(createElement(MyPay));
    expect(text()).toContain("Your new salary of ฿18,000 a month starts this month.");
  });

  it("opens a sale type's lines in a sheet", async () => {
    state.results["services/pay/me:lines"] = { partial: false, lines: [
      { id: "e1", day: "2026-12-16", ref: 1207, label: "Thai massage · 90 min", base: 280_000, rate: { kind: "percent", bps: 1000 }, amount: 28_000 },
      { id: "e2", day: "2026-12-12", ref: "SPA42", label: "Aromatherapy", base: 160_000, rate: { kind: "percent", bps: 1000 }, amount: 16_000 },
      { id: "e3", day: "2026-12-02", ref: 1190, label: "Foot massage", base: 90_000, rate: { kind: "percent", bps: 1000 }, amount: 9_000, treated: "2026-11-30", counted: "2026-12-02" },
      { id: "e4", day: "2026-12-10", ref: 1150, label: "Thai massage · 60 min", base: -100_000, rate: { kind: "percent", bps: 1000 }, amount: -10_000, from: "2026-11" },
    ] };
    await render(createElement(MyPay));
    const services = [...document.querySelectorAll<HTMLButtonElement>('ul[aria-label="Commission by type"] button')][0]!;
    await act(async () => services.click());
    expect(state.calls.find((call) => call.name === "services/pay/me:lines")?.args).toEqual({ saleType: "service", month: "2026-12", seenOn: "2026-12-16" });
    const sheet = document.querySelector('[role="dialog"]')!;
    expect(sheet.textContent).toContain("Thai massage · 90 min");
    expect(sheet.textContent).toContain("16 Dec · #1207 · ฿2,800 · 10%");
    expect(sheet.textContent).toContain("SPA42");
    expect(sheet.textContent).toContain("Treatment 30 Nov, paid 2 Dec · #1190");
    expect(sheet.textContent).toContain("10 Dec · from November · #1150");
    expect(sheet.textContent).not.toContain("newest 200");
    expect(sheet.querySelector("a")).toBeNull();
  });

  it("says when totals may be low or a list is cut short", async () => {
    await render(createElement(MyPay));
    expect(text()).not.toContain("these totals may be low");
    state.results["services/pay/me:summary"] = { ...SUMMARY, partial: true };
    state.results["services/pay/me:lines"] = { partial: true, lines: [
      { id: "e1", day: "2026-12-16", ref: 1207, label: "Thai massage", base: 280_000, rate: { kind: "percent", bps: 1000 }, amount: 28_000 },
    ] };
    await render(createElement(MyPay));
    expect(text()).toContain("Some lines couldn’t be read, so these totals may be low.");
    await act(async () => document.querySelector<HTMLButtonElement>('ul[aria-label="Commission by type"] button')!.click());
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("Showing the newest 200 lines.");
  });

  it("shows last month as being checked, not met, until the 3rd", async () => {
    state.results["services/pay/me:summary"] = { ...SUMMARY, level: { ...SUMMARY.level, monthsMet: 1, settling: true } };
    await render(createElement(MyPay));
    const road = document.querySelector('section[aria-labelledby="my-pay-road"]')!;
    expect(road.textContent).toContain("November");
    expect(road.textContent).toContain("Checked on the 3rd");
    expect(road.textContent!.match(/Met/g)).toHaveLength(1);
  });
});

describe("My pay link", () => {
  const openMenu = async () => {
    await render(createElement(CashierAccountMenu));
    await act(async () => document.querySelector<HTMLElement>('[aria-label="Account menu"]')!.click());
  };

  it("follows me.available", async () => {
    state.results["services/pay/me:available"] = false;
    await openMenu();
    expect(document.querySelector('a[href="/my-pay"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    state.results["services/pay/me:available"] = true;
    await openMenu();
    expect(document.querySelector('a[href="/my-pay"]')?.textContent?.trim()).toBe("My pay");
  });
});
