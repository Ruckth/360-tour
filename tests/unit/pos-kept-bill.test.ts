// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminCheckoutPage from "@/components/checkout/AdminCheckoutPage";
import { forgetBill } from "@/components/checkout/kept-bill";
import { resetTabKey } from "@/components/checkout/pay-desk-tab";

/*
 * Checkout comes back to the bill this tab was on. The page, the browser's storage and the clock are real; the router,
 * the sign-in and the server's yes or no are set here.
 */

type View = { orderId: string | null; onOrderChange: (id: string | null) => void; onPaid: (id: string) => void };
const at = vi.hoisted(() => ({
  params: new URLSearchParams(), replace: vi.fn(), who: { sessionId: "session-a", userId: "user-a" },
  answer: { status: "success", data: true } as { status: string; data?: boolean }, asked: [] as unknown[], view: null as View | null,
}));

vi.mock("@clerk/tanstack-react-start", () => ({ useAuth: () => at.who }));
vi.mock("@/platform/navigation", () => {
  const router = { replace: at.replace, push: vi.fn() };
  return { useRouter: () => router, useSearchParams: () => at.params };
});
vi.mock("@/shared/convex/use-query-status", () => ({
  useQueryStatus: (_query: unknown, args: unknown) => { if (args === "skip") return { status: "pending" }; at.asked.push(args); return at.answer; },
}));
vi.mock("@/components/checkout/checkout-actions", () => { const actions = { openOrderFor: vi.fn(() => new Promise(() => {})) }; return { useCheckoutActions: () => actions }; });
vi.mock("@/components/admin/useShowOrderOnDisplay", () => ({ useShowOrderOnDisplay: () => ({ error: null, retry: () => undefined }) }));
vi.mock("@/components/checkout/CheckoutView", () => ({ CheckoutView: (props: View) => { at.view = props; return createElement("p", null, `Bill ${props.orderId ?? "new"}`); } }));

const BILL = "k17order0000001";
let root: Root;
const text = () => document.body.textContent ?? "";
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(50); });
const go = async (query = "") => {
  at.params = new URLSearchParams(query);
  await act(async () => root.render(createElement(AdminCheckoutPage)));
  await settle();
};
/** Another page of the app: Checkout is gone, this tab and its page stay. */
const leave = async () => { await act(async () => root.unmount()); root = createRoot(document.body.appendChild(document.createElement("div"))); };
const reopened = () => at.replace.mock.calls.some(([href]) => href === `/admin/checkout?order=${BILL}`);

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  sessionStorage.clear();
  localStorage.clear();
  localStorage.setItem("checkout.tillId", "till-a");
  resetTabKey();
  forgetBill();
  Object.assign(at, { who: { sessionId: "session-a", userId: "user-a" }, answer: { status: "success", data: true }, asked: [], view: null });
  at.replace.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await go(`order=${BILL}`);
  at.replace.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Checkout after a look at another page", () => {
  it("comes back to the bill this tab was on, after asking the server for this till and tab", async () => {
    await leave();
    await go();
    expect(reopened()).toBe(true);
    expect(at.asked[0]).toMatchObject({ orderId: BILL, tillId: "till-a", tabKey: expect.any(String) });
  });

  it("starts clean when the server says no: paid, discarded, or somebody else is paying", async () => {
    at.answer = { status: "success", data: false };
    await leave();
    await go();
    expect(reopened()).toBe(false);
    expect(text()).toBe("Bill new");
    at.answer = { status: "success", data: true };
    await leave();
    await go();
    expect(reopened()).toBe(false);
  });

  it("starts clean after New order, and after a bill was paid", async () => {
    for (const end of [() => at.view!.onOrderChange(null), () => at.view!.onPaid(BILL)]) {
      await go(`order=${BILL}`);
      await act(async () => end());
      at.replace.mockReset();
      await leave();
      await go();
      expect(reopened()).toBe(false);
      expect(text()).toBe("Bill new");
      await leave();
    }
  });

  it.each([
    ["another person", () => { at.who = { sessionId: "session-b", userId: "user-b" }; }],
    ["the same person after a sign-out", () => { at.who = { sessionId: "session-b", userId: "user-a" }; }],
    ["another till", () => { localStorage.setItem("checkout.tillId", "till-b"); }],
    ["another tab that copied this one's storage", () => { resetTabKey(); sessionStorage.setItem("checkout.tabKey", "another-tab-key-000000000000"); }],
    ["30 minutes without a touch", () => { vi.setSystemTime(Date.now() + 30 * 60_000); }],
  ])("starts clean for %s", async (_who, change) => {
    await leave();
    change();
    await go();
    expect(reopened()).toBe(false);
    expect(text()).toBe("Bill new");
  });

  it("counts the half hour from the last touch at Checkout", async () => {
    vi.setSystemTime(Date.now() + 29 * 60_000);
    window.dispatchEvent(new Event("pointerdown"));
    await leave();
    vi.setSystemTime(Date.now() + 29 * 60_000);
    await go();
    expect(reopened()).toBe(true);
  });

  it("offers New order while no answer comes", async () => {
    at.answer = { status: "pending" };
    await leave();
    await go();
    expect(text()).toContain("Opening the bill you were on");
    await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "New order")!.click());
    expect(text()).toBe("Bill new");
  });

  it("keeps the bill on screen when Checkout itself is tapped", async () => {
    await go();
    expect(text()).toBe(`Bill ${BILL}`);
    expect(reopened()).toBe(true);
    expect(at.asked).toEqual([]);
  });

  it("leaves a receipt search and a sale for one customer alone", async () => {
    await leave();
    await go("find=receipt");
    await go();
    expect(reopened()).toBe(false);
    await leave();
    await go("customer=k17customer001");
    await leave();
    await go();
    expect(reopened()).toBe(false);
  });
});
