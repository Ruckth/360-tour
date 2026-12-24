// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Doc, Id } from "convex/_generated/dataModel";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { RescheduleDialog } from "@/components/admin/RescheduleDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { CommissionAside, useBillCommission, type BillCommission, type BillCommissionLine } from "@/components/checkout/CommissionAside";
import { CommissionLineEditor } from "@/components/checkout/CommissionLineEditor";
import { CommissionMove } from "@/components/checkout/CommissionMove";
import { ReceiptCommission } from "@/components/checkout/ReceiptCommission";
import type { OrderLine } from "@/components/checkout/types";
import { staffAccessFor } from "./admin-shell-convex";

/** Checkout commission for managers and the owner: the bill aside, the line editor, the receipt detail and the reschedule preview. */

const state = vi.hoisted(() => ({
  queries: {} as Record<string, (args: unknown) => unknown>,
  calls: [] as { name: string; args: unknown }[],
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
}));
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref).split(":").pop()!;
    state.calls.push({ name, args });
    return state.queries[name]?.(args);
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref).split(":").pop()!;
    return (state.mutations[name] ??= vi.fn(async () => ({ revision: 1 })));
  },
}));

const kanya = "kanya" as Id<"staff">, ying = "ying" as Id<"staff">, bee = "bee" as Id<"staff">;
const TEAM = [
  { _id: kanya, name: "Kanya Dee", color: "#b45309" },
  { _id: ying, name: "Ying Sri", color: "#0f766e" },
  { _id: bee, name: "Bee Sukjai", color: "#336699" },
];
const ten = { kind: "percent", bps: 1000 } as const;
const massage: BillCommissionLine = {
  lineId: "l1" as Id<"orderLines">, sourceKey: "line:l1", saleType: "service", revision: 2,
  people: [{ staffId: kanya, name: "Kanya Dee", amount: 22000, rate: ten, scope: "group" }],
};
const oil: BillCommissionLine = {
  lineId: "l2" as Id<"orderLines">, sourceKey: "line:l2", saleType: "product", revision: 0,
  people: [{ staffId: bee, name: "Bee Sukjai", amount: 6400, rate: ten, scope: "group" }],
};
const BILL: BillCommission = {
  enabled: true, lines: [massage, oil],
  totals: [{ staffId: kanya, name: "Kanya Dee", amount: 22000 }, { staffId: bee, name: "Bee Sukjai", amount: 6400 }],
};
const line = (over: Partial<OrderLine>) => ({ _id: "l1", orderId: "o1", name: "Thai massage", kind: "service", qty: 1, staffId: kanya, ...over }) as unknown as OrderLine;
const LINES = [line({}), line({ _id: "l2" as Id<"orderLines">, name: "Lemongrass oil", kind: "product", staffId: undefined })];

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.queries = {};
  state.calls = [];
  state.mutations = {};
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const as = (role: "owner" | "manager" | "cashier", child: ReactNode) =>
  createElement(StaffAccessProvider, { access: staffAccessFor(role) }, child);
const render = (node: ReactNode) => act(async () => root.render(createElement(ConfirmProvider, null, node)));
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label) as HTMLButtonElement | undefined;
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const radio = (label: string) => [...document.querySelectorAll('[role="radio"]')].find((el) => (el.getAttribute("aria-label") ?? el.textContent?.trim()) === label) as HTMLElement | undefined;
const shown = () => document.querySelector<HTMLElement>('[data-stepper-value="true"]')?.textContent;
function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function Bill({ on = true }: { on?: boolean }) {
  const { commission, probe } = useBillCommission("o1" as Id<"orders">, on);
  return createElement("div", null, probe, createElement(CommissionAside, { commission, lines: LINES }));
}

describe("Commission on this bill", () => {
  it("is never asked for at a cashier's till", async () => {
    state.queries.forOrder = () => BILL;
    await render(as("cashier", createElement(Bill)));
    expect(state.calls.some((call) => call.name === "forOrder")).toBe(false);
    expect(document.body.textContent).not.toContain("Commission on this bill");
  });

  it("shows managers each person's amount, with an unpicked seller as the till's default", async () => {
    state.queries.forOrder = () => BILL;
    await render(as("manager", createElement(Bill)));
    expect(state.calls).toContainEqual({ name: "forOrder", args: { orderId: "o1" } });
    const aside = document.querySelector('[data-testid="commission-aside"]')!;
    expect(aside.textContent).toContain("Commission on this bill");
    expect(aside.querySelector('[aria-label="Who sees this"]')).not.toBeNull();
    const rows = [...aside.querySelectorAll("li")].map((li) => li.textContent);
    expect(rows).toEqual(["Kanya Dee฿220", "Bee Sukjai (default)฿64"]);
  });

  it("stays away while staff pay is off, and a failed read leaves checkout as it was", async () => {
    state.queries.forOrder = () => BILL;
    await render(as("owner", createElement(Bill, { on: false })));
    expect(state.calls).toEqual([]);
    state.queries.forOrder = () => ({ enabled: false });
    await render(as("owner", createElement(Bill)));
    expect(document.body.textContent).toBe("");
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.queries.forOrder = () => { throw new Error("Order not found."); };
    await render(as("owner", createElement("main", null, "Order", createElement(Bill))));
    expect(document.body.textContent).toBe("Order");
  });
});

describe("The line's commission editor", () => {
  it("needs a reason before a rate for this line is saved, and keeps the rate within 1–50%", async () => {
    await render(as("manager", createElement(CommissionLineEditor, { line: LINES[1]!, bill: oil, team: TEAM })));
    const row = document.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(row.textContent).toBe("CommissionBee ฿64");
    await click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(radio("Default")?.getAttribute("data-state")).toBe("on");
    const save = () => button("Save commission")!;
    expect(save().disabled).toBe(true);
    await click(radio("Percent"));
    expect(shown()).toBe("10%");
    expect(save().disabled).toBe(true);
    for (let i = 0; i < 45; i++) await click(button("Higher rate"));
    expect(shown()).toBe("50%");
    expect(document.body.textContent).toContain("At most 50%.");
    await click(button("Staff sale"));
    expect(save().disabled).toBe(false);
    type(document.querySelector<HTMLInputElement>('[data-testid="commission-editor"] input')!, "   ");
    await act(async () => {});
    expect(save().disabled).toBe(true);
    await click(button("Promotion"));
    await click(save());
    expect(state.mutations.setOverride).toHaveBeenCalledWith({ sourceKey: "line:l2", reason: "Promotion", expectedRevision: 0, override: { kind: "percent", bps: 5000 } });
    expect(state.mutations.setShares).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="commission-editor"]')).toBeNull();
  });

  it("offers a split on services only, with a second person and a 5–95% share", async () => {
    await render(as("manager", createElement(CommissionLineEditor, { line: LINES[1]!, bill: oil, team: TEAM, initiallyOpen: true })));
    expect(document.body.textContent).not.toContain("Share with another therapist");

    await render(as("manager", createElement(CommissionLineEditor, { line: LINES[0]!, bill: massage, team: TEAM, initiallyOpen: true })));
    const share = document.querySelector<HTMLInputElement>('[role="switch"]')!;
    await click(share);
    await click(button("Four-hand treatment"));
    expect(button("Save commission")!.disabled).toBe(true);
    // Kanya does the service; she can't be her own partner.
    expect(radio("Kanya Dee")).toBeUndefined();
    await click(radio("Ying Sri"));
    expect(shown()).toBe("50%");
    for (let i = 0; i < 12; i++) await click(button("More for Ying"));
    expect(shown()).toBe("95%");
    expect(document.body.textContent).toContain("Each person keeps at least 5%.");
    for (let i = 0; i < 20; i++) await click(button("Less for Ying"));
    expect(shown()).toBe("5%");
    expect(document.body.textContent).toContain("Kanya 95% · Ying 5%");
    await click(button("Save commission"));
    expect(state.mutations.setOverride).not.toHaveBeenCalled();
    expect(state.mutations.setShares).toHaveBeenCalledWith({
      sourceKey: "line:l1", reason: "Four-hand treatment", expectedRevision: 2,
      shares: [{ staffId: kanya, bps: 9500 }, { staffId: ying, bps: 500 }],
    });
  });

  it("shows the server's refusal and keeps the editor open", async () => {
    state.mutations.setShares = vi.fn(async () => { throw new Error("Commission changed. Review it and try again."); });
    const split = { ...massage, shares: [{ staffId: kanya, bps: 6000 }, { staffId: ying, bps: 4000 }] };
    await render(as("owner", createElement(CommissionLineEditor, { line: LINES[0]!, bill: split, team: TEAM, initiallyOpen: true })));
    expect(document.body.textContent).toContain("Kanya 60% · Ying 40%");
    await click(document.querySelector('[role="switch"]'));
    await click(button("Manager decision"));
    await click(button("Save commission"));
    expect(state.mutations.setShares).toHaveBeenCalledWith(expect.objectContaining({ shares: null, expectedRevision: 2 }));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Commission changed. Review it and try again.");
  });
});

describe("Commission changed by someone else while the editor is open", () => {
  const editor = (bill: BillCommissionLine) => render(as("manager", createElement(CommissionLineEditor, { line: LINES[0]!, bill, team: TEAM, initiallyOpen: true })));
  const split = [{ staffId: kanya, bps: 6000 }, { staffId: ying, bps: 4000 }];
  const save = () => button("Save commission")!;

  it("can't be saved over: it offers the latest, which starts from the new split", async () => {
    await editor(massage);
    await click(radio("None"));
    await click(button("Promotion"));
    expect(save().disabled).toBe(false);
    // Another manager splits this line.
    await editor({ ...massage, revision: 3, shares: split });
    expect(save().disabled).toBe(true);
    expect(document.body.textContent).toContain("This commission changed while you were editing.");
    await click(save());
    expect(state.mutations.setOverride).not.toHaveBeenCalled();
    expect(state.mutations.setShares).not.toHaveBeenCalled();

    await click(button("Show the latest"));
    expect(document.body.textContent).not.toContain("changed while you were editing");
    expect(document.body.textContent).toContain("Kanya 60% · Ying 40%");
    expect(radio("Default")?.getAttribute("data-state")).toBe("on");
    // A rate saved now keeps that split.
    await click(radio("None"));
    await click(button("Manager decision"));
    await click(save());
    expect(state.mutations.setOverride).toHaveBeenCalledWith({ sourceKey: "line:l1", reason: "Manager decision", expectedRevision: 3, override: { kind: "none" } });
    expect(state.mutations.setShares).not.toHaveBeenCalled();
  });

  it("retries only the split when the rate was saved and the split wasn't", async () => {
    state.mutations.setOverride = vi.fn(async () => ({ revision: 3 }));
    state.mutations.setShares = vi.fn(async () => ({ revision: 4 })).mockRejectedValueOnce(new Error("Choose an active staff member."));
    await editor(massage);
    await click(radio("None"));
    await click(document.querySelector('[role="switch"]'));
    await click(radio("Ying Sri"));
    await click(button("Manager decision"));
    await click(save());
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Choose an active staff member.");
    // The saved rate comes back from the server: this editor's own change, not someone else's.
    await editor({ ...massage, revision: 3, override: { kind: "none" } });
    expect(document.body.textContent).not.toContain("changed while you were editing");
    await click(save());
    expect(state.mutations.setOverride).toHaveBeenCalledTimes(1);
    expect(state.mutations.setShares).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 3 }));
  });
});

describe("A visit moved to another therapist", () => {
  it("splits from the person who earns it now, not the one the bill was sold with", async () => {
    const visit: BillCommissionLine = { ...massage, sourceKey: "appointment:a1", people: [{ staffId: bee, name: "Bee Sukjai", amount: 22000, rate: ten, scope: "group" }] };
    await render(as("manager", createElement(CommissionLineEditor, { line: LINES[0]!, bill: visit, team: TEAM, initiallyOpen: true })));
    await click(document.querySelector('[role="switch"]'));
    expect(radio("Bee Sukjai")).toBeUndefined();
    await click(radio("Kanya Dee"));
    await click(button("Took over midway"));
    await click(button("Save commission"));
    expect(state.mutations.setShares).toHaveBeenCalledWith(expect.objectContaining({
      sourceKey: "appointment:a1", shares: [{ staffId: bee, bps: 5000 }, { staffId: kanya, bps: 5000 }],
    }));
  });
});

describe("Receipt commission", () => {
  it("leaves out a voided line that credits no one, but keeps Change on a paid one", async () => {
    const nobody = { ...massage, people: [] };
    await render(as("manager", createElement(ReceiptCommission, { line: LINES[0]!, bill: nobody, editable: false })));
    expect(document.body.textContent).toBe("");
    await render(as("manager", createElement(ReceiptCommission, { line: LINES[0]!, bill: nobody, editable: true })));
    expect(document.querySelector('[data-testid="receipt-commission"]')?.textContent).toBe("CommissionNobodyChange");
  });

  it("names who earns what at which rate, and Change opens the editor with the paid-bill note", async () => {
    state.queries.stableCatalog = () => ({ staff: TEAM });
    const overridden = { ...oil, override: { kind: "fixed", amount: 5000 } as const,
      people: [{ ...oil.people[0]!, amount: 5000, rate: { kind: "fixed", amount: 5000 } as const, scope: "override" as const }] };
    await render(as("manager", createElement("ul", null,
      createElement(ReceiptCommission, { line: LINES[0]!, bill: massage, editable: true }),
      createElement(ReceiptCommission, { line: LINES[1]!, bill: overridden, editable: false }),
    )));
    const [first, second] = [...document.querySelectorAll('[data-testid="receipt-commission"]')];
    expect(first!.textContent).toContain("CommissionKanya ฿220 (10%)");
    expect(second!.textContent).toContain("Bee ฿50 (set for this line)");
    expect(second!.querySelector("button")).toBeNull();
    expect(first!.hasAttribute("data-screen-only")).toBe(true);
    await click(button("Change commission on Thai massage"));
    expect(state.calls).toContainEqual({ name: "stableCatalog", args: {} });
    expect(first!.textContent).toContain("Counted in the bill's month, or in this month if that one is closed.");
    expect(radio("Ying Sri")).toBeUndefined();
    await click(button("Cancel"));
    expect(first!.querySelector('[data-testid="commission-editor"]')).toBeNull();
  });
});

describe("Reschedule commission preview", () => {
  const appointment = { _id: "a1" as Id<"appointments">, staffId: kanya, paymentStatus: "paid" as const };
  const nameOf = (id: Id<"staff">) => TEAM.find((p) => p._id === id)?.name ?? "Staff";
  const preview = (over: object = {}) => () => ({
    enabled: true, from: { staffId: kanya, amount: 28000 }, to: { staffId: ying, amount: 28000 },
    splitCleared: false, paidMonth: "2026-11", month: "2026-11", monthClosed: false, ...over,
  });

  it("says where the commission moves and in which month", async () => {
    state.queries.previewStaffChange = preview();
    await render(as("manager", createElement(CommissionMove, { appointment, staffId: ying, nameOf })));
    expect(state.calls).toContainEqual({ name: "previewStaffChange", args: { appointmentId: "a1", staffId: "ying" } });
    expect(document.body.textContent).toBe("Commission moves: Kanya ฿280 → Ying ฿280 · counted in November");

    state.queries.previewStaffChange = preview({ month: "2026-12", monthClosed: true, splitCleared: true });
    await render(as("owner", createElement(CommissionMove, { appointment, staffId: ying, nameOf })));
    expect(document.body.textContent).toBe("Commission moves: Kanya ฿280 → Ying ฿280 · November is closed, counted in December · the shared split ends");

    state.queries.previewStaffChange = preview({ paidMonth: "2026-12", month: "2027-01", monthClosed: true });
    await render(as("owner", createElement(CommissionMove, { appointment, staffId: ying, nameOf })));
    expect(document.body.textContent).toContain("December 2026 is closed, counted in January 2027");
  });

  it("shows nothing for a cashier, an unpaid visit, the same person, or with staff pay off", async () => {
    state.queries.previewStaffChange = preview();
    await render(as("cashier", createElement(CommissionMove, { appointment, staffId: ying, nameOf })));
    await render(as("manager", createElement(CommissionMove, { appointment: { ...appointment, paymentStatus: "unpaid" }, staffId: ying, nameOf })));
    await render(as("manager", createElement(CommissionMove, { appointment, staffId: kanya, nameOf })));
    expect(state.calls).toEqual([]);
    state.queries.previewStaffChange = () => ({ enabled: false });
    await render(as("manager", createElement(CommissionMove, { appointment, staffId: ying, nameOf })));
    expect(document.body.textContent).toBe("");
  });

  it("shows nothing for a refunded visit with no commission left to move", async () => {
    state.queries.previewStaffChange = preview({ from: { staffId: kanya, amount: 0 }, to: { staffId: ying, amount: 0 } });
    await render(as("manager", createElement(CommissionMove, { appointment: { ...appointment, paymentStatus: "refunded" }, staffId: ying, nameOf })));
    expect(document.body.textContent).toBe("");
    // Taking a share away from someone still shows.
    state.queries.previewStaffChange = preview({ to: { staffId: ying, amount: 0 } });
    await render(as("manager", createElement(CommissionMove, { appointment, staffId: ying, nameOf })));
    expect(document.body.textContent).toContain("Kanya ฿280 → Ying ฿0");
  });

  it("appears in the reschedule dialog once a paid visit moves to someone else", async () => {
    const HOUR = 3_600_000;
    const start = Date.now() + 48 * HOUR - ((Date.now() + 48 * HOUR) % (15 * 60_000));
    const visit = {
      _id: "a1", _creationTime: 0, serviceId: "s1", staffId: kanya, start, end: start + HOUR, blockedUntil: start + HOUR,
      status: "booked", guestName: "Ann", guestPhone: "+66", price: 100000, currency: "THB", paymentStatus: "paid", revision: 0,
    } as unknown as Doc<"appointments">;
    state.queries.rescheduleOptions = () => ({ staff: [{ _id: kanya, name: "Kanya Dee" }, { _id: ying, name: "Ying Sri" }], slots: [{ start, staffIds: [kanya, ying] }] });
    state.queries.previewAppointmentTime = () => ({ warnings: [], needsReason: false, problem: null });
    state.queries.previewStaffChange = preview();
    await render(as("manager", createElement(RescheduleDialog, { appointment: visit, serviceName: "Massage", staffById: new Map(), onClose: vi.fn() })));
    expect(document.querySelector('[data-testid="commission-move"]')).toBeNull();
    await click(document.querySelector('#rs-staff [aria-label^="Ying Sri"]'));
    expect(document.querySelector('[data-testid="commission-move"]')?.textContent).toBe("Commission moves: Kanya ฿280 → Ying ฿280 · counted in November");
  });
});
