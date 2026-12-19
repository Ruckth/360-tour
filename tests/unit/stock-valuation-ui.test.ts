// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { MovementInspectSheet } from "@/components/stock/MovementInspectSheet";
import thai from "../../messages/commerce/th.json";
import { formatValuationUnitCost } from "@/components/stock/purchase-pack";
import { StockValuationView } from "@/components/stock/StockValuationView";
import { resortMonth } from "convex/shared/commerce/stockMargins";

const branchId = "branch_1" as Id<"branches">;
const BOTTLE = { label: "1 L bottle", size: 1000 };
const mock = vi.hoisted(() => ({
  queries: new Map<string, unknown>(),
  queryArgs: [] as [string, unknown][],
  paginated: new Map<string, unknown[]>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    mock.queryArgs.push([getFunctionName(ref), args]);
    return mock.queries.get(getFunctionName(ref));
  },
  useQueries: () => ({}),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args !== "skip") mock.queryArgs.push([getFunctionName(ref), args]);
    return { results: args === "skip" ? [] : mock.paginated.get(getFunctionName(ref)) ?? [], status: "Exhausted", loadMore: vi.fn() };
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (!mock.mutations.has(name)) mock.mutations.set(name, vi.fn());
    return mock.mutations.get(name)!;
  },
}));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({ current: { id: branchId, key: "beach", name: "Beach shop", slug: "beach", state: "active" }, branches: [] }),
}));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/stock/valuation",
}));

const sv = api.commerce.stockValuation;
const sm = api.commerce.stockMargins;
const name = (ref: FunctionReference<"query"> | FunctionReference<"mutation">) => getFunctionName(ref);
const mutation = (ref: FunctionReference<"mutation">) => {
  if (!mock.mutations.has(name(ref))) mock.mutations.set(name(ref), vi.fn());
  return mock.mutations.get(name(ref))!;
};
const overview = (over: Record<string, unknown> = {}) => ({
  canRead: true, isOwner: true, settingsRevision: 4, method: null, since: null, pendingChange: null, backfill: null, ...over,
});
const totals = (over: Record<string, unknown> = {}) => ({ value: 0, items: 0, needsCost: 0, belowZero: 0, inTransit: null, partial: false, limit: 4000, ...over });
const needsCostRow = (over: Record<string, unknown> = {}) => ({
  layerId: "layer_1", branchId, branchName: "Beach shop", variantId: "variant_1", itemLabel: "Massage oil · 1 L", sku: "OIL-1",
  stockUnit: "ml", purchasePack: BOTTLE, balance: null, kind: "purchase_receipt", sourceId: "receipt_1", sourceRef: "GR-0001", createdAt: started,
  remainingQty: 600, remainingValue: 27_000, cost: "estimated", usedUp: false, returned: false, averaged: false, unitCost: { value: 27_000, quantity: 600 }, ...over,
});
const started = Date.UTC(2026, 11, 18, 3);

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } as const;
const render = (node: ReactNode, messages: typeof commerce = commerce) =>
  act(async () => root.render(createElement(IntlProvider, { ...intl, messages }, createElement(ConfirmProvider, null, node))));
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
const answer = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button")].find((item) => item.textContent?.trim() === label)!;
const click = (element: HTMLElement) => act(async () => element.click());
const tab = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) => item.textContent === label)!;
const submit = () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
function type(input: HTMLInputElement, value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.queries.clear();
  mock.queryArgs = [];
  mock.paginated.clear();
  mock.mutations.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("stock valuation view", () => {
  it("shows unit costs per base unit and per pack, and the money alone for plain items", () => {
    expect(formatValuationUnitCost(142_000, 3000, { stockUnit: "ml", purchasePack: BOTTLE })).toBe("฿0.47 per ml · ฿473.33 per 1 L bottle");
    expect(formatValuationUnitCost(88_000, 7, { stockUnit: "piece" })).toBe("฿125.71 per piece");
    expect(formatValuationUnitCost(10_000, 3, { purchasePack: { label: "Box of 3", size: 3 } })).toBe("฿33.33 per unit · ฿100.00 per Box of 3");
    expect(formatValuationUnitCost(2_400, 2, {})).toBe("฿12.00");
    expect(formatValuationUnitCost(0, -2, { stockUnit: "piece" })).toBe("—");
  });

  it("tells staff without a cost role that costs are not theirs to see", async () => {
    mock.queries.set(name(sv.overview), { canRead: false, isOwner: false });
    await render(createElement(StockValuationView));
    expect(text()).toContain("Cost access required");
    expect(text()).toContain("owner, buyers and stock leads");
  });

  it("lets only the owner start, suggesting FIFO, with the lock warning, a reason and a confirm", async () => {
    mock.queries.set(name(sv.overview), overview({ isOwner: false }));
    await render(createElement(StockValuationView));
    expect(text()).toContain("Ask your accountant which one your books use.");
    expect(text()).toContain("Each sale or service uses the cost of the oldest stock on the shelf");
    // Each help text names its method itself: no "FIFO." or "Weighted average." before it.
    expect([...document.querySelectorAll("li")].map((item) => item.textContent?.split(".")[0])).toEqual(["First in, first out", "Weighted average"]);
    expect(text()).toContain("The owner starts it.");
    expect(button("Start valuation…")).toBeUndefined();

    mock.queries.set(name(sv.overview), overview());
    await render(createElement(StockValuationView));
    await click(button("Start valuation…")!);
    expect(text()).toContain("You can't undo this");
    expect(text()).toContain("The method locks for the whole company. Changing it later needs Revenue Department approval.");
    expect(text()).toContain("Suggested if your company has never reported stock in its accounts.");
    expect(button("FIFO (suggested)")!.getAttribute("data-state")).toBe("on");
    expect(button("FIFO (suggested)")!.className).toContain("min-h-11");
    const start = mutation(sv.start).mockResolvedValue({ method: "average", startedAt: started });
    await submit();
    expect(start).not.toHaveBeenCalled();
    expect(text()).toContain("Enter a reason");
    await click(button("Weighted average")!);
    expect(text()).not.toContain("Suggested if your company has never reported stock");
    await click(button("Our accountant confirmed the method")!);
    await submit();
    // The lock is confirmed once more; cancelling saves nothing.
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Lock Weighted average for the whole company?");
    expect(text()).toContain("You can't change the cost method in the app after this.");
    await click(answer("Cancel"));
    expect(start).not.toHaveBeenCalled();
    await submit();
    await click(answer("Lock Weighted average and start"));
    expect(start).toHaveBeenCalledWith({ method: "average", reason: "Our accountant confirmed the method", settingsRevision: 4, key: expect.stringMatching(/^valuation-start:/) });
    expect(text()).toContain("Valuation started with Weighted average.");
  });

  it("asks the owner in their language", async () => {
    mock.queries.set(name(sv.overview), overview());
    await render(createElement(StockValuationView), thai as typeof commerce);
    expect(text()).toContain("ถามผู้ทำบัญชีของคุณ");
    await click(button("เริ่มตีมูลค่าสต็อก…")!);
    expect(text()).toContain("ย้อนกลับไม่ได้");
    expect(button("ผู้ทำบัญชีของเรายืนยันวิธีนี้แล้ว")).toBeDefined();
  });

  it("shows the locked method, totals and items, and every branch for the owner", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { state: "done", variantsDone: 3, oversized: 0, stopped: false } }));
    mock.queries.set(name(sv.totals), totals({ value: 142_000, items: 1, needsCost: 1, inTransit: { value: 13_500 } }));
    mock.paginated.set(name(sv.listItems), [{
      id: "values_1", branchId, branchName: "Beach shop", variantId: "variant_1", itemLabel: "Massage oil · 1 L", sku: "OIL-1",
      stockUnit: "ml", purchasePack: BOTTLE, quantity: 3000, value: 142_000, estimatedQty: 1000, missingQty: 0, estimatedRows: 1, missingRows: 0,
    }, {
      id: "values_2", branchId, branchName: "Beach shop", variantId: "variant_2", itemLabel: "Shampoo", sku: "SHA-1",
      stockUnit: "piece", quantity: 10, value: 2_000, estimatedQty: 0, missingQty: 0, estimatedRows: 1, missingRows: 0,
    }]);
    await render(createElement(StockValuationView));
    expect(text()).toContain("Locked: FIFO · since 18 Dec 2026 · existing stock valued");
    expect(text()).toContain("Items in stock");
    expect(text()).toContain("Items needing a cost");
    expect(text()).toContain("Items below zero");
    expect(text()).toContain("฿1,420.00");
    expect(text()).toContain("฿0.47 per ml · ฿473.33 per 1 L bottle");
    expect(text()).toContain("Estimated · 1,000 ml");
    // An estimate already used up but still in the average flags its item too.
    expect(text()).toContain("Estimated · used up");
    expect(text()).not.toContain("In transit");
    // On hand, then unit cost, then value.
    expect([...document.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["Item", "On hand", "Unit cost", "Value", "Flags"]);
    expect(tab("All branches").getAttribute("aria-controls")).toBe("valuation-scope-content");
    expect(document.getElementById("valuation-scope-content")).not.toBeNull();
    await click(tab("All branches"));
    expect(mock.queryArgs).toContainEqual([name(sv.totals), { branchId, allBranches: true }]);
    expect(text()).toContain("In transit");
    expect(text()).toContain("฿135.00");
  });

  it("says when totals are incomplete, for one branch and for all", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    mock.queries.set(name(sv.totals), totals({ partial: true, limit: 2500 }));
    await render(createElement(StockValuationView));
    expect(text()).toContain("Totals are incomplete");
    expect(text()).toContain("This branch has more than 2,500 items, so these totals count the first 2,500.");
    await click(tab("All branches"));
    expect(text()).toContain("There are more than 2,500 items across branches, so these totals count the first 2,500. Choose one branch for its exact total.");
  });

  it("searches names and SKUs after a pause, within 100 characters, and clears filters from an empty list", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    mock.queries.set(name(sv.totals), totals());
    await render(createElement(StockValuationView));
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search items by name or SKU"]')!;
    expect(search.maxLength).toBe(100);
    expect(document.querySelector('[aria-label="Filter by cost"]')).not.toBeNull();
    await type(search, "  oil ");
    expect(mock.queryArgs.filter(([query]) => query === name(sv.listItems)).at(-1)?.[1]).toEqual({ branchId });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 250)));
    expect(mock.queryArgs.filter(([query]) => query === name(sv.listItems)).at(-1)?.[1]).toEqual({ branchId, search: "oil" });
    expect(text()).toContain("No items match.");
    await click(button("Clear filters")!);
    expect(search.value).toBe("");
  });

  it("stops with a Resume for the owner when valuing existing stock fails", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { state: "running", variantsDone: 120, oversized: 0, stopped: true } }));
    mock.queries.set(name(sv.totals), totals());
    await render(createElement(StockValuationView));
    expect(text()).toContain("Valuing existing stock has stopped");
    expect(text()).toContain("It stopped after 120 items. Items it hasn't reached have no cost yet and are missing from the totals.");
    expect(text()).not.toContain("existing stock valued");
    const resume = mutation(sv.resume).mockResolvedValue(null);
    await click(button("Resume")!);
    expect(resume).toHaveBeenCalledWith({});
    expect(text()).toContain("Valuing existing stock has resumed.");

    mock.queries.set(name(sv.overview), overview({ isOwner: false, method: "fifo", since: started, backfill: { state: "running", variantsDone: 1, oversized: 0, stopped: true } }));
    await render(createElement(StockValuationView));
    expect(text()).toContain("It stopped after 1 item.");
    expect(button("Resume")).toBeUndefined();
  });

  it("points items set aside by the backfill to Needs a cost, labelling stock from before valuation", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { state: "done", variantsDone: 9, oversized: 1, stopped: false } }));
    mock.queries.set(name(sv.totals), totals());
    mock.paginated.set(name(sv.listNeedsCost), [needsCostRow({ balance: "seed", kind: "opening", sourceId: undefined, sourceRef: undefined, cost: "missing", remainingValue: 0 })]);
    await render(createElement(StockValuationView));
    expect(text()).toContain("1 item had a history the app couldn't replay, so their stock starts with no cost.");
    await click(button("Show Needs a cost")!);
    expect(tab("Needs a cost").getAttribute("aria-selected")).toBe("true");
    expect(text()).toContain("Stock from before valuation");
    expect(text()).toContain("OIL-1");
    expect(button("Show Needs a cost")).toBeUndefined();
  });

  it("enters a cost per pack for a needs-a-cost row and previews the new value", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    mock.queries.set(name(sv.totals), totals({ value: 27_000, items: 1, needsCost: 1 }));
    mock.paginated.set(name(sv.listNeedsCost), [needsCostRow()]);
    await render(createElement(StockValuationView));
    await click(tab("Needs a cost"));
    expect(text()).toContain("GR-0001");
    expect(text()).toContain("OIL-1");
    expect(text()).not.toContain("receipt_1");
    expect(text()).toContain("Estimated ฿270.00");
    expect(button("Enter cost")!.className).toContain("max-sm:h-11");
    await click(button("Enter cost")!);
    expect(text()).toContain("Cost in use: ฿0.45 per ml · ฿450.00 per 1 L bottle (estimated)");
    expect(button("1 L bottle")!.getAttribute("data-state")).toBe("on");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "500");
    expect(text()).toContain("New value ฿300.00");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-reason")!, "Supplier invoice arrived");
    const enterCost = mutation(sv.enterCost).mockResolvedValue({ revaluation: 3_000, units: 600 });
    await submit();
    expect(enterCost).toHaveBeenCalledWith({ branchId, layerId: "layer_1", unitCost: 50_000, per: "pack", reason: "Supplier invoice arrived" });
  });

  it("prices plain items per unit, and says when someone else entered the cost first", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    mock.queries.set(name(sv.totals), totals());
    mock.paginated.set(name(sv.listNeedsCost), [needsCostRow({
      stockUnit: undefined, purchasePack: undefined, cost: "missing", remainingQty: 4, remainingValue: 0, unitCost: { value: 0, quantity: 4 },
    })]);
    await render(createElement(StockValuationView));
    await click(tab("Needs a cost"));
    await click(button("Enter cost")!);
    expect(text()).toContain("No cost yet");
    expect(text()).toContain("Price per unit (THB)");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "12");
    expect(text()).toContain("New value ฿48.00");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-reason")!, "Invoice");
    mutation(sv.enterCost).mockRejectedValue(Object.assign(new Error("refused"), { data: { code: "STOCK_COST_NOT_NEEDED", message: "This row no longer needs a cost. Reload the list." } }));
    await submit();
    expect(text()).toContain("This cost was already entered. The list has updated.");
    mutation(sv.enterCost).mockRejectedValue(Object.assign(new Error("refused"), { data: { code: "STOCK_COST_LIST_CHANGED", message: "The list changed. Reload." } }));
    await submit();
    expect(text()).toContain("The list changed. Reload.");
  });

  it("lists an estimate already used up but still in the average, priced at what it came in at", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "average", since: started }));
    mock.queries.set(name(sv.totals), totals({ value: 1_000, items: 1, needsCost: 1 }));
    mock.paginated.set(name(sv.listNeedsCost), [needsCostRow({ remainingQty: 0, remainingValue: 0, usedUp: true, averaged: true, unitCost: { value: 45_000, quantity: 1000 } })]);
    await render(createElement(StockValuationView));
    await click(tab("Needs a cost"));
    expect(text()).toContain("Used up, still in the average · 1 × 1 L bottle (1,000 ml) came in estimated at ฿450.00");
    await click(button("Enter cost")!);
    expect(text()).toContain("1 × 1 L bottle (1,000 ml), used up");
    expect(text()).toContain("Cost in use: ฿0.45 per ml · ฿450.00 per 1 L bottle (estimated)");
    expect(text()).toContain("the stock's value moves by their share");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "500");
    // Its units are gone, so there is no new value to preview.
    expect(text()).not.toContain("New value");
  });

  it("lists an estimate returned to the supplier past its share as still moving the average", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "average", since: started }));
    mock.queries.set(name(sv.totals), totals({ value: 3_000, items: 1, needsCost: 1 }));
    mock.paginated.set(name(sv.listNeedsCost), [needsCostRow({
      remainingQty: 0, remainingValue: 0, usedUp: true, returned: true, averaged: true, unitCost: { value: 45_000, quantity: 1000 },
    })]);
    await render(createElement(StockValuationView));
    await click(tab("Needs a cost"));
    expect(text()).toContain("Returned to supplier, still affects the average · 1 × 1 L bottle (1,000 ml) came in estimated at ฿450.00");
    await click(button("Enter cost")!);
    expect(text()).toContain("1 × 1 L bottle (1,000 ml), returned to supplier");
    expect(text()).toContain("so entering its cost moves the stock's value the other way");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "500");
    expect(text()).not.toContain("New value");
  });

  it("marks an estimate with units left but a return past its share, without a preview", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "average", since: started }));
    mock.queries.set(name(sv.totals), totals({ value: 200, items: 1, needsCost: 1 }));
    mock.paginated.set(name(sv.listNeedsCost), [needsCostRow({ remainingQty: 2, remainingValue: 200, returned: true, averaged: true, unitCost: { value: 200, quantity: 2 } })]);
    await render(createElement(StockValuationView));
    await click(tab("Needs a cost"));
    expect(text()).toContain("Some returned to supplier, still affects the average");
    await click(button("Enter cost")!);
    expect(text()).toContain("in stock, some returned to supplier");
    expect(text()).toContain("so entering its cost moves the stock's value the other way");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "500");
    // Its cost moves the value the other way, not to what its units would be worth: no preview.
    expect(text()).not.toContain("New value");
  });

  it("under moving average, shows no new value for an estimate still in stock: its cost moves the value by its share", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "average", since: started }));
    mock.queries.set(name(sv.totals), totals({ value: 27_000, items: 1, needsCost: 1 }));
    mock.paginated.set(name(sv.listNeedsCost), [needsCostRow({ averaged: true })]);
    await render(createElement(StockValuationView));
    await click(tab("Needs a cost"));
    expect(text()).toContain("Estimated ฿270.00");
    await click(button("Enter cost")!);
    expect(text()).toContain("The stock's value moves by these units' share of the average");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "500");
    expect(text()).not.toContain("New value");
  });

  it("shows retail margins by item, marking a margin whose cost isn't actual, for whole Bangkok months", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { state: "done", variantsDone: 3, oversized: 0, stopped: false } }));
    mock.queries.set(name(sv.totals), totals());
    const margin = (over: Record<string, unknown>) => ({
      variantId: "variant_1", itemLabel: "Shampoo", sku: "SHA-1", stockUnit: "piece", units: 3, revenue: 84_112, cost: 30_000, estimated: 0, missing: 0,
      margin: 54_112, marginBp: 6_433, incomplete: false, ...over,
    });
    mock.queries.set(name(sm.margins), {
      started: true, method: "fifo", valuing: false, filling: true, partial: false, items: 2, hidden: 0,
      rows: [margin({}), margin({ variantId: "variant_2", itemLabel: "Face mask", sku: "MASK-1", units: 2, revenue: 56_075, cost: 0, margin: 56_075, marginBp: 10_000, missing: 1, incomplete: true })],
      totals: { revenue: 140_187, cost: 30_000, margin: 110_187, marginBp: 7_860, estimated: 0, missing: 1, incomplete: true, incompleteItems: 1 },
    });
    await render(createElement(StockValuationView));
    await click(tab("Margins"));
    const month = resortMonth(Date.now());
    expect(mock.queryArgs).toContainEqual([name(sm.margins), { branchId, from: month, to: month }]);
    expect(text()).toContain("Retail sales at this branch");
    expect(text()).toContain("Adding past sales");
    expect(text()).toContain("฿841.12");
    expect(text()).toContain("64.3%");
    expect(text()).toContain("Missing cost");
    expect(text()).toContain("1 item has sales costed at an estimate or with no cost, so the margin shown isn't final.");
    expect([...document.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["Item", "Units sold", "Revenue", "Cost", "Margin", "Margin %", "Flags"]);
    // The stock value totals are not read while Margins shows.
    mock.queryArgs = [];
    await render(createElement(StockValuationView));
    expect(mock.queryArgs.map(([fn]) => fn)).not.toContain(name(sv.totals));
    await click(tab("All branches"));
    expect(mock.queryArgs).toContainEqual([name(sm.margins), { branchId, allBranches: true, from: month, to: month }]);
    expect(text()).toContain("Retail sales at all branches");
  });

  it("says margins and losses wait for valuation, and when their totals are partial", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    mock.queries.set(name(sm.margins), { started: false });
    mock.queries.set(name(sm.losses), { started: false });
    await render(createElement(StockValuationView));
    await click(tab("Margins"));
    expect(text()).toContain("Margins appear once valuation has started.");
    await click(tab("Losses"));
    expect(text()).toContain("Losses appear once valuation has started.");

    const zero = { revenue: 0, cost: 0, margin: 0, marginBp: null, estimated: 0, missing: 0, incomplete: false, incompleteItems: 0 };
    mock.queries.set(name(sm.margins), { started: true, method: "fifo", valuing: false, filling: false, partial: true, items: 0, hidden: 0, rows: [], totals: zero });
    await click(tab("Margins"));
    expect(text()).toContain("This period has too many sales rows to total at once");
    expect(text()).toContain("No retail sales in this period.");
  });

  it("lists losses by reason with found stock apart, a transfer shortage as lost in transit, and in Thai", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    const row = (over: Record<string, unknown>) => ({
      branchId, branchName: "Beach shop", kind: "write_off", reasonCode: "damaged", lostUnits: 2, lostValue: 20_000, foundUnits: 0, foundValue: 0,
      movements: 1, estimated: 0, missing: 0, net: 20_000, incomplete: false, ...over,
    });
    mock.queries.set(name(sm.losses), {
      started: true, method: "fifo", valuing: false, partial: true,
      rows: [
        row({}), row({ kind: "transfer_short", reasonCode: null, lostUnits: 0, lostValue: 10_000, net: 10_000, missing: 1, incomplete: true }),
        row({ kind: "count", reasonCode: "found", lostUnits: 0, lostValue: 0, foundUnits: 2, foundValue: 8_000, net: -8_000 }),
        row({ kind: "adjust", reasonCode: "Shelf collapsed", lostValue: 5_000, net: 5_000 }),
      ],
      totals: { lostUnits: 3, lostValue: 35_000, foundUnits: 2, foundValue: 8_000, movements: 4, estimated: 0, missing: 1, net: 27_000, incomplete: true },
    });
    await render(createElement(StockValuationView));
    await click(tab("Losses"));
    expect(mock.queryArgs).toContainEqual([name(sm.losses), { branchId, month: resortMonth(Date.now()) }]);
    expect([...document.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["Reason", "Type", "Lost", "Found", "Net loss", "Movements", "Flags"]);
    for (const label of ["Damaged", "Write-off", "Lost in transit", "Transfer shortage", "Found", "Stock count", "Shelf collapsed", "฿350.00", "฿80.00", "฿270.00", "Missing cost"]) {
      expect(text()).toContain(label);
    }
    expect(text()).toContain("1 movement was costed at an estimate or with no cost");
    expect(text()).toContain("so these totals count only part of the month.");
    expect(text()).toContain("Each row matches Activity filtered by the same branch, month, type and reason.");

    await act(async () => root.render(createElement(IntlProvider, { ...intl, locale: "th", messages: thai as typeof commerce }, createElement(StockValuationView))));
    await click(tab("ของสูญเสีย"));
    expect(text()).toContain("สูญหายระหว่างโอน");
    expect(text()).toContain("2569");
  });

  it("dates the method in the reader's language", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    mock.queries.set(name(sv.totals), totals());
    await act(async () => root.render(createElement(IntlProvider, { ...intl, locale: "th", messages: thai as typeof commerce }, createElement(StockValuationView))));
    expect(text()).toContain("2569");
    expect(text()).not.toContain("Dec 2026");
  });
});

describe("movement inspect sheet", () => {
  it("shows the movement's cost to cost readers only", async () => {
    const movementId = "movement_1" as Id<"stockMovements">;
    mock.queries.set(name(api.commerce.stock.getMovement), {
      itemLabel: "Massage oil", kind: "sale", delta: -1000, before: 1500, after: 500, actorLabel: "Till", createdAt: started, canCorrect: false, reversibleQuantity: 0, reports: [],
    });
    mock.queries.set(name(sv.movementCost), { value: -48_500, cost: "estimated", inTransit: false });
    const props = { branchId, movementId, reportContext: null, onSuccess: vi.fn(), onClose: vi.fn() };
    await render(createElement(MovementInspectSheet, { ...props, access: { read: true, lead: true, canReadCost: true } as Parameters<typeof MovementInspectSheet>[0]["access"] }));
    expect(text()).toContain("Value");
    expect(text()).toContain("฿485.00 out");
    expect(text()).not.toContain("-฿485.00");
    expect(text()).toContain("Estimated");
    // A sale at no cost still went out.
    mock.queries.set(name(sv.movementCost), { value: 0, cost: "missing", inTransit: false });
    await render(createElement(MovementInspectSheet, { ...props, access: { read: true, lead: true, canReadCost: true } as Parameters<typeof MovementInspectSheet>[0]["access"] }));
    expect(text()).toContain("฿0.00 out");
    // A transfer shortage moves no units at the branch: its value was lost in transit, not brought in.
    mock.queries.set(name(api.commerce.stock.getMovement), {
      itemLabel: "Massage oil", kind: "transfer_short", delta: 0, before: 500, after: 500, actorLabel: "Receiver", createdAt: started, canCorrect: false, reversibleQuantity: 0, reports: [],
    });
    mock.queries.set(name(sv.movementCost), { value: -2_250, cost: "actual", inTransit: true });
    await render(createElement(MovementInspectSheet, { ...props, access: { read: true, lead: true, canReadCost: true } as Parameters<typeof MovementInspectSheet>[0]["access"] }));
    expect(text()).toContain("฿22.50 lost in transit");
    expect(text()).not.toContain("฿22.50 in");
    mock.queryArgs = [];
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render(createElement(MovementInspectSheet, { ...props, access: { read: true, receiver: true, canReadCost: false } as Parameters<typeof MovementInspectSheet>[0]["access"] }));
    expect(mock.queryArgs.map(([query]) => query)).not.toContain(name(sv.movementCost));
    expect(text()).not.toContain("฿485.00");
  });
});
