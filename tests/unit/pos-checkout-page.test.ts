// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminCheckoutPage from "@/components/checkout/AdminCheckoutPage";

const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn(), push: vi.fn(), notice: undefined as string | undefined, orderId: null as string | null, retry: undefined as (() => void) | undefined }));
const openOrderFor = vi.hoisted(() => vi.fn());
/** api.pos.customers.startCustomerBill. */
const startCustomerBill = vi.hoisted(() => vi.fn());
const showOnDisplay = vi.hoisted(() => vi.fn<(orderId: string | null | undefined) => { error: string | null; retry: () => void }>());

vi.mock("convex/react", () => ({ useMutation: () => startCustomerBill }));
vi.mock("@clerk/tanstack-react-start", () => ({ useAuth: () => ({ sessionId: "session-a", userId: "user-a" }) }));

vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  useSearchParams: () => nav.params,
}));
vi.mock("@/components/checkout/convex-backend", () => {
  const actions = { openOrderFor };
  return { convexCheckoutBackend: { useActions: () => actions } };
});
vi.mock("@/components/admin/useShowOrderOnDisplay", () => ({ useShowOrderOnDisplay: showOnDisplay }));
vi.mock("@/components/checkout/CheckoutView", () => ({
  CheckoutView: ({ notice, orderId, onNoticeRetry }: { notice?: string; orderId: string | null; onNoticeRetry?: () => void }) => {
    nav.notice = notice;
    nav.retry = onNoticeRetry;
    nav.orderId = orderId;
    return null;
  },
}));

let root: Root;
const show = (query: string) =>
  act(async () => {
    nav.params = new URLSearchParams(query);
    root.render(createElement(AdminCheckoutPage));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  nav.replace.mockReset();
  openOrderFor.mockReset();
  startCustomerBill.mockReset();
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
    expect(nav.replace).toHaveBeenCalledWith("/admin/checkout?order=order-a");
  });

  it("opens an appointment's order", async () => {
    openOrderFor.mockResolvedValue({ orderId: "order-b" });
    await show("appointment=k17appoint0001");
    expect(openOrderFor).toHaveBeenCalledWith({ appointmentId: "k17appoint0001" });
    expect(nav.replace).toHaveBeenCalledWith("/admin/checkout?order=order-b");
  });

  it("starts or resumes a bill for ?customer= with one attempt key, then switches to ?order=", async () => {
    startCustomerBill.mockResolvedValue({ orderId: "order-c" });
    await show("customer=k17customer001");
    expect(startCustomerBill).toHaveBeenCalledWith({ customerId: "k17customer001", attemptKey: expect.any(String) });
    expect(nav.replace).toHaveBeenCalledWith("/admin/checkout?order=order-c");
  });

  it("drops a customer link's result after leaving the page", async () => {
    let resolve!: (value: { orderId: string }) => void;
    startCustomerBill.mockReturnValue(new Promise((done) => (resolve = done)));
    await show("customer=k17customer001");
    await act(async () => root.unmount());
    await act(async () => resolve({ orderId: "order-c" }));
    expect(nav.replace).not.toHaveBeenCalled();
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });

  it("explains a customer link that can't start an order", async () => {
    startCustomerBill.mockRejectedValue(new Error("Restore this customer before linking to a new order."));
    await show("customer=k17customer001");
    expect(nav.notice).toBe("Restore this customer before linking to a new order.");
    expect(nav.replace).not.toHaveBeenCalled();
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

  it("opens an old ?bill= link as the same order and moves it to ?order=", async () => {
    await show("bill=k17billbbb0001");
    expect(nav.orderId).toBe("k17billbbb0001");
    expect(nav.replace).toHaveBeenCalledWith("/admin/checkout?order=k17billbbb0001");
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
  expect(nav.replace).toHaveBeenCalledWith("/admin/checkout?order=order-retried");
});

it("reopens the same booking after leaving and ignores the earlier attempt", async () => {
  let finishFirst!: (result: { orderId: string }) => void;
  openOrderFor.mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; })).mockResolvedValueOnce({ orderId: "new-attempt" });
  await show("booking=k17booking0001");
  await show("");
  await show("booking=k17booking0001");
  expect(openOrderFor).toHaveBeenCalledTimes(2);
  expect(nav.replace).toHaveBeenLastCalledWith("/admin/checkout?order=new-attempt");
  await act(async () => finishFirst({ orderId: "old-attempt" }));
  expect(nav.replace).toHaveBeenCalledTimes(1);
});

it("shows the order on screen on the customer display, and nothing for a new order", async () => {
  await show("order=k17orderaa0001");
  expect(showOnDisplay).toHaveBeenLastCalledWith("k17orderaa0001");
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
