// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { createElement, type ComponentProps, type ReactElement, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import commerceEn from "../../messages/commerce/en.json";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OrderId, OrderView } from "@/components/checkout/types";
import { FixtureProvider } from "../support/convex-client";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { resetTillAdmission } from "@/components/checkout/pay-desk-backend";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";

/*
 * Staff often reload on the just-paid receipt. The receipt reads commerce access too, so a device that
 * opens there becomes a till, as it does in the checkout workspace, and the next sale can be paid at once.
 */

vi.mock("@/platform/localized-navigation", () => ({ Link: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));

let root: Root;
let view: OrderView | null | undefined;
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
async function run<T>(promise: Promise<T>) { await tick(); return await promise; }
function Probe({ orderId }: { orderId: OrderId }) { const read = useQuery(api.pos.orders.getOrder, { orderId }); useEffect(() => { view = read; }); return null; }
function Copy({ children }: { children: ReactNode }) {
  return createElement(IntlProvider, { locale: "en", timeZone: "Asia/Bangkok", messages: commerceEn } as unknown as ComponentProps<typeof IntlProvider>, children);
}
const show = (backend: CheckoutFixture, child: ReactElement) => act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(Copy, null, createElement(ConfirmProvider, null, child)))));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  resetTillAdmission();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("makes a device that opens on the receipt a till, once", async () => {
  const fixture = await createFixtureBackend();
  const actions = fixture.useActions();
  const { orderId } = await run(actions.addItem({ item: { kind: "extra", name: "Massage", price: 65000 } }));
  await show(fixture, createElement(Probe, { orderId }));
  await run(actions.takePayment({ orderId, expectedRevision: view!.order.revision, expectedDue: 65000, idempotencyKey: "ack-receipt-0001", tenders: [{ method: "card", amount: 65000 }] }));

  const acknowledged: unknown[] = [];
  fixture.override(api.commerce.tills.acknowledge, ((args: unknown, next: (args: never) => unknown) => { acknowledged.push(args); return next(args as never); }) as never);
  await show(fixture, createElement(ReceiptView, { orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() }));
  await tick(); await tick();
  expect(document.querySelector('[aria-label="Receipt"]')).not.toBeNull();
  expect(acknowledged).toEqual([{ deviceKey: localStorage.getItem("checkout.deviceKey") }]);
});
