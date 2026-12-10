// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CheckoutDraftProvider } from "@/components/checkout/CheckoutDrafts";
import { COMMERCE_OFF, type CustomerId, type OrderView } from "@/components/checkout/backend";
import { useCatalog } from "@/components/checkout/CheckoutView";
import { FixtureProvider } from "../support/convex-client";
import type { Id } from "convex/_generated/dataModel";
import { OrderPanel } from "@/components/checkout/OrderPanel";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";

/** Prepaid credit on the order panel (Customers Phase 4c): a top-up for any linked payer, the tender only with payable rows. */
let root: Root;
let backend: CheckoutFixture;
const orderId = "fxbill000002" as OrderView["order"]["_id"];
const alice = "alice" as CustomerId;
const bob = "bob" as CustomerId;
const main = "main" as Id<"branches">;
let credit = { available: 50000, goodwill: 0, merging: false, customerId: alice, branchId: main };
const addCreditTopUp = vi.fn(async () => ({ orderId, lineId: "fxline000009" as OrderView["lines"][number]["_id"] }));

/** The fixture order as `shape` changes it, in the order panel. */
function Harness({ shape }: { shape: (view: OrderView) => OrderView }) {
  const current = useQuery(api.pos.orders.getOrder, { orderId });
  const catalog = useCatalog();
  if (!current) return null;
  const view = shape(current);
  return createElement(OrderPanel, { view, payerCredit: credit, topUp: credit, title: view.order.title, catalog, run: async (task) => { await task(orderId, {}); return true; }, onPaid: () => {} });
}
function render(shape: (view: OrderView) => OrderView) {
  const withCredit = {
    ...backend,
    commerce: { ...COMMERCE_OFF, usePayerCredit: () => credit, useActions: () => ({ ...COMMERCE_OFF.useActions(), addCreditTopUp }) },
  };
  return act(async () => root.render(createElement(FixtureProvider, { backend: withCredit },
    createElement(CheckoutDraftProvider, {} as ComponentProps<typeof CheckoutDraftProvider>, createElement(Harness, { shape })))));
}
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((item) => item.textContent === label);
const useCredit = () => document.querySelector<HTMLInputElement>('[data-testid="use-credit"] input');

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  backend = await createFixtureBackend();
  credit = { available: 50000, goodwill: 0, merging: false, customerId: alice, branchId: main };
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("offers a top-up on an empty order with a payer, without the credit tender", async () => {
  await render((base) => ({ ...base, order: { ...base.order, customerId: "alice" }, lines: [], totals: { ...base.totals, subtotal: 0, total: 0, due: 0, vat: 0 } }) as unknown as OrderView);
  expect(text()).toContain("No items yet");
  expect(button("Add credit for this guest")).toBeDefined();
  expect(useCredit()).toBeNull();
  await act(async () => button("Add credit for this guest")!.click());
  const input = document.querySelector<HTMLInputElement>('[data-testid="add-credit"] input')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setter.call(input, "1000"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => button("Add")!.click());
  expect(addCreditTopUp).toHaveBeenCalledWith({ orderId, customerId: alice, branchId: main, amount: 100000 });
});

it("shows the credit tender only with payable rows, and resets the choice when the payer changes", async () => {
  const payer = (customerId: string) => (base: OrderView) => ({ ...base, order: { ...base.order, customerId } }) as OrderView;
  await render(payer("alice"));
  expect(useCredit()).not.toBeNull();
  expect(button("Add credit for this guest")).toBeDefined();
  await act(async () => useCredit()!.click());
  expect(useCredit()!.checked).toBe(true);
  // Relinked to Bob: the choice made for Alice's credit doesn't carry over.
  credit = { ...credit, customerId: bob };
  await render(payer("bob"));
  expect(useCredit()!.checked).toBe(false);
  credit = { ...credit, customerId: alice };
  await render(payer("alice"));
  expect(useCredit()!.checked).toBe(false);
  await act(async () => useCredit()!.click());
  credit = { ...credit, branchId: "north" as Id<"branches"> };
  await render(payer("alice"));
  credit = { ...credit, branchId: main };
  await render(payer("alice"));
  expect(useCredit()!.checked).toBe(false);
  // Only a top-up on the bill: credit can't pay it.
  await render((base) => ({ ...payer("alice")(base), lines: [{ ...base.lines[0], kind: "voucher", topUp: true }] }) as unknown as OrderView);
  expect(useCredit()).toBeNull();
  expect(text()).toContain("Credit can't pay for stays, rooms, gift vouchers or credit top-ups.");
  await render(base => ({ ...base, order: { ...base.order, customerId: alice, bookingId: "stay" as Id<"bookings"> } }));
  expect(useCredit()).toBeNull();
  expect(text()).toContain("This bill is linked to a stay.");
});
