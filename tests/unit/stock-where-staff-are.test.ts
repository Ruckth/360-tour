// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import commerce from "../../messages/commerce/en.json";

/* Today's Stock line and the Stock results in admin Search: what shows for whom, and what never gets in the way. */

const mocks = vi.hoisted(() => ({ calls: [] as string[], answer: undefined as unknown, low: null as unknown }));
function read(name: string, args: unknown) {
  if (args === "skip") return undefined;
  mocks.calls.push(name);
  return name.endsWith(":lowStock") ? mocks.low : mocks.answer;
}
vi.mock("convex/react", () => ({
  useQueries: (requests: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: unknown }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, request]) => [key, read(getFunctionName(request.query), request.args)])),
}));
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));
vi.mock("@/components/admin/branch/branch-context", () => ({ useAdminBranch: () => ({ current: { id: "branch_1", name: "Beach spa", state: "active" } }) }));

import { StaffAccessProvider } from "@/components/admin/staff-access";
import { StockSearchResults } from "@/components/admin/StockSearchResults";
import { TodayStockLine } from "@/components/admin/TodayStockLine";
import { staffAccessFor } from "./admin-shell-convex";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  mocks.calls = [];
  mocks.answer = undefined;
  mocks.low = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const words = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
/** `holds`: sign-in says this person has a stock role at the branch the page works at. */
const show = (node: ReactNode, role: "owner" | "manager" | "cashier" = "manager", holds = false) => act(async () => root.render(
  createElement(IntlProvider, words,
    createElement(StaffAccessProvider, { access: { ...staffAccessFor(role), ...(holds ? { stockBranchIds: ["branch_1" as Id<"branches">] } : {}) } }, node))));
/** The room held while the answer loads. */
const held = () => host.querySelector('[aria-hidden="true"]');
const line = () => createElement(TodayStockLine, { today: "2026-12-22" });
const links = () => [...host.querySelectorAll("a")].map(a => [a.textContent, a.getAttribute("href")]);

describe("Today's Stock line", () => {
  it("shows each job as a link to where it is done", async () => {
    mocks.answer = {
      deliveriesDue: { count: 1, more: false, orderId: "order_1" }, transfersArriving: { count: 9, more: true },
      requestsToApprove: { count: 2, more: false },
    };
    mocks.low = { unknown: true };
    await show(line(), "manager", true);
    expect(links()).toEqual([
      ["1 delivery due", "/admin/stock/purchasing/orders/order_1?receive=1"],
      ["9+ transfers arriving", "/admin/stock/expansion?view=transfers&direction=destination&status=inTransit"],
      ["2 requests to approve", "/admin/stock/purchasing?tab=requests&requestFilter=awaiting_approval"],
      ["Check low stock", "/admin/stock/balances?view=low-stock"],
    ]);
    mocks.low = { count: 3, more: false };
    await show(line(), "manager", true);
    expect(links().at(-1)).toEqual(["3 items low on stock", "/admin/stock/balances?view=low-stock"]);
  });

  it("waits for both reads, so a late job never pushes a link away from under a finger", async () => {
    mocks.low = undefined;
    mocks.answer = { recount: { count: 2, more: false } };
    await show(line(), "manager", true);
    expect(held()).not.toBeNull();
    expect(links()).toEqual([]);
    mocks.low = { count: 1, more: false };
    await show(line(), "manager", true);
    expect(links()).toHaveLength(2);
  });

  it("puts the most urgent jobs first, and deliveries for someone else last", async () => {
    const two = { count: 2, more: false };
    mocks.answer = {
      recount: two, requestsToOrder: two, deliveriesDue: two, heldDeliveries: two,
      countsToReview: two, requestsToApprove: two, transfersArriving: two, expiredLots: two,
    };
    mocks.low = two;
    const opens = () => links().map(([, href]) => href!.replace("/admin/stock/", ""));
    const order = [
      "purchasing?tab=orders&orderFilter=due", "balances?job=expired", "expansion?view=transfers&direction=destination&status=inTransit",
      "purchasing?tab=requests&requestFilter=awaiting_approval", "counts", "purchasing?tab=holds&holdStatus=open",
      "purchasing?tab=requests&requestFilter=approved", "balances?view=low-stock", "balances?view=recount&job=count",
    ];
    await show(line(), "manager", true);
    expect(opens()).toEqual(order);
    mocks.answer = { ...(mocks.answer as object), deliveriesDue: { ...two, theirs: true } };
    await show(line(), "manager", true);
    expect(opens()).toEqual([...order.slice(1), order[0]]);
  });

  it("doesn't ask for low stock without a stock role there, and doesn't wait for it", async () => {
    mocks.low = undefined;
    mocks.answer = { countsToReview: { count: 1, more: false } };
    await show(line(), "owner");
    expect(links()).toHaveLength(1);
    await show(line(), "manager");
    expect(mocks.calls.filter((name) => name.endsWith(":lowStock"))).toEqual([]);
    await show(line(), "manager", true);
    expect(mocks.calls.filter((name) => name.endsWith(":lowStock"))).not.toEqual([]);
  });

  it("promises no receiving on deliveries someone else has to receive", async () => {
    mocks.answer = { deliveriesDue: { count: 2, more: false, theirs: true } };
    await show(line());
    expect(links()).toEqual([["2 deliveries due, for another receiver", "/admin/stock/purchasing?tab=orders&orderFilter=due"]]);
  });

  it("holds one row while a stock person's first answer loads, then only if the line showed last time", async () => {
    await show(line(), "manager", true);
    const room = held()!.className;
    mocks.answer = { recount: { count: 2, more: false }, expiredLots: { count: 1, more: false } };
    await show(line(), "manager", true);
    // The same height as the room that was held, whatever comes.
    for (const height of room.split(" ")) expect(host.querySelector("nav > div")!.classList).toContain(height);
    mocks.answer = {};
    await show(line(), "manager", true);
    expect(host.innerHTML).toBe("");
    mocks.answer = undefined;
    await show(line(), "manager", true);
    expect(host.innerHTML).toBe("");
  });

  it("holds no room for someone without a stock role there, before or after the answer", async () => {
    await show(line());
    expect(host.innerHTML).toBe("");
    mocks.answer = {};
    await show(line());
    expect(host.innerHTML).toBe("");
  });

  it("holds room for an owner without a role only once the line showed for them", async () => {
    await show(line(), "owner");
    expect(host.innerHTML).toBe("");
    mocks.answer = { countsToReview: { count: 1, more: false } };
    await show(line(), "owner");
    expect(links()).toHaveLength(1);
    mocks.answer = undefined;
    await show(line(), "owner");
    expect(held()).not.toBeNull();
  });

  it("shows nothing when the read fails", async () => {
    mocks.answer = new Error("unavailable");
    await show(line());
    expect(host.innerHTML).toBe("");
  });

  it("asks nothing for someone who can hold no stock role", async () => {
    await show(line(), "cashier");
    expect(host.innerHTML).toBe("");
    expect(mocks.calls).toEqual([]);
  });
});

describe("Stock results in admin Search", () => {
  const results = () => createElement(StockSearchResults, { text: "robe", onOpen: () => {} });

  it("shows units on hand and on order, and opens Balances on the item", async () => {
    mocks.answer = [
      { variantId: "v1", productName: "Linen robe", label: "Standard", sku: "ROB-019", onHand: 12, onOrder: 6 },
      { variantId: "v2", productName: "Robe hook", label: "Brass", sku: null, onHand: 0, onOrder: 0 },
    ];
    await show(results());
    expect(links()).toEqual([
      ["Linen robe · Standard12 on hand · 6 on order", "/admin/stock/balances?q=ROB-019"],
      ["Robe hook · Brass0 on hand", "/admin/stock/balances?q=Robe+hook"],
    ]);
  });

  it("adds nothing while loading, with no match, or for someone who can hold no stock role", async () => {
    await show(results());
    expect(host.innerHTML).toBe("");
    mocks.answer = [];
    await show(results());
    expect(host.innerHTML).toBe("");
    await show(results(), "cashier");
    expect(mocks.calls.filter(name => name.includes("stockSearch"))).toHaveLength(2);
  });
});
