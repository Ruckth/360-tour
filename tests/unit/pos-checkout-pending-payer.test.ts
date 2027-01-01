// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
// Checkout's ?customer= payer: nothing is written until the first item, which links them.
import { createElement, StrictMode, useEffect, useState } from "react";
import { resetTillAdmission } from "@/components/checkout/pay-desk-backend";
import { rememberTill } from "@/components/checkout/pay-desk";
import { claimTabKey, resetTabKey } from "@/components/checkout/pay-desk-tab";
import type { Id } from "convex/_generated/dataModel";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CustomerId, OrderId } from "@/components/checkout/types";
import { api } from "convex/_generated/api";
import { FixtureProvider } from "../support/convex-client";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { staffAccessFor } from "./admin-shell-convex";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

let root: Root;
/** The admin page's URL state: a new order replaces ?customer= with ?order=, so the pending payer goes. */
const shown: { orderId: OrderId | null; payer: string | null } = { orderId: null, payer: null };
/** Opens another order from outside the checkout, as browser history or a link would. */
const external: { go?: (orderId: OrderId) => void } = {};
function Page({ payer }: { payer: string }) {
  const [state, setState] = useState<{ orderId: OrderId | null; payer: string | null }>({ orderId: null, payer });
  useEffect(() => { Object.assign(shown, state); external.go = (orderId) => setState({ orderId, payer: null }); });
  return createElement(CheckoutView, {
    orderId: state.orderId,
    onOrderChange: (orderId) => setState({ orderId, payer: null }),
    onPaid: () => {},
    pendingPayer: state.payer ? { customerId: state.payer, onClear: () => setState({ orderId: null, payer: null }) } : undefined,
  });
}
// StrictMode, as the app renders (src/start-app/client.tsx): effects run twice on mount.
const showPage = (backend: CheckoutFixture, payer: string) =>
  act(async () => root.render(createElement(StrictMode, null, createElement(FixtureProvider, { backend }, createElement(Page, { payer })))));
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const tile = () => [...byLabel("Catalog")!.querySelectorAll("button")].find((el) => el.textContent?.includes("Thai massage 60"))!;

/** This staff member may sell prepaid credit. */
function creditOn(backend: CheckoutFixture) {
  backend.override(api.commerce.settings.getAccess, (args, next) => {
    const access = next(args);
    return access && { ...access, canSell: { ...access.canSell, credit: true } };
  });
}

async function setup() {
  const backend = await createFixtureBackend();
  const actions = backend.useActions();
  const created = actions.createCustomer({ name: "Pending Payer" });
  await vi.advanceTimersByTimeAsync(200);
  return { backend, actions, customerId: await created };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  Object.assign(shown, { orderId: null, payer: null });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  resetTillAdmission();
});

it("shows the payer until the first item, then links them to the one order two quick taps make", { timeout: 30_000 }, async () => {
  const { backend, customerId } = await setup();
  await showPage(backend, customerId);
  await settle();
  const chip = byLabel("Customer for this sale")!;
  expect(chip.textContent).toContain("Pending Payer");
  expect(chip.textContent).toContain("Linked when you add the first item");
  // Two taps before the first finishes join the same new order.
  await act(async () => { tile().click(); tile().click(); });
  await settle();
  await settle();
  expect(shown.payer).toBeNull();
  expect(shown.orderId).not.toBeNull();
  expect(byLabel("Customer: Pending Payer. Change customer")).toBeTruthy();
  expect(tile().textContent).toContain("2 on the order");
});

it("opens the top-up form from an empty phone checkout and starts the sale with the profile payer", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({
    matches: query.includes("width <"), media: query, onchange: null, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, dispatchEvent: () => false,
  }));
  const { backend, customerId } = await setup();
  const orderId = "fxbill000002" as OrderId;
  const addCreditTopUp = vi.fn<(args: unknown) => Promise<unknown>>(async () => ({ orderId, lineId: "fxline000009" as Id<"orderLines"> }));
  creditOn(backend);
  backend.override(api.pos.checkoutCredit.addCreditTopUp, (args) => addCreditTopUp(args) as never);
  await showPage(backend, customerId);
  await settle();
  expect(shown.orderId).toBeNull();
  await act(async () => byLabel("Add credit for this guest")!.click());
  const form = document.querySelector<HTMLFormElement>('[role="dialog"] [data-testid="add-credit"]')!;
  expect(form).toBeTruthy();
  const input = form.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "500");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { form.requestSubmit(); form.requestSubmit(); });
  expect(addCreditTopUp).toHaveBeenCalledExactlyOnceWith({ customerId, amount: 50000, branchId: undefined, orderId: undefined });
  expect(shown.orderId).toBe(orderId);
});

it("sells a membership as the first item on a phone checkout opened from a customer profile", async () => {
  vi.setSystemTime(new Date("2026-12-01T16:59:59.000Z"));
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({
    matches: query.includes("width <"), media: query, onchange: null, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, dispatchEvent: () => false,
  }));
  const { backend, customerId } = await setup();
  const orderId = "fxbill000002" as OrderId;
  const planId = "fxmembershipplan" as Id<"membershipPlans">;
  const addMembershipSale = vi.fn<(args: unknown) => Promise<unknown>>(async () => ({ orderId, lineId: "fxline000009" as Id<"orderLines"> }));
  const quote = {
    memberships: [], stale: false, selling: false, merging: false,
    plans: [{ _id: planId, name: "Gold", price: 300000, durationMonths: 12, discountPercent: 1000,
      categories: ["services" as const], benefit: "10% off services", archived: false }],
  };
  const readMembership = vi.fn<(args: unknown) => unknown>(() => quote);
  backend.override(api.pos.memberships.orderMembership, (args) => readMembership(args) as never);
  backend.override(api.pos.memberships.addMembershipSale, (args) => addMembershipSale(args) as never);
  await showPage(backend, customerId);
  await settle();
  expect(shown.orderId).toBeNull();
  expect(addMembershipSale).not.toHaveBeenCalled();
  expect(readMembership).toHaveBeenLastCalledWith({ customerId, resortDate: "2026-12-01" });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(readMembership).toHaveBeenLastCalledWith({ customerId, resortDate: "2026-12-02" });
  await act(async () => byLabel("Sell a membership")!.click());
  const sheet = document.querySelector('[role="dialog"]')!;
  const choose = [...sheet.querySelectorAll("button")].find(button => button.textContent === "Sell a membership")!;
  await act(async () => choose.click());
  const plan = [...sheet.querySelectorAll("button")].find(button => button.textContent?.includes("Gold"))!;
  await act(async () => plan.click());
  expect(addMembershipSale).toHaveBeenCalledExactlyOnceWith({ orderId: undefined, customerId, planId });
  expect(shown.orderId).toBe(orderId);
});

it("shows both membership and credit actions for a linked payer on an empty saved phone order", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({
    matches: query.includes("width <"), media: query, onchange: null, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, dispatchEvent: () => false,
  }));
  const { backend, actions, customerId } = await setup();
  const created = actions.createOrder({ customerId });
  await settle();
  const { orderId } = await created;
  creditOn(backend);
  backend.override(api.pos.checkoutCredit.payerCredit, (args) => args.orderId === orderId
    ? { customerId, branchId: "fxbranch" as Id<"branches">, available: 0, goodwill: 0, merging: false } : null);
  backend.override(api.pos.memberships.orderMembership, (args) => args.orderId === orderId ? {
    memberships: [], stale: false, selling: false, merging: false,
    plans: [{ _id: "fxmembershipplan" as Id<"membershipPlans">, name: "Gold", price: 300000, durationMonths: 12, discountPercent: 1000,
      categories: ["services" as const], benefit: "10% off services", archived: false }],
  } : null);
  await showPage(backend, customerId);
  await act(async () => external.go!(orderId));
  await settle();
  await act(async () => byLabel("Membership and credit")!.click());
  const buttons = [...document.querySelectorAll('[role="dialog"] button')].map(button => button.textContent);
  expect(buttons).toContain("Sell a membership");
  expect(buttons).toContain("Add credit for this guest");
});

it("keeps Remove item available while hiding price changes on membership rows", async () => {
  const { backend, actions, customerId } = await setup();
  const created = actions.addItem({ customerId, item: { kind: "extra", name: "Gold membership", price: 300000 } });
  await settle();
  const { orderId } = await created;
  backend.override(api.pos.orders.getOrder, (args, next) => {
    const order = next(args);
    if (!order || args.orderId !== orderId) return order;
    return { ...order, lines: order.lines.map(line => ({ ...line, membershipPlanId: "fxmembershipplan" as Id<"membershipPlans"> })) };
  });
  await showPage(backend, customerId);
  await act(async () => external.go!(orderId));
  await settle();
  const row = [...document.querySelectorAll("li")].find(item => item.textContent?.includes("Gold membership"))!;
  await act(async () => row.querySelector("button")!.click());
  expect(row.textContent).not.toContain("Discount");
  expect(row.querySelector('[aria-label^="Price"]')).toBeNull();
  const remove = [...row.querySelectorAll("button")].find(button => button.textContent?.includes("Remove item"))!;
  expect(remove).toBeTruthy();
  await act(async () => remove.click());
  await settle();
  expect(document.body.textContent).not.toContain("Gold membership");
});

it("refreshes stale member prices with the owning tab’s credentials during payment Swap", async () => {
  const { backend, actions, customerId } = await setup();
  const created = actions.addItem({ customerId, item: { kind: "extra", name: "Oil", price: 10000 } });
  await settle();
  const { orderId } = await created;
  const tillId = "fx-till-member" as Id<"tills">;
  const attemptId = "fx-attempt-member" as Id<"paymentAttempts">;
  const refreshMemberPrices = vi.fn<(args: unknown) => Promise<unknown>>(async () => null);
  backend.override(api.pos.memberships.refreshMemberPrices, (args) => refreshMemberPrices(args) as never);
  backend.override(api.pos.orders.getOrder, (args, next) => {
    const view = next(args);
    if (!view || args.orderId !== orderId) return view;
    return { ...view, paymentAttempt: {
        _id: attemptId, status: "refused" as const, legs: [], owner: "Till operator", ownerRevision: 0, tillId,
        tillLabel: "Desk", ownerDisplayName: "Till operator", parentAttemptId: undefined, resolution: undefined,
        refusal: { code: "swap_requested", message: "Review the cart after the swap." }, updatedAt: 0, due: 10000, voucherAmount: 0,
      } };
  });
  backend.override(api.pos.memberships.orderMembership, (args) => args.orderId === orderId
    ? { membership: null, memberships: [], plans: [], stale: true, selling: false, merging: false } : null);
  // Another tab's swap, then this tab's own (the resume read names whose it is).
  const elsewhere = { status: "in_progress_elsewhere", owner: "Till operator", ownerDisplayName: "Till operator", ownerRevision: 0, tillId, tillLabel: "Desk" };
  const resumed = { status: "resume", attempt: {
    attemptId, orderId, status: "refused", ownerRevision: 0, owner: "Till operator", ownerDisplayName: "Till operator", tillLabel: "Desk", legs: [], giveBackLegs: [],
    reviewedRequest: { due: 10000, vouchers: [] }, refusal: { code: "swap_requested", message: "Review the cart after the swap." },
  } };
  const resume = (mine: boolean) => backend.override(api.pos.commands.resumePaymentAttempt.resumePaymentAttempt, (args) => (args.orderId === orderId ? (mine ? resumed : elsewhere) : { status: "none" }) as never);
  resume(false);
  // This till is a made-up id: access answers that the device is that till.
  backend.override(api.commerce.settings.getAccess, (args, next) => {
    const access = next(args);
    return access && { ...access, till: { tillId, retired: false } };
  });
  rememberTill(tillId);
  try {
    await showPage(backend, customerId);
    await act(async () => external.go!(orderId));
    await settle();
    const refreshButton = () => [...document.querySelectorAll("button")].find(button => button.textContent === "Update member prices")!;
    expect(refreshButton().disabled).toBe(true);
    resume(true);
    await settle();
    expect(refreshButton().disabled).toBe(false);
    await act(async () => refreshButton().click());
    await settle();
    expect(refreshMemberPrices).toHaveBeenCalledExactlyOnceWith({ orderId, swapOwner: { tillId, tabKey: await claimTabKey() } });
  } finally {
    resetTabKey();
    resetTillAdmission();
    localStorage.removeItem("checkout.tillId");
  }
});

it("drops the payer when staff clear it, so the first item makes an order without them", { timeout: 30_000 }, async () => {
  const { backend, customerId } = await setup();
  await showPage(backend, customerId);
  await settle();
  await act(async () => (byLabel("Remove customer from this sale") as HTMLButtonElement).click());
  expect(byLabel("Customer for this sale")).toBeNull();
  await act(async () => tile().click());
  await settle();
  expect(shown.orderId).not.toBeNull();
  expect(byLabel("Customer")).toBeTruthy();
});

it("explains a payer who can't be linked and still sells without them", { timeout: 30_000 }, async () => {
  const { backend, actions, customerId } = await setup();
  const archiving = actions.setCustomerArchived({ customerId: customerId as CustomerId, archived: true, expectedRevision: 0 });
  await vi.advanceTimersByTimeAsync(200);
  await archiving;
  await showPage(backend, customerId);
  await settle();
  expect(byLabel("Customer for this sale")!.textContent).toContain("Restore this customer");
  await act(async () => tile().click());
  await settle();
  expect(shown.orderId).not.toBeNull();
  expect(byLabel("Customer")).toBeTruthy();
});

it("disables every control that would start the order while the payer is checked, then links them on the next tap", { timeout: 30_000 }, async () => {
  const { backend, customerId } = await setup();
  const gate = { closed: true };
  backend.override(api.pos.customers.payerPreview, (args, next) => (gate.closed ? undefined : next(args)));
  await showPage(backend, customerId);
  await settle();
  // Said once, in the payer chip, which takes no catalog space: the grid doesn't move when it ends.
  expect(byLabel("Customer for this sale")!.textContent).toContain("Loading customer…");
  expect(document.body.textContent!.split("Loading customer…").length - 1).toBe(1);
  expect(byLabel("Catalog")!.textContent).not.toContain("Loading customer");
  // Tiles, extras and products sit in a disabled fieldset.
  expect(tile().closest("fieldset")!.disabled).toBe(true);
  expect([...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Add booking"))?.disabled).toBe(true);
  // Even a tap that gets through (Enter in search, a stale handler) starts nothing, and says why once.
  await act(async () => tile().click());
  await settle();
  expect(shown.orderId).toBeNull();
  expect(shown.payer).toBe(customerId);
  expect(document.body.textContent!.split("Customer is still loading").length - 1).toBe(1);
  gate.closed = false;
  await act(async () => backend.refresh());
  await settle();
  expect(tile().closest("fieldset")!.disabled).toBe(false);
  // The refusal clears itself once the payer is known.
  expect(document.body.textContent).not.toContain("Customer is still loading");
  await act(async () => tile().click());
  await settle();
  await settle();
  expect(shown.orderId).not.toBeNull();
  expect(byLabel("Customer: Pending Payer. Change customer")).toBeTruthy();
});

it("checks the payer again at Bangkok midnight, and yesterday's name goes at once", { timeout: 30_000 }, async () => {
  vi.setSystemTime(new Date("2026-12-23T16:58:30.000Z"));
  const { backend, customerId } = await setup();
  const days: unknown[] = [];
  backend.override(api.pos.customers.payerPreview, (args, next) => {
    days.push(args.seenOn);
    return args.seenOn === "2026-12-24" ? undefined : next(args);
  });
  await showPage(backend, customerId);
  await settle();
  expect(days.at(-1)).toBe("2026-12-23");
  expect(byLabel("Customer for this sale")!.textContent).toContain("Pending Payer");
  await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
  expect(days.at(-1)).toBe("2026-12-24");
  expect(byLabel("Customer for this sale")!.textContent).toContain("Loading customer…");
  expect(document.body.textContent).not.toContain("Pending Payer");
});

it("keeps a write tapped for the payer on its own order when the payer is removed while it saves", { timeout: 30_000 }, async () => {
  const { backend, customerId } = await setup();
  // The first item's save is held, so the payer is removed while it is still in flight.
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  let first = true;
  const linked: string[] = [];
  const actions = backend.useActions(), addItem = actions.addItem;
  vi.spyOn(actions, "addItem").mockImplementation(async (args) => {
    if (first) { first = false; await held; }
    if (args.customerId) linked.push(args.customerId);
    return await addItem(args);
  });
  await showPage(backend, customerId);
  await settle();
  await act(async () => tile().click());
  await act(async () => (byLabel("Remove customer from this sale") as HTMLButtonElement).click());
  await act(async () => tile().click());
  await act(async () => release());
  await settle();
  await settle();
  // The first item went to the payer's own order; the screen shows the second, walk-in order with one item.
  expect(linked).toEqual([customerId]);
  expect(shown.orderId).not.toBeNull();
  expect(byLabel("Customer")).toBeTruthy();
  expect(tile().textContent).toContain("1 on the order");
});

/** The payer check held open, so the sale stays in "Loading customer…". */
function gatedBackend(backend: CheckoutFixture) {
  backend.override(api.pos.customers.payerPreview, () => undefined);
  return backend;
}

it("ignores Enter in the catalog search while the payer is checked: no item, no manager form", { timeout: 30_000 }, async () => {
  const { backend, customerId } = await setup();
  await showPage(gatedBackend(backend), customerId);
  await settle();
  const search = byLabel("Search all items") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Thai massage 60");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  await act(async () => search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await settle();
  expect(shown.orderId).toBeNull();
  expect(document.querySelector("[data-approval-form]")).toBeNull();
  // The chip already says why; nothing else is shown.
  expect(document.body.textContent!.split("Loading customer…").length - 1).toBe(1);
});

it("disables Add booking in the phone More menu while the payer is checked", { timeout: 30_000 }, async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
    matches: /640px|40rem/.test(query), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }));
  const { backend, customerId } = await setup();
  await showPage(gatedBackend(backend), customerId);
  await settle();
  await act(async () => (byLabel("More checkout actions") as HTMLButtonElement).click());
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "Add booking");
  expect(item).toBeDefined();
  expect(item!.getAttribute("aria-disabled") === "true" || item!.hasAttribute("data-disabled")).toBe(true);
});

it("opens a late custom-item approval prompt only on the sale it was asked for", { timeout: 30_000 }, async () => {
  const { backend, customerId } = await setup();
  // A cashier whose custom items are added directly, until the server says this one needs a manager.
  const access = staffAccessFor("cashier");
  const cashier = { ...access, cashierRules: { ...access.cashierRules, customPrice: "cashier" as const } };
  let reject!: () => void;
  const late = () => new Promise<never>((_, fail) => { reject = () => fail(Object.assign(new Error("Needs approval"), { data: { code: "NEEDS_APPROVAL", kind: "customPrice" } })); });
  vi.spyOn(backend.useActions(), "addItem").mockImplementation(late);
  const show = () => act(async () => root.render(createElement(StrictMode, null, createElement(StaffAccessProvider, { access: cashier },
    createElement(FixtureProvider, { backend }, createElement(Page, { payer: customerId }))))));
  const water = async () => {
    const search = byLabel("Search all items") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Coconut water");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    await act(async () => [...byLabel("Catalog")!.querySelectorAll("button")].find((el) => el.textContent?.includes("Coconut water"))!.click());
  };
  const prompt = () => document.querySelector('[role="dialog"]')?.textContent?.includes("Coconut water") ?? false;

  // Same sale: the late answer opens the prompt.
  await show();
  await settle();
  await water();
  await act(async () => reject());
  await settle();
  expect(prompt()).toBe(true);

  // The payer removed while the write is in flight: the late answer belongs to the old sale.
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await show();
  await settle();
  await water();
  await act(async () => (byLabel("Remove customer from this sale") as HTMLButtonElement).click());
  await act(async () => reject());
  await settle();
  expect(prompt()).toBe(false);
});

it("keeps a custom-item request's prompt and error when its write is what creates the order", { timeout: 30_000 }, async () => {
  const { backend, customerId } = await setup();
  // Custom items need a manager: the prompt opens first, and sending it starts the order.
  const access = staffAccessFor("cashier");
  const cashier = { ...access, cashierRules: { ...access.cashierRules, customPrice: "manager" as const } };
  vi.spyOn(backend.useActions(), "createApproval").mockRejectedValue(new Error("Approvals are offline"));
  await act(async () => root.render(createElement(StrictMode, null, createElement(StaffAccessProvider, { access: cashier },
    createElement(FixtureProvider, { backend }, createElement(Page, { payer: customerId }))))));
  await settle();
  const search = byLabel("Search all items") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Coconut water");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  await act(async () => [...byLabel("Catalog")!.querySelectorAll("button")].find((el) => el.textContent?.includes("Coconut water"))!.click());
  const reason = document.querySelector<HTMLTextAreaElement>('[data-approval-form] textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(reason, "Guest asked");
    reason.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>("[data-approval-form] button")].find((b) => b.textContent?.includes("Send"))!.click());
  await settle();
  await settle();
  // The order now exists (the payer became the linked one): the same sale, so the prompt stays with its error.
  expect(shown.orderId).not.toBeNull();
  expect(document.querySelector("[data-approval-form]")?.textContent).toContain("Approvals are offline");
});

it("closes dialogs opened for the pending sale when another order opens from outside, and submits nothing to it", { timeout: 30_000 }, async () => {
  const { backend, actions, customerId } = await setup();
  const made = actions.addItem({ item: { kind: "extra", name: "Other sale", price: 10000 } });
  await vi.advanceTimersByTimeAsync(200);
  const other = (await made).orderId;
  const attach = vi.spyOn(backend.useActions(), "attach");
  await showPage(backend, customerId);
  await settle();
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Add booking"))!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Add a booking");
  await act(async () => external.go!(other));
  await settle();
  expect(document.querySelector('[role="dialog"]')?.textContent ?? "").not.toContain("Add a booking");
  expect(attach).not.toHaveBeenCalled();
});

it("closes the custom-item editor opened for the pending sale when another order opens from outside", { timeout: 30_000 }, async () => {
  const { backend, actions, customerId } = await setup();
  const made = actions.addItem({ item: { kind: "extra", name: "Other sale", price: 10000 } });
  await vi.advanceTimersByTimeAsync(200);
  const other = (await made).orderId;
  const addItem = vi.spyOn(actions, "addItem");
  const createApproval = vi.spyOn(actions, "createApproval");
  await showPage(backend, customerId);
  await settle();
  const search = byLabel("Search all items") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Zz custom");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Add as custom item"))!.click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => external.go!(other));
  await settle();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(addItem).not.toHaveBeenCalled();
  expect(createApproval).not.toHaveBeenCalled();
});

it("keeps an earlier failed save's error when the manager prompt opens", { timeout: 30_000 }, async () => {
  const { backend, customerId } = await setup();
  const access = staffAccessFor("cashier");
  const cashier = { ...access, cashierRules: { ...access.cashierRules, customPrice: "manager" as const } };
  let fail!: () => void;
  const held = new Promise<never>((_, reject) => { fail = () => reject(new Error("Thai massage is off today")); });
  vi.spyOn(backend.useActions(), "addItem").mockReturnValue(held);
  await act(async () => root.render(createElement(StrictMode, null, createElement(StaffAccessProvider, { access: cashier },
    createElement(FixtureProvider, { backend }, createElement(Page, { payer: customerId }))))));
  await settle();
  await act(async () => tile().click());
  const search = byLabel("Search all items") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Coconut water");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  await act(async () => [...byLabel("Catalog")!.querySelectorAll("button")].find((el) => el.textContent?.includes("Coconut water"))!.click());
  expect(document.querySelector("[data-approval-form]")).not.toBeNull();
  await act(async () => fail());
  await settle();
  expect(document.body.textContent).toContain("Thai massage is off today");
});

it("keeps the till when a side read fails: the payer says why, the order stays (A04: 279)", { timeout: 30_000 }, async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { backend, customerId } = await setup();
  const broken = () => { throw new Error("Server Error"); };
  backend.override(api.pos.customers.payerPreview, broken);
  backend.override(api.pos.staffApprovals.forOrder, broken);
  await showPage(backend, customerId);
  await settle();
  expect(byLabel("Customer for this sale")!.textContent).toContain("Couldn't load this customer");
  await act(async () => tile().click());
  await settle();
  await settle();
  expect(shown.orderId).not.toBeNull();
  expect(tile().textContent).toContain("1 on the order");
  expect(document.body.textContent).toContain("Manager requests couldn't load");
});
