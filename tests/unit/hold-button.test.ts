// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OrderId } from "@/components/checkout/types";
import { HoldButton, type HoldButtonCopy } from "@/components/ui/hold-button";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { FixtureProvider } from "../support/convex-client";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import { withCommerceMessages } from "../support/commerce-intl";
import { hold, holdKey } from "../support/hold";
import { pickReceiptAction } from "./receipt-menu";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";

/* Hold to void · a 1 s hold confirms voids and refunds once; letting go early does nothing. */

let root: Root;
const copy: HoldButtonCopy = { hint: "Hold for 1 s.", holding: "Keep holding", seconds: (s) => `${s} s`, busy: "Voiding…", done: "Voided.", fallback: "Confirm without holding" };
const tick = (ms = 200) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const holdButton = () => document.querySelector<HTMLButtonElement>("[data-hold]")!;
const status = () => document.querySelector('[role="status"]')!;
/** The line under the button: the announced phase and, while held, the visual countdown beside it. */
const hint = () => status().parentElement!.textContent;
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (text: string) => buttons().find((b) => b.textContent?.trim() === text);
const click = (text: string) => act(async () => { expect(button(text), text).toBeTruthy(); button(text)!.click(); });
const show = (props: Partial<ComponentProps<typeof HoldButton>> & { onConfirm: ComponentProps<typeof HoldButton>["onConfirm"] }) =>
  act(async () => root.render(createElement(HoldButton, { "data-hold": "", label: "Hold to void ฿100", doneLabel: "Payment voided", copy, ...props })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-01T09:12:34Z"));
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("does nothing while disabled", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm, disabled: true });
  expect(holdButton().disabled).toBe(true);
  await hold(holdButton(), 1500);
  await holdKey(holdButton(), 1500);
  expect(confirm).not.toHaveBeenCalled();
});

it("letting go before 1 s cancels: nothing confirms and the hint comes back", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  expect(holdButton().getAttribute("aria-describedby")).toBeTruthy();
  await act(async () => { holdButton().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 })); });
  await tick(400);
  // The label never changes while held; the countdown is under it.
  expect(holdButton().textContent).toBe("Hold to void ฿100Hold to void ฿100");
  expect(hint()).toBe("Keep holding · 0.6 s");
  // Only the phase is announced, not every tenth of a second.
  expect(status().textContent).toBe("Keep holding");
  await act(async () => { holdButton().dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1 })); });
  await tick(2000);
  expect(confirm).not.toHaveBeenCalled();
  expect(hint()).toBe("Hold for 1 s.");
  await holdKey(holdButton(), 900, "Enter");
  await tick(2000);
  expect(confirm).not.toHaveBeenCalled();
});

it("a full pointer hold confirms exactly once and shows the result", async () => {
  const confirm = vi.fn(async () => true);
  await show({ onConfirm: confirm });
  await hold(holdButton(), 3000);
  await hold(holdButton());
  expect(confirm).toHaveBeenCalledTimes(1);
  // Still focusable, so focus never drops to the page.
  expect(holdButton().disabled).toBe(false);
  expect(holdButton().getAttribute("aria-disabled")).toBe("true");
  expect(holdButton().textContent).toContain("Payment voided");
  expect(hint()).toBe("Voided.");
});

it("a full keyboard hold confirms once, however often the key repeats", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  await holdKey(holdButton(), 2500);
  expect(confirm).toHaveBeenCalledTimes(1);
  // Enter's own activation never fires a confirm.
  await act(async () => holdButton().click());
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("resets when the action fails, so it can be held again", async () => {
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await show({ onConfirm: confirm });
  await hold(holdButton());
  expect(holdButton().disabled).toBe(false);
  expect(hint()).toBe("Hold for 1 s.");
  await holdKey(holdButton(), 1000, "Enter");
  expect(confirm).toHaveBeenCalledTimes(2);
});

it("becoming disabled during the hold cancels it at once", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  await act(async () => { holdButton().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 })); });
  await tick(500);
  await show({ onConfirm: confirm, disabled: true });
  expect(hint()).toBe("Hold for 1 s.");
  await show({ onConfirm: confirm });
  await tick(1000);
  expect(confirm).not.toHaveBeenCalled();
});

it("a new resetKey cancels a running hold without remounting; while idle it changes nothing", async () => {
  const first = vi.fn(() => true);
  const second = vi.fn(() => true);
  await show({ onConfirm: first, resetKey: "฿100" });
  const live = status();
  await show({ onConfirm: first, resetKey: "฿10" });
  await pointer("pointerdown");
  await tick(500);
  await show({ onConfirm: second, resetKey: "฿50" });
  expect(hint()).toBe("Hold for 1 s.");
  await tick(1000);
  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
  // The live region stays the same node, so typing never makes a screen reader re-announce it.
  expect(status()).toBe(live);
  await pointer("pointerup");
  await hold(holdButton());
  // It confirms what was on screen when the hold completed.
  expect(second).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
});

it("a confirm that throws, even synchronously, resets so it can be held again", async () => {
  const confirm = vi.fn((): boolean => { throw new Error("boom"); });
  await show({ onConfirm: confirm });
  await hold(holdButton());
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(holdButton().hasAttribute("aria-disabled")).toBe(false);
  expect(hint()).toBe("Hold for 1 s.");
});

it("Space or Enter with a modifier never starts a hold", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  for (const mod of ["altKey", "ctrlKey", "metaKey"]) {
    await act(async () => { holdButton().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", [mod]: true, bubbles: true, cancelable: true })); });
    await tick(1500);
  }
  expect(confirm).not.toHaveBeenCalled();
  expect(hint()).toBe("Hold for 1 s.");
});

const pointer = (type: string, init: PointerEventInit = {}) => act(async () => { holdButton().dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, ...init })); });
const press = (type: "keydown" | "keyup", key = " ") => act(async () => { holdButton().dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true })); });

it.each(["pointercancel", "lostpointercapture"])("%s cancels the hold", async (type) => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  await pointer("pointerdown");
  await tick(500);
  await pointer(type);
  await tick(2000);
  expect(confirm).not.toHaveBeenCalled();
  expect(hint()).toBe("Hold for 1 s.");
});

it("sliding off the button cancels; a small wobble doesn't", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  vi.spyOn(holdButton(), "getBoundingClientRect").mockReturnValue(new DOMRect(-100, -6, 300, 48));
  await pointer("pointerdown", { clientX: 0, clientY: 0 });
  await tick(300);
  await pointer("pointermove", { clientX: 20, clientY: 0 });
  await tick(2000);
  expect(confirm).not.toHaveBeenCalled();
  await pointer("pointerup");
  // Leaving the box cancels even within the drift allowance.
  await pointer("pointerdown", { clientX: 0, clientY: 36 });
  await pointer("pointermove", { clientX: 0, clientY: 44 });
  await tick(2000);
  expect(confirm).not.toHaveBeenCalled();
  await pointer("pointerup");
  await pointer("pointerdown", { clientX: 0, clientY: 0 });
  await pointer("pointermove", { clientX: 4, clientY: 3 });
  await tick(1000);
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("the window losing focus or the page hiding cancels the hold", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  await pointer("pointerdown");
  await tick(500);
  await act(async () => { window.dispatchEvent(new Event("blur")); });
  await tick(2000);
  expect(confirm).not.toHaveBeenCalled();
  await pointer("pointerup");
  await press("keydown");
  await tick(500);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await tick(2000);
  expect(confirm).not.toHaveBeenCalled();
  expect(hint()).toBe("Hold for 1 s.");
});

it("unmounting during a hold confirms nothing", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  await pointer("pointerdown");
  await tick(500);
  await act(async () => root.render(null));
  await tick(2000);
  expect(confirm).not.toHaveBeenCalled();
});

it("keyboard and pointer together still confirm once", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  await press("keydown");
  await tick(300);
  await pointer("pointerdown");
  await tick(700);
  await pointer("pointerup");
  await press("keyup");
  await tick(2000);
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("with reduced motion the fill steps, and the hold still takes 1 s", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches: query.includes("reduce"), media: query } as MediaQueryList));
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  const fill = () => holdButton().firstElementChild as HTMLElement;
  await pointer("pointerdown");
  expect(fill().style.transitionTimingFunction).toBe("steps(5, end)");
  await tick(900);
  expect(confirm).not.toHaveBeenCalled();
  await pointer("pointerup");
  // Letting go jumps back too.
  expect(fill().style.transitionDuration).toBe("0ms");
  await holdKey(holdButton(), 1000);
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("moving the mouse during a keyboard hold doesn't cancel it", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  await press("keydown");
  await tick(300);
  await pointer("pointermove", { clientX: 200, clientY: 200 });
  await pointer("pointerup");
  await tick(700);
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("a second finger neither cancels nor restarts the hold", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  vi.spyOn(holdButton(), "getBoundingClientRect").mockReturnValue(new DOMRect(-100, -6, 300, 48));
  await pointer("pointerdown", { pointerId: 1, clientX: 0, clientY: 0 });
  await tick(400);
  await pointer("pointerdown", { pointerId: 2, clientX: 50, clientY: 0 });
  await pointer("pointermove", { pointerId: 2, clientX: 90, clientY: 0 });
  await pointer("pointerup", { pointerId: 2 });
  await pointer("pointercancel", { pointerId: 2 });
  // The first finger hasn't moved: its 1 s still runs from its own press.
  await pointer("pointermove", { pointerId: 1, clientX: 2, clientY: 0 });
  await tick(599);
  expect(confirm).not.toHaveBeenCalled();
  await tick(1);
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("letting go once the request is running leaves it running", async () => {
  let settle!: (ok: boolean) => void;
  const confirm = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve; }));
  await show({ onConfirm: confirm });
  await pointer("pointerdown");
  await tick(1000);
  await pointer("pointerup");
  expect(hint()).toBe("Voiding…");
  await act(async () => settle(true));
  expect(hint()).toBe("Voided.");
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("a plain click does nothing", async () => {
  const confirm = vi.fn(() => true);
  await show({ onConfirm: confirm });
  await act(async () => holdButton().click());
  await tick(2000);
  expect(confirm).not.toHaveBeenCalled();
});

/* The receipt's Void… and Refund. */

const receiptOf = (backend: CheckoutFixture, orderId: OrderId) =>
  createElement(FixtureProvider, { backend }, createElement(ConfirmProvider, null, createElement(ReceiptView, { orderId, onNewSale: () => {}, onOpenOrder: () => {} })));
const provide = (backend: CheckoutFixture, orderId: OrderId, access?: StaffAccessView) =>
  act(async () => root.render(access ? createElement(StaffAccessProvider, { access }, receiptOf(backend, orderId)) : receiptOf(backend, orderId)));
/** A cashier whose rules let them refund and void directly. */
const cashier: StaffAccessView = {
  email: "mint@example.com", role: "cashier", pendingInvitation: null, companyScope: false, branches: [], marketingInvitation: null, marketingRole: null,
  cashierRules: { ...DEFAULT_CASHIER_RULES, refund: "cashier", voidPaidSale: "cashier", paymentFix: "cashier" },
  capabilities: { checkout: true, approve: false, operations: false, manageTeam: false, settings: false, bookings: false, services: false, customers: false, orders: false, chats: false, properties: false, roster: false, reports: false, marketing: false },
};
const managerNeeded = () => Object.assign(new Error("Needs a manager"), { data: { code: "NEEDS_APPROVAL" } });
async function paidReceipt(access?: StaffAccessView) {
  const backend = await createFixtureBackend();
  const actions = backend.useActions();
  const added = actions.addItem({ item: { kind: "extra", name: "Tea", price: 10000 } }); await tick();
  const { orderId } = await added;
  const paid = actions.settleOrder({ orderId, idempotencyKey: "hold-paid-0001", expectedDue: 10000, expectedRevision: 1, tenders: [{ method: "card", amount: 10000 }] }); await tick();
  await paid;
  await provide(backend, orderId, access);
  return { actions, orderId };
}
const voidHold = () => document.querySelector<HTMLButtonElement>("[data-void-hold]")!;
const refundHold = () => document.querySelector<HTMLButtonElement>("[data-refund-hold]")!;
const answer = (choice: "received" | "unreceived") => document.querySelector<HTMLButtonElement>(`[data-void-choice="${choice}"]`)!;

it("Void… holds only after a reason and an answer; letting go early voids nothing", async () => {
  const { actions, orderId } = await paidReceipt();
  const voidSale = vi.spyOn(actions, "voidOrder");
  await pickReceiptAction("Void…");
  expect(voidHold().disabled).toBe(true);
  expect(voidHold().getAttribute("aria-describedby")).toBeTruthy();
  await click("Wrong guest");
  expect(voidHold().disabled).toBe(true);
  // An answer picks; it no longer voids on its own.
  await act(async () => answer("received").click());
  expect(answer("received").getAttribute("aria-pressed")).toBe("true");
  expect(voidSale).not.toHaveBeenCalled();
  expect(voidHold().disabled).toBe(false);
  await hold(voidHold(), 700); await tick(2000);
  expect(voidSale).not.toHaveBeenCalled();
  await hold(voidHold()); await tick();
  expect(voidSale).toHaveBeenCalledExactlyOnceWith({ orderId, reason: "Wrong guest" });
});

it("Void… · the label says what is missing, and a new answer mid-hold starts over", async () => {
  const { actions, orderId } = await paidReceipt();
  const voidSale = vi.spyOn(actions, "voidOrder");
  const voidEntry = vi.spyOn(actions, "voidUnreceivedOrder");
  await pickReceiptAction("Void…");
  expect(voidHold().textContent).toBe("Pick a reason first");
  await click("Duplicate sale");
  expect(voidHold().textContent).toBe("Choose an answer first");
  await act(async () => answer("received").click());
  expect(voidHold().textContent).toContain("Hold to void ฿100");
  await act(async () => { voidHold().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 })); });
  await tick(600);
  // Another finger changes the answer: the running hold is dropped.
  await act(async () => answer("unreceived").click());
  await tick(1000);
  expect(voidSale).not.toHaveBeenCalled();
  expect(voidEntry).not.toHaveBeenCalled();
  await hold(voidHold()); await tick();
  expect(voidSale).not.toHaveBeenCalled();
  expect(voidEntry.mock.calls[0][0]).toMatchObject({ orderId, reason: "Duplicate sale" });
});

it("Void… · Confirm without holding keeps the answer and swaps the hold for a plain Void", async () => {
  const { actions, orderId } = await paidReceipt();
  const voidSale = vi.spyOn(actions, "voidOrder");
  const voidEntry = vi.spyOn(actions, "voidUnreceivedOrder");
  await pickReceiptAction("Void…");
  // With a reason and an answer set, focus must still go to the heading, not Void.
  await click("Duplicate sale");
  await act(async () => answer("received").click());
  await click("Confirm without holding");
  expect(document.activeElement?.id).toBe("void-title");
  expect(voidHold()).toBeNull();
  const plain = () => document.querySelector<HTMLButtonElement>("[data-void-confirm]")!;
  expect(plain().textContent).toBe("Void ฿100");
  // An answer still only picks; it never voids on its own.
  await act(async () => answer("unreceived").click()); await tick();
  expect(answer("unreceived").getAttribute("aria-pressed")).toBe("true");
  expect(answer("received").getAttribute("aria-pressed")).toBe("false");
  expect(voidSale).not.toHaveBeenCalled();
  expect(voidEntry).not.toHaveBeenCalled();
  // A held Enter's repeats never press Void.
  const repeat = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
  await act(async () => { plain().dispatchEvent(repeat); });
  expect(repeat.defaultPrevented).toBe(true);
  await act(async () => plain().click()); await tick();
  expect(voidSale).not.toHaveBeenCalled();
  expect(voidEntry).toHaveBeenCalledTimes(1);
  expect(voidEntry.mock.calls[0][0]).toMatchObject({ orderId, reason: "Duplicate sale" });
});

it("Refund holds only after an amount and a reason, and records once", async () => {
  const { actions } = await paidReceipt();
  const refund = vi.spyOn(actions, "refundLine");
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Refund Tea"]')!.click());
  expect(refundHold().disabled).toBe(true);
  await click("All");
  expect(refundHold().disabled).toBe(true);
  await click("Wrong charge");
  expect(refundHold().disabled).toBe(false);
  expect(refundHold().textContent).toContain("Hold to refund ฿100");
  await holdKey(refundHold(), 500); await tick(2000);
  expect(refund).not.toHaveBeenCalled();
  await holdKey(refundHold(), 1200); await tick();
  expect(refund).toHaveBeenCalledTimes(1);
  expect(refund.mock.calls[0][0]).toMatchObject({ amount: 10000, reason: "Wrong charge" });
});

it("Refund · Confirm without holding opens the plain Record step", async () => {
  const { actions } = await paidReceipt();
  const refund = vi.spyOn(actions, "refundLine");
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Refund Tea"]')!.click());
  // Ready to record: focus must still go to the heading, not Record.
  await click("All");
  await click("Wrong charge");
  await click("Confirm without holding");
  expect(refundHold()).toBeNull();
  expect(document.activeElement?.textContent).toBe("Refund");
  // A held Enter's repeats never press Record.
  const repeat = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
  await act(async () => { button("Record refund ฿100")!.dispatchEvent(repeat); });
  expect(repeat.defaultPrevented).toBe(true);
  expect(refund).not.toHaveBeenCalled();
  await click("Record refund ฿100"); await tick();
  expect(refund).toHaveBeenCalledTimes(1);
});

it("Refund · a new amount mid-hold starts over and records only the new amount", async () => {
  const { actions } = await paidReceipt();
  const refund = vi.spyOn(actions, "refundLine");
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Refund Tea"]')!.click());
  await click("All");
  await click("Wrong charge");
  await act(async () => { refundHold().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 })); });
  await tick(600);
  await click("Half");
  await tick(1000);
  expect(refund).not.toHaveBeenCalled();
  expect(refundHold().textContent).toContain("Hold to refund ฿50");
  await hold(refundHold()); await tick();
  expect(refund).toHaveBeenCalledTimes(1);
  expect(refund.mock.calls[0][0]).toMatchObject({ amount: 5000 });
});

it("Refund · when a refusal swaps the hold for a request, focus moves to the error", async () => {
  const { actions } = await paidReceipt(cashier);
  vi.spyOn(actions, "refundLine").mockRejectedValueOnce(managerNeeded());
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Refund Tea"]')!.click());
  await click("All");
  await click("Wrong charge");
  await act(async () => refundHold().focus());
  await holdKey(refundHold()); await tick();
  expect(refundHold()).toBeNull();
  expect(document.activeElement?.getAttribute("role")).toBe("alert");
  expect(document.activeElement?.textContent).toBe("This needs a manager. Send it as a request.");
});

it("Void… · when a refusal disables the hold, focus moves to the error", async () => {
  const { actions } = await paidReceipt(cashier);
  vi.spyOn(actions, "voidOrder").mockRejectedValueOnce(managerNeeded());
  await pickReceiptAction("Void…");
  await click("Wrong guest");
  await act(async () => answer("received").click());
  await act(async () => voidHold().focus());
  await holdKey(voidHold()); await tick();
  expect(voidHold().disabled).toBe(true);
  expect(answer("received").textContent).toContain("ask a manager");
  expect(document.activeElement?.getAttribute("role")).toBe("alert");
});
