// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";

const state = vi.hoisted(() => ({
  results: {} as Record<string, unknown>,
  calls: [] as { name: string; args: unknown }[],
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    state.calls.push({ name, args });
    return state.results[name];
  },
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useMutation: () => vi.fn(),
}));
vi.mock("@/components/admin/staff-pay/ProfilePayPlan", () => ({ ProfilePayPlan: () => null }));

import { shareTexts } from "@/components/admin/staff-pay/ProfileEarnings";
import { StaffProfile } from "@/components/admin/staff-pay/StaffProfile";
import { roadSteps } from "@/components/admin/staff-pay/LevelRoad";

const staffId = "k57kanya0001" as Id<"staff">;
const none = { kind: "none" } as const;
const PROFILE = {
  enabled: true, found: true, business: "Auralis Cove Retreat", today: "2026-12-16",
  header: { name: "Kanya Srisuk", avatarUrl: null, color: "#c2410c", role: "Therapist", hireDate: "2025-03-03", tenureText: "1 yr 9 mo", loginEmail: "kanya@example.com" },
  level: {
    current: { id: "therapist", name: "Therapist", metal: "silver" }, since: "2025-06-01",
    ladder: [{ id: "therapist", name: "Therapist", metal: "silver" }, { id: "senior", name: "Senior", metal: "gold" }], heldIndex: 0,
    next: { id: "senior", name: "Senior", metal: "gold" }, monthsMet: 2, monthsNeeded: 3, settling: false,
    conditions: [{ id: "rebookRate", label: "Rebook rate", op: "gte", target: 4_000, now: 3_700, unit: "percent", met: false }],
    note: "If December meets this condition, Senior starts on 1 Feb (checked on the 3rd of next month).", partial: false,
  },
  month: {
    month: "2026-12", salary: { kind: "monthly", amount: 1_500_000, monthFigure: 1_500_000 },
    commission: { service: 1_014_000, product: 6_900, package: 60_000, session: 90_000, stayAddon: 0 },
    commissionTotal: 1_170_900, counts: { service: 44, product: 1, package: 1, session: 9, stayAddon: 0 },
    bonus: 0, topUp: 0, adjustments: 0, paySoFar: 2_670_900, lastMonthSamePoint: 867_000,
    challenge: [{ id: "dec", title: "Sell 5 packages", month: "2026-12", metric: "packagesSold", unit: "count", mode: "each", value: 3, target: 5, amount: 100_000, met: false, partial: false, final: false }],
  },
  payLines: [] as { id: string; kind: string; label: string; amount: number; reason?: string }[],
  lastMonth: { month: "2026-11", total: 2_400_000, status: "paid" },
  daily: [
    ...Array.from({ length: 30 }, (_, i) => {
      const day = String(i + 1).padStart(2, "0");
      return { date: `2026-11-${day}`, parts: [i === 9 ? 867_000 : i === 25 ? 500_000 : 0, 0, 0, 0, 0] };
    }),
    ...Array.from({ length: 16 }, (_, i) => {
      const day = String(i + 1).padStart(2, "0");
      return {
        date: `2026-12-${day}`,
        parts: i === 15 ? [1_014_000, 6_900, 60_000, 90_000, 0] : [0, 0, 0, 0, 0],
      };
    }),
  ],
  rates: { groupId: "therapist", groupName: "Therapist rates", rates: { service: { kind: "percent", bps: 1000 }, product: { kind: "percent", bps: 1000 }, package: { kind: "percent", bps: 500 }, session: { kind: "fixed", amount: 10_000 }, stayAddon: none },
    overrides: [{ saleType: "service", label: "Signature ritual", rate: { kind: "fixed", amount: 35_000 } }] },
  subtitles: { service: "44 treatments · ฿68,400 after discounts", product: "1 item · ฿690", package: "1 package · ฿12,000", session: "9 prepaid sessions", stayAddon: "None this month" },
  partial: false,
};
const LINES = {
  enabled: true, partial: false,
  lines: [{ _id: "e1", orderId: "o1207", receiptNumber: 1207, day: "2026-12-16", label: "Thai massage · 90 min", base: 280_000, rate: { kind: "percent", bps: 1000 }, amount: 28_000 }],
};

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.results = {
    "services/admin:listStaff": [{ _id: staffId, name: "Kanya Srisuk", role: "Therapist", color: "#c2410c", status: "active", workingHours: [], breaks: [], createdAt: 0, updatedAt: 0 }],
    "services/pay/profile:profile": PROFILE,
    "services/pay/profile:history": { enabled: true, rows: [
      { key: "b", date: "2027-01-01", what: "Salary ฿15,000 → ฿18,000", why: "Level-up · owner@example.com", scheduled: true },
      { key: "a", date: "2026-03-01", what: "Salary ฿14,000 → ฿15,000", why: "Yearly review · owner@example.com", scheduled: false },
      { key: "hired", date: "2025-03-03", what: "Started as Trainee", why: "Hire date", scheduled: false },
    ] },
  };
  state.calls = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = (node: ReactNode) => act(async () => root.render(node));
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button[data-slot="row-action"]')].find((b) => b.textContent?.includes(label))!;

describe("Staff profile", () => {
  it("shows the header, the level card and the road", async () => {
    await render(createElement(StaffProfile, { staffId }));
    expect(text()).toContain("Started 3 Mar 2025 · 1 yr 9 mo · Signs in as kanya@example.com");
    const card = document.querySelector('[data-testid="staff-level-card"]')!;
    expect(card.getAttribute("aria-label")).toBe("Kanya Srisuk · Therapist level");
    expect(card.textContent).toContain("Auralis Cove Retreat");
    expect(card.textContent).toContain("Therapist since 1 Jun 2025");
    expect(card.textContent).toContain("2 of 3 months met");
    expect(text()).toContain("Road to Senior");
    expect(text()).toContain("If December meets this condition");
    expect(document.querySelector('ul[aria-label="December against the Senior rule"] li')?.getAttribute("data-met")).toBe("false");
  });

  it("says when no login is linked", async () => {
    state.results["services/pay/profile:profile"] = { ...PROFILE, header: { ...PROFILE.header, loginEmail: null } };
    await render(createElement(StaffProfile, { staffId }));
    expect(text()).toContain("1 yr 9 mo · No login linked");
  });

  it("puts this month's pay on one strip", async () => {
    await render(createElement(StaffProfile, { staffId }));
    const strip = [...document.querySelectorAll('[data-slot="stat-strip"] dl > div')].map((item) => item.textContent);
    expect(strip[0]).toContain("Pay so far");
    expect(strip[0]).toContain("฿26,709");
    expect(strip[0]).toContain("1–16 Dec");
    expect(strip[1]).toContain("฿15,000");
    expect(strip[1]).toContain("Monthly");
    expect(strip[2]).toContain("฿11,709");
    expect(strip[2]).toContain("Nov at this point: ฿8,670");
    expect(strip[3]).toContain("Packages sold 3 of 5");
    expect(text()).toContain("Commission in December");
    expect(text()).toContain("44 treatments · ฿68,400 after discounts · 10%");
    expect(text()).toContain("Signature ritual");
    expect(text()).toContain("Last month (November): ฿24,000 · paid");
  });

  it("adds bonuses and deductions to the Bonus stat and lists them, keeping challenge progress as the hint", async () => {
    state.results["services/pay/profile:profile"] = {
      ...PROFILE,
      month: { ...PROFILE.month, adjustments: 30_000, paySoFar: 2_700_900 },
      payLines: [
        { id: "l1", kind: "adjustment", label: "Sunday cover", amount: 50_000, reason: "Extra shift" },
        { id: "l2", kind: "adjustment", label: "Cash advance", amount: -20_000, reason: "Paid on the 10th" },
      ],
    };
    await render(createElement(StaffProfile, { staffId }));
    const strip = [...document.querySelectorAll('[data-slot="stat-strip"] dl > div')].map((item) => item.textContent);
    expect(strip[0]).toContain("฿27,009");
    expect(strip[3]).toContain("Bonus");
    expect(strip[3]).toContain("฿300");
    expect(strip[3]).toContain("Packages sold 3 of 5");
    const lines = document.querySelector('section[aria-labelledby="profile-pay-lines"]')!;
    expect(lines.querySelector("h3")?.textContent).toBe("Bonuses and deductions in December");
    expect([...lines.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      expect.stringMatching(/^Sunday cover · BonusExtra shift฿500$/),
      expect.stringMatching(/^Cash advance · DeductionPaid on the 10th.*฿200$/),
    ]);
  });

  it("opens a sale type to its bills, each linking to the receipt", async () => {
    state.results["services/pay/commission:personLines"] = LINES;
    await render(createElement(StaffProfile, { staffId }));
    expect(state.calls.some((call) => call.name === "services/pay/commission:personLines")).toBe(false);
    await act(async () => button("Services").click());
    expect(button("Services").getAttribute("aria-expanded")).toBe("true");
    expect(state.calls.find((call) => call.name === "services/pay/commission:personLines")?.args).toEqual({ staffId, month: "2026-12", saleType: "service" });
    const link = document.querySelector<HTMLAnchorElement>('a[href="/admin/receipt/o1207"]')!;
    expect(link.textContent).toBe("#1207");
    expect(link.closest("tr")?.textContent).toContain("Thai massage · 90 min");
    expect(text()).toContain("The rate is saved on each line when it’s paid");
    state.results["services/pay/commission:personLines"] = { enabled: true, partial: false, lines: [] };
    await act(async () => button("Products").click());
    expect(text()).toContain("Nothing this month.");
  });

  it("shows history newest first, marking what is still to come", async () => {
    await render(createElement(StaffProfile, { staffId }));
    const history = document.querySelector('section[aria-labelledby="profile-history"]')!;
    expect([...history.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Salary ฿15,000 → ฿18,000ScheduledLevel-up · owner@example.com1 Jan 2027",
      "Salary ฿14,000 → ฿15,000Yearly review · owner@example.com1 Mar 2026",
      "Started as TraineeHire date3 Mar 2025",
    ]);
  });

  it("loads, then shows nothing extra without a level", async () => {
    delete state.results["services/pay/profile:profile"];
    delete state.results["services/pay/profile:history"];
    await render(createElement(StaffProfile, { staffId }));
    const loading = [...document.querySelectorAll('[role="status"]')].map((node) => node.getAttribute("aria-label"));
    expect(loading).toEqual(expect.arrayContaining(["Loading level", "Loading earnings", "Loading history"]));
    state.results["services/pay/profile:profile"] = { ...PROFILE, level: { ...PROFILE.level, current: null, since: null, heldIndex: -1, next: null } };
    await render(createElement(StaffProfile, { staffId }));
    expect(text()).toContain("No level yet");
    expect(document.querySelector('[data-testid="staff-level-card"]')).toBeNull();
  });

  it("shows the top level", async () => {
    state.results["services/pay/profile:profile"] = { ...PROFILE, level: { ...PROFILE.level, next: null, monthsNeeded: 0, monthsMet: 0, conditions: [], note: null } };
    await render(createElement(StaffProfile, { staffId }));
    expect(text()).toContain("Top level");
    expect(text()).not.toContain("Road to");
  });

  it("draws the month against the same days of last month, and its commission as one list whose parts add up", async () => {
    await render(createElement(StaffProfile, { staffId }));
    const section = document.querySelector('section[aria-labelledby="profile-commission"]')!;
    const chart = section.querySelector('[data-slot="metric-chart"]')!;
    // The month so far, to the same total as the strip: no 7 or 30 days, no second list.
    expect(chart.querySelector('[aria-label="Period"]')).toBeNull();
    expect(chart.querySelector("ul")).toBeNull();
    expect(chart.textContent).toContain("฿11,709");
    expect(chart.textContent).toContain("▲ 35.1%vs the same days in November");
    const slider = chart.querySelector('[role="slider"]')!;
    expect(slider.getAttribute("aria-label")).toBe("Commission in December, day by day. Arrow keys read each day.");
    expect(slider.getAttribute("aria-valuemax")).toBe("16");
    await act(async () => slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
    expect(slider.getAttribute("aria-valuetext")).toBe("Wed, Dec 16: ฿11,709");
    expect(chart.textContent).toContain("Wed, Dec 16 vs Nov 16");

    // The bar and the list name the same four types. Nothing was earned on stay add-ons, so nothing is said of them.
    expect(section.querySelector('[role="img"]')!.getAttribute("aria-label")).toBe("Services ฿10,140, Products ฿69, Packages & plans ฿600, Prepaid sessions used ฿900");
    expect([...section.querySelectorAll("li")].map((row) => [...row.querySelectorAll(".tabular-nums > span")].map((cell) => cell.textContent))).toEqual([["87%", "฿10,140"], ["<1%", "฿69"], ["5%", "฿600"], ["8%", "฿900"]]);
    expect(section.textContent).not.toContain("Stay add-ons");
  });

  it("reads each day to the satang, with no day to compare after a shorter month", async () => {
    state.results["services/pay/profile:profile"] = { ...PROFILE, today: "2027-03-31", lastMonth: { month: "2027-02", total: 0, status: "open" },
      month: { ...PROFILE.month, month: "2027-03", commission: { service: 12_345, product: 0, package: 0, session: 0, stayAddon: 0 }, commissionTotal: 12_345, lastMonthSamePoint: 0 },
      daily: [...Array.from({ length: 28 }, (_, i) => ({ date: `2027-02-${String(i + 1).padStart(2, "0")}`, parts: [0, 0, 0, 0, 0] })),
        ...Array.from({ length: 31 }, (_, i) => ({ date: `2027-03-${String(i + 1).padStart(2, "0")}`, parts: [i === 30 ? 12_345 : 0, 0, 0, 0, 0] }))] };
    await render(createElement(StaffProfile, { staffId }));
    const chart = document.querySelector('[data-slot="metric-chart"]')!;
    expect(chart.textContent).toContain("฿123.45");
    expect(chart.textContent).toContain("none on the same days in February");
    await act(async () => chart.querySelector('[role="slider"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
    expect(chart.textContent).toContain("Wed, Mar 31");
    expect(chart.textContent).not.toContain("Mar 31 vs");
  });

  it("says one line, and draws nothing, before the first sale of the month", async () => {
    const nothing = { service: 0, product: 0, package: 0, session: 0, stayAddon: 0 };
    state.results["services/pay/profile:profile"] = { ...PROFILE, month: { ...PROFILE.month, commission: nothing, counts: nothing, commissionTotal: 0 } };
    await render(createElement(StaffProfile, { staffId }));
    const section = document.querySelector('section[aria-labelledby="profile-commission"]')!;
    expect(section.textContent).toBe("Commission in DecemberNothing sold or treated yet.");
  });
});

describe("shareTexts", () => {
  const points = (texts: (string | null)[]) => texts.reduce((sum, text) => sum + Number(text?.match(/^(\d+)%$/)?.[1] ?? 0), 0);
  it("gives whole percents that add up to 100", () => {
    expect(shareTexts([1, 1, 1])).toEqual(["34%", "33%", "33%"]);
    expect(shareTexts([374_250, 6_449, 56_075, 20_000])).toEqual(["82%", "2%", "12%", "4%"]);
    for (const amounts of [[7, 11, 13, 17, 19], [1_014_000, 6_900, 60_000, 90_000], [99_999, 1]]) expect(points(shareTexts(amounts))).toBe(100);
  });
  it("gives money taken back no share, and nothing when nothing was earned", () => {
    expect(shareTexts([300, -50, 100])).toEqual(["75%", null, "25%"]);
    expect(shareTexts([-50, 0])).toEqual([null, null]);
  });
});

describe("road steps", () => {
  const steps = (monthsMet: number, monthsNeeded: number, settling = false) =>
    roadSteps({ month: "2026-12", monthsMet, monthsNeeded, settling, conditions: PROFILE.level.conditions as never });
  it("marks met months done, this month running and later months pending", () => {
    expect(steps(2, 3).map((step) => [step.title, step.status, step.detail])).toEqual([
      ["October", "done", "Met"], ["November", "done", "Met"], ["December, so far", "running", "Rebook rate 37% of 40%"],
    ]);
    expect(steps(0, 3).map((step) => [step.title, step.status])).toEqual([
      ["December, so far", "running"], ["January", "pending"], ["February", "pending"],
    ]);
    expect(steps(3, 3).every((step) => step.status === "done")).toBe(true);
  });

  it("gives last month its own step until it is checked, never calling it met", () => {
    expect(steps(1, 3, true).map((step) => [step.title, step.status, step.detail])).toEqual([
      ["October", "done", "Met"], ["November", "running", "Checked on the 3rd"], ["December, so far", "pending", "Rebook rate 37% of 40%"],
    ]);
    expect(steps(2, 3, true).map((step) => [step.title, step.status])).toEqual([
      ["September", "done"], ["October", "done"], ["November", "running"],
    ]);
    expect(steps(0, 3, true).map((step) => step.title)).toEqual(["November", "December, so far", "January"]);
  });
});
