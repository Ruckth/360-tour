// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminCheckoutPage from "@/components/checkout/AdminCheckoutPage";
import { forgetBill } from "@/components/checkout/kept-bill";

const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn(), push: vi.fn(), notice: undefined as string | undefined, orderId: null as string | null, retry: undefined as (() => void) | undefined, payer: undefined as { customerId: string; onClear: () => void } | undefined }));
const openOrderFor = vi.hoisted(() => vi.fn());
const showOnDisplay = vi.hoisted(() => vi.fn<(orderId: string | null | undefined) => { error: string | null; retry: () => void }>());

vi.mock("@/components/checkout/RefundsToPay", () => ({ RefundsToPay: () => null }));
vi.mock("@clerk/tanstack-react-start", () => ({ useAuth: () => ({ sessionId: "session-a", userId: "user-a" }) }));

vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  useSearchParams: () => nav.params,
}));
vi.mock("@/components/checkout/checkout-actions", () => {
  const actions = { openOrderFor };
  return { useCheckoutActions: () => actions };
});
vi.mock("@/components/admin/useShowOrderOnDisplay", () => ({ useShowOrderOnDisplay: showOnDisplay }));
vi.mock("@/components/checkout/CheckoutView", () => ({
  CheckoutView: ({ notice, orderId, onNoticeRetry, pendingPayer }: { notice?: string; orderId: string | null; onNoticeRetry?: () => void; pendingPayer?: { customerId: string; onClear: () => void } }) => {
    nav.payer = pendingPayer;
    nav.notice = notice;
    nav.retry = onNoticeRetry;
    nav.orderId = orderId;
    return null;
  },
}));

/** A late order write is dropped once the router has left checkout. */
const ONLY_ON_CHECKOUT = { onlyWhileOn: "/admin/checkout" };

let root: Root;
const show = (query: string) =>
  act(async () => {
    nav.params = new URLSearchParams(query);
    root.render(createElement(AdminCheckoutPage));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  forgetBill();
  nav.replace.mockReset();
  openOrderFor.mockReset();
  showOnDisplay.mockReset();
  showOnDisplay.mockReturnValue({ error: null, retry: () => undefined });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("checkout page links", () => {
  it("opens the booking's order", async () => {
    openOrderFor.mockResolvedValue({ orderId: "order-a" });
    await show("booking=k17booking0001");
    expect(openOrderFor).toHaveBeenCalledWith({ bookingId: "k17booking0001" });
    expect(nav.replace).toHaveBeenCalledWith("/admin/checkout?order=order-a", ONLY_ON_CHECKOUT);
  });

  it("opens an appointment's order", async () => {
    openOrderFor.mockResolvedValue({ orderId: "order-b" });
    await show("appointment=k17appoint0001");
    expect(openOrderFor).toHaveBeenCalledWith({ appointmentId: "k17appoint0001" });
    expect(nav.replace).toHaveBeenCalledWith("/admin/checkout?order=order-b", ONLY_ON_CHECKOUT);
  });

  it("holds ?customer= as the new sale's payer without writing anything, and clears it to a plain new order", async () => {
    await show("customer=k17customer001");
    expect(openOrderFor).not.toHaveBeenCalled();
    expect(nav.replace).not.toHaveBeenCalled();
    expect(nav.orderId).toBeNull();
    expect(nav.payer?.customerId).toBe("k17customer001");
    await act(async () => nav.payer!.onClear());
    expect(nav.replace).toHaveBeenCalledWith("/admin/checkout");
    await show("order=k17orderbb0001");
    expect(nav.payer).toBeUndefined();
  });

  it("stays on the order the cashier opened while the booking link was still loading (C4-08)", async () => {
    let resolve!: (value: { orderId: string }) => void;
    openOrderFor.mockReturnValue(new Promise((done) => (resolve = done)));
    await show("booking=k17booking0001");
    await show("order=k17orderbb0001");
    await act(async () => resolve({ orderId: "order-a" }));
    expect(nav.replace).not.toHaveBeenCalled();
    expect(nav.orderId).toBe("k17orderbb0001");
  });

  it("drops a refused link's error once another order is opened (K6-01)", async () => {
    openOrderFor.mockRejectedValue(new Error("This booking has nothing left to pay"));
    await show("booking=k17booking0001");
    expect(nav.notice).toBe("This booking has nothing left to pay");
    await show("order=k17orderbb0001");
    expect(nav.notice).toBeUndefined();
  });

  it("opens an old ?bill= link as the same order, leaving the URL to the route's redirect", async () => {
    await show("bill=k17billbbb0001");
    expect(nav.orderId).toBe("k17billbbb0001");
    // The checkout route's beforeLoad moves it to ?order= (start-admin-routes.test.ts); no effect writes it.
    expect(nav.replace).not.toHaveBeenCalled();
    expect(openOrderFor).not.toHaveBeenCalled();
  });
});


it("retries a refused booking link without reloading the page", async () => {
  openOrderFor.mockRejectedValueOnce(new Error("Temporarily unavailable")).mockResolvedValueOnce({ orderId: "order-retried" });
  await show("booking=k17booking0001");
  expect(nav.notice).toBe("Temporarily unavailable");
  expect(openOrderFor).toHaveBeenCalledTimes(1);
  await act(async () => nav.retry!());
  expect(openOrderFor).toHaveBeenCalledTimes(2);
  expect(nav.notice).toBeUndefined();
  expect(nav.replace).toHaveBeenCalledWith("/admin/checkout?order=order-retried", ONLY_ON_CHECKOUT);
});

it("reopens the same booking after leaving and ignores the earlier attempt", async () => {
  let finishFirst!: (result: { orderId: string }) => void;
  openOrderFor.mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; })).mockResolvedValueOnce({ orderId: "new-attempt" });
  await show("booking=k17booking0001");
  await show("");
  await show("booking=k17booking0001");
  expect(openOrderFor).toHaveBeenCalledTimes(2);
  expect(nav.replace).toHaveBeenLastCalledWith("/admin/checkout?order=new-attempt", ONLY_ON_CHECKOUT);
  await act(async () => finishFirst({ orderId: "old-attempt" }));
  expect(nav.replace).toHaveBeenCalledTimes(1);
});

it("shows the order on screen on the customer display, and nothing for a new order", async () => {
  await show("order=k17orderaa0001");
  expect(showOnDisplay).toHaveBeenLastCalledWith("k17orderaa0001");
  // New order, by hand; without it plain Checkout stays on the bill (pos-kept-bill.test.ts).
  forgetBill();
  await show("");
  expect(showOnDisplay).toHaveBeenLastCalledWith(null);
});

it("leaves the customer display alone while a booking link opens, and shows idle if it fails", async () => {
  let fail!: (error: Error) => void;
  openOrderFor.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await show("booking=k17booking0001");
  expect(showOnDisplay).toHaveBeenLastCalledWith(undefined);
  expect(showOnDisplay).not.toHaveBeenCalledWith(null);
  await act(async () => fail(new Error("This booking has nothing left to pay")));
  expect(showOnDisplay).toHaveBeenLastCalledWith(null);
});

it("shows a failed display update in the checkout banner, with a retry", async () => {
  const retry = vi.fn();
  showOnDisplay.mockReturnValue({ error: "The customer display didn't update. Not authorized", retry });
  await show("order=k17orderaa0001");
  expect(nav.notice).toBe("The customer display didn't update. Not authorized");
  await act(async () => nav.retry!());
  expect(retry).toHaveBeenCalled();
});
