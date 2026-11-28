// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
// Checkout's ?customer= payer: nothing is written until the first item, which links them.
import { createElement, useEffect, useState, type ComponentProps } from "react";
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
const showPage = (backend: CheckoutBackend, payer: string) =>
  act(async () => root.render(createElement(CheckoutBackendProvider, { backend } as ComponentProps<typeof CheckoutBackendProvider>, createElement(Page, { payer }))));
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
