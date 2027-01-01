// @vitest-environment happy-dom
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { makeFunctionReference } from "convex/server";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CustomerLedger } from "@/components/admin/customers/CustomerLedger";
import ApprovalsList from "@/components/checkout/ApprovalsList";
import { CheckoutDraftProvider } from "@/components/checkout/CheckoutDrafts";
import CheckoutPackages from "@/components/checkout/CheckoutPackages";
import { useCatalog } from "@/components/checkout/CheckoutView";
import EditHistory from "@/components/checkout/EditHistory";
import { OrderPanel } from "@/components/checkout/OrderPanel";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import ReturnItemsSheet from "@/components/checkout/ReturnItemsSheet";
import { resetTillAdmission } from "@/components/checkout/pay-desk-backend";
import { resetTabKey } from "@/components/checkout/pay-desk-tab";
import type { OrderId } from "@/components/checkout/types";
import type { Run } from "@/components/checkout/useOrderWrites";
import { act, track } from "../support/checkout-act";
import { withCommerceMessages } from "../support/commerce-intl";
import { createTestConvex, FixtureProvider } from "../support/convex-client";
import { packageDesk } from "../support/package-desk-fixture";
import { NOON } from "../support/voucher-desk-fixture";
import { pickReceiptAction, receiptActions } from "./receipt-menu";

/* Session packages as staff use them, on Checkout's own screens over the registered Convex functions. */

type Desk = Awaited<ReturnType<typeof packageDesk>>;
let root: Root;
let desk: Desk;
let client: ReturnType<typeof createTestConvex>;
/** Who is signed in on the screen. */
let staff: Desk["owner"];
let maya: Id<"customers">;

const text = () => document.body.textContent ?? "";
const part = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (name: string) => buttons().find((item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await vi.advanceTimersByTimeAsync(50); }); };
const until = async (ready: () => unknown) => { for (let i = 0; i < 20 && !ready(); i++) { await act(() => vi.dynamicImportSettled()); await settle(); } };
const tap = async (name: string) => {
  await settle();
  await until(() => button(name));
  const target = button(name);
  expect(target, `${name} in: ${text()}`).toBeTruthy();
  expect(target!.disabled, `${name} enabled`).toBe(false);
  await act(async () => target!.click());
  await settle();
};
const field = (label: string) => {
  const found = [...document.querySelectorAll("label")].find((item) => item.textContent === label)!;
  expect(found, `${label} in: ${text()}`).toBeTruthy();
  return (document.getElementById(found.htmlFor) ?? found.querySelector("input")) as HTMLInputElement;
};
const type = async (label: string, value: string) => {
  await act(async () => {
    const input = field(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};
const show = async (node: ReactNode) => {
  await act(async () => root.render(createElement(FixtureProvider, { backend: client }, createElement(ConfirmProvider, null, node))));
  await settle();
};
const refresh = async () => { await act(() => client.refresh()); await settle(); };

const onPaid = vi.fn();
/** Checkout's order side on this bill, as the page mounts it. */
function Bill({ orderId }: { orderId: OrderId }) {
  const view = useQuery(api.pos.orders.getOrder, { orderId, view: "checkout" });
  const catalog = useCatalog();
  if (!view) return null;
  const run: Run = async (task, onDone) => { await task(orderId, {}); onDone?.(); return true; };
  return createElement(CheckoutDraftProvider, null, createElement(OrderPanel, { view, title: view.order.title, catalog, run, onPaid }));
}
const bill = (orderId: OrderId) => show(createElement(Bill, { key: orderId, orderId }));
const everything = { products: true, vouchers: true, sessionPackages: true, mixedPackages: true };
const sheet = (grantId: Id<"sessionGrants">) => show(createElement(EditHistory, { key: grantId, target: { targetType: "grant", targetId: grantId }, title: "Thai 5", onClose: vi.fn() }));
const LIMIT = 60_000;

beforeAll(async () => {
  await Promise.all([import("@/components/checkout/PayDeskPanel"), import("@/components/checkout/PayRecovery"), import("@/components/checkout/PayDeskNotices"), import("@/components/checkout/GrantPanel"), import("@/components/checkout/RowSession"), import("@/components/checkout/TargetApproval"), import("@/components/checkout/ReturnApproval")]);
});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  desk = await packageDesk();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: NOON });
  localStorage.setItem("checkout.deviceKey", "test-payment-device-voucher");
  localStorage.setItem("checkout.tillId", desk.tillId);
  sessionStorage.clear();
  resetTillAdmission();
  resetTabKey();
  onPaid.mockClear();
  staff = desk.owner;
  client = createTestConvex({
    query: (name, args) => staff.query(makeFunctionReference<"query">(name), args),
    mutation: (name, args) => track((async () => {
      const result = await staff.mutation(makeFunctionReference<"mutation">(name), args);
      await client.refresh();
      return result;
    })()),
  });
  maya = await desk.guest("Maya Lin");
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("selling a package", () => {
  const sale = async (props: Partial<Parameters<typeof CheckoutPackages>[0]> = {}, orderId?: OrderId) => {
    const sold: OrderId[] = [];
    const run: Run = async (task, onDone) => { sold.push((await task(orderId, {}) as { orderId: OrderId }).orderId); onDone?.(); return true; };
    await show(createElement(CheckoutPackages, { canSell: everything, busy: false, run, guest: null, order: null, ...props }));
    return sold;
  };
  const choose = async (name: string) => { await act(async () => buttons().find((item) => item.textContent?.startsWith(name))!.click()); await settle(); };

  it("needs a guest on file and each choice made, then puts one row with its contents on the bill", async () => {
    await desk.make({ name: "Spa day", price: 6_000_00, days: 90, contents: [
      { kind: "session", units: 3, serviceIds: [desk.services.thai], durationMins: [60] },
      { kind: "chooseProduct", units: 1, productId: desk.robe.productId }, { kind: "voucher", faceValue: 500_00 },
    ] });
    await desk.make({ name: "Old", onSale: false });
    const sold = await sale();
    expect(text()).not.toContain("Old");
    for (const words of ["3 × Thai massage · 60 min", "Robe", "฿500 voucher value", "Valid for 90 days"]) expect(part("checkout-packages")!.textContent).toContain(words);
    await choose("Spa day");
    expect(button("Add to order · ฿6,000")!.disabled).toBe(true);
    await type("Who uses the sessions?", "Maya");
    await tap("Choose Maya Lin");
    expect(button("Add to order · ฿6,000")!.disabled).toBe(true);
    await tap("Large");
    await tap("Add to order · ฿6,000");
    const { order, lines } = await desk.view(sold[0]);
    expect(order.customerId).toBe(maya);
    expect(lines).toMatchObject([{ kind: "package", unitPrice: 6_000_00 }]);
    await bill(sold[0]);
    expect(text()).toContain("Spa day");
    await tap("Card");
  }, LIMIT);

  it("puts the guest on a bill that has none, and is off with the reason on a stay's bill", async () => {
    await desk.make();
    const orderId = await desk.bill(300_00);
    await sale({}, orderId);
    await choose("Thai 5");
    await type("Who uses the sessions?", "Maya");
    await tap("Choose Maya Lin");
    await tap("Add to order · ฿5,400");
    expect(document.activeElement?.textContent).toBe("Packages");
    const { order, lines } = await desk.view(orderId);
    expect(order.customerId).toBe(maya);
    expect(lines.map((line) => line.kind)).toEqual(["extra", "package"]);
    await sale({ order: { bookingId: "stay" as Id<"bookings"> }, guest: "Maya Lin" });
    await choose("Thai 5");
    expect(text()).toContain("Pay the stay on its own bill.");
    expect(button("Add to order · ฿5,400")!.disabled).toBe(true);
  }, LIMIT);

  it("shows only the kinds this person can sell now", async () => {
    await desk.make();
    await desk.make({ name: "With voucher", contents: [{ kind: "session", units: 2, serviceIds: [desk.services.thai], durationMins: [60] }, { kind: "voucher", faceValue: 500_00 }] });
    await sale({ canSell: { ...everything, mixedPackages: false } });
    expect(text()).toContain("Thai 5");
    expect(text()).not.toContain("With voucher");
  }, LIMIT);
});

describe("a session on a visit's bill", () => {
  it("pays for the visit, comes off again, and closes the bill with nothing to pay", async () => {
    const { grantId } = await desk.sellPackage(maya);
    const { orderId, appointmentId } = await desk.visitBill(await desk.visit(maya));
    await bill(orderId);
    await until(() => part("session-options"));
    expect(part("session-options")!.textContent).toContain("Thai 5 · 5 left");
    expect(button("Cash ฿1,200")).toBeTruthy();
    await tap("Use 1 session: Thai 5");
    expect(part("session-used")!.textContent).toContain("Thai 5 pays for this visit5 left → 4 left");
    // The button pressed is gone: the keyboard goes on from what took its place.
    expect(document.activeElement).toBe(part("session-used"));
    expect(button("Cash ฿1,200")).toBeUndefined();
    await act(async () => [...part("session-used")!.querySelectorAll("button")][0].click());
    await settle();
    expect(button("Cash ฿1,200")).toBeTruthy();
    expect(document.activeElement?.contains(part("session-options"))).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    // Taking it off uses nothing: the ledger still has all five.
    expect((await desk.grant(grantId)).paidUnits).toBe(5);
    await tap("Use 1 session: Thai 5");
    await tap("Close ฿0");
    await until(() => onPaid.mock.calls.length);
    expect(onPaid).toHaveBeenCalledOnce();
    expect((await desk.grant(grantId)).paidUnits).toBe(4);
    expect((await desk.visitRow(appointmentId)).paymentStatus).toBe("paid");
  }, LIMIT);

  it("opens Return items on a receipt a session paid for, instead of offering a void that always fails", async () => {
    const { grantId } = await desk.sellPackage(maya);
    const { orderId } = await desk.useOne(grantId, maya);
    const { orderId: plain } = await desk.visitBill(await desk.visit(maya));
    await desk.pay(plain);
    const actions = async (id: OrderId) => {
      await show(createElement(ReceiptView, { key: id, orderId: id, onNewSale: vi.fn(), onOpenOrder: vi.fn() } as ComponentProps<typeof ReceiptView>));
      await until(() => document.querySelector('[aria-label="More receipt actions"]'));
      return (await receiptActions()).filter((item) => /^(Void|Return items)/.test(item.label));
    };
    expect(await actions(orderId)).toEqual([{ label: "Return items · give the session back", disabled: false }]);
    expect(await actions(plain)).toEqual([{ label: "Void…", disabled: false }]);
  }, LIMIT);

  it("asks who an unnamed visit is for before it uses the guest's session", async () => {
    await desk.sellPackage(maya);
    const { orderId, appointmentId } = await desk.visitBill(await desk.visit());
    await staff.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: maya });
    await bill(orderId);
    await tap("Use 1 session: Thai 5");
    expect(text()).toContain("This visit names no guest. Is it for Maya Lin?");
    expect(part("session-used")).toBeNull();
    await tap("This is Maya Lin");
    expect(part("session-used")).toBeTruthy();
    expect((await desk.visitRow(appointmentId)).attendeeId).toBe(maya);
  }, LIMIT);

  it("says why a paused package can't be used, and shows nothing for a guest without one", async () => {
    const { grantId } = await desk.sellPackage(maya);
    await desk.edit(grantId, { kind: "pause", input: {} });
    const { orderId } = await desk.visitBill(await desk.visit(maya));
    await bill(orderId);
    await until(() => part("session-options"));
    expect(part("session-options")!.textContent).toContain("paused");
    expect(button("Use 1 session: Thai 5")).toBeUndefined();
    const other = await desk.visitBill(await desk.visit(await desk.guest("Noi Example")));
    await bill(other.orderId);
    await until(() => button("Cash ฿1,200"));
    expect(part("session-options")).toBeNull();
  }, LIMIT);
});

describe("changing a sold package", () => {
  it("passes every unused session on with the guest's consent written down, and says the voucher stays", async () => {
    const { grantId } = await desk.sellPackage(maya, { price: 5_000_00, contents: [{ kind: "session", units: 5, serviceIds: [desk.services.thai], durationMins: [60] }, { kind: "voucher", faceValue: 500_00 }] });
    const ton = await desk.guest("Ton Example");
    const { expiresAt } = await desk.grant(grantId);
    await sheet(grantId);
    await until(() => part("package-panel"));
    expect(part("package-panel")!.textContent).toContain("5 sessions left");
    await tap("Pass sessions on");
    expect(part("pass-on-moves")!.textContent).toBe("Moves all 5 unused sessions. The last day stays the same.The gift voucher in this package stays with whoever has its code.");
    await type("New guest", "Ton");
    await tap("Choose Ton Example");
    expect(button("Save")!.disabled).toBe(true);
    await type("How the guest agreed", "Asked for it at the desk");
    await tap("Save");
    expect(await desk.grant(grantId)).toMatchObject({ ownerId: ton, paidUnits: 5, expiresAt });
    expect(part("package-panel")!.textContent).toContain("Ton Example");
  }, LIMIT);

  it("sends goodwill from a cashier to a manager, who sees how many sessions and applies them once", async () => {
    const { grantId } = await desk.sellPackage(maya);
    await desk.cashierMay({});
    staff = desk.cashier;
    await sheet(grantId);
    await tap("Add goodwill sessions");
    await type("Sessions", "2");
    await tap("Ask a manager");
    expect(text()).toContain("Sent to a manager");
    expect((await desk.grant(grantId)).goodwillUnits).toBe(0);
    staff = desk.manager;
    function Queue() {
      const page = useQuery(api.pos.staffApprovals.pendingPage, { paginationOpts: { numItems: 20, cursor: null } });
      if (!page) return null;
      return createElement(ApprovalsList, { rows: page.page, selectedId: page.page[0]?._id ?? null, count: page.page.length, more: false, searching: false, loadingMore: false, onMore: vi.fn(), onSelect: vi.fn(), onDecided: vi.fn() });
    }
    await refresh();
    await show(createElement(Queue));
    await until(() => button("Approve"));
    expect(text()).toContain("Goodwill: 2 sessions");
    await tap("Approve");
    expect(await desk.grant(grantId)).toMatchObject({ goodwillUnits: 2, paidUnits: 5 });
  }, LIMIT);

  it("opens from the guest's page, with what was bought and used in its history", async () => {
    const { grantId } = await desk.sellPackage(maya);
    await desk.useOne(grantId, maya);
    await show(createElement(CustomerLedger, { customerId: maya }));
    await until(() => buttons().some((item) => item.getAttribute("aria-label")?.startsWith("Edit · History")));
    await tap(buttons().find((item) => item.getAttribute("aria-label")?.startsWith("Edit · History"))!.getAttribute("aria-label")!);
    await until(() => part("package-panel"));
    expect(part("package-panel")!.textContent).toContain("4 sessions left");
    await until(() => document.querySelectorAll('[data-testid="history-entry"]').length);
    const entries = [...document.querySelectorAll('[data-testid="history-entry"]')].map((row) => row.textContent);
    expect(entries).toEqual([expect.stringMatching(/^Thai massage visit.*5 → 4 sessions/), expect.stringMatching(/^Bought Thai 5.*0 → 5 sessions/)]);
  }, LIMIT);

  it("asks how the new holder agreed before a return of what was passed on", async () => {
    const { orderId, lineId, grantId } = await desk.sellPackage(maya);
    await desk.edit(grantId, { kind: "transfer", input: { customerId: await desk.guest("Ton Example"), consent: "At the desk" } });
    const view = await desk.view(orderId);
    await show(createElement(ReturnItemsSheet, { view, lineId, onClose: vi.fn() }));
    await until(() => button("Changed mind"));
    await tap("Changed mind");
    await until(() => text().includes("How did they agree?"));
    expect(text()).toContain("The sessions belong to Ton Example now. How did they agree?");
    const asks = button("Record the guest's agreement first.");
    expect(asks?.disabled, text()).toBe(true);
    await type("The sessions belong to Ton Example now. How did they agree?", "Ton called the desk");
    await until(() => buttons().some((item) => item.textContent?.startsWith("Authorize ฿5,400")));
    await tap(buttons().find((item) => item.textContent?.startsWith("Authorize ฿5,400"))!.textContent!.trim());
    const [saved] = await desk.t.run((ctx) => ctx.db.query("orderReturns").collect());
    expect(JSON.stringify(saved)).toContain("Ton called the desk");
  }, LIMIT);
});

/** What a place on the sheet draws: one mark for each session, and its words. */
const drawn = (testId: string, index = 0) => {
  const place = document.querySelectorAll(`[data-testid="${testId}"]`)[index];
  const marks = [...place.querySelectorAll("[data-session-row] [data-session]")].map((mark) => mark.getAttribute("data-session")!);
  return { marks: marks.join(" "), words: [...place.querySelectorAll("[data-session-words] li")].map((item) => item.textContent) };
};
const marks = (...kinds: [string, number][]) => kinds.flatMap(([kind, count]) => Array<string>(count).fill(kind)).join(" ");

describe("the sessions drawn one by one", () => {
  it("shows used, paid, goodwill and returned ones apart, and the money the return then really gives", async () => {
    const { grantId, orderId, lineId } = await desk.sellPackage(maya);
    await desk.edit(grantId, { kind: "addGoodwill", input: { sessions: 2 } });
    await desk.giveBack(orderId, [{ kind: "content", lineId, contentKey: "part-1", units: 1 }]);
    await desk.useOne(grantId, maya);
    await sheet(grantId);
    await until(() => part("package-panel"));
    expect(drawn("session-dots")).toEqual({ marks: marks(["used", 1], ["paid", 4], ["goodwill", 1], ["returned", 1]), words: ["1 used", "4 paid, not used", "1 goodwill", "1 returned"] });
    expect(part("session-dots")!.textContent).toContain("Valid through");
    expect(part("money-back")!.textContent).toBe("฿4,320 can go back now for the 4 paid sessions.");
    expect(await desk.giveBack(orderId, [{ kind: "cancelPackage", lineId }])).toBe(4_320_00);
    await refresh();
    expect(drawn("session-dots").marks).toBe(marks(["used", 1], ["returned", 5]));
    expect(part("money-back")).toBeNull();
  }, LIMIT);

  it("says before Extend that the sessions come back as a gift and their money ends, and then it is so", async () => {
    await desk.settings({ preserveExpiredPackageValue: false });
    const { grantId } = await desk.sellPackage(maya, { days: 3 });
    // Ended, but nobody used it and the week in which it is refunded in full still runs.
    vi.setSystemTime((await desk.grant(grantId)).expiresAt + 3_600_000);
    await sheet(grantId);
    await until(() => part("package-panel"));
    expect(drawn("session-dots").marks).toBe(marks(["paid", 5]));
    expect(part("money-back")!.textContent).toContain("฿5,400 can go back now");
    await tap("Extend");
    expect(drawn("after-extending").marks).toBe(marks(["goodwill", 5]));
    expect(part("after-extending")!.textContent).toContain("฿5,400 can go back now. Once you extend, it can't.");
    await act(async () => field("New last day").click());
    await settle();
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="gridcell"] button, td button')].find((item) => item.textContent === "31" && !item.closest("[data-outside]"))!.click());
    await settle();
    expect(part("after-extending")!.textContent).toContain("Valid through 31 Dec 2026");
    const promised = drawn("after-extending");
    await tap("Save");
    await until(() => !part("package-edit"));
    expect(drawn("session-dots")).toEqual(promised);
    expect(part("session-dots")!.textContent).toContain("Valid through 31 Dec 2026");
    expect(part("money-back")).toBeNull();
    expect(await desk.grant(grantId)).toMatchObject({ paidUnits: 0, goodwillUnits: 5 });
  }, LIMIT);

  it("keeps the dots and the money through Extend while the package still runs", async () => {
    const { grantId } = await desk.sellPackage(maya);
    await desk.useOne(grantId, maya);
    await sheet(grantId);
    await tap("Extend");
    expect(drawn("after-extending")).toEqual(drawn("session-dots"));
    expect(part("after-extending")!.textContent).toContain("฿4,320 can still go back, the way it was paid.");
  }, LIMIT);

  it("shows for Pass on which stay in the history and which go, the package's other sessions too, with all their money", async () => {
    const { grants: [thai, oil] } = await desk.sellPackage(maya, { price: 9_000_00, contents: [
      { kind: "session", units: 5, serviceIds: [desk.services.thai], durationMins: [60] }, { kind: "session", units: 2, serviceIds: [desk.services.oil], durationMins: [60] }] });
    await desk.useOne(thai, maya);
    await desk.edit(oil, { kind: "addGoodwill", input: { sessions: 1 } });
    await sheet(thai);
    await tap("Pass sessions on");
    expect(drawn("sessions-stay").marks).toBe(marks(["used", 1]));
    expect(drawn("sessions-move", 0).marks).toBe(marks(["paid", 4]));
    expect(drawn("sessions-move", 1).marks).toBe(marks(["paid", 2], ["goodwill", 1]));
    const sheets = [(await desk.packageSheet(thai))!, (await desk.packageSheet(oil))!];
    const back = sheets.reduce((sum, row) => sum + row.refund!.amount, 0);
    expect(back).toBeGreaterThan(sheets[0].refund!.amount);
    expect(part("pass-on-drawn")!.textContent).toContain(`฿${(back / 100).toLocaleString("en-US")} can still go back`);
  }, LIMIT);

  it("draws thirty sessions as thirty dots", async () => {
    const { grantId } = await desk.sellPackage(maya, { price: 30_000_00, contents: [{ kind: "session", units: 30, serviceIds: [desk.services.thai], durationMins: [60] }] });
    await sheet(grantId);
    await until(() => part("package-panel"));
    expect(drawn("session-dots")).toEqual({ marks: marks(["paid", 30]), words: ["30 paid, not used"] });
  }, LIMIT);
});

describe("giving money back on a package bill", () => {
  it("goes back the way it was paid, and a manager may split it otherwise", async () => {
    const { orderId, lineId } = await desk.sellPackage(maya);
    // Paid ฿3,000 cash and ฿2,400 by card.
    await desk.t.run(async (ctx) => {
      const [row] = await ctx.db.query("orderPayments").withIndex("by_orderId", (q) => q.eq("orderId", orderId)).collect();
      await ctx.db.patch(row._id, { method: "cash", amount: 300000 });
      await ctx.db.insert("orderPayments", { orderId, method: "card", amount: 240000, idempotencyKey: `${row.idempotencyKey}:2`, createdAt: row.createdAt, createdBy: row.createdBy });
    });
    await show(createElement(ReturnItemsSheet, { view: await desk.view(orderId), lineId, onClose: vi.fn() }));
    await tap("Changed mind");
    const asPaid = "Authorize ฿3,000 to Cash · ฿2,400 to Card";
    await until(() => button(asPaid));
    expect(part("paid-bar")!.textContent).toContain("Paid ฿5,400Cash ฿3,000 · Card ฿2,400");
    expect(button(asPaid)!.disabled).toBe(false);
    await tap("Change how it goes back");
    const amount = async (row: number, value: string) => {
      await act(async () => {
        const input = document.querySelector<HTMLInputElement>(`[aria-label="Amount ${row} (THB)"]`)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle();
    };
    await amount(1, "2000");
    expect(text()).toContain("฿1,000 is still to place."); expect(button("Fix how it goes back")!.disabled).toBe(true);
    await amount(2, "3400");
    await tap("Authorize ฿2,000 to Cash · ฿3,400 to Card");
    const [saved] = await desk.t.run((ctx) => ctx.db.query("orderReturns").collect());
    expect(saved.claims.map(({ method, amount: owed }) => [method, owed])).toEqual([["cash", 200000], ["card", 340000]]);
  }, LIMIT);

  it("sends money that was received to Return items instead of a void the server refuses", async () => {
    const { orderId } = await desk.sellPackage(maya);
    await show(createElement(ReceiptView, { orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() } as ComponentProps<typeof ReceiptView>));
    await until(() => document.querySelector('[aria-label="More receipt actions"]'));
    await pickReceiptAction("Void…");
    await settle();
    expect(document.querySelector('[data-void-choice="received"]')).toBeNull();
    expect(document.querySelector('[data-void-choice="unreceived"]')).not.toBeNull();
    await tap("Yes · Return items");
    await until(() => document.querySelector("[data-return-sheet]"));
    expect(document.querySelector("[data-return-sheet]")!.textContent).toContain("Return items");
  }, LIMIT);
});

describe("the last day of a paused package", () => {
  it("offers only days after the end Resume would give today, and names that end", async () => {
    const { grantId } = await desk.sellPackage(maya, { days: 10 });
    await desk.edit(grantId, { kind: "pause", input: {} });
    // Paused for 20 days: its old end, 6 Jan, has passed, and it would end on 26 Jan now.
    vi.setSystemTime(NOON + 20 * 86_400_000);
    await sheet(grantId);
    await until(() => button("Extend"));
    expect(text()).toContain("26 Jan 2027");
    await tap("Extend");
    await act(async () => field("New last day").click());
    await settle();
    const day = (date: number) => [...document.querySelectorAll<HTMLButtonElement>('[role="gridcell"] button, td button')].find((item) => item.textContent === String(date) && !item.closest("[data-outside]"));
    expect([17, 25, 26, 27, 31].map((date) => day(date)?.disabled ?? null), text()).toEqual([true, true, true, false, false]);
  }, LIMIT);
});
