// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
// Checkout's ?customer= payer: nothing is written until the first item, which links them.
import { createElement, StrictMode, useEffect, useState, type ComponentProps } from "react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { payDeskCommerce, resetPinnedAccess, type PayDeskTransport } from "@/components/checkout/pay-desk-backend";
import { rememberTill } from "@/components/checkout/pay-desk";
import { claimTabKey, resetTabKey } from "@/components/checkout/pay-desk-tab";
import type { Id } from "convex/_generated/dataModel";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { COMMERCE_OFF, CheckoutBackendProvider, type CheckoutBackend, type CustomerId, type OrderId } from "@/components/checkout/backend";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { createFixtureBackend } from "../support/checkout-backend";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { staffAccessFor } from "./admin-shell-convex";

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
const showPage = (backend: CheckoutBackend, payer: string) =>
  act(async () => root.render(createElement(StrictMode, null, createElement(CheckoutBackendProvider, { backend } as ComponentProps<typeof CheckoutBackendProvider>, createElement(Page, { payer })))));
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const tile = () => [...byLabel("Catalog")!.querySelectorAll("button")].find((el) => el.textContent?.includes("Thai massage 60"))!;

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
  const addCreditTopUp = vi.fn(async () => ({ orderId, lineId: "fxline000009" as Id<"orderLines"> }));
  const off = COMMERCE_OFF.useAccess()!;
  const commerce = { ...COMMERCE_OFF,
    useAccess: () => ({ ...off, paymentsMode: "attempts" as const, canSell: { ...off.canSell, credit: true } }),
    useActions: () => ({ ...COMMERCE_OFF.useActions(), addCreditTopUp }),
  };
  await showPage({ ...backend, commerce }, customerId);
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
  const addMembershipSale = vi.fn(async () => ({ orderId, lineId: "fxline000009" as Id<"orderLines"> }));
  const quote = {
    memberships: [], stale: false, selling: false, merging: false,
    plans: [{ _id: planId, name: "Gold", price: 300000, durationMonths: 12, discountPercent: 1000,
      categories: ["services" as const], benefit: "10% off services", archived: false }],
  };
  const readMembership = vi.fn((args: unknown) => args === "skip" ? undefined : quote);
  const transport: PayDeskTransport = {
    useQuery: ((ref: FunctionReference<"query">, args: unknown) =>
      getFunctionName(ref) === "pos/memberships:orderMembership" ? readMembership(args) : undefined) as PayDeskTransport["useQuery"],
    useMutation: ((ref: FunctionReference<"mutation">) =>
      getFunctionName(ref) === "pos/memberships:addMembershipSale" ? addMembershipSale : vi.fn()) as PayDeskTransport["useMutation"],
  };
  const commerce = payDeskCommerce(transport);
  await showPage({ ...backend, commerce }, customerId);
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
  const off = COMMERCE_OFF.useAccess()!;
  const commerce = { ...COMMERCE_OFF,
    useAccess: () => ({ ...off, paymentsMode: "attempts" as const, canSell: { ...off.canSell, credit: true } }),
    usePayerCredit: (target: OrderId | null) => target === orderId
      ? { customerId, branchId: "fxbranch" as Id<"branches">, available: 0, goodwill: 0, merging: false } : null,
    useOrderMembership: (target: OrderId | null) => target === orderId ? {
      memberships: [], stale: false, selling: false, merging: false,
      plans: [{ _id: "fxmembershipplan" as Id<"membershipPlans">, name: "Gold", price: 300000, durationMonths: 12, discountPercent: 1000,
        categories: ["services" as const], benefit: "10% off services", archived: false }],
    } : null,
  };
  await showPage({ ...backend, commerce }, customerId);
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
  const decorated: CheckoutBackend = {
    ...backend,
    useOrder: (target, mode) => {
      const order = backend.useOrder(target, mode);
      if (!order || target !== orderId) return order;
      return { ...order, lines: order.lines.map(line => ({ ...line, membershipPlanId: "fxmembershipplan" as Id<"membershipPlans"> })) };
    },
  };
  await showPage(decorated, customerId);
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
  const refreshMemberPrices = vi.fn(async () => null);
  const transport: PayDeskTransport = {
    useQuery: (() => undefined) as PayDeskTransport["useQuery"],
    useMutation: ((ref: FunctionReference<"mutation">) =>
      getFunctionName(ref) === "pos/memberships:refreshMemberPrices" ? refreshMemberPrices : vi.fn()) as PayDeskTransport["useMutation"],
  };
  const ownership = { mine: false };
  const adapter = payDeskCommerce(transport);
  const decorated: CheckoutBackend = {
    ...backend,
    useOrder: (target, mode) => {
      const view = backend.useOrder(target, mode);
      if (!view || target !== orderId) return view;
      return { ...view, paymentAttempt: {
        _id: attemptId, status: "refused", legs: [], owner: "Till operator", ownerRevision: 0, tillId,
        tillLabel: "Desk", ownerDisplayName: "Till operator", parentAttemptId: undefined, resolution: undefined,
        refusal: { code: "swap_requested", message: "Review the cart after the swap." }, updatedAt: 0, due: 10000, voucherAmount: 0,
      } };
    },
    commerce: {
      ...adapter,
      useOrderMembership: (target) => target === orderId
        ? { membership: null, memberships: [], plans: [], stale: true, selling: false, merging: false } : null,
      usePaymentAttempt: (target) => target === orderId ? {
        orderId, attemptId, status: "refused", mine: ownership.mine, ownerRevision: 0, due: 10000, legs: [], vouchers: [],
        refusal: { code: "SERVER", reason: "swap_requested", message: "Review the cart after the swap." },
        recovery: null, startedAt: 0, staffName: "Till operator", tillLabel: "Desk",
      } : null,
    },
  };
  resetPinnedAccess({ mode: "attempts", revision: 0 });
  rememberTill(tillId);
  try {
    await showPage(decorated, customerId);
    await act(async () => external.go!(orderId));
    await settle();
    const refreshButton = () => [...document.querySelectorAll("button")].find(button => button.textContent === "Update member prices")!;
    expect(refreshButton().disabled).toBe(true);
    ownership.mine = true;
    await showPage(decorated, customerId);
    expect(refreshButton().disabled).toBe(false);
    await act(async () => refreshButton().click());
    await settle();
    expect(refreshMemberPrices).toHaveBeenCalledExactlyOnceWith({ orderId, swapOwner: { tillId, tabKey: await claimTabKey() } });
  } finally {
    resetTabKey();
    resetPinnedAccess();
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
  const gated: CheckoutBackend = { ...backend, usePayerPreview: (id) => { const preview = backend.usePayerPreview(id); return gate.closed && id ? undefined : preview; } };
  await showPage(gated, customerId);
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
  await showPage(gated, customerId);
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

it("keeps a write tapped for the payer on its own order when the payer is removed while it saves", { timeout: 30_000 }, async () => {
  const { backend, customerId } = await setup();
  // The first item's save is held, so the payer is removed while it is still in flight.
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  let first = true;
  const linked: string[] = [];
  const slow: CheckoutBackend = { ...backend, useActions: () => {
    const actions = backend.useActions();
    return { ...actions, addItem: async (args) => {
      if (first) { first = false; await held; }
      if (args.customerId) linked.push(args.customerId);
      return await actions.addItem(args);
    } };
  } };
  await showPage(slow, customerId);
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
function gatedBackend(backend: CheckoutBackend) {
  return { ...backend, usePayerPreview: (id: string | null) => { const preview = backend.usePayerPreview(id); return id ? undefined : preview; } } as CheckoutBackend;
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
  const asking: CheckoutBackend = { ...backend, useActions: () => ({ ...backend.useActions(), addItem: late }) };
  const show = () => act(async () => root.render(createElement(StrictMode, null, createElement(StaffAccessProvider, { access: cashier },
    createElement(CheckoutBackendProvider, { backend: asking } as ComponentProps<typeof CheckoutBackendProvider>, createElement(Page, { payer: customerId }))))));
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
  const refusing: CheckoutBackend = { ...backend, useActions: () => ({ ...backend.useActions(), createApproval: async () => { throw new Error("Approvals are offline"); } }) };
  await act(async () => root.render(createElement(StrictMode, null, createElement(StaffAccessProvider, { access: cashier },
    createElement(CheckoutBackendProvider, { backend: refusing } as ComponentProps<typeof CheckoutBackendProvider>, createElement(Page, { payer: customerId }))))));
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
  const attach = vi.fn();
  const watching: CheckoutBackend = { ...backend, useActions: () => ({ ...backend.useActions(), attach }) };
  await showPage(watching, customerId);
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
  const addItem = vi.fn();
  const createApproval = vi.fn();
  const watching: CheckoutBackend = { ...backend, useActions: () => ({ ...backend.useActions(), addItem, createApproval }) };
  await showPage(watching, customerId);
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
  const failing: CheckoutBackend = { ...backend, useActions: () => ({ ...backend.useActions(), addItem: () => held }) };
  await act(async () => root.render(createElement(StrictMode, null, createElement(StaffAccessProvider, { access: cashier },
    createElement(CheckoutBackendProvider, { backend: failing } as ComponentProps<typeof CheckoutBackendProvider>, createElement(Page, { payer: customerId }))))));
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
