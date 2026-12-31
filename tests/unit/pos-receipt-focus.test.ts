// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { resetTillAdmission } from "@/components/checkout/pay-desk-backend";
import { resetTabKey } from "@/components/checkout/pay-desk-tab";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { act } from "../support/checkout-act";
import { withCommerceMessages } from "../support/commerce-intl";
import { FixtureProvider } from "../support/convex-client";
import { createPayDeskBackend } from "../support/paydesk-backend";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

/* After a payment the button that took it is gone: the receipt's heading takes the focus and reads out total and change. */

let root: Root;
let desk: Awaited<ReturnType<typeof createPayDeskBackend>>;
const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await vi.advanceTimersByTimeAsync(50); }); };
const tap = async (name: string) => {
  const find = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
  for (let i = 0; i < 20 && !find(); i++) { await act(() => vi.dynamicImportSettled()); await settle(); }
  await act(async () => find()!.click());
  await settle();
};
const show = async (node: ReturnType<typeof createElement>) => {
  await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(ConfirmProvider, null, node))));
  await settle();
};

beforeAll(async () => {
  await Promise.all([import("@/components/checkout/PayDeskPanel"), import("@/components/checkout/PayRecovery"), import("@/components/checkout/PayDeskNotices")]);
});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-12-27T05:00:00Z"));
  localStorage.setItem("checkout.deviceKey", "front-desk-ipad-0000000000000001");
  resetTillAdmission();
  resetTabKey();
  desk = await createPayDeskBackend();
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("focuses the receipt of the bill just paid once, with its total and change, and no other receipt", async () => {
  const orderId = await desk.order([{ name: "Spa oil", price: 60000 }]);
  const onPaid = vi.fn();
  await show(createElement(CheckoutView, { orderId, onOrderChange: vi.fn(), onPaid }));
  await tap("Cash ฿600");
  await tap("฿1,000");
  await tap("Confirm · ฿600 cash received");
  expect(onPaid).toHaveBeenCalledWith(orderId);
  const receipt = (key: string) => show(createElement(ReceiptView, { key, orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() }));
  await receipt("after-payment");
  const heading = document.activeElement!;
  expect(heading.textContent).toContain("Receipt R-");
  const read = heading.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
  expect(read).toContain("฿600");
  expect(read).toContain("Change due ฿400");
  await receipt("opened-again");
  expect(document.activeElement).toBe(document.body);
});
