// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
// Checkout's ?customer= payer: nothing is written until the first item, which links them.
import { createElement, StrictMode, useEffect, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CheckoutBackendProvider, type CheckoutBackend, type CustomerId, type OrderId } from "@/components/checkout/backend";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { createFixtureBackend } from "../support/checkout-backend";

let root: Root;
/** The admin page's URL state: a new order replaces ?customer= with ?order=, so the pending payer goes. */
const shown: { orderId: OrderId | null; payer: string | null } = { orderId: null, payer: null };
function Page({ payer }: { payer: string }) {
  const [state, setState] = useState<{ orderId: OrderId | null; payer: string | null }>({ orderId: null, payer });
  useEffect(() => { Object.assign(shown, state); });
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
  // Said once, in the catalog's banner; the chip and phone bar don't repeat it.
  expect(byLabel("Customer for this sale")!.textContent).not.toContain("Loading customer");
  expect(document.body.textContent!.split("Loading customer…").length - 1).toBe(1);
  // Tiles, extras and products sit in a disabled fieldset, and the catalog says why.
  expect(tile().closest("fieldset")!.disabled).toBe(true);
  expect(byLabel("Catalog")!.textContent).toContain("Loading customer…");
  expect([...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Add booking"))?.disabled).toBe(true);
  // Even a tap that gets through (Enter in search, a stale handler) starts nothing.
  await act(async () => tile().click());
  await settle();
  expect(shown.orderId).toBeNull();
  expect(shown.payer).toBe(customerId);
  gate.closed = false;
  await showPage(gated, customerId);
  await settle();
  expect(tile().closest("fieldset")!.disabled).toBe(false);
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

it("refuses Enter in the catalog search while the payer is checked, saying why", { timeout: 30_000 }, async () => {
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
  expect(document.body.textContent).toContain("Customer is still loading");
});

it("disables Add booking in the phone More menu while the payer is checked", { timeout: 30_000 }, async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
    matches: query.includes("640"), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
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
