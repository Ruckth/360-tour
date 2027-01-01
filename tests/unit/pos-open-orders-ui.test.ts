import { act } from "../support/checkout-act";
// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import { createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import type { OrderId, OrderRow } from "@/components/checkout/types";
import { FixtureProvider, pageOf } from "../support/convex-client";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import { OpenOrders, OrdersBrowser } from "@/components/checkout/OrderStrip";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

/*
 * P2b: a cashier's Orders is the open orders list (pos.listOpenOrders), one tap per order, plus a
 * small "Order number" for today's receipts. Save & close is gone.
 */

const CASHIER: StaffAccessView = {
  email: "mint@example.com", role: "cashier", pendingInvitation: null, companyScope: false, branches: [], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: false, operations: false, manageTeam: false, settings: false, bookings: false, services: false,
    customers: false, orders: false, chats: false, properties: false, roster: false, reports: false, marketing: false,
  },
};

let root: Root;
const provide = (backend: CheckoutFixture, child: ReturnType<typeof createElement>) =>
  createElement(StaffAccessProvider, { access: CASHIER }, createElement(FixtureProvider, { backend }, child));
const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>("button")];
const button = (text: string, scope?: ParentNode) => buttons(scope).find((el) => el.textContent?.trim() === text);
const list = () => document.querySelector<HTMLElement>('ul[aria-label="Open orders"]');
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });

function row(n: number, extra: Partial<OrderRow> = {}): OrderRow {
  return {
    _id: `bill${n}` as OrderId, orderNumber: n, title: `Order #${n}`, state: "unpaid", itemCount: 2, total: 50000, due: 50000, currency: "THB",
    updatedAt: Date.now() - n, receiptNumber: undefined, customerName: undefined, discarded: undefined, bookingReference: undefined, otherBookings: 0,
    refundedAmountSatang: 0, ...extra,
  } as OrderRow;
}

type PageArgs = { paginationOpts: { cursor: string | null; numItems: number } };
/**
 * The list on a backend whose first open orders page is `rows` (undefined: still loading), with a
 * next page when `more`; that next page never answers, so it stays loading.
 */
async function showList(rows: OrderRow[] | undefined, { more = false, currentId }: { more?: boolean; currentId?: OrderId } = {}) {
  const onOpen = vi.fn();
  const backend = await createFixtureBackend();
  const pages = vi.fn((args: PageArgs) => (args.paginationOpts.cursor === null && rows ? pageOf(rows, { isDone: !more, continueCursor: "next" }) : undefined));
  backend.override(api.pos.orders.listOpenOrders, (args) => pages(args as PageArgs));
  await act(async () => root.render(provide(backend, createElement(OpenOrders, { currentId, onOpen }))));
  return { onOpen, pages };
}
const askedForNextPage = expect.objectContaining({ paginationOpts: expect.objectContaining({ cursor: "next", numItems: 20 }) });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("open orders list", () => {
  it("lets a manager page past orders without returns", async () => {
    const backend = await createFixtureBackend();
    const orders = vi.fn((args: PageArgs & { filter: unknown }) => (args.paginationOpts.cursor === null ? pageOf([], { isDone: false, continueCursor: "next" }) : undefined));
    backend.override(api.pos.orders.listOrders, (args) => orders(args as PageArgs & { filter: unknown }));
    await act(async () => root.render(provide(backend, createElement(OrdersBrowser, { currentId: undefined, onOpen: vi.fn(), filter: "returned" }))));
    expect(orders).toHaveBeenCalledWith(expect.objectContaining({ filter: "returned" }));
    expect(document.body.textContent).toContain("No returns in these orders");
    await act(async () => button("Load more")!.click());
    expect(orders).toHaveBeenLastCalledWith(askedForNextPage);
  });

  it("shows a spinner while the first page loads", async () => {
    await showList(undefined);
    expect(document.querySelector('[role="status"][aria-label="Loading orders"]')).toBeTruthy();
    expect(list()).toBeNull();
    expect(button("Load more")).toBeUndefined();
  });

  it("says so in one short line when there are none", async () => {
    await showList([]);
    expect(list()).toBeNull();
    expect(document.body.textContent).toContain("No open orders.");
    // The receipt lookup stays, for today's paid orders.
    expect(document.querySelector('label[for="order-lookup"]')?.textContent).toBe("Order or receipt number");
  });

  it("lists each order with its available customer and booking identifiers, item count and due, in the order given, and opens one in a tap", async () => {
    const rows = [
      row(1045, { customerName: "Somchai Prasert", bookingReference: "CONF-A", itemCount: 3, due: 78000 }),
      row(1044, { bookingReference: "CONF-B", otherBookings: 1, itemCount: 1, due: 2600000 }),
      row(1043),
    ];
    const { onOpen } = await showList(rows, { currentId: rows[1]._id });
    const items = [...list()!.querySelectorAll("li")];
    expect(items.map((li) => li.querySelector("span span")?.textContent)).toEqual(["Order #1045", "Order #1044Current", "Order #1043"]);
    const visibleLabels = (item: HTMLElement) => [...item.querySelectorAll("span")].filter((span) => !span.children.length).map((span) => span.textContent);
    expect(visibleLabels(items[0])).toEqual(expect.arrayContaining(["Somchai Prasert", "CONF-A", "3 items"]));
    expect(items[0].textContent).toContain("฿780");
    expect(visibleLabels(items[1])).toEqual(expect.arrayContaining(["CONF-B +1", "1 item"]));
    expect(items[1].textContent).toContain("฿26,000");
    expect(items[1].querySelector("button")?.getAttribute("aria-current")).toBe("true");
    expect(items[0].querySelector("button")?.getAttribute("aria-label")).toMatch(/^Order #1045, Somchai Prasert, CONF-A, updated .+, 3 items, ฿780 due$/);
    expect(items[1].querySelector("button")?.getAttribute("aria-label")).toContain("1 item, ฿26,000 due, current order");
    expect(visibleLabels(items[2])).toEqual(expect.arrayContaining(["No customer", "2 items"]));
    expect(button("Load more")).toBeUndefined();

    await act(async () => items[0].querySelector("button")!.click());
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("bill1045");
  });

  it("offers Load more while there are more, and disables it while they load", async () => {
    const { pages } = await showList([row(1050)], { more: true });
    await act(async () => button("Load more")!.click());
    expect(pages).toHaveBeenLastCalledWith(askedForNextPage);

    // The next page is still loading.
    const more = buttons().find((el) => el.textContent?.includes("Load more"))!;
    expect(more.disabled).toBe(true);
    expect(more.querySelector('[aria-label="Loading more orders"]')).toBeTruthy();
  });
});

describe("a cashier's checkout", () => {
  function Page() {
    const [orderId, setOrderId] = useState<OrderId | null>(null);
    return createElement(CheckoutView, { orderId, onOrderChange: setOrderId, onPaid: () => {} });
  }
  const title = () => document.querySelector('[data-testid="order-panel-title"]')?.textContent;

  it("reopens an earlier open order from Orders in one tap, with no Save & close", async () => {
    vi.useFakeTimers();
    const backend = await createFixtureBackend({ staff: { role: "cashier", email: CASHIER.email!, rules: DEFAULT_CASHIER_RULES } });
    await act(async () => root.render(provide(backend, createElement(Page))));
    await act(async () => buttons().find((el) => el.textContent?.trim().startsWith("Foot spa 45"))!.click());
    await settle();
    expect(title()).toBe("Order #1043");
    expect(button("Save & close")).toBeUndefined();

    await act(async () => button("Orders")!.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    // No status filters: those are the managers' Orders.
    expect(button("Paid", dialog)).toBeUndefined();
    const rows = [...list()!.querySelectorAll("li")].map((li) => li.querySelector("span span")?.textContent);
    expect(rows).toEqual(["Order #1043Current", "Order #1042"]);

    await act(async () => buttons(list()!).find((el) => el.textContent?.startsWith("Order #1042"))!.click());
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(title()).toBe("Order #1042");
  }, 30000);
});

describe("bills waiting for money", () => {
  it("come first with what is waited for, the till and who, and only once", async () => {
    const backend = await createFixtureBackend();
    backend.override(api.pos.orders.listOpenOrders, () => pageOf([row(1), row(2)], { isDone: true, continueCursor: "" }));
    backend.override(api.pos.payDesk.waitingBills, () => [
      { orderId: "bill2" as OrderId, title: "Order #2", tillId: "till", tillLabel: "Till AB12", who: "Mint", state: "waiting", method: "promptpay", amount: 120000 },
    ] as never);
    await act(async () => root.render(provide(backend, createElement(OpenOrders, { currentId: undefined, onOpen: vi.fn() }))));
    const waiting = document.querySelector<HTMLElement>('ul[aria-label="Waiting for money"]')!;
    expect(waiting.textContent).toContain("Waiting ฿1,200 PromptPay");
    expect(waiting.textContent).toContain("Till AB12 · Mint");
    expect(document.body.textContent).toContain("Waiting for money · 1");
    expect(list()!.textContent).toContain("Order #1");
    expect(list()!.textContent).not.toContain("Order #2");
  });
});

describe("bills left with only tapped items", () => {
  it("are listed to the cashier who left them, and Keep it opens one again", async () => {
    const backend = await createFixtureBackend();
    const onOpen = vi.fn(), kept: unknown[] = [];
    backend.override(api.pos.orders.notKeptBills, () => [{ ...row(3), items: ["Foot spa"] }] as never);
    backend.override(api.pos.commands.discardOrder.keepBill, (args) => { kept.push(args); return Promise.resolve(null) as never; });
    await act(async () => root.render(provide(backend, createElement(OpenOrders, { currentId: undefined, onOpen }))));
    await act(async () => { await vi.dynamicImportSettled(); });
    const left = document.querySelector<HTMLElement>('ul[aria-label="Not kept today"]')!;
    expect(left.textContent).toContain("Order #3");
    expect(left.textContent).toContain("Foot spa");
    await act(async () => button("Keep it", left)!.click());
    expect(kept).toEqual([{ orderId: row(3)._id }]);
    expect(onOpen).toHaveBeenCalledWith(row(3)._id);
  });
});

describe("paid bills", () => {
  it("asks for yesterday, an exact amount or a name; a cashier's list is today's", async () => {
    const backend = await createFixtureBackend();
    const asked: Record<string, unknown>[] = [];
    backend.override(api.pos.orders.listPaidOrders, (args) => { asked.push(args as Record<string, unknown>); return pageOf([], { isDone: true, continueCursor: "" }); });
    backend.override(api.pos.orders.listOpenOrders, () => pageOf([], { isDone: true, continueCursor: "" }));
    await act(async () => root.render(provide(backend, createElement(OpenOrders, { currentId: undefined, onOpen: vi.fn() }))));
    expect(asked.at(-1)!.date).toMatch(/^\d{4}-\d\d-\d\d$/);
    const box = document.querySelector<HTMLInputElement>('input[aria-label="Find a paid bill by amount or name"]')!;
    const type = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, value);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await type("1,250.50");
    expect(asked.at(-1)).toMatchObject({ amount: 125050 });
    await type("Somchai");
    expect(asked.at(-1)).toMatchObject({ name: "Somchai" });
    const today = asked[0].date as string;
    await act(async () => root.render(provide(backend, createElement(OrdersBrowser, { currentId: undefined, onOpen: vi.fn(), filter: "paid" }))));
    await act(async () => button("Yesterday")!.click());
    expect(asked.at(-1)!.date! < today).toBe(true);
  });
});
