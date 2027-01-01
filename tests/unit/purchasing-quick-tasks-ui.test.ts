// @vitest-environment happy-dom
import { resortMidnight } from "convex/shared/time";
import { staffDate } from "@/shared/format/dates";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commerce from "../../messages/commerce/en.json";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { HeldGoodsPanel } from "@/components/stock/HeldGoodsPanel";
import { PurchaseOrderDetailView } from "@/components/stock/PurchaseOrderDetailView";
import { OrderEditorSheet } from "@/components/stock/PurchasingEditorSheets";
import { ReceiveDeliverySheet } from "@/components/stock/ReceiveDeliverySheet";
import { StockPurchasingHubView } from "@/components/stock/StockPurchasingHubView";
import { SupplierReceiptDetailView } from "@/components/stock/SupplierReceiptDetailView";
import type { Href } from "@/platform/href";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

// Stock › Purchasing quick tasks: from the row to the last button, and what each of them must refuse.
const convex = vi.hoisted(() => ({
  queries: new Map<string, unknown>(),
  pages: new Map<string, unknown[]>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));
const nav = vi.hoisted(() => ({ search: new URLSearchParams(), push: vi.fn(), replace: vi.fn() }));
const answer = (name: string, args: unknown) => {
  const value = convex.queries.get(name);
  return typeof value === "function" ? (value as (args: unknown) => unknown)(args) : value;
};
// Most tests press a sheet's button the moment it opens, so the double-tap guard is on only where a test turns it on.
const guard = vi.hoisted(() => ({ on: false }));
vi.mock("@/components/stock/use-opening-guard", async (original) => {
  const real = await original<typeof import("@/components/stock/use-opening-guard")>();
  return {
    useOpeningGuard: (ready: boolean) => {
      const justOpened = real.useOpeningGuard(ready);
      return () => guard.on && justOpened();
    },
  };
});
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: async () => undefined }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : answer(getFunctionName(ref), args)),
  useQueries: () => ({}),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: unknown) =>
    ({ results: args === "skip" ? [] : convex.pages.get(getFunctionName(ref)) ?? [], status: "Exhausted", loadMore: () => undefined }),
  useMutation: (ref: FunctionReference<"mutation">) => mutation(ref),
}));
vi.mock("@/platform/navigation", () => ({
  usePathname: () => "/admin/stock/purchasing",
  useSearchParams: () => nav.search,
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
}));
vi.mock("@/components/admin/branch/branch-context", () => {
  const current = { id: "branch_1", key: "samui", name: "Koh Samui", slug: "koh-samui", state: "active" };
  return { useAdminBranch: () => ({ current, branches: [current], select: () => undefined }) };
});

function mutation(ref: FunctionReference<"mutation">) {
  const name = getFunctionName(ref);
  if (!convex.mutations.has(name)) convex.mutations.set(name, vi.fn());
  return convex.mutations.get(name)!;
}
const query = (ref: FunctionReference<"query">, value: unknown) => convex.queries.set(getFunctionName(ref), value);
const page = (ref: FunctionReference<"query">, rows: unknown[]) => convex.pages.set(getFunctionName(ref), rows);

const branchId = "branch_1" as Id<"branches">;
const item = (productName: string, stockUnit?: string) => ({ productName, variantLabel: "Standard", ...(stockUnit ? { stockUnit } : {}) });
const roles = { requester: false, approver: false, buyer: false, receiver: false, lead: false, directOrder: false, directReceipt: false };
const policy = { separateReceiving: false, directOrderLimit: null as number | null, overReceiptTolerancePct: 0 };
const signIn = (mine: Partial<typeof roles>, rules: Partial<typeof policy> = {}) => query(api.commerce.stock.access, { read: true, ...roles, ...mine, policy: { ...policy, ...rules } });

const orderRow = (id: string, more = {}) => ({
  _id: id, reference: `PO-${id}`, supplier: { name: "Andaman Linen" }, status: "ordered", phase: "open", expectedDate: "2026-11-07",
  dueUnits: 48, orderedUnits: 48, openLineCount: 2, selfReceiptBlocked: false, ...more,
});
const orderLine = (id: string, due: number, more = {}) => ({
  _id: id, variantId: `v_${id}`, ordered: due, cancelled: 0, accepted: 0, corrected: 0, returned: 0, rejected: 0, due, item: item(`Item ${id}`, "piece"), ...more,
});
const orderDetail = (id: string, lines: ReturnType<typeof orderLine>[], more: Record<string, unknown> = {}) => ({
  order: { ...orderRow(id), branchId, revision: 1, issuedRevision: 1, acceptedUnits: 0, supplierId: "sup_1", createdByLabel: "Bee", ...(more.order as object | undefined) },
  lines, holds: [], acceptableHolds: [], overReceiptTolerancePct: 0, returnsAwaitingCredit: { count: 0, units: 0 }, selfReceiptBlocked: false,
  issueDecision: { approve: false, sendBack: false }, addableRequestLines: [],
  permissions: { ...roles, receiver: true, seeCosts: false, ...(more.permissions as object | undefined) },
  ...Object.fromEntries(Object.entries(more).filter(([key]) => key !== "order" && key !== "permissions")),
});

let root: Root;
const intl = { locale: "en", timeZone: "Asia/Bangkok", messages: commerce, children: null } satisfies ComponentProps<typeof IntlProvider>;
const wrap = (node: ReactNode) => createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node));
const render = (node: ReactNode) => act(async () => root.render(wrap(node)));
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((el) => (el.getAttribute("aria-label") ?? el.textContent?.trim()) === label);
const click = (label: string) => act(async () => {
  const target = button(label);
  if (!target) throw new Error(`No button "${label}" in: ${[...document.querySelectorAll("button")].map((el) => el.getAttribute("aria-label") ?? el.textContent).join(" | ")}`);
  target.click();
});
const submitButton = () => document.querySelector<HTMLButtonElement>('[role="dialog"] form button[type=submit]');
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (id: string, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(id), value);
  field(id).dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  guard.on = false;
  convex.queries.clear();
  convex.pages.clear();
  convex.mutations.clear();
  nav.search = new URLSearchParams("tab=orders");
  nav.push.mockReset();
  nav.replace.mockReset();
  localStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("a reference being typed", () => {
  const paused = () => act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  const at = async (search: string) => {
    nav.search = new URLSearchParams(search);
    await render(createElement(StockPurchasingHubView));
  };

  it.each([
    ["a purchase reference", "tab=orders&reference=PO-9", "No matching purchase documents at Koh Samui."],
    ["a receipt reference", "tab=receipts&receiptReference=GR-9", "No receipts match this reference."],
  ])("does not call %s not found before it has been searched", async (_, search, nothing) => {
    signIn({ buyer: true });
    query(api.commerce.purchasing.purchaseReference, { requests: [], orders: [] });
    await at(search);
    expect(text()).toContain(nothing);
    await at(`${search}0`);
    expect(text()).not.toContain(nothing);
    await paused();
    expect(text()).toContain(nothing);
  });
});

describe("receive from the order row", () => {
  it("fills in what is due, names the units on the button and stays on the list", async () => {
    signIn({ receiver: true });
    nav.search = new URLSearchParams("tab=orders&orderFilter=due");
    page(api.commerce.purchasing.orders, [orderRow("1")]);
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 24), orderLine("b", 24)]));
    const receive = mutation(api.commerce.purchasing.receivePurchaseOrder).mockResolvedValue({ id: "rec_1" });
    await render(createElement(StockPurchasingHubView));
    await click("Receive PO-1");
    // The row shows its expected day as every other date is shown.
    expect(text()).toContain(staffDate(resortMidnight("2026-11-07")));
    expect(text()).not.toContain("2026-11-07");
    expect([field("po-acc-a").value, field("po-acc-b").value]).toEqual(["24", "24"]);
    expect(submitButton()?.textContent).toBe("Receive 48 units");
    await click("Receive 48 units");
    expect(receive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      orderId: "1", expectedIssuedRevision: 1, lines: [expect.objectContaining({ orderLineId: "a", accepted: 24 }), expect.objectContaining({ orderLineId: "b", accepted: 24 })],
    }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(nav.push).not.toHaveBeenCalled();
    expect(text()).toContain("48 units received on PO-1.");
  });

  it("shows whoever issued the order who must post it instead, without a button", async () => {
    signIn({ receiver: true, buyer: true }, { separateReceiving: true });
    page(api.commerce.purchasing.orders, [orderRow("1", { selfReceiptBlocked: true }), orderRow("2"), orderRow("3", { status: "draft", phase: "draft" })]);
    await render(createElement(StockPurchasingHubView));
    expect(button("Receive PO-1")).toBeUndefined();
    expect(button("Receive PO-2")).toBeDefined();
    expect(button("Receive PO-3")).toBeUndefined();
    expect(text().split("You issued this order, so another receiver must post it.")).toHaveLength(2);
  });

  it("gives people who don't receive no button and no empty column", async () => {
    signIn({ buyer: true });
    page(api.commerce.purchasing.orders, [orderRow("1")]);
    await render(createElement(StockPurchasingHubView));
    expect(button("Receive PO-1")).toBeUndefined();
    expect([...document.querySelectorAll("th")].map((th) => th.textContent)).not.toContain("Actions");
  });

  const sheet = (more = {}) => createElement(ReceiveDeliverySheet, {
    branchId, branchName: "Koh Samui", initialOrderId: "1" as Id<"purchaseOrders">, allowDirectReceipt: true, onClose: vi.fn(), onPosted: vi.fn(), ...more,
  });

  /** The sheet as it first appears on screen: the guard counts from this paint. */
  const painted = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

  // The second tap of a double tap can land after the order loaded, long after the sheet appeared.
  it("ignores a post for a moment from when the quantities arrive, however late, then posts once", async () => {
    guard.on = true;
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    signIn({ receiver: true });
    const receive = mutation(api.commerce.purchasing.receivePurchaseOrder).mockResolvedValue({ id: "rec_1" });
    await render(sheet());
    await painted();
    now = 5_000;
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 24)]));
    await render(sheet());
    await painted();
    expect(submitButton()?.textContent).toBe("Receive 24 units");
    expect(submitButton()?.disabled).toBe(false);
    now = 5_650;
    await click("Receive 24 units");
    expect(receive).not.toHaveBeenCalled();
    now = 5_750;
    await click("Receive 24 units");
    expect(receive).toHaveBeenCalledOnce();
    clock.mockRestore();
  });

  it("counts from the paint, and by when a tap was made, not when a busy page got to it", async () => {
    guard.on = true;
    let now = 1_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    signIn({ receiver: true });
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 24)]));
    const receive = mutation(api.commerce.purchasing.receivePurchaseOrder).mockResolvedValue({ id: "rec_1" });
    await render(sheet());
    // Ready but not on screen yet: nothing anyone tapped can have been meant for it.
    now = 9_000;
    await click("Receive 24 units");
    await painted();
    // Pressed 100 ms after the paint and handled three seconds later.
    now = 12_000;
    await act(async () => {
      const press = new Event("pointerdown", { bubbles: true });
      Object.defineProperty(press, "timeStamp", { value: 9_100 });
      submitButton()!.dispatchEvent(press);
      submitButton()!.click();
    });
    expect(receive).not.toHaveBeenCalled();
    await act(async () => {
      submitButton()!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      submitButton()!.click();
    });
    expect(receive).toHaveBeenCalledOnce();
    clock.mockRestore();
  });

  // A colleague receives part of the order while the sheet is open.
  const afterColleague = async (before: ReturnType<typeof orderLine>[], after: ReturnType<typeof orderLine>[], typed: Record<string, string> = {}) => {
    query(api.commerce.purchasing.order, orderDetail("1", before, { overReceiptTolerancePct: 25 }));
    const receive = mutation(api.commerce.purchasing.receivePurchaseOrder).mockResolvedValue({ id: "rec_1" });
    await render(sheet());
    for (const [id, value] of Object.entries(typed)) await type(`po-acc-${id}`, value);
    query(api.commerce.purchasing.order, orderDetail("1", after, { overReceiptTolerancePct: 25, order: { revision: 2 } }));
    await render(sheet());
    await click("Review updated order");
    return receive;
  };

  it("sends the new due quantity for lines it filled in, a typed number as typed, and nothing for a line no longer due", async () => {
    const receive = await afterColleague(
      [orderLine("a", 10), orderLine("b", 4), orderLine("c", 6)],
      [orderLine("a", 8, { ordered: 10, accepted: 2 }), orderLine("b", 4), orderLine("c", 0, { ordered: 6, accepted: 6 })],
      { b: "3" },
    );
    expect([field("po-acc-a").value, field("po-acc-b").value]).toEqual(["8", "3"]);
    expect(submitButton()?.textContent).toBe("Receive 11 units");
    await click("Receive 11 units");
    expect(receive.mock.calls[0][0].lines).toEqual([{ orderLineId: "a", accepted: 8 }, { orderLineId: "b", accepted: 3 }]);
  });

  it("keeps a typed number that no longer fits and checks it against the new limit", async () => {
    const receive = await afterColleague([orderLine("a", 10)], [orderLine("a", 4, { ordered: 10, accepted: 6 })], { a: "9" });
    expect(field("po-acc-a").value).toBe("9");
    expect(text()).toContain("Due changed 10 piece → 4 piece.");
    await click("Receive 9 units");
    expect(receive).not.toHaveBeenCalled();
    expect(text()).toContain("At most 6 piece (4 piece due + 2 piece tolerance).");
  });

  it("keeps a number typed over the filled-in one, even the same number", async () => {
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 10)]));
    const receive = mutation(api.commerce.purchasing.receivePurchaseOrder).mockResolvedValue({ id: "rec_1" });
    await render(sheet());
    await type("po-acc-a", "");
    await type("po-acc-a", "10");
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 14)], { order: { revision: 2 } }));
    await render(sheet());
    await click("Review updated order");
    expect(field("po-acc-a").value).toBe("10");
    await click("Receive 10 units");
    expect(receive.mock.calls[0][0].lines).toEqual([{ orderLineId: "a", accepted: 10 }]);
  });

  // On a sheet that opened empty, and again after typing and then asking for everything.
  it.each([["picked from the list", false], ["opened from its row", true]])(
    "treats Receive all remaining as the sheet's own numbers, so they follow a new due quantity (%s)", async (_, fromRow) => {
      query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 10), orderLine("b", 4)], { overReceiptTolerancePct: 25 }));
      page(api.commerce.purchasing.orders, [orderRow("1")]);
      const receive = mutation(api.commerce.purchasing.receivePurchaseOrder).mockResolvedValue({ id: "rec_1" });
      const view = () => sheet(fromRow ? {} : { initialOrderId: undefined });
      await render(view());
      if (!fromRow) await act(async () => [...document.querySelectorAll("button")].find((el) => el.textContent?.includes("PO-1"))!.click());
      else await type("po-acc-a", "3");
      await click("Receive all remaining");
      query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 8, { ordered: 10, accepted: 2 }), orderLine("b", 4)], { overReceiptTolerancePct: 25, order: { revision: 2 } }));
      await render(view());
      await click("Review updated order");
      expect([field("po-acc-a").value, field("po-acc-b").value]).toEqual(["8", "4"]);
      await click("Receive 12 units");
      expect(receive.mock.calls[0][0].lines).toEqual([{ orderLineId: "a", accepted: 8 }, { orderLineId: "b", accepted: 4 }]);
    });

  it("lists a line added while the sheet was open among the changes, and leaves it for the person to fill", async () => {
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 10)]));
    await render(sheet());
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 10), orderLine("c", 5)], { order: { revision: 2, issuedRevision: 2 } }));
    await render(sheet());
    await click("Review updated order");
    expect(text()).toContain("Item c · Standard: 0 → 5 due");
    expect([field("po-acc-a").value, field("po-acc-c").value]).toEqual(["10", ""]);
  });

  it("clears every quantity in one tap, and a sheet nobody typed in closes without asking", async () => {
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 24)]));
    const onClose = vi.fn();
    await render(sheet({ onClose }));
    await click("Clear all");
    expect(field("po-acc-a").value).toBe("");
    expect(submitButton()?.textContent).toBe("Post receipt");
    await click("Cancel");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not warn about the order it is changing itself while the delivery is being saved", async () => {
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 24)]));
    let answer!: (value: unknown) => void;
    mutation(api.commerce.purchasing.receivePurchaseOrder).mockReturnValue(new Promise((done) => { answer = done; }));
    const onPosted = vi.fn();
    await render(sheet({ onPosted }));
    await type("po-acc-a", "24");
    await act(async () => submitButton()!.click());
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 0)], { order: { revision: 2, issuedRevision: 1 } }));
    await render(sheet({ onPosted }));
    expect(text()).not.toContain("Purchase order changed while receiving");
    expect(text()).not.toContain("More than the order allows");
    await act(async () => answer({ id: "receipt_1" }));
    expect(onPosted).toHaveBeenCalledOnce();
  });

  it("says when the due quantity changes and leaves what is in the fields alone", async () => {
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 24), orderLine("b", 24)]));
    const receive = mutation(api.commerce.purchasing.receivePurchaseOrder);
    await render(sheet());
    await type("po-acc-a", "20");
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 10), orderLine("b", 12)], { order: { revision: 2, issuedRevision: 2 } }));
    await render(sheet());
    expect(text()).toContain("Purchase order changed while receiving");
    expect([field("po-acc-a").value, field("po-acc-b").value]).toEqual(["20", "24"]);
    await act(async () => submitButton()!.click());
    expect(receive).not.toHaveBeenCalled();
  });

  it("fills in a lot-tracked quantity but never its lot, and asks for the lot before posting", async () => {
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 6)]));
    query(api.commerce.stockExpansion.trackedItems, ["v_a"]);
    const receive = mutation(api.commerce.purchasing.receivePurchaseOrder);
    await render(sheet());
    expect(field("po-acc-a").value).toBe("6");
    expect(field("po-lot-code-a").value).toBe("");
    await click("Receive 6 units");
    expect(receive).not.toHaveBeenCalled();
    expect(text()).toContain("Enter a lot code");
  });

  it("does not post when a scanner ends its code with Enter", async () => {
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 6)]));
    await render(sheet());
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => field("po-acc-a").dispatchEvent(enter));
    expect(enter.defaultPrevented).toBe(true);
  });

  it("refuses the issuer inside the sheet too", async () => {
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 6)], { selfReceiptBlocked: true }));
    await render(sheet());
    expect(text()).toContain("You issued this order, so another receiver must post it.");
    expect(field("po-acc-a").value).toBe("");
    expect(submitButton()?.disabled).toBe(true);
  });
});

describe("the order page", () => {
  it("opens its receive sheet from ?receive=1 once and takes the param out of the URL", async () => {
    nav.search = new URLSearchParams("receive=1");
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 24)]));
    await render(createElement(PurchaseOrderDetailView, { orderId: "1" }));
    expect(submitButton()?.textContent).toBe("Receive 24 units");
    expect(nav.replace).toHaveBeenCalledExactlyOnceWith("/admin/stock/purchasing/orders/1", { scroll: false, onlyWhileOn: "/admin/stock/purchasing/orders/1" });
  });

  it("tells the issuer why they can't receive, also from the link", async () => {
    nav.search = new URLSearchParams("receive=1");
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 24)], { selfReceiptBlocked: true }));
    await render(createElement(PurchaseOrderDetailView, { orderId: "1" }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(button("Receive")).toBeUndefined();
    expect(text()).toContain("You issued this order, so another receiver must post it.");
    expect(nav.replace).toHaveBeenCalledOnce();
  });

  it.each([
    [{ approve: true, sendBack: true }, true, true],
    // The person who sent it for approval: they may take it back, never approve it.
    [{ approve: false, sendBack: true }, false, true],
    [{ approve: false, sendBack: false }, false, false],
  ])("offers only the approval decisions the server would take (%o)", async (issueDecision, approve, sendBack) => {
    query(api.commerce.purchasing.order, orderDetail("1", [orderLine("a", 24)], {
      order: { status: "awaiting_approval", phase: "draft", issuedRevision: 0 }, permissions: { approver: true }, issueDecision,
    }));
    await render(createElement(PurchaseOrderDetailView, { orderId: "1" }));
    expect(Boolean(button("Approve and issue"))).toBe(approve);
    expect(Boolean(button("Send back to draft"))).toBe(sendBack);
  });
});

describe("the receipt page", () => {
  it.each([[{ receiver: true }, true], [{ lead: true, buyer: true }, false]])("offers Edit ref / note only to receivers, as the server does (%o)", async (mine, offered) => {
    query(api.commerce.purchasing.receipt, {
      receipt: { _id: "rec_1", branchId, reference: "GR-1", kind: "order", lineCount: 0, acceptedUnits: 5, rejectedUnits: 0, heldUnits: 0, actorLabel: "Dan", createdAt: 1, revision: 1 },
      lines: [], holds: [], permissions: { ...roles, ...mine },
    });
    await render(createElement(SupplierReceiptDetailView, { receiptId: "rec_1" }));
    expect(Boolean(button("Edit ref / note"))).toBe(offered);
  });
});

describe("requests from their row", () => {
  const request = (id: string, more = {}) => ({ _id: id, reference: `PR-${id}`, status: "awaiting_approval", requesterLabel: "Nok", mine: false, lineCount: 1, itemSummary: ["Face mask"], ...more });
  const detail = (id: string, more: Record<string, unknown> = {}) => ({
    request: { ...request(id), branchId, revision: 3, needBy: "2026-11-14", ...(more.request as object | undefined) }, orders: [],
    lines: [{ _id: "l1", variantId: "v1", quantity: 40, approvedQuantity: 40, committedQuantity: 0, available: 40, item: item("Face mask"), context: { onHand: 2, onOrder: 0, otherDemand: 0 } }],
    permissions: { ...roles, ...(more.permissions as object | undefined) },
  });

  it("approves someone else's request after showing who asked for what, and says why an own one has no button", async () => {
    signIn({ approver: true });
    nav.search = new URLSearchParams("tab=requests&requestFilter=awaiting_approval");
    page(api.commerce.purchasing.requests, [request("1"), request("2", { mine: true })]);
    query(api.commerce.purchasing.request, detail("1", { permissions: { approver: true } }));
    const approve = mutation(api.commerce.purchasing.approvePurchaseRequest).mockResolvedValue({ id: "1" });
    await render(createElement(StockPurchasingHubView));
    expect(button("Approve PR-2")).toBeUndefined();
    expect(text()).toContain("Someone else must approve your request.");
    await click("Approve PR-1");
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Requested by Nok, needed by 2026-11-14.");
    expect(dialog.textContent).toContain("Face mask");
    expect(dialog.textContent).toContain("Requested: 40");
    await click("Approve request");
    expect(approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: "1", expectedRevision: 3, lines: [{ lineId: "l1", approvedQuantity: 40 }] }));
    expect(text()).toContain("PR-1 approved.");
  });

  it("says so when the request was decided in the meantime", async () => {
    signIn({ approver: true });
    nav.search = new URLSearchParams("tab=requests&requestFilter=awaiting_approval");
    page(api.commerce.purchasing.requests, [request("1")]);
    query(api.commerce.purchasing.request, detail("1", { request: { status: "approved" }, permissions: { approver: true } }));
    await render(createElement(StockPurchasingHubView));
    await click("Approve PR-1");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(text()).toContain("PR-1 no longer waits for approval.");
  });

  it("orders an approved request: last supplier filled in, last price on a tap, one button to issue", async () => {
    signIn({ buyer: true });
    nav.search = new URLSearchParams("tab=requests&requestFilter=approved");
    page(api.commerce.purchasing.requests, [request("1", { status: "approved" })]);
    query(api.commerce.purchasing.request, detail("1", { request: { status: "approved" }, permissions: { buyer: true } }));
    query(api.commerce.purchasingShortcuts.lastPurchases, [{ variantId: "v1", supplier: { id: "sup_9", name: "Island Spa" }, price: { unitCost: 45_000, supplierName: "Island Spa" } }]);
    const save = mutation(api.commerce.purchasing.saveOrder).mockResolvedValue({ id: "po_1", revision: 1, reference: "PO-1" });
    const issue = mutation(api.commerce.purchasing.issuePurchaseOrder).mockResolvedValue({ id: "po_1" });
    await render(createElement(StockPurchasingHubView));
    await click("Create order from PR-1");
    expect(text()).toContain("Island Spa");
    // The price is never filled in by itself, and issuing without one asks for it.
    expect(field("po-line-cost-v1").value).toBe("");
    await click("Issue order");
    expect(save).not.toHaveBeenCalled();
    await click("Last price ฿450");
    expect(field("po-line-cost-v1").value).toBe("450");
    await click("Issue order");
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ supplierId: "sup_9", requestId: "1", lines: [{ variantId: "v1", quantity: 40, unitCost: 45_000, requestLineId: "l1" }] }));
    expect(issue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ orderId: "po_1", expectedRevision: 1 }));
    expect(nav.push).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("/admin/stock/purchasing/orders/po_1"), { onlyWhileOn: "/admin/stock/purchasing" });
  });
});

describe("the order sheet", () => {
  const line = (id: string, unitCostText = "100") => ({ variantId: id as Id<"productVariants">, productName: `Item ${id}`, variantLabel: "Standard", quantityText: "10", unitCostText });
  const sheet = (more = {}) => createElement(OrderEditorSheet, {
    branchId, branchName: "Koh Samui", canAddSupplier: true, initialSupplier: { id: "sup_1" as Id<"suppliers">, name: "Linen Co" }, initialLines: [line("v1")], onClose: vi.fn(), onSaved: vi.fn(), ...more,
  });

  it("keeps the draft when issuing fails and issues that same draft on the next tap", async () => {
    signIn({ buyer: true, directOrder: true });
    const save = mutation(api.commerce.purchasing.saveOrder).mockResolvedValue({ id: "po_1", revision: 1, reference: "PO-1" });
    const issue = mutation(api.commerce.purchasing.issuePurchaseOrder).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ id: "po_1" });
    const onSaved = vi.fn();
    await render(sheet({ onSaved }));
    await click("Issue order");
    expect(text()).toContain("Draft PO-1 saved");
    expect(text()).toContain("The draft is saved but not issued:");
    expect(onSaved).not.toHaveBeenCalled();
    await click("Issue order");
    expect(save).toHaveBeenCalledOnce();
    expect(issue.mock.calls[1][0]).toEqual(issue.mock.calls[0][0]);
    expect(onSaved).toHaveBeenCalledExactlyOnceWith("po_1", "issued");
  });

  it("updates the saved draft when something changed before the next try", async () => {
    signIn({ buyer: true, directOrder: true });
    const save = mutation(api.commerce.purchasing.saveOrder).mockResolvedValueOnce({ id: "po_1", revision: 1, reference: "PO-1" }).mockResolvedValue({ id: "po_1", revision: 2 });
    const issue = mutation(api.commerce.purchasing.issuePurchaseOrder).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ id: "po_1" });
    await render(sheet());
    await click("Issue order");
    await type("po-line-qty-v1", "12");
    await click("Issue order");
    expect(save.mock.calls[1][0]).toMatchObject({ orderId: "po_1", expectedRevision: 1, lines: [expect.objectContaining({ quantity: 12 })] });
    expect(issue.mock.calls[1][0]).toMatchObject({ orderId: "po_1", expectedRevision: 2 });
    expect(issue.mock.calls[1][0].operationKey).not.toBe(issue.mock.calls[0][0].operationKey);
  });

  it("saves a draft without issuing it, and without a price", async () => {
    signIn({ buyer: true, directOrder: true });
    mutation(api.commerce.purchasing.saveOrder).mockResolvedValue({ id: "po_1", revision: 1 });
    const onSaved = vi.fn();
    await render(sheet({ initialLines: [line("v1", "")], onSaved }));
    await click("Save draft");
    expect(onSaved).toHaveBeenCalledExactlyOnceWith("po_1", "draft");
    expect(mutation(api.commerce.purchasing.issuePurchaseOrder)).not.toHaveBeenCalled();
  });

  it("marks every unpriced line Price to be confirmed with one switch", async () => {
    signIn({ buyer: true, directOrder: true });
    const save = mutation(api.commerce.purchasing.saveOrder).mockResolvedValue({ id: "po_1", revision: 1, reference: "PO-1" });
    mutation(api.commerce.purchasing.issuePurchaseOrder).mockResolvedValue({ id: "po_1" });
    await render(sheet({ initialLines: [line("v1", ""), line("v2", ""), line("v3")] }));
    const all = [...document.querySelectorAll("label")].find((label) => label.textContent === "All 2: price to be confirmed")!;
    await act(async () => all.querySelector("input")!.click());
    await click("Issue order");
    expect(save.mock.calls[0][0].lines.map((row: { priceTbc?: boolean }) => Boolean(row.priceTbc))).toEqual([true, true, false]);
  });

  it("says Send for approval above the branch's limit before the tap", async () => {
    signIn({ buyer: true, directOrder: true }, { directOrderLimit: 50_000 });
    mutation(api.commerce.purchasing.saveOrder).mockResolvedValue({ id: "po_1", revision: 1 });
    mutation(api.commerce.purchasing.issuePurchaseOrder).mockResolvedValue({ id: "po_1", awaitingApproval: true });
    const onSaved = vi.fn();
    await render(sheet({ onSaved }));
    expect(submitButton()?.textContent).toBe("Send for approval");
    expect(text()).toContain("Above this branch’s direct order limit of ฿500.");
    await click("Send for approval");
    expect(onSaved).toHaveBeenCalledExactlyOnceWith("po_1", "awaiting_approval");
  });

  it("asks when the items last came from different suppliers", async () => {
    signIn({ buyer: true, directOrder: true });
    query(api.commerce.purchasingShortcuts.lastPurchases, [
      { variantId: "v1", supplier: { id: "sup_1", name: "Linen Co" }, price: null }, { variantId: "v2", supplier: { id: "sup_2", name: "Spa Co" }, price: null },
    ]);
    await render(sheet({ initialSupplier: undefined, initialLines: [line("v1"), line("v2")] }));
    expect(text()).toContain("These items last came from Linen Co, Spa Co. Choose one.");
    await click("Issue order");
    expect(mutation(api.commerce.purchasing.saveOrder)).not.toHaveBeenCalled();
  });

  it("asks for no last prices when the person isn't a buyer", async () => {
    signIn({});
    const asked = vi.fn();
    query(api.commerce.purchasingShortcuts.lastPurchases, asked);
    await render(sheet({ canAddSupplier: false }));
    expect(asked).not.toHaveBeenCalled();
    expect(text()).not.toContain("Last price");
  });
});

describe("held goods", () => {
  const hold = (more = {}) => ({
    _id: "hold_1", branchId, status: "open", receiptId: "rec_1", receiptReference: "GR-1", supplierName: "Andaman Linen", orderId: "1", orderReference: "PO-1",
    variantId: "v1", item: item("Sun hat", "piece"), quantity: 6, acceptedQuantity: 0, unresolved: 6, reason: "More than we ordered", createdAt: Date.now(), revision: 2,
    acceptPath: { kind: "no_due", orderId: "1", orderReference: "PO-1" }, ...more,
  });
  const panel = async (row: ReturnType<typeof hold>, rules: Partial<typeof policy> = {}, { receiver = true, onCreateLinkedOrder = vi.fn() } = {}) => {
    page(api.commerce.purchasing.holds, [row]);
    const onNotice = vi.fn();
    await render(createElement(HeldGoodsPanel, {
      branch: { id: branchId, name: "Koh Samui" }, access: { buyer: true, receiver, directOrder: true, policy: { ...policy, ...rules } }, status: "open",
      onStatusChange: vi.fn(), detailHref: (path: string) => `/${path}` as Href, onCreateLinkedOrder, onNotice,
    }));
    return onNotice;
  };
  const amend = { kind: "amend", max: 6, orderId: "1", orderReference: "PO-1", orderRevision: 4, supplier: { id: "sup_1", name: "Andaman Linen" }, limit: null, line: { unitCost: 32_000 } };
  const accept = () => mutation(api.commerce.purchasingShortcuts.acceptHeldExtraGoods);

  it("adds units beyond the order to it and accepts them in one request", async () => {
    query(api.commerce.purchasingShortcuts.heldExtraPlan, amend);
    accept().mockResolvedValue({ id: "rec_2", reference: "GR-2" });
    const onNotice = await panel(hold());
    await click("Accept extra Sun hat · Standard");
    expect(text()).toContain("Raises PO-1 (Andaman Linen) by these units");
    expect(text()).toContain("At the order’s price: ฿320");
    await click("Add to order and accept 6");
    expect(accept()).toHaveBeenCalledExactlyOnceWith({
      holdId: "hold_1", expectedRevision: 2, quantity: 6, way: { kind: "amend", orderRevision: 4 }, operationKey: expect.any(String),
    });
    expect(onNotice).toHaveBeenCalledWith("6 units accepted into stock on GR-2.");
  });

  it("accepts nothing when the order would go over the limit", async () => {
    query(api.commerce.purchasingShortcuts.heldExtraPlan, { ...amend, limit: { limit: 100_000, value: 0, unpriced: false, exempt: false } });
    await panel(hold());
    await click("Accept extra Sun hat · Standard");
    expect(text()).toContain("above the direct order limit of ฿1,000");
    expect(submitButton()?.disabled).toBe(true);
    await type("hold-extra-qty", "3");
    expect(submitButton()?.disabled).toBe(false);
  });

  it("asks for a price it never fills in when the order doesn't have the item", async () => {
    const added = Object.fromEntries(Object.entries(amend).filter(([key]) => key !== "line"));
    query(api.commerce.purchasingShortcuts.heldExtraPlan, { ...added, lastPrice: { unitCost: 31_000 }, priceRequired: true });
    accept().mockResolvedValue({ id: "rec_2", reference: "GR-2" });
    await panel(hold());
    await click("Accept extra Sun hat · Standard");
    expect(field("hold-extra-cost").value).toBe("");
    await click("Add to order and accept 6");
    expect(accept()).not.toHaveBeenCalled();
    await click("Last price ฿310");
    await click("Add to order and accept 6");
    expect(accept()).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ unitCost: 31_000 }));
  });

  it("raises a linked order for a closed one, and leaves the units held when that needs approval", async () => {
    query(api.commerce.purchasingShortcuts.heldExtraPlan, {
      kind: "new_order", max: 6, lastPrice: { unitCost: 32_000 }, supplier: { id: "sup_1", name: "Andaman Linen" }, limit: { limit: 100_000, value: 0, unpriced: false, exempt: true },
    });
    accept().mockResolvedValue({ id: "po_9", reference: "PO-9", awaitingApproval: true });
    const onNotice = await panel(hold({ acceptPath: { kind: "order_closed", orderId: "1", orderReference: "PO-1" } }));
    await click("Accept extra Sun hat · Standard");
    expect(submitButton()?.textContent).toBe("Create order and accept 6");
    await click("Last price ฿320");
    await click("Send for approval");
    expect(accept()).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ way: { kind: "new_order", supplierId: "sup_1" }, unitCost: 32_000 }));
    expect(onNotice).toHaveBeenCalledWith("PO-9 was sent for approval. The units stay held until it is approved.");
  });

  it.each([{ kind: "order_closed", orderId: "1", orderReference: "PO-1" }, { kind: "no_order" }])(
    "offers a buyer who doesn't receive the linked order itself, not a one-step accept (%o)", async (acceptPath) => {
      const onCreateLinkedOrder = vi.fn();
      await panel(hold({ acceptPath }), {}, { receiver: false, onCreateLinkedOrder });
      expect(button("Accept extra Sun hat · Standard")).toBeUndefined();
      await click("Create linked order");
      expect(onCreateLinkedOrder).toHaveBeenCalledOnce();
    });

  const replacement = { orderId: "9", orderReference: "PO-9" };
  const closed = { kind: "order_closed", orderId: "1", orderReference: "PO-1", replacement };
  it.each([
    ["a buyer who doesn't receive", closed, { receiver: false }, {}],
    ["a buyer who receives", closed, { receiver: true }, {}],
    ["separate receiving", closed, { receiver: true }, { separateReceiving: true }],
    ["goods without an order", { kind: "no_order", replacement }, { receiver: false }, {}],
    ["an order with nothing due", { kind: "no_due", orderId: "1", orderReference: "PO-1", replacement }, { receiver: true }, {}],
  ])("opens the linked order the goods already have instead of offering another (%s)", async (_, acceptPath, who, rules) => {
    await panel(hold({ acceptPath }), rules, who);
    expect([...document.querySelectorAll("a")].find((el) => el.textContent === "Open PO-9")?.getAttribute("href")).toContain("orders/9");
    expect(button("Create linked order")).toBeUndefined();
    expect(button("Accept extra Sun hat · Standard")).toBeUndefined();
  });

  it("says in the sheet when only a receiver can accept the units, and hands over to the linked order", async () => {
    query(api.commerce.purchasingShortcuts.heldExtraPlan, { kind: "blocked", code: "RECEIVER_NEEDED", message: "server words" });
    const onCreateLinkedOrder = vi.fn();
    await panel(hold(), {}, { receiver: false, onCreateLinkedOrder });
    await click("Accept extra Sun hat · Standard");
    expect(text()).toContain("A receiver has to accept these units.");
    expect(text()).not.toContain("server words");
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((el) => el.textContent === "Create linked order")!.click());
    expect(onCreateLinkedOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ _id: "hold_1" }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(accept()).not.toHaveBeenCalled();
  });

  it("asks for another look when the order changed while the sheet was open", async () => {
    query(api.commerce.purchasingShortcuts.heldExtraPlan, amend);
    await panel(hold());
    await click("Accept extra Sun hat · Standard");
    query(api.commerce.purchasingShortcuts.heldExtraPlan, { ...amend, orderRevision: 5 });
    await panel(hold());
    expect(text()).toContain("The order changed while this was open.");
    await click("Add to order and accept 6");
    expect(accept()).not.toHaveBeenCalled();
    await click("Review updated values");
    accept().mockResolvedValue({ id: "rec_2", reference: "GR-2" });
    await click("Add to order and accept 6");
    expect(accept()).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ way: { kind: "amend", orderRevision: 5 } }));
  });

  it("explains why it can't be done in one step", async () => {
    query(api.commerce.purchasingShortcuts.heldExtraPlan, { kind: "blocked", code: "REPLACEMENT_EXISTS", message: "These held goods already have a replacement order.", orderId: "7", orderReference: "PO-7" });
    await panel(hold());
    await click("Accept extra Sun hat · Standard");
    expect(text()).toContain("These held goods already have a replacement order.");
    expect(document.querySelector('[role="dialog"] a')?.getAttribute("href")).toBe("/orders/7");
  });

  it("keeps the two-person ways where a branch separates ordering from receiving", async () => {
    await panel(hold(), { separateReceiving: true });
    expect(button("Accept extra Sun hat · Standard")).toBeUndefined();
    expect(text()).toContain("Amend PO-1 to accept");
    expect(button("Create linked order")).toBeDefined();
    // With a linked order raised, only that order: amending their own as well would take the units twice.
    await panel(hold({ acceptPath: { kind: "no_due", orderId: "1", orderReference: "PO-1", status: "ordered", replacement: { orderId: "7", orderReference: "PO-7", status: "ordered" } } }), { separateReceiving: true });
    expect(text()).toContain("PO-7");
    expect(text()).not.toContain("Amend PO-1 to accept");
    expect(button("Create linked order")).toBeUndefined();
    await panel(hold({ acceptPath: { kind: "own_order", orderId: "1", orderReference: "PO-1", status: "ordered", orderLineId: "a", due: 6, selfReceiptBlocked: true } }), { separateReceiving: true });
    expect(button("Accept Sun hat · Standard")).toBeUndefined();
    expect(text()).toContain("You issued this order, so another receiver must post it.");
  });
});

describe("the opening tab", () => {
  it("opens a receiver on the deliveries due and puts that in the URL", async () => {
    nav.search = new URLSearchParams();
    signIn({ receiver: true });
    query(api.commerce.stockToday.summary, { deliveriesDue: { count: 1, more: false } });
    page(api.commerce.purchasing.orders, [orderRow("1")]);
    await render(createElement(StockPurchasingHubView));
    expect(button("Receive PO-1")).toBeDefined();
    expect(nav.replace).toHaveBeenCalledExactlyOnceWith("/admin/stock/purchasing?tab=orders&orderFilter=due", { scroll: false, onlyWhileOn: "/admin/stock/purchasing" });
  });

  it("remembers the tab chosen today", async () => {
    signIn({ receiver: true });
    await render(createElement(StockPurchasingHubView));
    const receipts = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === "Receipts")!;
    await act(async () => receipts.click());
    expect(JSON.parse(localStorage.getItem("stock.purchasing.tab")!)).toMatchObject({ tab: "receipts" });
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    nav.search = new URLSearchParams();
    nav.replace.mockReset();
    await render(createElement(StockPurchasingHubView));
    expect(nav.replace).toHaveBeenCalledExactlyOnceWith("/admin/stock/purchasing?tab=receipts", expect.anything());
  });
});
