// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { RefundDialog } from "@/components/admin/BookingFinancials";

const refund = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useMutation: () => refund, useQuery: () => undefined, useAction: () => vi.fn() }));

const payment = { _id: "p1", origin: "desk", method: "card", status: "recorded", amount: 50_000, refunded: 0, refundable: 50_000, currency: "THB", effectiveAt: Date.UTC(2026, 11, 1) };
const data = (payments: object[]) => ({ revision: 1, payments, refunds: [], money: { net: 50_000, refunded: 0, refundable: 50_000, currency: "THB", refundContext: "cancelled" } });
let root: Root;
const render = (payments: object[]) => act(async () => root.render(createElement(ConfirmProvider, null, createElement(RefundDialog, {
  booking: { _id: "b1" }, data: data(payments), onClose: vi.fn(), quickReasons: false,
} as unknown as ComponentProps<typeof RefundDialog>))));
const button = (text: string) => [...document.querySelectorAll("button")].find((one) => one.textContent?.trim().startsWith(text));
const chosen = () => [...document.querySelectorAll('[role="radio"][aria-checked="true"], [aria-pressed="true"]')].map((one) => one.textContent?.trim());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("a stay refund sent again shows and sends the way it was sent, also when the payment has nothing left by then", async () => {
  refund.mockRejectedValueOnce(new Error("Connection lost")).mockResolvedValueOnce(null);
  await render([payment]);
  expect(chosen()).toEqual(["Card"]);
  await act(async () => {
    const reason = document.getElementById("refund-reason") as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(reason), "value")!.set!.call(reason, "Left early");
    reason.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Record refund")!.click());
  await render([{ ...payment, refunded: 50_000, refundable: 0 }]);
  expect(chosen()).toEqual(["Card"]);
  await act(async () => button("Record refund")!.click());
  expect(refund.mock.calls.map(([sent]) => (sent as { method: string }).method)).toEqual(["card", "card"]);
});
