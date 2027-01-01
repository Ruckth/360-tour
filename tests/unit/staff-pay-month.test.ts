// @vitest-environment happy-dom
import { act, createElement, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import type { MonthAlerts, MonthPerson, MonthReport } from "@/components/admin/staff-pay/month-view";

const state = vi.hoisted(() => ({
  reports: {} as Record<string, unknown>,
  /** The month the server opens when none is asked for, and the page's address. */
  opens: "2026-12",
  search: "",
  moved: new Set<() => void>(),
  counting: null as unknown,
  dayPay: null as unknown,
  telling: null as unknown,
  alerts: undefined as unknown,
  catalog: undefined as unknown,
  reportArgs: [] as unknown[],
  exportRows: vi.fn(),
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "services/pay/months:report") {
      state.reportArgs.push(args);
      return state.reports[(args as { month?: string }).month ?? state.opens];
    }
    if (name === "services/pay/months:counting") return state.counting;
    if (name === "services/pay/months:dayPay") return state.dayPay;
    if (name === "notifications/staff:payTelling") return state.telling;
    if (name === "services/pay/commission:alerts") return state.alerts;
    if (name === "services/pay/levels:challenges") return { enabled: true, challenges: [] };
    if (name === "services/pay/levels:pending") return { enabled: true, requests: [] };
    if (name === "pos/catalog:stableCatalog") return state.catalog;
    return undefined;
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    state.mutations[name] ??= vi.fn().mockResolvedValue(null);
    return state.mutations[name];
  },
  useConvex: () => ({ query: state.exportRows }),
}));

vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: (href: string) => { state.search = href.split("?")[1] ?? ""; state.moved.forEach((tell) => tell()); } }),
  usePageSearchParams: () => new URLSearchParams(useSyncExternalStore((tell) => { state.moved.add(tell); return () => state.moved.delete(tell); }, () => state.search)),
}));

vi.mock("@/platform/link", () => ({
  default: ({ href, children, ...props }: { href: string; children?: ReactNode; [key: string]: unknown }) =>
    createElement("a", { href, ...props }, children),
}));

import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { PayMonthTab } from "@/components/admin/staff-pay/PayMonthTab";
import { countingText, monthBadge, partsText, payParts } from "@/components/admin/staff-pay/month-view";
import { resortDateTime } from "convex/shared/time";
import { toCsv } from "@/lib/admin/csv";

const BEE = "staff_bee" as Id<"staff">;
const PLOY = "staff_ploy" as Id<"staff">;
const mutation = (name: string) => (state.mutations[name] ??= vi.fn().mockResolvedValue(null));

function person(over: Partial<MonthPerson> = {}): MonthPerson {
  return {
    staffId: BEE, name: "Bee Sukjai", avatarUrl: null, color: "#0f766e", onTeam: true,
    level: { id: "junior", name: "Junior", metal: "bronze" }, groupName: "Junior",
    salary: { kind: "monthly", amount: 1_500_000, monthFigure: 1_500_000 }, floor: null,
    commission: { service: 120_000, product: 5_000, package: 0, session: 0, stayAddon: 0 }, commissionTotal: 125_000,
    bonus: 0, topUp: 0, adjustments: 0, total: 1_625_000, underFloor: null, lines: [], pendingTopUp: 0, pendingBonuses: [],
    earlier: [], paid: null, ...over,
  };
}

function report(month: string, over: Partial<MonthReport> = {}): MonthReport {
  return {
    enabled: true, month, today: "2026-12-18", currentMonth: "2026-12", closable: month < "2026-12",
    status: { state: "open", revision: 0 },
    totals: { commission: 125_000, salaries: 1_500_000, bonusesTopUps: 0, adjustments: 0, total: 1_625_000, onSalary: 1, rated: 0 },
    challenges: null, challengeWarnings: [], people: [person()], partial: false,
    ...over,
  };
}

const ALERTS: MonthAlerts = {
  enabled: true,
  missingSeller: [{ orderId: "order_1" as Id<"orders">, lineId: "line_1" as Id<"orderLines">, name: "Lemongrass oil", amount: 45_000, receiptNumber: 1042 }],
  moreSellers: false, missingTherapist: [], moreTherapists: false, noCommission: [], rateNone: 0, partial: false,
  health: { ready: true, updating: 0, late: [], fixes: [] },
};

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T05:00:00Z"));
  state.reports = { "2026-12": report("2026-12"), "2026-11": report("2026-11") };
  state.alerts = { ...ALERTS, missingSeller: [] };
  state.catalog = undefined;
  state.opens = "2026-12";
  state.search = "";
  state.counting = null;
  state.dayPay = null;
  state.reportArgs = [];
  state.exportRows.mockReset();
  state.mutations = {};
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = () => act(async () => root.render(createElement(ConfirmProvider, null, createElement(PayMonthTab))));
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const buttonByText = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    (btn.getAttribute("aria-label") ?? btn.textContent ?? "").trim().startsWith(text));
/** The toast waits for a closing sheet to leave before it shows. */
const nextFrame = () => act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); });
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
/** The page's toast: Needs you's approvals keep their own one above it. */
const toast = () => [...document.querySelectorAll<HTMLElement>('[data-testid="toast"]')].at(-1);
const stat = (label: string) =>
  [...document.querySelectorAll('[data-slot="stat-strip"] dt')].find((dt) => dt.textContent?.includes(label))?.parentElement?.textContent ?? "";
const setInputValue = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

describe("Pay › Month", () => {
  it("says which month commission counts in: paid ahead by payment, a package session by use", async () => {
    await render();
    await click(document.querySelector('[aria-label="About commission"]'));
    expect(document.body.textContent).toContain("A visit paid ahead counts in the month it is paid, a package session in the month it is used.");
    expect(document.body.textContent).not.toContain("counts on the day it is done");
  });

  it("switches between this month and last month, with the StatStrip and the month's status badge", async () => {
    state.reports["2026-11"] = report("2026-11", {
      status: { state: "closed", revision: 1, closedAt: Date.UTC(2026, 11, 3, 3), closedBy: "Ploy" },
      totals: { commission: 300_000, salaries: 1_500_000, bonusesTopUps: 100_000, adjustments: 0, total: 1_900_000, onSalary: 1, rated: 0 },
    });
    await render();
    expect(state.reportArgs.at(-1)).toEqual({ month: "2026-12" });
    expect(buttonByText("December so far")).toBeDefined();
    expect(document.body.textContent).toContain("Open · 1–18 Dec");
    expect(stat("Commission")).toContain("฿1,250");
    expect(stat("Salaries")).toContain("฿15,000");
    expect(stat("Salaries")).toContain("1 on salary");
    expect(stat("Bonus & top-ups")).toContain("Settled at month end");
    expect(stat("Total pay")).toContain("฿16,250");
    expect(stat("Total pay")).toContain("So far");
    expect(document.body.textContent).toContain("December is open. It can be closed from 1 January.");

    await click(buttonByText("November"));
    expect(state.reportArgs.at(-1)).toEqual({ month: "2026-11" });
    expect(document.body.textContent).toContain("Closed · 3 Dec by Ploy");
    expect(stat("Commission")).toContain("฿3,000");
    expect(stat("Commission")).toContain("Final");
    expect(stat("Total pay")).toContain("To pay");
    // A closed month has no Needs you and no adjustments.
    expect(document.querySelector('[aria-label="Needs you"]')).toBeNull();

    expect(monthBadge(report("2026-11")).label).toBe("Ready to close");
    expect(monthBadge(report("2026-10", { status: { state: "paid", revision: 3, paidAt: Date.UTC(2026, 10, 5, 3) } })).tone).toBe("success");
  });

  it("fixes a missing seller through SellerSheet in paid mode", async () => {
    state.alerts = ALERTS;
    state.catalog = {
      staff: [
        { _id: BEE, name: "Bee Sukjai", color: "#0f766e" },
        { _id: PLOY, name: "Ploy Dee", color: "#b45309" },
      ],
      viewerStaffId: BEE,
    };
    await render();
    const needsYou = document.querySelector('[aria-label="Needs you"]')!;
    expect(needsYou.textContent).toContain("1 paid line has no seller");
    await click(needsYou.querySelector('[data-slot="row-action"]'));
    expect(needsYou.querySelector('a[href="/admin/receipt/order_1"]')?.textContent).toBe("#1042");

    await click(buttonByText("Choose who sold Lemongrass oil on #1042"));
    expect(dialog()?.textContent).toContain("Who sold this?");
    expect(dialog()?.textContent).toContain("#1042 · Lemongrass oil");
    const save = () => buttonByText("Save", dialog()!)!;
    expect(save().disabled).toBe(true);
    await click(buttonByText("Ploy Dee", dialog()!));
    await click(buttonByText("Fix missing seller", dialog()!));
    expect(save().disabled).toBe(false);
    await click(save());

    const change = mutation("pos/commands/changePaidSeller:changePaidSeller");
    expect(change).toHaveBeenCalledWith({
      orderId: "order_1", lineId: "line_1", expectedSellerId: null, sellerId: PLOY, reason: "Fix missing seller",
      idempotencyKey: expect.any(String),
    });
    expect(dialog()).toBeNull();
    await nextFrame();
    expect(toast()?.textContent).toContain("Seller saved for Lemongrass oil.");
  });

  it("closes a past month with the confirm fallback, and Undo in the toast reopens it from the closed revision", async () => {
    state.reports["2026-11"] = report("2026-11", { status: { state: "open", revision: 2 }, challenges: { count: 1, final: true } });
    mutation("services/pay/months:close").mockResolvedValue({ revision: 3, totals: { commission: 0, salaries: 0, bonuses: 0, topUps: 0, adjustments: 0 } });
    await render();
    await click(buttonByText("November"));
    expect(document.body.textContent).toContain("Ready to close");
    expect(document.body.textContent).toContain("Closing locks November for payroll.");
    expect(buttonByText("Hold to close November")?.disabled).toBe(false);

    await click(buttonByText("Use a confirm button instead"));
    await click(buttonByText("Close November"));
    expect(mutation("services/pay/months:close")).toHaveBeenCalledWith({ month: "2026-11", expectedRevision: 2 });
    expect(toast()?.textContent).toContain("November closed. Later changes count in December.");

    await click(buttonByText("Undo", toast()!));
    expect(mutation("services/pay/months:reopen")).toHaveBeenCalledWith({ month: "2026-11", reason: "Undo close", expectedRevision: 3 });
  });

  it("warns about incomplete challenge results in Needs you and above the close bar, without blocking the close", async () => {
    state.reports["2026-11"] = report("2026-11", {
      challenges: { count: 1, final: true },
      challengeWarnings: [{ challengeId: "nov-packages", title: "Sell 5 packages", people: ["Bee Sukjai", "Ploy Dee"] }],
    });
    await render();
    await click(buttonByText("November"));
    const needsYou = document.querySelector('[aria-label="Needs you"]')!;
    expect(needsYou.textContent).toContain("Some Sell 5 packages results are incomplete");
    expect(needsYou.textContent).toContain("Bonuses are awarded from the figures available. Add a bonus by hand if someone missed out.");
    await click(needsYou.querySelector('[data-slot="row-action"]'));
    expect(needsYou.textContent).toContain("Incomplete for Bee and Ploy.");
    expect(document.querySelector('[aria-label="Close November"]')?.textContent).toContain(
      "Some Sell 5 packages results are incomplete; bonuses are awarded from the figures available. Add a bonus by hand if someone missed out.");
    expect(buttonByText("Hold to close November")?.disabled).toBe(false);
  });

  it("won't offer to close while challenge results aren't final", async () => {
    state.reports["2026-11"] = report("2026-11", { challenges: { count: 1, final: false } });
    await render();
    await click(buttonByText("November"));
    expect(document.body.textContent).toContain("Challenge results are final on 3 December. Close it then.");
    expect(buttonByText("Hold to close November")?.disabled).toBe(true);
    expect(buttonByText("Use a confirm button instead")).toBeUndefined();
  });

  it("marks a closed month paid, with Undo, and reopens it only with a reason, each from the month's revision", async () => {
    state.reports["2026-11"] = report("2026-11", { status: { state: "closed", revision: 1, closedAt: 1, closedBy: "Ploy" } });
    mutation("services/pay/months:markPaid").mockResolvedValue({ revision: 2 });
    await render();
    await click(buttonByText("November"));
    await click(buttonByText("Use a confirm button instead"));
    await click(buttonByText("Mark paid"));
    expect(mutation("services/pay/months:markPaid")).toHaveBeenCalledWith({ month: "2026-11", expectedRevision: 1 });
    expect(toast()?.textContent).toContain("November marked paid.");
    await click(buttonByText("Undo", toast()!));
    expect(mutation("services/pay/months:undoPaid")).toHaveBeenCalledWith({ month: "2026-11", expectedRevision: 2 });

    await click(buttonByText("Reopen November…"));
    await click(buttonByText("Reopen", document.querySelector('[aria-label="Close November"]')!));
    expect(mutation("services/pay/months:reopen")).not.toHaveBeenCalled();
    expect(document.querySelector('[aria-label="Close November"] [role="alert"]')?.textContent).toBe("Give a reason of 1–300 characters.");
    await click(buttonByText("Wrong salary"));
    await click(buttonByText("Reopen", document.querySelector('[aria-label="Close November"]')!));
    expect(mutation("services/pay/months:reopen")).toHaveBeenCalledWith({ month: "2026-11", reason: "Wrong salary", expectedRevision: 1 });
  });

  it("checks a bonus or deduction before saving it, and removes one only with a reason", async () => {
    state.reports["2026-12"] = report("2026-12", {
      people: [person({
        adjustments: 20_000, total: 1_645_000,
        lines: [{ lineId: "line_adj" as Id<"payLines">, kind: "adjustment", amount: 20_000, label: "Sunday cover", reason: "Extra shift",
          fromClose: false, createdAt: 1, actor: "owner@example.com" }],
      })],
    });
    await render();
    const byPerson = document.querySelector('[aria-label="By person"]')!;
    expect(byPerson.textContent).toContain("Junior · Junior group · salary ฿15,000");
    await click(byPerson.querySelector('[data-slot="row-action"]'));
    expect(byPerson.textContent).toContain("Sunday cover · Adjustment · Extra shift");

    await click(buttonByText("Add bonus or deduction"));
    const form = document.querySelector<HTMLFormElement>('form[aria-label="Add bonus or deduction for Bee"]')!;
    const submit = () => click(buttonByText("Add", form));
    const alertText = () => form.querySelector('[role="alert"]')?.textContent;
    const [amount, label] = [...form.querySelectorAll<HTMLInputElement>("input")];

    await submit();
    expect(alertText()).toBe("Enter an amount in baht, like 500 or 500.50.");
    await setInputValue(amount, "150000");
    await submit();
    expect(alertText()).toBe("A bonus or deduction is at most ฿100,000.");
    await setInputValue(amount, "500");
    await submit();
    expect(alertText()).toBe("Give it a label of 1–60 characters.");
    await setInputValue(label, "Advance repaid");
    await submit();
    expect(alertText()).toBe("Give a reason of 1–300 characters.");
    await click(buttonByText("Advance", form));
    await click(buttonByText("Deduction", form));
    expect(buttonByText("Add deduction", form)).toBeDefined();
    await submit();

    expect(mutation("services/pay/months:addAdjustment")).toHaveBeenCalledWith({
      staffId: BEE, month: "2026-12", amount: -50_000, label: "Advance repaid", reason: "Advance",
    });
    expect(toast()?.textContent).toContain("Deduction of ฿500 added for Bee.");

    await click(buttonByText("Remove Sunday cover"));
    await click(buttonByText("Remove", byPerson.querySelector("li li") ?? byPerson));
    expect(mutation("services/pay/months:removeAdjustment")).not.toHaveBeenCalled();
    await click(buttonByText("Entered twice"));
    await click(buttonByText("Remove", byPerson.querySelector("li li") ?? byPerson));
    expect(mutation("services/pay/months:removeAdjustment")).toHaveBeenCalledWith({ lineId: "line_adj", reason: "Entered twice" });
  });

  it("opens on the month the server chooses and stays on it once it is closed; a month in the address wins", async () => {
    state.opens = "2026-11";
    await render();
    expect(state.reportArgs[0]).toEqual({ seenOn: "2026-12-18" });
    expect(buttonByText("November")?.dataset.state).toBe("on");
    expect(document.body.textContent).toContain("Hold to close November");
    // Closed: the server would now open December, and the page stays where the owner is.
    state.opens = "2026-12";
    state.reports["2026-11"] = report("2026-11", { status: { state: "closed", revision: 1, closedAt: 1 } });
    await render();
    expect(document.body.textContent).toContain("Hold to mark paid");

    await click(buttonByText("December so far"));
    expect(state.search).toBe("month=2026-12");
    expect(state.reportArgs.at(-1)).toEqual({ month: "2026-12" });
    for (const [search, month] of [["month=2026-11", "2026-11"], ["month=2027-04", "2026-12"], ["month=soon", "2026-12"]]) {
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      state.search = search!;
      await render();
      expect(state.reportArgs.at(-1)).toEqual({ month });
    }
  });

  it("draws what each person's total is made of, adding up to it to the satang, with the same in words", async () => {
    const line = (amount: number, over: Partial<MonthPerson["lines"][number]> = {}) => ({ lineId: `line_${amount}` as Id<"payLines">, kind: "adjustment" as const, amount,
      label: "Line", fromClose: false, createdAt: 1, actor: "owner@example.com", ...over });
    const cases: Partial<MonthPerson>[] = [
      {},
      { bonus: 100_000, topUp: 33_333, adjustments: 12_345 - 50_001, lines: [line(12_345), line(-50_001), line(100_000, { kind: "bonus" })] },
      { salary: { kind: "daily", amount: 60_000, monthFigure: null }, adjustments: 960_000 - 7, lines: [line(960_000, { origin: "roster" }), line(-7)] },
      { salary: { kind: "none", amount: 0, monthFigure: 0 }, commissionTotal: -2_501 },
    ];
    for (const over of cases) {
      const one = person(over), total = (one.salary.monthFigure ?? 0) + one.commissionTotal + one.bonus + one.topUp + one.adjustments;
      expect(payParts(one).reduce((sum, part) => sum + part.amount, 0)).toBe(total);
      expect(payParts(one).every((part) => part.taken === part.amount < 0)).toBe(true);
    }
    expect(partsText(payParts(person(cases[1])))).toBe("Salary ฿15,000, commission ฿1,250, bonus ฿1,123.45, top-up ฿333.33, deduction -฿500.01");
    expect(partsText(payParts(person(cases[2])))).toBe("Salary ฿9,600, commission ฿1,250, deduction -฿0.07");

    state.reports["2026-12"] = report("2026-12", { people: [person({ adjustments: -50_000, total: 1_575_000, lines: [line(-50_000)], earlier: [{ month: "2026-11", amount: -2_500 }] })] });
    await render();
    const bar = document.querySelector('[role="img"]')!;
    expect(bar.getAttribute("aria-label")).toBe("Bee Sukjai, ฿15,750: Salary ฿15,000, commission ฿1,250, deduction -฿500");
    expect([...bar.children].map((part) => (part as HTMLElement).style.flex.split(" ")[0])).toEqual(["1500000", "125000", "50000"]);
    await click(document.querySelector('[aria-label="By person"] [data-slot="row-action"]'));
    expect(document.body.textContent).toContain("Commission includes -฿25 from November.");
  });

  it("tells people their pay was sent only when the box is ticked, and remembers it for next time", async () => {
    const people = [person(), person({ staffId: PLOY, name: "Ploy Dee" })];
    state.reports["2026-11"] = report("2026-11", { status: { state: "closed", revision: 1, closedAt: 77, closedBy: "Ploy" }, people });
    state.opens = "2026-11";
    state.telling = { unreached: [PLOY] };
    const tick = mutation("services/pay/months:markPersonPaid").mockResolvedValue({ paidAt: 99, monthPaid: false });
    const markPaid = mutation("services/pay/months:markPaid").mockResolvedValue({ revision: 2 });
    const box = () => [...document.querySelectorAll("label")].find((label) => label.textContent?.includes("Tell them November’s pay was sent"))?.querySelector("input");
    await render();
    expect(box()?.checked).toBe(false);
    expect(document.body.textContent).not.toContain("no amount");
    await click(buttonByText("Mark Bee paid"));
    expect(tick).toHaveBeenLastCalledWith({ month: "2026-11", staffId: BEE, closedAt: 77 });
    expect(toast()?.textContent).not.toContain("told");

    await click(box()!);
    expect(document.body.textContent).toContain("the month and a link to My pay, no amount. No LINE or email for Ploy.");
    await click(buttonByText("Mark Bee paid"));
    expect(tick).toHaveBeenLastCalledWith({ month: "2026-11", staffId: BEE, closedAt: 77, tell: true });
    expect(toast()?.textContent).toContain("Bee marked paid. They’ll be told.");
    // Nobody can reach Ploy, so nothing says Ploy is told.
    await click(buttonByText("Mark Ploy paid"));
    expect(toast()?.textContent).not.toContain("told");
    await click(buttonByText("Use a confirm button instead"));
    await click(buttonByText("Mark paid"));
    expect(markPaid).toHaveBeenCalledWith({ month: "2026-11", expectedRevision: 1, tell: true });

    await render();
    expect(box()?.checked).toBe(true);
    await click(box()!);
    // My pay closed to staff, or messages off: no box, and a choice kept from before asks for nothing.
    await click(box()!);
    state.telling = null;
    await render();
    expect(box()).toBeUndefined();
    await click(buttonByText("Mark Bee paid"));
    expect(tick).toHaveBeenLastCalledWith({ month: "2026-11", staffId: BEE, closedAt: 77 });
  });

  it("ticks one person as paid in a closed month, with Undo, and says how many are", async () => {
    const people = [person({ paid: { at: Date.UTC(2026, 11, 4, 3), by: "Ploy" } }), person({ staffId: PLOY, name: "Ploy Dee" })];
    state.reports["2026-11"] = report("2026-11", { status: { state: "closed", revision: 1, closedAt: 77, closedBy: "Ploy" }, people });
    state.opens = "2026-11";
    mutation("services/pay/months:markPersonPaid").mockResolvedValue({ paidAt: 99, monthPaid: true });
    await render();
    expect(buttonByText("Mark Bee paid")).toBeUndefined();
    expect(document.body.textContent).toContain("1 of 2 marked paid; to reopen it, take that back first.");
    expect(buttonByText("Hold to mark the rest paid")).toBeDefined();
    expect(buttonByText("Reopen November…")).toBeUndefined();
    await click(document.querySelector('[aria-label="By person"] [data-slot="row-action"]'));
    expect(document.body.textContent).toContain("Marked paid 4 Dec 2026 by Ploy.");

    // The wrong name: the green tick asks once, and takes it back however long ago it was. "Cancel" changes nothing.
    const undo = mutation("services/pay/months:undoPersonPaid"), question = () => document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]');
    await click(buttonByText("Paid 4 Dec. Mark Bee as not paid"));
    expect(question()?.textContent).toContain("Mark Bee as not paid?");
    await click(buttonByText("Cancel", question()!));
    expect(undo).not.toHaveBeenCalled();
    await click(buttonByText("Paid 4 Dec. Mark Bee as not paid"));
    await click(buttonByText("Not paid", question()!));
    expect(undo).toHaveBeenCalledWith({ month: "2026-11", staffId: BEE, paidAt: Date.UTC(2026, 11, 4, 3) });

    await click(buttonByText("Mark Ploy paid"));
    expect(mutation("services/pay/months:markPersonPaid")).toHaveBeenCalledWith({ month: "2026-11", staffId: PLOY, closedAt: 77 });
    expect(toast()?.textContent).toContain("Ploy marked paid. That was everybody: November is paid.");
    await click(buttonByText("Undo", toast()!));
    expect(mutation("services/pay/months:undoPersonPaid")).toHaveBeenCalledWith({ month: "2026-11", staffId: PLOY, paidAt: 99 });
  });

  it("keeps Undo up for as long as it works once everybody is paid, and shows the ticks as they are after that", async () => {
    const paid = { at: Date.UTC(2026, 11, 4, 3), by: "Ploy" }, closed = { state: "closed" as const, revision: 1, closedAt: 77, closedBy: "Ploy" };
    state.reports["2026-11"] = report("2026-11", { status: closed, people: [person({ paid }), person({ staffId: PLOY, name: "Ploy Dee" })] });
    state.opens = "2026-11";
    mutation("services/pay/months:markPersonPaid").mockResolvedValue({ paidAt: 99, monthPaid: true });
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    await render();
    await click(buttonByText("Mark Ploy paid"));
    state.reports["2026-11"] = report("2026-11", { status: { state: "paid", revision: 2, paidAt: 99 }, people: [person({ paid }), person({ staffId: PLOY, name: "Ploy Dee", paid: { at: 99, by: "Ploy" } })] });
    await render();
    await act(async () => { vi.advanceTimersByTime(55_000); });
    expect(buttonByText("Undo", toast()!)).toBeDefined();
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(toast()?.textContent ?? "").not.toContain("Undo");
    expect(document.querySelector('[role="img"][aria-label="Paid 4 Dec"]')).not.toBeNull();
    expect(buttonByText("Paid 4 Dec")).toBeUndefined();
  });

  it("suggests day pay with its sum, and adds only what the owner confirms", async () => {
    state.opens = "2026-11";
    state.reports["2026-11"] = report("2026-11", { people: [person({ salary: { kind: "daily", amount: 50_000, monthFigure: null }, commissionTotal: 0, total: 0, floor: 1_200_000, pendingTopUp: 1_200_000 })] });
    state.dayPay = { stretches: [{ from: "2026-11-01", to: "2026-11-30", unit: "day", rate: 50_000, rostered: 1800, off: 200, quantity: 1600 }], unknown: 3, added: false };
    await render();
    expect(document.body.textContent).toContain("Pay by the day or hour isn’t added yet for Bee.");
    await click(document.querySelector('[aria-label="By person"] [data-slot="row-action"]'));
    const form = document.querySelector('[aria-label="Bee’s day pay from the roster"]')!, input = form.querySelector("input")!;
    expect(form.textContent).toContain("18 days on the roster, 2 off:");
    expect(input.value).toBe("16");
    expect(form.textContent).toContain("× ฿500 = ฿8,000");
    expect(form.textContent).toContain("The roster has no record for 3 of these days");
    expect(form.textContent).toContain("The ฿12,000 top-up to their guaranteed minimum is added as well: day pay doesn’t count towards it.");
    const add = mutation("services/pay/months:addDayPayLine");
    expect(add).not.toHaveBeenCalled();
    await setInputValue(input, "31");
    await click(buttonByText("Add day pay", form));
    expect(form.querySelector('[role="alert"]')).toBeNull(); // Nothing to pay for a number that can't be: the button waits.
    expect(buttonByText("Add day pay", form)?.disabled).toBe(true);
    await setInputValue(input, "15.5");
    expect(form.textContent).toContain("× ฿500 = ฿7,750");
    await click(buttonByText("Add day pay of ฿7,750", form));
    expect(add).toHaveBeenCalledWith({ staffId: BEE, month: "2026-11", stretches: [{ from: "2026-11-01", unit: "day", rate: 50_000, quantity: 1550 }] });
    expect(toast()?.textContent).toContain("Day pay of ฿7,750 added for Bee.");
  });

  it("gives several people the same bonus after showing each their own line, and sends one key however often it is pressed", async () => {
    state.reports["2026-12"] = report("2026-12", { people: [person(), person({ staffId: PLOY, name: "Ploy Dee", total: 900_000 }), person({ staffId: "staff_nok" as Id<"staff">, name: "Nok", total: 0 })] });
    const add = mutation("services/pay/months:addAdjustments").mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ added: 2 });
    await render();
    await click(buttonByText("Bonus for several"));
    const form = document.querySelector<HTMLFormElement>('form[aria-label="Add a bonus or deduction for several people"]')!;
    const row = (name: string) => [...form.querySelectorAll<HTMLElement>('[data-slot="row"]')].find((el) => el.textContent?.includes(name))!;
    const [amount, label] = [...form.querySelectorAll<HTMLInputElement>("input")];
    await setInputValue(amount!, "500");
    await setInputValue(label!, "New year");
    await click(buttonByText("Extra shift", form));
    await click(buttonByText("Add to selected", form));
    expect(form.querySelector('[role="alert"]')?.textContent).toBe("Tick who gets it.");
    for (const name of ["Bee", "Ploy"]) await click(row(name).querySelector("button"));
    expect(row("Bee").textContent).toContain("New year +฿500");
    expect(row("Bee").textContent).toContain("฿16,250 → ฿16,750");
    expect(row("Ploy").textContent).toContain("฿9,000 → ฿9,500");
    expect(row("Nok").textContent).not.toContain("New year");
    expect(form.textContent).toContain("2 people · ฿1,000 in all");
    // Ticking everybody, or nobody, is only ticking.
    await click(buttonByText("Everyone", form));
    expect(form.textContent).toContain("3 people · ฿1,500 in all");
    await click(buttonByText("Clear", form));
    expect(form.textContent).toContain("Nobody ticked");
    for (const name of ["Bee", "Ploy"]) await click(row(name).querySelector("button"));
    expect(add).not.toHaveBeenCalled();

    await click(buttonByText("Add to selected", form));
    expect(form.querySelector('[role="alert"]')).not.toBeNull();
    await click(buttonByText("Add to selected", form));
    expect(add).toHaveBeenLastCalledWith({ staffIds: [BEE, PLOY], month: "2026-12", amount: 50_000, label: "New year", reason: "Extra shift", requestKey: expect.any(String) });
    expect(add.mock.calls[1]).toEqual(add.mock.calls[0]);
    expect(toast()?.textContent).toContain("Bonus of ฿500 added for Bee and Ploy.");
    expect(document.querySelector('[aria-label="Who gets it"]')).toBeNull();
  });

  it("sets the same seller on every line without one in one go", async () => {
    const lines = ["line_1", "line_2"].map((lineId, index) => ({ ...ALERTS.missingSeller[0]!, lineId: lineId as Id<"orderLines">, name: ["Lemongrass oil", "Gift card"][index]! }));
    state.alerts = { ...ALERTS, missingSeller: lines };
    state.catalog = { staff: [{ _id: PLOY, name: "Ploy Dee", color: "#b45309" }], viewerStaffId: null };
    await render();
    await click(document.querySelector('[aria-label="Needs you"] [data-slot="row-action"]'));
    await click(buttonByText("Same seller for all of these"));
    expect(dialog()?.textContent).toContain("2 items: #1042 · Lemongrass oil, #1042 · Gift card");
    await click(buttonByText("Ploy Dee", dialog()!));
    await click(buttonByText("Fix missing seller", dialog()!));
    await click(buttonByText("Save", dialog()!));
    expect(mutation("pos/commands/changePaidSeller:changePaidSellers")).toHaveBeenCalledWith({
      lines: [{ orderId: "order_1", lineId: "line_1" }, { orderId: "order_1", lineId: "line_2" }], sellerId: PLOY, reason: "Fix missing seller", idempotencyKey: expect.any(String),
    });
    expect(mutation("pos/commands/changePaidSeller:changePaidSeller")).not.toHaveBeenCalled();
    await nextFrame();
    expect(toast()?.textContent).toContain("Seller saved for 2 items.");
  });

  it("says since when sales were counted, what that left out, and that nothing adds it later", async () => {
    const at = (day: string, time = "00:00") => resortDateTime(day, time), dec = at("2026-12-01"), jan = at("2027-01-01");
    const text = (counting: Parameters<typeof countingText>[0]) => countingText(counting, "2026-12", "2026-12");
    expect(text({ spans: [{ from: dec, to: at("2026-12-15", "03:00") }], missing: 3, more: false })).toBe(
      "Staff pay has counted since 15 Dec, 03:00. 3 bills and visits paid earlier in December aren’t in these figures, and nothing adds them later. Add a bonus by hand if someone should be paid for them.");
    expect(text({ spans: [{ from: dec, to: at("2026-12-15", "03:00") }], missing: 60, more: true })).toContain("At least 60 bills and visits");
    expect(text({ spans: [{ from: dec, to: at("2026-12-15", "03:00") }], missing: 0, more: false })).toBe("Staff pay has counted since 15 Dec, 03:00. No paid bill or visit of December is missing.");
    expect(text({ spans: [{ from: dec, to: jan }], missing: 1, more: false })).toContain("Staff pay wasn’t counting in December. 1 bill or visit paid then isn’t in these figures, and nothing adds it later.");
    expect(text({ spans: [{ from: dec, to: at("2026-12-02") }, { from: at("2026-12-20"), to: at("2026-12-22") }], missing: 0, more: false })).toContain("from 1 Dec, 00:00 to 2 Dec, 00:00 or from 20 Dec, 00:00 to 22 Dec, 00:00.");
    state.counting = { spans: [{ from: dec, to: at("2026-12-15", "03:00") }], missing: 3, more: false };
    await render();
    expect(document.body.textContent).toContain("3 bills and visits paid earlier in December aren’t in these figures");
    // Closed, nothing can be added to it any more: the note goes.
    state.reports["2026-12"] = report("2026-12", { currentMonth: "2027-01", status: { state: "closed", revision: 1, closedAt: 77 } });
    await render();
    expect(document.body.textContent).not.toContain("Staff pay has counted");
  });

  it("downloads the payroll CSV built with toCsv, formulas neutralised", async () => {
    const header = ["Name", "Total (THB)", "Month status"];
    const rows = [["=HYPERLINK(\"x\")", -500.5, "Open"], ["Bee Sukjai", 16250, "Open"]];
    state.exportRows.mockResolvedValue({ enabled: true, month: "2026-12", header, rows, partial: false });
    let blob: Blob | undefined;
    vi.stubGlobal("URL", Object.assign(Object.create(URL), {
      createObjectURL: (value: Blob) => { blob = value; return "blob:payroll"; },
      revokeObjectURL: () => {},
    }));
    let downloaded = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloaded = this.download;
    });
    await render();
    await click(buttonByText("Payroll CSV"));

    expect(state.exportRows).toHaveBeenCalledWith(expect.anything(), { month: "2026-12" });
    expect(downloaded).toBe("staff-pay-2026-12.csv");
    const text = await blob!.text();
    expect(text.replace(/^\uFEFF/, "")).toBe(toCsv([header, ...rows]).replace(/^\uFEFF/, ""));
    expect(text).toContain("\"'=HYPERLINK(\"\"x\"\")\",-500.5,Open");
  });
});
