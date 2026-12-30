// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import type { ComponentProps as ReceiptProps } from "react";
import type { Id } from "convex/_generated/dataModel";
import { createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { CustomerId, OrderId, OrderView } from "@/components/checkout/types";
import { FixtureProvider, pageOf } from "../support/convex-client";
import { withCommerceMessages } from "../support/commerce-intl";
import { hold } from "../support/hold";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import { PayPanel } from "@/components/checkout/PayPanel";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { OrderHistory, OrderHistoryList } from "@/components/checkout/OrderHistory";
import { receiptText } from "@/components/checkout/checkout-ui";
import { paymentDateInput, paymentDateValue } from "@/components/checkout/payment-time";
import { pickReceiptAction } from "./receipt-menu";

let root: Root;
let current: OrderView;
const customerId = "fxcust000002" as CustomerId;
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (text: string) => buttons().find(b => b.textContent?.trim() === text)!;
const click = (text: string) => act(async () => { expect(button(text), text).toBeTruthy(); button(text).click(); });
const tick = (ms = 200) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const input = (selector: string, value: string) => act(async () => {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  expect(el, selector).toBeTruthy();
  Object.getOwnPropertyDescriptor(el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const provide = (backend: CheckoutFixture, child: ReturnType<typeof createElement>) => createElement(FixtureProvider, { backend }, child);
async function run<T>(promise: Promise<T>) { await tick(); return await promise; }
function Probe({ orderId, paying, onPaid = () => {} }: { orderId: OrderId; paying?: "card" | "split"; onPaid?: () => void }) {
  const view = useQuery(api.pos.orders.getOrder, { orderId });
  useEffect(() => { if (view) current = view; });
  if (!view) return null;
  return paying ? createElement(PayPanel, { view, mode: paying, onBack: () => {}, onPaid }) : null;
}
const show = (backend: CheckoutFixture, orderId: OrderId, paying?: "card" | "split", onPaid?: () => void) => act(async () => root.render(provide(backend, createElement(Probe, { orderId, paying, onPaid }))));
const receipt = (backend: CheckoutFixture, orderId: OrderId) => act(async () => root.render(provide(backend, createElement(ReceiptWithConfirm, { orderId, onNewSale: () => {}, onOpenOrder: () => {} }))));
async function sale(link = false, backend?: Awaited<ReturnType<typeof createFixtureBackend>>) {
  backend ??= await createFixtureBackend();
  const actions = backend.useActions();
  const { orderId } = await run(actions.addItem({ item: { kind: "extra", name: "Tea", price: 10000 } }));
  if (link) await run(actions.linkCustomer({ orderId, customerId }));
  await show(backend, orderId);
  return { backend, actions, orderId };
}
async function paidSale(link = false) {
  const result = await sale(link);
  await run(result.actions.takePayment({ orderId: result.orderId, idempotencyKey: "paid-original-01", expectedDue: 10000, expectedRevision: current.order.revision, expectedCustomerRevision: link ? 0 : undefined, effectiveAt: Date.parse("2026-10-01T03:00:34.567Z"), tenders: [{ method: "card", amount: 10000 }] }));
  return result;
}
const correctPayment = () => pickReceiptAction("Correct payment");
const voidHold = () => document.querySelector<HTMLButtonElement>("[data-void-hold]")!;
/** Opens "More" in the correction panel: the received date, amount, tenders, customer and own reason. */
const openMore = () => act(async () => {
  const details = document.querySelector<HTMLDetailsElement>('[data-testid="correct-payment"] details')!;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
});
const expandHistory = async (title: string) => act(async () => {
  const summary = [...document.querySelectorAll("summary")].find(el => el.textContent === title)!;
  const details = summary.parentElement as HTMLDetailsElement;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
});
beforeAll(async () => {
  // The panel's own files load on the first tap; loaded here so no test waits for them.
  await Promise.all([import("@/components/checkout/PayPanel"), import("@/components/checkout/PayDeskPanel"), import("@/components/checkout/PayDeskNotices"), import("@/components/checkout/pay-desk-attempts"), import("@/components/checkout/pay-desk-tab")]);
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-01T09:12:34Z"));
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("directs staff to refund and reissue when the membership was sold to the wrong guest", async () => {
  const { backend, orderId } = await paidSale(true);
  backend.override(api.pos.orders.getOrder, (args, next) => {
    const paid = next(args);
    return paid && { ...paid, lines: paid.lines.map(line => ({ ...line, membershipPlanId: "plan" as Id<"membershipPlans"> })) };
  });
  await receipt(backend, orderId);
  await correctPayment();
  await openMore();
  expect(document.querySelector('[data-testid="correct-payment"]')?.textContent).toContain("refund the membership");
  expect(document.querySelector("#corrected-payer")).toBeNull();
});

it("records the chosen received day and settles once after a lost answer, even when the customer is edited meanwhile", async () => {
  const { backend, actions, orderId } = await sale(true);
  const starts: { businessDate: string; customers: unknown }[] = [], settles: unknown[] = [], answers: unknown[] = [];
  // The part alone, sent when no answer comes to the two together, is lost as well.
  backend.override(api.pos.commands.recordPaymentLeg.recordPaymentLeg, (() => { throw new Error("Connection lost"); }) as never);
  backend.override(api.pos.commands.oneCallPayment.startAndArm, ((args: never, next: (args: never) => unknown) => { starts.push(args); return next(args); }) as never);
  backend.override(api.pos.commands.oneCallPayment.recordAndSettle, (async (args: never, next: (args: never) => unknown) => {
    settles.push(args);
    answers.push(await next(args));
    if (settles.length === 1) throw new Error("Response lost");
    return answers.at(-1);
  }) as never);
  const onPaid = vi.fn();
  await show(backend, orderId, "split", onPaid); await tick();
  await click("Change date");
  await input('[data-testid="pay-panel"] input[type="date"]', "2026-10-02");
  await click("Card"); await tick();
  expect(starts).toMatchObject([{ businessDate: "2026-10-02", customers: [{ customerId, revision: 0 }] }]);
  await click("Confirm ฿100"); await tick();
  expect(document.body.textContent).toContain("No answer from the server");
  expect(onPaid).not.toHaveBeenCalled();
  await run(actions.updateCustomer({ customerId, expectedRevision: 0, name: "Unseen correction" }));
  await click("Retry"); await tick();
  expect(settles).toHaveLength(2);
  expect(settles[1]).toEqual(settles[0]);
  expect(answers).toMatchObject([{ recorded: { replayed: false }, settled: { status: "settled", replayed: false } }, { recorded: { replayed: true }, settled: { status: "settled", replayed: true } }]);
  expect(onPaid).toHaveBeenCalledOnce();
  expect(current.receiptCustomer?.name).toBe("Somchai Prasert");
  expect(current.payments).toHaveLength(1);
  // The day at the resort, not the time of the tap.
  expect(current.paymentRecord.effectiveAt).toBe(Date.parse("2026-10-02T00:00:00+07:00"));
  expect(current.order.paidAt).toBeGreaterThan(current.paymentRecord.effectiveAt!);
});

it("takes nothing when the customer was edited a moment before the payment started, and pays after another look", async () => {
  const { backend, actions, orderId } = await sale(true);
  let edited = false;
  backend.override(api.pos.commands.oneCallPayment.startAndArm, (async (args: never, next: (args: never) => unknown) => {
    if (!edited) { edited = true; await actions.updateCustomer({ customerId, expectedRevision: 0, name: "Changed profile" }); }
    return next(args);
  }) as never);
  await show(backend, orderId, "card"); await tick();
  expect(document.querySelector('[data-testid="pay-panel"]')?.textContent).toContain("The customer changed. Review the customer and pay again.");
  expect(document.body.textContent).not.toContain("on the terminal");
  expect(current.order.status).toBe("draft");
  const stale = actions.takePayment({ orderId, idempotencyKey: "stale-fixture-01", expectedDue: 10000, expectedRevision: current.order.revision, expectedCustomerRevision: 0, tenders: [{ method: "card", amount: 10000 }] });
  const check = expect(stale).rejects.toThrow("customer changed"); await tick(); await check;
  await click("Card"); await tick();
  await click("Confirm ฿100"); await tick();
  expect(current.receiptCustomer?.name).toBe("Changed profile");
  expect(current.payments).toHaveLength(1);
});

it("amends a wrong tender through the real control while preserving the original printed/shared receipt", async () => {
  const { backend, actions, orderId } = await paidSale(true);
  const originalText = receiptText(current, "Retreat");
  const originalPayments = current.payments;
  const amendment = vi.spyOn(actions, "amendOrderPayment");
  await receipt(backend, orderId);
  const originalPaper = document.querySelector('[aria-label="Receipt"]')!.textContent;
  await correctPayment();
  // The method is a chip: the other three methods, beside what was recorded.
  const panel = document.querySelector<HTMLElement>('[data-testid="correct-payment"]')!;
  expect(panel.textContent).toContain("Method · was Card");
  // Reason is labelled, its chips and own text up front; "Wrong amount typed" joins once an amount changes.
  expect([...panel.querySelectorAll<HTMLButtonElement>('[role="group"] button')].map(b => b.textContent)).toEqual(["Cash", "PromptPay", "Transfer", "Wrong method picked"]);
  expect(panel.querySelector<HTMLInputElement>("#payment-correction-reason")?.closest("details")).toBeNull();
  // Nothing changed yet: the button is a plain, disabled Save.
  expect(button("Save")?.disabled).toBe(true);
  await click("Transfer");
  await click("Wrong method picked");
  await click("Save · Transfer ฿100"); await tick();
  expect(amendment).toHaveBeenCalledOnce();
  expect(amendment.mock.calls[0][0]).toMatchObject({ expectedCorrectionRevision: 0, reason: "Wrong method picked", tenders: [{ method: "transfer", amount: 10000 }] });
  expect(document.querySelector('[aria-label="Receipt"]')!.textContent).toBe(originalPaper);
  expect(document.querySelector('[role="status"]')!.textContent).toBe("Payment corrected · Transfer ฿100");
  expect(document.body.textContent).toContain("Paid by card · corrected");
  await expandHistory("History");
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent === "Payments")!.click());
  expect(document.querySelector('[aria-label="Payment record"]')!.textContent).toContain("Transfer · ฿100 · corrected");
  await show(backend, orderId);
  expect(current.payments).toEqual(originalPayments);
  expect(current.paymentRecord.effectiveAt).toBe(Date.parse("2026-10-01T00:00:00+07:00"));
  expect(receiptText(current, "Retreat")).toBe(originalText);
  expect(current.corrections[0]).toMatchObject({ tendersBefore: [{ method: "card", amount: 10000 }], tendersAfter: [{ method: "transfer", amount: 10000 }], actor: "preview@example.com" });
});

it("retains correction inputs and key on response loss, and preserves original customer when correcting the payer", async () => {
  const { backend, actions, orderId } = await paidSale(true);
  const original = actions.amendOrderPayment;
  const amendment = vi.spyOn(actions, "amendOrderPayment").mockImplementationOnce(async args => { await original(args); throw new Error("Correction response lost"); });
  await receipt(backend, orderId); await correctPayment(); await openMore();
  await input("#corrected-payer", "Anna");
  await act(async () => buttons().find(b => b.textContent?.includes("Anna Schmidt · +49"))!.click());
  await input("#correction-effective", "2026-10-03T08:45");
  await input("#payment-correction-reason", "Correct payer and actual received date");
  await click("Save · Card ฿100"); await tick();
  await run(actions.updateCustomer({ customerId: "fxcust000001" as CustomerId, expectedRevision: 0, name: "Edited after recording" }));
  await click("Retry correction"); await tick();
  expect(amendment.mock.calls[1][0]).toEqual(amendment.mock.calls[0][0]);
  await expect(amendment.mock.results[1].value).resolves.toMatchObject({ replayed: true });
  await show(backend, orderId);
  expect(current.receiptCustomer?.name).toBe("Somchai Prasert");
  expect(current.paymentRecord.customer?.name).toBe("Anna Schmidt");
  expect(current.paymentRecord.effectiveAt).toBe(Date.parse("2026-10-03T01:45:00Z"));
  expect(current.corrections).toHaveLength(1);
});

it("says Saving… while the first correction save runs, and offers Retry only after it fails", async () => {
  const { backend, actions, orderId } = await paidSale(true);
  let fail!: (err: Error) => void;
  vi.spyOn(actions, "amendOrderPayment").mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await receipt(backend, orderId); await correctPayment();
  await click("Transfer");
  await click("Wrong method picked");
  await click("Save · Transfer ฿100");
  expect(button("Saving…")).toBeTruthy();
  expect(button("Saving…").disabled).toBe(true);
  expect(button("Retry correction")).toBeUndefined();
  await act(async () => fail(new Error("Network down")));
  expect(button("Saving…")).toBeUndefined();
  expect(button("Retry correction")).toBeTruthy();
});

it("asks whether money was received with no default, and voids a mistaken entry once, retrying with the same key", async () => {
  const { backend, actions, orderId } = await paidSale();
  // The first answer never arrives (the order stays paid, so the panel stays open on its error).
  const voidEntry = vi.spyOn(actions, "voidUnreceivedOrder").mockRejectedValueOnce(new Error("Connection lost"));
  const voidSale = vi.spyOn(actions, "voidOrder");
  await receipt(backend, orderId); await pickReceiptAction("Void…");
  const yes = document.querySelector<HTMLButtonElement>('[data-void-choice="received"]')!;
  const no = () => document.querySelector<HTMLButtonElement>('[data-void-choice="unreceived"]')!;
  expect(document.body.textContent).toContain("Money received?");
  expect(yes.textContent).toBe("YesNo refund sent");
  expect(no().textContent).toBe("NoEntered by mistake");
  // No default: neither runs without a reason.
  expect(yes.disabled).toBe(true); expect(no().disabled).toBe(true);
  await click("Duplicate sale");
  expect(no().disabled).toBe(false);
  await act(async () => no().click()); await hold(voidHold()); await tick();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Connection lost");
  // The attempt is frozen: the reason can't change and Yes can't run on top of it.
  expect(document.querySelector<HTMLInputElement>("#void-reason")!.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[data-void-choice="received"]')!.disabled).toBe(true);
  await hold(voidHold()); await tick();
  expect(voidEntry).toHaveBeenCalledTimes(2);
  expect(voidEntry.mock.calls[1][0]).toEqual(voidEntry.mock.calls[0][0]);
  expect(voidEntry.mock.calls[0][0]).toMatchObject({ expectedCorrectionRevision: 0, reason: "Duplicate sale" });
  expect(voidSale).not.toHaveBeenCalled();
  expect(document.querySelector('[data-testid="receipt-void-status"]')!.textContent).toContain("Entered by mistake · no money was received, no refund sent");
  await show(backend, orderId);
  expect(current.order.status).toBe("void"); expect(current.payments).toHaveLength(1); expect(current.paymentRecord.voidUnreceived).toBe(true);
});

it("Void… · Yes voids the sale through pos.voidOrder, which takes no attempt key", async () => {
  const { backend, actions, orderId } = await paidSale();
  const voidSale = vi.spyOn(actions, "voidOrder");
  const voidEntry = vi.spyOn(actions, "voidUnreceivedOrder");
  await receipt(backend, orderId); await pickReceiptAction("Void…");
  await click("Wrong guest");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-void-choice="received"]')!.click()); await hold(voidHold()); await tick();
  expect(voidSale).toHaveBeenCalledExactlyOnceWith({ orderId, reason: "Wrong guest" });
  expect(voidEntry).not.toHaveBeenCalled();
  await show(backend, orderId);
  expect(current.order.status).toBe("void"); expect(current.paymentRecord.voidUnreceived).toBeFalsy();
});

it("shows imported booking refunds with amount, actor and effective/recorded dates without presenting a send action", async () => {
  const orderId = "fxbill000002" as OrderId;
  const backend = await createFixtureBackend({ recordedRefunds: [{ sourceType: "booking", orderId: orderId, _id: "refund-1" as Id<"bookingRefunds">, bookingId: "fxbkg000001" as Id<"bookings">, amount: 5000, currency: "THB", method: "transfer", reason: "Returned overpayment", effectiveAt: Date.parse("2026-10-30T00:00:00Z"), recordedAt: Date.now(), recordedBy: "cashier@example.com" }] });
  await run(backend.useActions().takePayment({ orderId, idempotencyKey: "refund-view-01", expectedDue: 78000, expectedRevision: 2, expectedCustomerRevision: 0, tenders: [{ method: "card", amount: 78000 }] }));
  await receipt(backend, orderId);
  const text = document.querySelector('[aria-label="Recorded refunds"]')!.textContent;
  expect(text).toContain("Recorded · ฿50 · transfer"); expect(text).toContain("cashier@example.com"); expect(text).toContain("Effective"); expect(text).toContain("Recorded");
  expect(document.querySelector('[aria-label="Recorded refunds"]')!.querySelector("button")).toBeNull();
});

it("shows paginated readable item history, cleared contents, actor and dates from actual fixture edits", async () => {
  const { backend, actions, orderId } = await sale();
  for (let i = 0; i < 25; i++) await run(actions.addItem({ orderId, item: { kind: "extra", name: `Item ${i}`, price: 1000 } }));
  await run(actions.clearOrder({ orderId }));
  await act(async () => root.render(provide(backend, createElement(OrderHistory, { orderId }))));
  await expandHistory("History");
  expect(document.querySelector('[aria-label="Order history"]')!.textContent).toContain("Before · removed contents");
  expect(document.body.textContent).toContain("Item 24"); expect(document.body.textContent).toContain("preview@example.com");
  expect(document.body.textContent).toContain("Effective"); expect(document.body.textContent).toContain("Recorded"); expect(document.body.textContent).not.toContain('"unitPrice"');
  expect(button("Load older order changes")).toBeTruthy();
  await click("Load older order changes");
  expect(button("Load older order changes")).toBeUndefined();
  expect(document.body.textContent).toContain("Item: Tea");
  const loaded = document.querySelector('[aria-label="Order history"]')!.textContent;
  await act(async () => { const details = document.querySelector('details')!; details.open = false; details.dispatchEvent(new Event('toggle')); });
  await expandHistory("History");
  expect(document.querySelector('[aria-label="Order history"]')!.textContent).toBe(loaded);
  expect(button("Load older order changes")).toBeUndefined();
});

it("recovers order history errors and displays loading, empty and continuation states", async () => {
  const { backend, orderId } = await sale();
  let fail = true;
  backend.override(api.pos.orders.orderHistory, () => { if (fail) throw new Error("History offline"); return undefined; });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => root.render(provide(backend, createElement(OrderHistoryList, { orderId }))));
  expect(document.body.textContent).toContain("Couldn't load order history");
  fail = false; await click("Try again");
  expect(document.querySelector('[aria-label="Loading order history"]')).toBeTruthy();
  backend.override(api.pos.orders.orderHistory, () => pageOf([]));
  await act(async () => root.render(provide(backend, createElement(OrderHistoryList, { orderId }))));
  expect(document.body.textContent).toContain("No recorded item changes");
  // A first page with more after it; the next page is still loading.
  const pages = vi.fn((args: { paginationOpts: { cursor: string | null } }) => (args.paginationOpts.cursor === null ? pageOf([], { isDone: false, continueCursor: "next" }) : undefined));
  backend.override(api.pos.orders.orderHistory, (args) => pages(args));
  await act(async () => root.render(provide(backend, createElement(OrderHistoryList, { orderId: "other" as OrderId }))));
  await click("Load older order changes");
  expect(pages).toHaveBeenLastCalledWith(expect.objectContaining({ paginationOpts: expect.objectContaining({ cursor: "next", numItems: 20 }) }));
  expect(button("Loading older changes…").disabled).toBe(true);
});

it("parses received dates independently of the device timezone and rejects invalid dates", () => {
  const at = Date.parse("2026-10-01T03:45:00Z");
  expect(paymentDateInput(at)).toBe("2026-10-01T10:45"); expect(paymentDateValue("2026-10-01T10:45")).toBe(at);
  expect(paymentDateValue("2026-10-01T30:90")).toBeNull(); expect(paymentDateValue("")).toBeNull();
});

it("locks correction controls during a pending write and prevents duplicate submissions", async () => {
  const { backend, actions, orderId } = await paidSale();
  let done!: (value: { sequence: number; replayed: boolean }) => void;
  const amendment = vi.spyOn(actions, "amendOrderPayment").mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
  await receipt(backend, orderId); await correctPayment();
  await click("Cash");
  await click("Wrong method picked");
  await click("Save · Cash ฿100");
  // The toolbar's Close waits for the write.
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Close Correct payment"]')!.disabled).toBe(true);
  expect(document.querySelector("#payment-correction-reason")?.closest("fieldset")?.disabled).toBe(true);
  await act(async () => document.querySelector('[data-testid="correct-payment"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(amendment).toHaveBeenCalledOnce();
  await act(async () => done({ sequence: 1, replayed: false }));
  expect(document.querySelector('[data-testid="correct-payment"]')).toBeNull();
  expect(document.querySelector('[aria-label="More receipt actions"]')).toBeTruthy();
});

it("reopens only the fixture order’s proven linked payment on a mistaken entry and preserves the online deposit", async () => {
  const backend = await createFixtureBackend(); const actions = backend.useActions();
  const { orderId } = await run(actions.openOrderFor({ bookingId: "fxbkg000001" as NonNullable<Parameters<typeof actions.openOrderFor>[0]["bookingId"]> }));
  await show(backend, orderId);
  expect(current.totals.due).toBe(2600000);
  await run(actions.takePayment({ orderId, idempotencyKey: "stay-paid-fixture", expectedDue: 2600000, expectedRevision: current.order.revision, tenders: [{ method: "card", amount: 2600000 }] }));
  await run(actions.voidUnreceivedOrder({ orderId, idempotencyKey: "stay-void-fixture", expectedCorrectionRevision: 0, reason: "Mistaken entry; no money received" }));
  const replacement = await run(actions.openOrderFor({ bookingId: "fxbkg000001" as NonNullable<Parameters<typeof actions.openOrderFor>[0]["bookingId"]> }));
  await show(backend, replacement.orderId);
  expect(current.totals).toMatchObject({ deposit: 1000000, due: 2600000, total: 3600000 });
});

function ReceiptWithConfirm(props: ReceiptProps<typeof ReceiptView>) { return createElement(ConfirmProvider, null, createElement(ReceiptView, props)); }
