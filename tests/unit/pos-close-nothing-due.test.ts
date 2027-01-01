import { act } from "../support/checkout-act";
// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { OrderId } from "@/components/checkout/types";
import { FixtureProvider } from "../support/convex-client";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

let root: Root;
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
const order = () => document.querySelector<HTMLElement>('aside[aria-label="Order"]')!;
const button = (text: string) => [...order().querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
const show = (backend: CheckoutFixture, orderId: OrderId, onPaid: (id: OrderId) => void) =>
  act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(CheckoutView, { orderId, onOrderChange: () => {}, onPaid }))));

beforeAll(async () => {
  // The panel's own files load on the first tap; loaded here so no test waits for them.
  await Promise.all([import("@/components/checkout/PayPanel"), import("@/components/checkout/PayDeskPanel"), import("@/components/checkout/PayDeskNotices"), import("@/components/checkout/pay-desk-attempts"), import("@/components/checkout/pay-desk-tab")]);
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A ฿100 order with a 100% discount: nothing left to pay. */
async function freeOrder() {
  const backend = await createFixtureBackend();
  const actions = backend.useActions();
  const adding = actions.addItem({ item: { kind: "extra", name: "Water", price: 10000 } });
  await settle();
  const { orderId, lineId } = await adding;
  const discounting = actions.updateLine({ lineId, discount: { type: "percent", value: 10000 } });
  await settle();
  await discounting;
  return { backend, actions, orderId };
}

/** Every start and settle the close sends, in order. `fail`: the first of that step is lost, before or after the server saved it. */
function watch(backend: CheckoutFixture, fail?: { step: "start" | "settle"; saved: boolean }) {
  const sent: Record<"start" | "settle", unknown[]> = { start: [], settle: [] };
  const through = (step: "start" | "settle") => async (args: unknown, next: (args: never) => unknown) => {
    const failing = fail?.step === step && sent[step].push(args) === 1;
    if (fail?.step !== step) sent[step].push(args);
    if (failing && !fail.saved) throw new Error("Connection lost");
    const answer = await next(args as never);
    if (failing) throw new Error("Connection lost");
    return answer;
  };
  backend.override(api.pos.commands.startPaymentAttempt.startPaymentAttempt, through("start") as never);
  backend.override(api.pos.commands.settleOrder.settlePaymentAttempt, through("settle") as never);
  return sent;
}
const tap = async (text: string) => { await act(async () => button(text)!.click()); await settle(); };

it("closes an order with nothing due in one tap, with no parts to pay", async () => {
  const { backend, orderId } = await freeOrder();
  const sent = watch(backend);
  const onPaid = vi.fn();
  await show(backend, orderId, onPaid);
  await settle();
  const close = button("Close ฿0")!;
  await act(async () => close.click());
  await act(async () => close.click());
  await settle();
  expect(sent.start).toHaveLength(1);
  expect(sent.start[0]).toMatchObject({ orderId, expectedDue: 0, legs: [], vouchers: [], clientKey: expect.any(String) });
  expect(sent.settle).toHaveLength(1);
  expect(onPaid).toHaveBeenCalledWith(orderId);
});

it("retries a close the server never got with the same key and revision", async () => {
  const { backend, orderId } = await freeOrder();
  const sent = watch(backend, { step: "start", saved: false });
  const onPaid = vi.fn();
  await show(backend, orderId, onPaid);
  await settle();
  await tap("Close ฿0");
  expect(order().textContent).toContain("No answer from the server");
  expect(onPaid).not.toHaveBeenCalled();
  await tap("Retry");
  expect(sent.start).toHaveLength(2);
  expect(sent.start[1]).toEqual(sent.start[0]);
  expect(sent.settle).toHaveLength(1);
  expect(onPaid).toHaveBeenCalledWith(orderId);
});

it("finishes a close whose start was saved but not answered from Resume payment, with no second start", async () => {
  const { backend, orderId } = await freeOrder();
  const sent = watch(backend, { step: "start", saved: true });
  const onPaid = vi.fn();
  await show(backend, orderId, onPaid);
  await settle();
  await tap("Close ฿0");
  expect(onPaid).not.toHaveBeenCalled();
  await tap("Resume payment");
  expect(sent.start).toHaveLength(1);
  expect(sent.settle).toHaveLength(1);
  expect(onPaid).toHaveBeenCalledWith(orderId);
});

it("goes on to the receipt when only the last answer of a close was lost, closing once", async () => {
  const { backend, orderId } = await freeOrder();
  const sent = watch(backend, { step: "settle", saved: true });
  const onPaid = vi.fn();
  await show(backend, orderId, onPaid);
  await settle();
  await tap("Close ฿0");
  expect(sent.settle).toHaveLength(1);
  expect(onPaid).toHaveBeenCalledWith(orderId);
});
