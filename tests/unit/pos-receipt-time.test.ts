// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import type { ComponentProps as ReceiptProps } from "react";
import { createElement, type ReactElement, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withCommerceMessages } from "../support/commerce-intl";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { OrderId, OrderView } from "@/components/checkout/types";
import { FixtureProvider } from "../support/convex-client";
import { orderTime, receiptText } from "@/components/checkout/checkout-ui";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import type { Id } from "convex/_generated/dataModel";
import { ReceiptView } from "@/components/checkout/ReceiptView";

/** H1-08: receipts and the Orders list show resort (Bangkok) time on a device set to another zone. */

vi.mock("@/platform/localized-navigation", () => ({ Link: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));

const deviceZone = process.env.TZ;
// A manager's laptop left on UTC. Bangkok is UTC+7 all year.
beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  process.env.TZ = deviceZone;
});

let root: Root;
let view: OrderView | null | undefined;
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
async function run<T>(promise: Promise<T>) { await tick(); return await promise; }
function Probe({ orderId }: { orderId: OrderId }) { const read = useQuery(api.pos.orders.getOrder, { orderId }); useEffect(() => { view = read; }); return null; }
const show = (backend: CheckoutFixture, child: ReactElement) => act(async () => root.render(createElement(FixtureProvider, { backend }, child)));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("runs on a device whose zone is not Bangkok", () => {
  expect(new Date("2026-11-01T22:30:00Z").getTimezoneOffset()).toBe(0);
  expect(new Date("2026-11-01T22:30:00Z").getHours()).toBe(22);
});

it("prints the receipt, its share text and the void note in Bangkok time", async () => {
  // 05:30 on 2 Nov in Bangkok is still 1 Nov on the device.
  vi.setSystemTime(new Date("2026-11-01T22:30:00Z"));
  const backend = await createFixtureBackend();
  const actions = backend.useActions();
  const { orderId } = await run(actions.addItem({ item: { kind: "extra", name: "Massage", price: 120000 } }));
  await show(backend, createElement(Probe, { orderId }));
  await run(actions.takePayment({ orderId, expectedRevision: view!.order.revision, expectedDue: 120000, idempotencyKey: "tz-receipt-0001", tenders: [{ method: "cash", amount: 120000 }] }));

  await show(backend, createElement(ReceiptWithConfirm, { orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() }));
  expect(document.querySelector('[aria-label="Receipt"]')!.textContent).toContain("Issued 2 Nov 2026, 05:30");

  await show(backend, createElement(Probe, { orderId }));
  expect(receiptText(view!, "Resort").split("\n")).toContain("2 Nov 2026, 05:30");

  vi.setSystemTime(new Date("2026-11-01T22:45:00Z"));
  await run(actions.voidOrder({ orderId, reason: "Wrong guest" }));
  await show(backend, createElement(ReceiptWithConfirm, { orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() }));
  expect(document.body.textContent).toContain(" on 2 Nov, 05:45 · order and receipt numbers stay on record");
});

it("prints a service's planned time and the price of one of several", async () => {
  vi.setSystemTime(new Date("2026-11-01T03:00:00Z"));
  const backend = await createFixtureBackend();
  const actions = backend.useActions();
  const { orderId, lineId } = await run(actions.addItem({ item: { kind: "service", serviceId: "fxsvc000001" as Id<"services"> } }));
  await run(actions.updateLine({ lineId: lineId!, serviceDate: "2026-11-12", serviceTime: "14:30" }));
  await run(actions.addItem({ orderId, item: { kind: "extra", name: "Tea", price: 5000 } }));
  await run(actions.addItem({ orderId, item: { kind: "extra", name: "Tea", price: 5000 } }));
  await show(backend, createElement(Probe, { orderId }));
  await run(actions.takePayment({ orderId, expectedRevision: view!.order.revision, expectedDue: view!.totals.due, idempotencyKey: "tz-receipt-0002", tenders: [{ method: "card", amount: view!.totals.due }] }));
  await show(backend, createElement(ReceiptWithConfirm, { orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() }));
  const receipt = document.querySelector("article.pos-receipt")!.textContent;
  expect(receipt).toContain("Thu 12 Nov 2026, 14:30");
  expect(receipt).toContain("Tea ×2฿100฿50 each");
});

it("lists today's orders by the Bangkok day, with the date on other days", () => {
  const now = Date.parse("2026-11-01T22:50:00Z"); // 05:50 on 2 Nov in Bangkok
  expect(orderTime(Date.parse("2026-11-01T17:30:00Z"), now)).toBe("00:30");
  expect(orderTime(Date.parse("2026-11-01T16:30:00Z"), now)).toBe("1 Nov, 23:30");
});

it("keeps coupon savings and Bangkok issue time together on the receipt and shared text", async () => {
  vi.setSystemTime(new Date("2026-11-01T22:30:00Z"));
  const backend = await createFixtureBackend();
  const actions = backend.useActions();
  const { orderId } = await run(actions.addItem({ item: { kind: "service", serviceId: "fxsvc000001" as Id<"services"> } }));
  await run(actions.addItem({ orderId, item: { kind: "service", serviceId: "fxsvc000007" as Id<"services"> } }));
  await run(actions.applyOrderCoupon({ orderId, code: "DCNT-SPA-500" }));
  await show(backend, createElement(Probe, { orderId }));
  expect(view!.totals).toMatchObject({ total: 130000, coupon: 50000 });
  await run(actions.takePayment({ orderId, expectedRevision: view!.order.revision, expectedDue: 130000, idempotencyKey: "tz-coupon-receipt", tenders: [{ method: "cash", amount: 130000 }] }));
  await show(backend, createElement(ReceiptWithConfirm, { orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() }));
  const receipt = document.querySelector('[aria-label="Receipt"]')!.textContent;
  expect(receipt).toContain("Issued 2 Nov 2026, 05:30");
  expect(receipt).toContain("Coupon DCNT-SPA-500");
  expect(receipt).toContain("1,300");
  await show(backend, createElement(Probe, { orderId }));
  expect(receiptText(view!, "Resort")).toContain("2 Nov 2026, 05:30");
  expect(receiptText(view!, "Resort")).toContain("Coupon DCNT-SPA-500");
});

function ReceiptWithConfirm(props: ReceiptProps<typeof ReceiptView>) { return createElement(ConfirmProvider, null, createElement(ReceiptView, props)); }
