// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import type { MonthAlerts, MonthPerson, MonthReport } from "@/components/admin/staff-pay/month-view";

const state = vi.hoisted(() => ({
  reports: {} as Record<string, unknown>,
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
      return state.reports[(args as { month: string }).month];
    }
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
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock("@/platform/link", () => ({
  default: ({ href, children, ...props }: { href: string; children?: ReactNode; [key: string]: unknown }) =>
    createElement("a", { href, ...props }, children),
}));

import { PayMonthTab } from "@/components/admin/staff-pay/PayMonthTab";
import { monthBadge } from "@/components/admin/staff-pay/month-view";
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
    ...over,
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

const render = () => act(async () => root.render(createElement(PayMonthTab)));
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
