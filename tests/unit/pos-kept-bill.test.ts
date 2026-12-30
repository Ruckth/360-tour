// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminCheckoutPage from "@/components/checkout/AdminCheckoutPage";
import { forgetBill, forgetTab } from "@/components/checkout/kept-bill";
import { resetTabKey } from "@/components/checkout/pay-desk-tab";
// Loaded late by the page; here first, so the test waits for the page and not for the compiler.
import "@/components/checkout/RefundsToPayList";

/*
 * Checkout comes back to the bill this tab was on. The page, the browser's storage and the clock are real; the router,
 * the sign-in and the server's yes or no are set here. `at.states` is each order as the server has it: unpaid unless said.
 */

type View = {
  orderId: string | null; notice?: string; findReceipt?: boolean; onFindStarted: () => void; onFindClosed: () => void;
  onOrderChange: (id: string | null) => void; onPaid: (id: string) => void; onUnpaid: (id: string | null) => void;
};
const at = vi.hoisted(() => ({
  params: new URLSearchParams(), replace: vi.fn(), who: { sessionId: "session-a", userId: "user-a" },
  answer: { status: "success", data: true } as { status: string; data?: boolean }, asked: [] as unknown[], view: null as View | null,
  states: {} as Record<string, string>, shown: [] as unknown[], screens: [] as string[], tabKey: null as Promise<void> | null,
  refunds: { status: "pending" } as { status: string; data?: unknown }, payout: null as { orderId: string; onClose: () => void } | null,
}));

vi.mock("@clerk/tanstack-react-start", () => ({ useAuth: () => at.who }));
vi.mock("@/platform/navigation", () => {
  const router = { replace: at.replace, push: vi.fn() };
  return { useRouter: () => router, useSearchParams: () => at.params };
});
vi.mock("@/shared/convex/use-query-status", () => ({
  useQueryStatus: (_query: unknown, args: unknown) => { if (args === "skip") return { status: "pending" }; if (!("orderId" in (args as object))) return at.refunds; at.asked.push(args); return at.answer; },
}));
vi.mock("@/components/admin/lazy-return-items", () => ({ LazyReturnItems: (props: { orderId: string; onClose: () => void }) => { at.payout = props; return createElement("p", null, `Payout ${props.orderId}`); } }));
vi.mock("@/components/checkout/checkout-actions", () => { const actions = { openOrderFor: vi.fn(() => new Promise(() => {})) }; return { useCheckoutActions: () => actions }; });
vi.mock("@/components/admin/useShowOrderOnDisplay", () => ({ useShowOrderOnDisplay: (orderId: unknown) => { at.shown.push(orderId); return { error: null, retry: () => undefined }; } }));
vi.mock("@/components/checkout/CheckoutView", () => ({
  CheckoutView: (props: View) => {
    at.view = props;
    at.screens.push(props.orderId ?? "new");
    const { orderId, onPaid, onUnpaid } = props;
    const state = orderId ? at.states[orderId] ?? "unpaid" : null;
    useEffect(() => { onUnpaid(state === "unpaid" ? orderId : null); if (state === "paid") onPaid(orderId!); }, [state, orderId, onPaid, onUnpaid]);
    return createElement("p", null, `Bill ${orderId ?? "new"}${props.notice ? ` · ${props.notice}` : ""}`);
  },
}));
vi.mock("@/components/checkout/pay-desk-tab", async (original) => {
  const real = await original<typeof import("@/components/checkout/pay-desk-tab")>();
  return { ...real, claimTabKey: async () => { await at.tabKey; return await real.claimTabKey(); } };
});

const BILL = "k17order0000001", OLD = "k17orderpaid0001";
const OPENING = "Opening the bill you were on";
let root: Root;
const text = () => document.body.textContent ?? "";
/** Until this holds: what it waits for loads and claims a lock in its own time, whatever the clock here says. */
const until = async (holds: () => boolean) => {
  for (let i = 0; i < 200 && !holds(); i++) await act(async () => { await new Promise((resolve) => { setImmediate(resolve); }); });
  expect(holds(), text()).toBe(true);
};
/** Checkout is past asking: a bill, or a new order. */
const settled = () => until(() => reopened() || text().startsWith("Bill"));
const start = async (query = "") => {
  at.params = new URLSearchParams(query);
  await act(async () => root.render(createElement(AdminCheckoutPage)));
};
const go = async (query = "") => { await start(query); await settled(); };
/** Another page of the app: Checkout is gone, this tab and its page stay. */
const leave = async () => { await act(async () => root.unmount()); root = createRoot(document.body.appendChild(document.createElement("div"))); };
/** The tab was reloaded: storage stays, and this page has to claim its key again. */
const reload = async () => { await leave(); forgetTab(); };
const reopened = () => at.replace.mock.calls.some(([href]) => href === `/admin/checkout?order=${BILL}`);

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  sessionStorage.clear();
  localStorage.clear();
  localStorage.setItem("checkout.tillId", "till-a");
  resetTabKey();
  forgetTab();
  forgetBill();
  Object.assign(at, { states: {}, shown: [], screens: [], tabKey: null, who: { sessionId: "session-a", userId: "user-a" }, answer: { status: "success", data: true }, asked: [], view: null, refunds: { status: "pending" }, payout: null });
  at.replace.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await go(`order=${BILL}`);
  await until(() => Boolean(JSON.parse(sessionStorage.getItem("checkout.bill") ?? "{}").tab));
  at.replace.mockReset();
  at.shown = [];
  at.screens = [];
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
    await start();
    await until(() => text() === "Bill new");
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

  it("shows nothing to tap while no answer comes, and after some seconds starts clean and says so", async () => {
    at.answer = { status: "pending" };
    await leave();
    await start();
    await until(() => at.asked.length > 0);
    expect(text()).toContain(OPENING);
    expect(document.querySelector("button")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(text()).toMatch(/^Bill new · .*didn’t open.*Orders/);
    // Said once: the next order, or a tap on New order, is past it.
    await act(async () => at.view!.onOrderChange(null));
    expect(text()).toBe("Bill new");
  });

  it("keeps the bill on screen when Checkout itself is tapped", async () => {
    await go();
    expect(text()).toBe(`Bill ${BILL}`);
    expect(reopened()).toBe(true);
    expect(at.asked).toEqual([]);
  });

  it("starts clean after a sale for one customer", async () => {
    await leave();
    await go("customer=k17customer001");
    await leave();
    await go();
    expect(reopened()).toBe(false);
  });

  it("keeps the unpaid bill while old paid, void and discarded orders are looked at", async () => {
    at.states = { [OLD]: "paid", k17ordervoid0001: "void", k17orderdiscard1: "discarded" };
    for (const id of Object.keys(at.states)) await go(`order=${id}`);
    await leave();
    at.replace.mockReset();
    await go();
    expect(reopened()).toBe(true);
  });

  it("keeps no bill before it is known to be unpaid", async () => {
    at.states = { [OLD]: "loading" };
    await go(`order=${OLD}`);
    expect(JSON.parse(sessionStorage.getItem("checkout.bill")!).orderId).toBe(BILL);
  });

  it("brings the bill back once Find receipt is closed, from another page and over the bill itself", async () => {
    for (const from of ["another page", "the bill"]) {
      if (from === "another page") await leave();
      else await go(`order=${BILL}`);
      at.replace.mockReset();
      at.shown = [];
      await start("find=receipt");
      await start();
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(reopened(), from).toBe(false);
      expect(text()).toBe(from === "the bill" ? `Bill ${BILL}` : "Bill new");
      expect(at.shown).not.toContain(null);
      await act(async () => at.view!.onFindClosed());
      await until(reopened);
    }
  });

  describe("Refunds to pay, opened from Today", () => {
    const TO_PAY = { status: "success", data: { more: false, rows: [{ returnId: "return-1", orderId: "k17orderreturn01", title: "Order #7", receiptNumber: 7, amount: 240000, methods: [{ method: "cash", amount: 240000 }], dueAt: Date.now() }] } };
    /** The address without `?refunds=1`, once the page asked for it. */
    const closed = async () => {
      await until(() => at.replace.mock.calls.some(([href]) => href === "/admin/checkout"));
      await start();
    };
    beforeEach(async () => { await leave(); at.replace.mockReset(); window.history.replaceState(null, "", "/admin/checkout?refunds=1"); });
    afterEach(() => window.history.replaceState(null, "", "/"));

    it("keeps the bill through the list and the payout, starts no new order beneath, and brings the bill back at the end", async () => {
      at.refunds = TO_PAY;
      await start("refunds=1");
      await until(() => text().includes("Soonest first"));
      await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] li button')][0].click());
      await closed();
      await until(() => text().includes("Payout k17orderreturn01"));
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(text()).toContain("Payout k17orderreturn01");
      expect(reopened()).toBe(false);
      await act(async () => at.payout!.onClose());
      await until(reopened);
      expect(at.screens).toEqual([]);
      expect(at.shown.every((id) => id === undefined)).toBe(true);
    });

    it("brings the bill back when the list is closed", async () => {
      at.refunds = TO_PAY;
      await start("refunds=1");
      await until(() => text().includes("Soonest first"));
      expect(reopened()).toBe(false);
      await act(async () => { document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
      await closed();
      await until(reopened);
    });

    it("brings the bill back when the list doesn't come", async () => {
      await start("refunds=1");
      expect(at.screens).toEqual([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      await closed();
      await until(reopened);
    });
  });

  it("after a reload shows no new order and no welcome until the bill is there", async () => {
    let held!: () => void;
    at.tabKey = new Promise((resolve) => { held = resolve; });
    await reload();
    await start();
    expect(text()).toContain(OPENING);
    expect(document.querySelector("button")).toBeNull();
    held();
    await until(reopened);
    expect(at.screens).toEqual([]);
    expect(at.shown.every((id) => id === undefined)).toBe(true);
  });

  it("starts clean and says so when this tab's key never comes", async () => {
    at.tabKey = new Promise(() => {});
    await reload();
    await start();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(text()).toContain("didn’t open");
  });

  it("starts clean at once, and says so, when that code does not load", async () => {
    at.tabKey = Promise.reject(new Error("offline"));
    at.tabKey.catch(() => {});
    await reload();
    await start();
    await until(() => text().startsWith("Bill new"));
    expect(text()).toContain("didn’t open");
  });
});
