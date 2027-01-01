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
import { formatMonthSpan } from "@/shared/format/dates";
import { resortMonth } from "convex/shared/commerce/stockMargins";
import { shiftMonth } from "convex/shared/calendar";

const branchId = "branch_1" as Id<"branches">;
const BOTTLE = { label: "1 L bottle", size: 1000 };
const mock = vi.hoisted(() => ({
  queries: new Map<string, unknown>(),
  queryArgs: [] as [string, unknown][],
  paginated: new Map<string, unknown[]>(),
  statuses: new Map<string, string>(),
  failed: new Map<string, Error>(),
  loadMore: vi.fn(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: () => Promise.resolve([]) }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    mock.queryArgs.push([getFunctionName(ref), args]);
    return mock.queries.get(getFunctionName(ref));
  },
  // useQueryStatus: the same reads, with a failure handed back instead of thrown.
  useQueries: (queries: Record<string, { query: FunctionReference<"query">; args: unknown }>) => Object.fromEntries(Object.entries(queries).map(([key, { query, args }]) => {
    const name = getFunctionName(query);
    mock.queryArgs.push([name, args]);
    return [key, mock.failed.get(name) ?? mock.queries.get(name)];
  })),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args !== "skip") mock.queryArgs.push([getFunctionName(ref), args]);
    return { results: args === "skip" ? [] : mock.paginated.get(getFunctionName(ref)) ?? [], status: mock.statuses.get(getFunctionName(ref)) ?? "Exhausted", loadMore: mock.loadMore };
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
// The page's own URL: replace changes it and the page reads it back, as in the app.
const url = vi.hoisted(() => ({ search: "", listeners: new Set<() => void>() }));
vi.mock("@/platform/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  const replace = (href: string) => { url.search = href.split("?")[1] ?? ""; for (const listener of url.listeners) listener(); };
  const usePageSearchParams = () => {
    const search = useSyncExternalStore((listener) => { url.listeners.add(listener); return () => url.listeners.delete(listener); }, () => url.search);
    return useMemo(() => new URLSearchParams(search), [search]);
  };
  return {
    useRouter: () => ({ push: vi.fn(), replace }), usePageSearchParams, useSearchParams: usePageSearchParams,
    usePathname: () => "/admin/stock/valuation",
  };
});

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
/** The totals as the server pages them; `status` other than "Exhausted" is a sum still being counted. */
function setTotals(over: { rows?: number; value?: number; items?: number; needsCost?: number; belowZero?: number; inTransit?: number } = {}) {
  const { inTransit = 0, ...sum } = over;
  mock.paginated.set(name(sv.totalsPage), [{ rows: 1, value: 0, items: 0, needsCost: 0, belowZero: 0, ...sum }]);
  mock.paginated.set(name(sv.transitPage), [{ value: inTransit }]);
}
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
const tab = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) => item.textContent?.replace(/ [\d,]+$/, "") === label)!;
async function chooseOption(ariaLabel: string, optionLabel: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${ariaLabel}"]`)!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.trim() === optionLabel)!;
  await act(async () => option.click());
}
const submit = () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
function type(input: HTMLInputElement, value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  url.search = "";
  mock.queries.clear();
  mock.queryArgs = [];
  mock.statuses.clear();
  mock.failed.clear();
  mock.loadMore.mockReset();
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
    // What each method means is said once, where it is chosen.
    expect(text()).not.toContain("Each sale or service uses the cost of the oldest stock on the shelf");
    expect(text()).toContain("The owner starts it.");
    expect(button("Start valuation…")).toBeUndefined();

    mock.queries.set(name(sv.overview), overview());
    await render(createElement(StockValuationView));
    await click(button("Start valuation…")!);
    expect(text()).toContain("You can't undo this");
    expect(text()).toContain("The method locks for the whole company. Changing it later needs Revenue Department approval.");
    expect(text()).toContain("Suggested if your company has never reported stock in its accounts.");
    expect(text()).toContain("Each sale or service uses the cost of the oldest stock on the shelf");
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
    setTotals({ value: 142_000, items: 1, needsCost: 1, inTransit: 13_500 });
    mock.paginated.set(name(sv.listItems), [{
      id: "values_1", branchId, branchName: "Beach shop", variantId: "variant_1", itemLabel: "Massage oil · 1 L", sku: "OIL-1",
      stockUnit: "ml", purchasePack: BOTTLE, quantity: 3000, value: 142_000, estimatedQty: 1000, missingQty: 0, estimatedRows: 1, missingRows: 0,
    }, {
      id: "values_2", branchId, branchName: "Beach shop", variantId: "variant_2", itemLabel: "Shampoo", sku: "SHA-1",
      stockUnit: "piece", quantity: 10, value: 2_000, estimatedQty: 0, missingQty: 0, estimatedRows: 1, missingRows: 0,
    }]);
    await render(createElement(StockValuationView));
    expect(text()).toContain("Locked: FIFO · since 18 Dec 2026 · existing stock valued");
    // What the list holds is over it, how many need a cost is on their tab, and a count of zero isn't said.
    expect(text()).toContain("1 item in stock");
    expect(tab("Needs a cost").textContent).toBe("Needs a cost 1");
    expect(text()).not.toContain("Items below zero");
    // Each value has its share of the biggest one beside it.
    expect([...document.querySelectorAll<HTMLElement>("li [data-slot=value-bar] > span")].map((bar) => bar.style.width)).toEqual(["100%", `${2_000 / 142_000 * 100}%`]);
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
    expect(mock.queryArgs).toContainEqual([name(sv.totalsPage), { branchId, allBranches: true }]);
    expect(text()).toContain("In transit");
    expect(text()).toContain("฿135.00");
  });

  it("loads every page of the totals and says it is still counting until the last is in", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: doneBackfill }));
    setTotals({ rows: 500, value: 142_000, items: 400, needsCost: 3 });
    mock.statuses.set(name(sv.totalsPage), "CanLoadMore");
    await render(createElement(StockValuationView));
    expect(mock.loadMore).toHaveBeenCalledWith(500);
    expect(figures()["Stock value"]).toEqual(["Counting…", "500 lines counted so far"]);
    // Nothing of the part counted so far is shown as a total.
    expect(text()).not.toContain("฿1,420.00");
    expect(text()).not.toContain("items in stock");
    mock.statuses.set(name(sv.totalsPage), "Exhausted");
    await render(createElement(StockValuationView));
    expect(figures()["Stock value"]).toEqual(["฿1,420.00", "Not final, some costs are missing or estimated"]);
    expect(text()).toContain("400 items in stock");
    // More units used than recorded: said, with one tap to those items.
    setTotals({ rows: 500, value: 142_000, items: 400, belowZero: 2 });
    await render(createElement(StockValuationView));
    await click(button("Items below zero 2")!);
    expect(lastCall(name(sv.listItems))).toEqual({ branchId, flag: "belowZero" });
  });

  it("looks through further pages by itself for what wasn't used, instead of showing an empty one", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: doneBackfill }));
    setTotals({ value: 142_000, items: 400 });
    url.search = "show=idle";
    mock.statuses.set(name(sv.listItems), "CanLoadMore");
    mock.loadMore.mockClear();
    await render(createElement(StockValuationView));
    expect(lastCall(name(sv.listItems))).toEqual({ branchId, flag: "idle" });
    expect(mock.loadMore).toHaveBeenCalled();
    expect(text()).not.toContain("No matches on this page");
    expect(button("Load more items")).toBeUndefined();
  });

  it("shows December's value on top and item by item, with what it can't know, and keeps the month in the address", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { ...doneBackfill, oversized: 0, doneAt: started } }));
    setTotals({ value: 999_00, items: 2 });
    mock.queries.set(name(sm.margins), marginReport());
    mock.queries.set(name(sm.losses), lossReport());
    const item = (id: string, over: Record<string, unknown>) => ({
      id, branchId, branchName: "Beach shop", variantId: id, itemLabel: id, stockUnit: "piece", quantity: 0, value: 0,
      estimatedQty: 0, missingQty: 0, estimatedRows: 0, missingRows: 0, ...over,
    });
    mock.paginated.set(name(sv.monthEndItemsPage), [
      item("Towel", { quantity: 4, value: 40_000 }), item("Soap", { quantity: 9, value: 9_900, missingRows: 1 }),
      // Delivered for the first time after the month: nothing then.
      item("Robe", { quantity: 2, value: 50_000 }),
      // Five came without a price and have all been sold since: nothing about it looks unfinished today.
      item("Balm", { quantity: 0, value: 0 }),
    ]);
    mock.paginated.set(name(sv.sinceMonthPage), [
      { branchId, variantId: "Towel", quantity: -6, value: -55_000, transit: 0, later: 0, rebuilt: false, unsure: false },
      { branchId, variantId: "Robe", quantity: 2, value: 50_000, transit: 0, later: 0, rebuilt: false, unsure: false },
      { branchId, variantId: "Soap", quantity: 0, value: 1_200, transit: 0, later: 1_200, rebuilt: false, unsure: true },
      { branchId, variantId: "Balm", quantity: -5, value: 0, transit: 0, later: 0, rebuilt: false, unsure: true },
    ]);
    const last = shiftMonth(resortMonth(Date.now()), -1);
    await render(createElement(StockValuationView));
    await chooseOption("Month", formatMonthSpan(last, last, "en"));
    expect(url.search).toBe(`month=${last}`);
    expect(mock.queryArgs).toContainEqual([name(sv.sinceMonthPage), { branchId, month: last }]);
    const label = Object.keys(figures())[0];
    expect(label).toMatch(/^Value on /);
    // 40,000 + 55,000 for towels, 9,900 − 1,200 for soap, nothing for robes.
    expect(figures()[label][0]).toBe("฿1,037.00");
    expect(text()).toContain("฿12.00 of cost for goods from before");
    expect(text()).toContain("2 items here have costs that aren't final.");
    expect(text()).not.toContain("Robe");
    expect([...document.querySelectorAll("li")].map((row) => row.textContent)).toEqual(["Balm฿0.00Not final5 piece", "Soap฿87.00Not final9 piece", "Towel฿950.0010 piece"]);
    expect(button("Download CSV")).toBeDefined();
    // Today's counters are about now, so they leave the page for a past month.
    expect(text()).not.toContain("Items below zero");
    await click(tab("Losses"));
    expect(lastCall(name(sm.losses))).toEqual({ branchId, month: last });
  });

  it("says items it can't rebuild aren't in a past month's total", async () => {
    const after = Date.UTC(2099, 0, 1);
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { ...doneBackfill, oversized: 2, doneAt: after } }));
    setTotals();
    mock.paginated.set(name(sv.monthEndItemsPage), [{
      id: "seeded", branchId, branchName: "Beach shop", variantId: "seeded", itemLabel: "Old stock", quantity: 5, value: 0,
      estimatedQty: 0, missingQty: 5, estimatedRows: 0, missingRows: 1,
    }]);
    mock.paginated.set(name(sv.sinceMonthPage), [{ branchId, variantId: "seeded", quantity: 0, value: 0, transit: 0, later: 0, rebuilt: true, unsure: false }]);
    url.search = `month=${shiftMonth(resortMonth(Date.now()), -1)}`;
    await render(createElement(StockValuationView));
    expect(text()).toContain("2 items couldn't be rebuilt from history");
    expect(text()).toContain("Old stockNot known");
  });

  it("keeps the item search and filter in the address, so a reload shows the same list", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    setTotals();
    url.search = "q=towel&show=belowZero";
    await render(createElement(StockValuationView));
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Search items by name or SKU"]')!.value).toBe("towel");
    expect(mock.queryArgs).toContainEqual([name(sv.listItems), { branchId, search: "towel", flag: "belowZero" }]);
    await type(document.querySelector<HTMLInputElement>('input[aria-label="Search items by name or SKU"]')!, "soap");
    expect(url.search).toBe("q=soap&show=belowZero");
    await click(button("Clear filters")!);
    expect(url.search).toBe("");
  });

  it("searches names and SKUs after a pause, within 100 characters, and clears filters from an empty list", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    setTotals();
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
    setTotals();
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
    setTotals();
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
    setTotals({ value: 27_000, items: 1, needsCost: 1 });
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
    setTotals();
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
    setTotals({ value: 1_000, items: 1, needsCost: 1 });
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
    setTotals({ value: 3_000, items: 1, needsCost: 1 });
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
    setTotals({ value: 200, items: 1, needsCost: 1 });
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
    setTotals({ value: 27_000, items: 1, needsCost: 1 });
    mock.paginated.set(name(sv.listNeedsCost), [needsCostRow({ averaged: true })]);
    await render(createElement(StockValuationView));
    await click(tab("Needs a cost"));
    expect(text()).toContain("Estimated ฿270.00");
    await click(button("Enter cost")!);
    expect(text()).toContain("The stock's value moves by these units' share of the average");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "500");
    expect(text()).not.toContain("New value");
  });

  const margin = (over: Record<string, unknown> = {}) => ({
    variantId: "variant_1", itemLabel: "Shampoo", sku: "SHA-1", stockUnit: "piece", units: 3, revenue: 84_112, cost: 30_000, estimated: 0, missing: 0,
    margin: 54_112, marginBp: 6_433, incomplete: false, ...over,
  });
  const marginReport = (over: Record<string, unknown> = {}) => ({
    started: true, method: "fifo", valuing: false, filling: false, stalled: false, partial: false, covered: null, limit: 8000, items: 1, hidden: 0,
    rows: [margin()], totals: { revenue: 84_112, cost: 30_000, margin: 54_112, marginBp: 6_433, estimated: 0, missing: 0, incomplete: false, incompleteItems: 0 }, ...over,
  });
  const lossRow = (over: Record<string, unknown> = {}) => ({
    branchId, branchName: "Beach shop", kind: "write_off", reasonCode: "damaged", lostUnits: 2, lostValue: 20_000, foundUnits: 0, foundValue: 0,
    movements: 1, estimated: 0, missing: 0, net: 20_000, incomplete: false, ...over,
  });
  const lossReport = (over: Record<string, unknown> = {}) => ({
    started: true, method: "fifo", valuing: false, partial: false, counted: [], rows: [lossRow()],
    totals: { lostUnits: 2, lostValue: 20_000, foundUnits: 0, foundValue: 0, movements: 1, estimated: 0, missing: 0, net: 20_000, incomplete: false }, ...over,
  });
  const lastCall = (fn: string) => mock.queryArgs.filter(([called]) => called === fn).at(-1)?.[1];

  it("shows retail margins by item, marking a margin whose cost isn't actual, for whole Bangkok months", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { state: "done", variantsDone: 3, oversized: 0, stopped: false } }));
    setTotals();
    mock.queries.set(name(sm.margins), marginReport({
      filling: true, items: 2,
      rows: [margin(), margin({ variantId: "variant_2", itemLabel: "Face mask", sku: "MASK-1", units: 2, revenue: 56_075, cost: 0, margin: 56_075, marginBp: 10_000, missing: 1, incomplete: true })],
      totals: { revenue: 140_187, cost: 30_000, margin: 110_187, marginBp: 7_860, estimated: 0, missing: 1, incomplete: true, incompleteItems: 1 },
    }));
    await render(createElement(StockValuationView));
    await click(tab("Margins"));
    const month = resortMonth(Date.now());
    expect(lastCall(name(sm.margins))).toEqual({ branchId, from: month, to: month });
    // The period's months; the intro sits behind its info button, not on the page.
    expect(document.querySelector("[data-testid=margins-months]")?.textContent).toMatch(/^[A-Z][a-z]+ \d{4}, through today$/);
    expect(document.querySelector('button[aria-label="About margins"]')).not.toBeNull();
    expect(text()).not.toContain("Retail sales at this branch");
    expect(text()).toContain("Adding past sales");
    expect(text()).toContain("฿841.12");
    expect(text()).toContain("64.3%");
    expect(text()).toContain("No cost");
    expect(text()).toContain("1 item was sold at an estimated cost, or with no cost recorded. Costs entered later apply to stock on hand, not to past sales.");
    expect(text()).toContain("Range-priced pickups (a deposit first, the price set at pickup) are not included.");
    expect([...document.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["Item", "Units sold", "Revenue", "Cost", "Margin", "Margin %"]);
    // The flag sits in the item's own cell.
    const maskRow = [...document.querySelectorAll("tr")].find((row) => row.textContent?.includes("Face mask"))!;
    expect(maskRow.querySelector("td")?.textContent).toContain("No cost");

    await click(tab("All branches"));
    expect(lastCall(name(sm.margins))).toEqual({ branchId, allBranches: true, from: month, to: month });
  });

  it("words a packed item with no unit of its own in Thai on a margins row, with no English left", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { state: "done", variantsDone: 3, oversized: 0, stopped: false } }));
    setTotals();
    mock.queries.set(name(sm.margins), marginReport({
      rows: [margin({ itemLabel: "ถุงมือ", sku: "BOX-1", stockUnit: undefined, purchasePack: { label: "กล่อง", size: 3 }, units: 7 })],
    }));
    await renderThai(createElement(StockValuationView));
    await click(tab("กำไรขั้นต้น"));
    expect(text()).toContain("2 × กล่อง + 1 หน่วย (7 หน่วย)");
    expect(text()).not.toContain("units");
    expect(englishLeft()).toEqual([]);
  });

  it("asks margins for the chosen period, keeps it across tabs, and opens Needs a cost from an incomplete margin", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { state: "done", variantsDone: 3, oversized: 0, stopped: false } }));
    setTotals();
    mock.queries.set(name(sm.losses), lossReport());
    mock.queries.set(name(sm.margins), marginReport({ totals: { revenue: 84_112, cost: 30_000, margin: 54_112, marginBp: 6_433, estimated: 1, missing: 0, incomplete: true, incompleteItems: 1 } }));
    await render(createElement(StockValuationView));
    await click(tab("Margins"));
    const month = resortMonth(Date.now());
    await chooseOption("Period", "Last 3 months");
    expect(lastCall(name(sm.margins))).toEqual({ branchId, from: shiftMonth(month, -2), to: month });
    await chooseOption("Period", "Last month");
    expect(lastCall(name(sm.margins))).toEqual({ branchId, from: shiftMonth(month, -1), to: shiftMonth(month, -1) });
    // Last month is over: no "through today".
    expect(document.querySelector("[data-testid=margins-months]")?.textContent).toMatch(/^[A-Z][a-z]+ \d{4}$/);

    await click(tab("Losses"));
    await chooseOption("Month", formatMonthSpan(shiftMonth(month, -2), shiftMonth(month, -2), "en"));
    expect(lastCall(name(sm.losses))).toEqual({ branchId, month: shiftMonth(month, -2) });
    await click(tab("Margins"));
    expect(lastCall(name(sm.margins))).toEqual({ branchId, from: shiftMonth(month, -1), to: shiftMonth(month, -1) });
    await click(tab("Losses"));
    expect(lastCall(name(sm.losses))).toEqual({ branchId, month: shiftMonth(month, -2) });

    await click(tab("Margins"));
    await click(button("Show Needs a cost")!);
    expect(tab("Value").getAttribute("aria-selected")).toBe("true");
    expect(tab("Needs a cost").getAttribute("aria-selected")).toBe("true");
  });

  const figures = () => Object.fromEntries([...document.querySelector("[data-slot=valuation-figures]")!.children]
    // The hint's full words: the line may show a shorter one and read the full one out.
    .map((item) => [item.querySelector("dt")!.textContent, [...item.querySelectorAll("dd")].map((value) => value.title || value.textContent)]));
  const doneBackfill = { state: "done", variantsDone: 3, oversized: 0, stopped: false };

  it("puts the stock value and this month's margin and net loss on top of every tab, from the tabs' own queries", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: doneBackfill }));
    setTotals({ value: 142_000, items: 1 });
    mock.queries.set(name(sm.margins), marginReport());
    mock.queries.set(name(sm.losses), lossReport());
    await render(createElement(StockValuationView));
    const month = resortMonth(Date.now());
    const monthName = formatMonthSpan(month, month, "en");
    const shown = { "Stock value": ["฿1,420.00"], Margin: ["฿541.12", monthName], "Net loss": ["฿200.00", monthName] };
    expect(figures()).toEqual(shown);
    // The Value tab doesn't say the stock value a second time.
    expect(text().split("฿1,420.00")).toHaveLength(2);
    expect(mock.queryArgs).toContainEqual([name(sm.margins), { branchId, from: month, to: month }]);
    expect(mock.queryArgs).toContainEqual([name(sm.losses), { branchId, month }]);
    for (const section of ["Margins", "Losses"]) {
      await click(tab(section));
      expect(figures()).toEqual(shown);
    }
    await click(tab("All branches"));
    expect(mock.queryArgs).toContainEqual([name(sm.losses), { branchId, allBranches: true, month }]);
  });

  it("asks for the month's two reports only once the value is in, so they don't hold the first rows back", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: doneBackfill }));
    mock.queries.set(name(sm.margins), marginReport());
    mock.queries.set(name(sm.losses), lossReport());
    const asked = () => mock.queryArgs.map(([query]) => query).filter((query) => query === name(sm.margins) || query === name(sm.losses));
    const month = resortMonth(Date.now());
    const monthName = formatMonthSpan(month, month, "en");
    mock.statuses.set(name(sv.totalsPage), "LoadingFirstPage");
    await render(createElement(StockValuationView));
    expect(mock.queryArgs.map(([query]) => query)).toContain(name(sv.totalsPage));
    expect(asked()).toEqual([]);
    expect(figures()).toEqual({ "Stock value": ["Counting…", "0 lines counted so far"], Margin: ["…", monthName], "Net loss": ["…", monthName] });
    mock.statuses.clear();
    setTotals({ value: 142_000, items: 1 });
    await render(createElement(StockValuationView));
    expect(new Set(asked())).toEqual(new Set([name(sm.margins), name(sm.losses)]));
    expect(figures()).toEqual({ "Stock value": ["฿1,420.00"], Margin: ["฿541.12", monthName], "Net loss": ["฿200.00", monthName] });
  });

  it("says a figure isn't final when a cost is estimated or missing, and shows no figure that isn't whole", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: doneBackfill }));
    setTotals({ value: 142_000, items: 1, needsCost: 1 });
    mock.queries.set(name(sm.margins), marginReport({ totals: { revenue: 84_112, cost: 30_000, margin: 54_112, marginBp: 6_433, estimated: 1, missing: 0, incomplete: true, incompleteItems: 1 } }));
    mock.queries.set(name(sm.losses), lossReport({ totals: { lostUnits: 2, lostValue: 20_000, foundUnits: 0, foundValue: 0, movements: 1, estimated: 0, missing: 1, net: 20_000, incomplete: true } }));
    await render(createElement(StockValuationView));
    for (const [value, hint] of Object.values(figures())) {
      expect(value).toMatch(/^฿/);
      expect(hint).toContain("Not final, some costs are missing or estimated");
    }

    const month = resortMonth(Date.now());
    const incomplete = `${formatMonthSpan(month, month, "en")} · Not complete yet`;
    setTotals({ rows: 1500, value: 142_000, items: 1400 });
    mock.statuses.set(name(sv.totalsPage), "LoadingMore");
    mock.queries.set(name(sm.losses), lossReport({ valuing: true }));
    for (const state of [{ filling: true }, { filling: true, stalled: true }, { valuing: true, filling: true }, { partial: true }]) {
      mock.queries.set(name(sm.margins), marginReport(state));
      await render(createElement(StockValuationView));
      expect(figures()).toEqual({ "Stock value": ["Counting…", "1,500 lines counted so far"], Margin: ["—", incomplete], "Net loss": ["—", incomplete] });
    }
    expect(text()).not.toContain("฿1,420.00");
    // While existing stock is still being valued, the Value tab says what is counted so far.
    mock.statuses.clear();
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { ...doneBackfill, state: "running" } }));
    await render(createElement(StockValuationView));
    expect(figures()["Stock value"]).toEqual(["Counting…"]);
    expect(text()).toContain("Stock value so far ฿1,420.00");
  });

  it("opens the tab, scope and period a link names, and reads anything else as the default", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: doneBackfill }));
    mock.queries.set(name(sm.margins), marginReport());
    mock.queries.set(name(sm.losses), lossReport());
    const month = resortMonth(Date.now());
    url.search = `section=losses&scope=all&period=last3&month=${shiftMonth(month, -2)}`;
    await render(createElement(StockValuationView));
    expect(tab("Losses").getAttribute("aria-selected")).toBe("true");
    expect(tab("All branches").getAttribute("aria-selected")).toBe("true");
    expect(lastCall(name(sm.losses))).toEqual({ branchId, allBranches: true, month: shiftMonth(month, -2) });
    await click(tab("Margins"));
    expect(mock.queryArgs).toContainEqual([name(sm.margins), { branchId, allBranches: true, from: shiftMonth(month, -2), to: month }]);
    expect(url.search).toBe(`section=margins&scope=all&period=last3&month=${shiftMonth(month, -2)}`);
    await click(tab("Beach shop"));
    await chooseOption("Period", "This month");
    await click(tab("Value"));
    await click(tab("Needs a cost"));
    expect(url.search).toBe(`month=${shiftMonth(month, -2)}&view=needs-cost`);

    for (const search of ["section=nope&scope=some&period=forever&month=2026-13", `section=value&month=${shiftMonth(month, -40)}`, `month=${shiftMonth(month, 1)}`]) {
      await act(async () => { url.search = search; for (const listener of url.listeners) listener(); });
      expect(tab("Value").getAttribute("aria-selected")).toBe("true");
      await click(tab("Losses"));
      expect(lastCall(name(sm.losses))).toEqual({ branchId, month });
    }
  });

  it("keeps the all-branches scope to the owner, whatever the link says", async () => {
    mock.queries.set(name(sv.overview), overview({ isOwner: false, method: "fifo", since: started, backfill: doneBackfill }));
    url.search = "scope=all";
    await render(createElement(StockValuationView));
    expect(mock.queryArgs.map(([, args]) => args)).not.toContainEqual(expect.objectContaining({ allBranches: true }));
  });

  const price = () => document.querySelector<HTMLInputElement>("#enter-cost-price")!;
  const plainRow = (layerId: string, itemLabel: string) => needsCostRow({
    layerId, itemLabel, sku: layerId, stockUnit: undefined, purchasePack: undefined, remainingQty: 4, unitCost: { value: 0, quantity: 4 }, cost: "missing",
  });
  async function openCosts(rows: unknown[]) {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    mock.paginated.set(name(sv.listNeedsCost), rows);
    url.search = "view=needs-cost";
    await render(createElement(StockValuationView));
    await click(button("Enter cost")!);
  }

  it("saves a cost and opens the next item, keeping the reason but never the price", async () => {
    const [soap, balm, candle] = [plainRow("soap", "Soap"), plainRow("balm", "Balm"), plainRow("candle", "Candle")];
    const enterCost = mutation(sv.enterCost);
    enterCost.mockImplementation(async ({ layerId }) => {
      mock.paginated.set(name(sv.listNeedsCost), [soap, balm, candle].slice([soap, balm, candle].findIndex((row) => row.layerId === layerId) + 1));
    });
    await openCosts([soap, balm, candle]);
    expect(button("Save and next")).toBeDefined();
    await type(price(), "450");
    await click(button("Supplier invoice arrived")!);
    expect(button("Save ฿450 and next")).toBeDefined();
    await submit();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Balm");
    expect(price().value).toBe("");
    expect(document.querySelector<HTMLInputElement>("#enter-cost-reason")!.value).toBe("Supplier invoice arrived");
    // The kept reason is no unsaved edit, but it is never saved without a price of its own.
    await submit();
    expect(enterCost).toHaveBeenCalledOnce();
    expect(text()).toContain("Enter the price.");
    await type(price(), "20.50");
    await submit();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Candle");
    await type(price(), "7");
    expect(button("Save ฿7")).toBeDefined();
    await submit();
    expect(enterCost.mock.calls.map(([args]) => [args.layerId, args.unitCost, args.reason])).toEqual([
      ["soap", 45_000, "Supplier invoice arrived"], ["balm", 2_050, "Supplier invoice arrived"], ["candle", 700, "Supplier invoice arrived"],
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("never calls the last loaded row the last while more may follow", async () => {
    const [soap, balm] = [plainRow("soap", "Soap"), plainRow("balm", "Balm")];
    mock.statuses.set(name(sv.listNeedsCost), "LoadingMore");
    await openCosts([soap]);
    await type(price(), "450");
    await click(button("Supplier invoice arrived")!);
    const save = () => button("Save ฿450 and next")!;
    expect(save().disabled).toBe(true);
    expect(text()).toContain("Loading the next item…");
    await submit();
    expect(mutation(sv.enterCost)).not.toHaveBeenCalled();
    // Pages with nothing to enter are followed to the end of the list, however many there are.
    for (let page = 0; page < 8; page++) {
      for (const status of ["CanLoadMore", "LoadingMore"]) {
        mock.statuses.set(name(sv.listNeedsCost), status);
        await act(async () => { url.search += "&live=1"; for (const listener of url.listeners) listener(); });
      }
    }
    expect(mock.loadMore.mock.calls.length).toBeGreaterThanOrEqual(8);
    mock.statuses.set(name(sv.listNeedsCost), "CanLoadMore");
    mock.paginated.set(name(sv.listNeedsCost), [soap, balm]);
    await act(async () => { url.search += "&live=1"; for (const listener of url.listeners) listener(); });
    expect(save().disabled).toBe(false);
  });

  it.each([
    ["the save lands", undefined],
    ["the row turns out to be priced already", "STOCK_COST_NOT_NEEDED"],
  ])("stays open while the next item loads, when someone else prices the only loaded one and then %s", async (_name, code) => {
    const [soap, balm, candle] = [plainRow("soap", "Soap"), plainRow("balm", "Balm"), plainRow("candle", "Candle")];
    const list = async (rows: unknown[], status: string) => {
      mock.paginated.set(name(sv.listNeedsCost), rows);
      mock.statuses.set(name(sv.listNeedsCost), status);
      await act(async () => { url.search += "&live=1"; for (const listener of url.listeners) listener(); });
    };
    const enterCost = mutation(sv.enterCost).mockImplementationOnce(async () => {
      // Balm, the only row loaded after this one, is priced elsewhere; the page after it isn't here yet.
      await list(code ? [soap] : [], "LoadingMore");
      if (code) throw Object.assign(new Error("refused"), { data: { code, message: "No" } });
    });
    mock.statuses.set(name(sv.listNeedsCost), "CanLoadMore");
    await openCosts([soap, balm]);
    await type(price(), "5");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-reason")!, "Invoice");
    await submit();
    const sheet = () => document.querySelector('[role="dialog"]')?.textContent;
    expect(sheet()).toContain("Loading the next item…");
    expect(button("Save and next")!.disabled).toBe(true);
    expect(price().disabled).toBe(true);
    expect(price().value).toBe("");
    await submit();
    expect(enterCost).toHaveBeenCalledOnce();
    await list([candle], "Exhausted");
    expect(sheet()).toContain("Candle");
    expect(sheet()).toContain(code ? "Skipped 2 rows" : "Skipped 1 row: it already had a cost.");
    expect(price().disabled).toBe(false);
    expect(document.querySelector<HTMLInputElement>("#enter-cost-reason")!.value).toBe("Invoice");
  });

  it("closes once the list ends with nothing left to enter after a held row", async () => {
    const soap = plainRow("soap", "Soap");
    const balm = plainRow("balm", "Balm");
    const list = async (status: string) => {
      mock.paginated.set(name(sv.listNeedsCost), []);
      mock.statuses.set(name(sv.listNeedsCost), status);
      await act(async () => { url.search += "&live=1"; for (const listener of url.listeners) listener(); });
    };
    mutation(sv.enterCost).mockImplementationOnce(() => list("LoadingMore"));
    mock.statuses.set(name(sv.listNeedsCost), "CanLoadMore");
    await openCosts([soap, balm]);
    await type(price(), "5");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-reason")!, "Invoice");
    await submit();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await list("Exhausted");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps the page when a report fails: its figure is empty and its tab says why", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    setTotals();
    mock.queries.set(name(sm.losses), lossReport());
    mock.failed.set(name(sm.margins), new Error("boom"));
    await render(createElement(StockValuationView));
    expect(text()).toContain("Couldn’t load");
    expect(text()).toContain("Net loss");
    await click(tab("Margins"));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Reload the page to try again.");
    mock.failed.set(name(sm.losses), new Error("boom"));
    await click(tab("Losses"));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t load");
  });

  it("skips an item someone else priced meanwhile and says so", async () => {
    const [soap, balm, candle, mask] = ["soap", "balm", "candle", "mask"].map((id) => plainRow(id, id));
    const enterCost = mutation(sv.enterCost).mockImplementationOnce(async () => {
      // The live list updates before the save answers, as Convex does.
      mock.paginated.set(name(sv.listNeedsCost), [candle, mask]);
      await act(async () => { url.search += "&live=1"; for (const listener of url.listeners) listener(); });
    });
    await openCosts([soap, balm, candle, mask]);
    await type(price(), "5");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-reason")!, "Invoice");
    await submit();
    const sheet = () => document.querySelector('[role="dialog"]')!.textContent;
    expect(sheet()).toContain("candle");
    expect(sheet()).toContain("Skipped 1 row: it already had a cost.");
    // Priced by someone else while this one was open: refused, so nothing is entered twice, and the price goes with it.
    enterCost.mockRejectedValueOnce(Object.assign(new Error("refused"), { data: { code: "STOCK_COST_NOT_NEEDED", message: "No" } }));
    await type(price(), "9");
    await submit();
    expect(sheet()).toContain("mask");
    expect(sheet()).toContain("Skipped 1 row: it already had a cost.");
    expect(price().value).toBe("");
  });

  it("asks before throwing away a typed cost", async () => {
    await openCosts([plainRow("soap", "Soap")]);
    await type(price(), "450");
    await click(button("Cancel")!);
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(price().value).toBe("450");
  });

  it("shows no margin percent without revenue, a negative margin in red, and no all-branches choice for a non-owner", async () => {
    mock.queries.set(name(sv.overview), overview({ isOwner: false, method: "fifo", since: started, backfill: { state: "done", variantsDone: 3, oversized: 0, stopped: false } }));
    mock.queries.set(name(sm.margins), marginReport({
      rows: [margin({ revenue: 0, cost: 5_000, margin: -5_000, marginBp: null }), margin({ variantId: "variant_2", itemLabel: "Face mask", revenue: 10_000, cost: 12_000, margin: -2_000, marginBp: -2_000 })],
      totals: { revenue: 10_000, cost: 17_000, margin: -7_000, marginBp: -7_000, estimated: 0, missing: 0, incomplete: false, incompleteItems: 0 },
    }));
    await render(createElement(StockValuationView));
    expect(tab("All branches")).toBeUndefined();
    await click(tab("Margins"));
    const cells = (item: string) => [...[...document.querySelectorAll("tr")].find((row) => row.textContent?.includes(item))!.querySelectorAll("td")];
    expect(cells("Shampoo").at(-1)?.textContent).toBe("—");
    expect(cells("Face mask").at(-1)?.textContent).toBe("-20%");
    expect(cells("Face mask").at(-2)?.className).toContain("text-red-700");
    expect(cells("Shampoo").at(-2)?.className).toContain("text-red-700");
  });

  it("says when adding past sales stopped: the owner resumes it, anyone else is told to ask", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: { state: "done", variantsDone: 3, oversized: 0, stopped: false } }));
    mock.queries.set(name(sm.margins), marginReport({ filling: true, stalled: true }));
    mutation(sm.resume).mockResolvedValue(null);
    await render(createElement(StockValuationView));
    await click(tab("Margins"));
    expect(text()).toContain("Adding past sales has stopped");
    expect(text()).not.toContain("Margins for earlier sales are being added");
    await click(button("Resume")!);
    expect(mutation(sm.resume)).toHaveBeenCalledWith({});
    expect(text()).toContain("Adding past sales again.");

    mock.queries.set(name(sv.overview), overview({ isOwner: false, method: "fifo", since: started, backfill: { state: "done", variantsDone: 3, oversized: 0, stopped: false } }));
    await render(createElement(StockValuationView));
    expect(text()).toContain("Ask the owner to resume it here.");
    expect(button("Resume")).toBeUndefined();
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
    const month = resortMonth(Date.now());
    mock.queries.set(name(sm.margins), marginReport({ partial: true, covered: { from: month, to: month }, rows: [], items: 0, totals: zero }));
    await click(tab("Margins"));
    expect(text()).toContain("This period has more than 8,000 item totals by month to add up at once, so these totals cover");
    expect(text()).toContain("No retail sales in this period.");
    mock.queries.set(name(sm.margins), marginReport({ partial: true, covered: null, rows: [], items: 0, totals: zero }));
    await click(tab("All branches"));
    expect(text()).toContain("item totals to add up at once, so these totals count only part of it. Choose one branch to total more.");
  });

  it("shows what treatments used by item for the month picked, and names an item without a cost instead of ฿0", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, backfill: doneBackfill }));
    const item = (over: Record<string, unknown>) => ({ variantId: "variant_1", itemLabel: "Massage oil", stockUnit: "ml", units: 1_500, value: 45_000, estimated: 0, missing: 0, ...over });
    mock.queries.set(name(sm.used), {
      started: true, valuing: false, partial: false, counted: [], hidden: 2, total: 57_000, estimated: true, noCost: ["Sea salt", "Clay"],
      rows: [item({}), item({ variantId: "variant_2", itemLabel: "Clay", value: 12_000, missing: 1 }), item({ variantId: "variant_3", itemLabel: "Sea salt", units: 4, stockUnit: "piece", value: 0, missing: 2 })],
    });
    const month = resortMonth(Date.now()), last = shiftMonth(month, -1);
    url.search = `section=used&month=${last}`;
    await render(createElement(StockValuationView));
    expect(tab("Used in treatments").getAttribute("aria-selected")).toBe("true");
    expect(lastCall(name(sm.used))).toEqual({ branchId, month: last });
    expect(text()).toContain("Not in the total, because no cost is recorded: Sea salt, Clay.");
    const rows = [...document.querySelectorAll('ul[aria-label="Value by item"] > li')].map((row) => row.textContent);
    expect(rows).toEqual(["Massage oil฿450.001,500 ml", "Clay฿120.001,500 mlNo cost", expect.stringMatching(/^Sea saltNo cost4 /)]);
    expect(text()).toContain("2 more items are in the total.");
    await click(button("Show Needs a cost")!);
    expect(url.search).toContain("view=needs-cost");

    mock.queries.set(name(sm.used), { started: false });
    await click(tab("Value"));
    await click(tab("Used in treatments"));
    expect(text()).toContain("What treatments use appears once valuation has started.");
  });

  it("lists losses by reason with found stock apart, a transfer shortage as lost in transit, and in Thai", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    mock.queries.set(name(sm.losses), lossReport({
      partial: true,
      rows: [
        lossRow(), lossRow({ kind: "transfer_short", reasonCode: null, lostUnits: 1, lostValue: 10_000, net: 10_000, missing: 1, incomplete: true }),
        lossRow({ kind: "count", reasonCode: "found", lostUnits: 0, lostValue: 0, foundUnits: 2, foundValue: 8_000, net: -8_000 }),
        lossRow({ kind: "adjust", reasonCode: "Shelf collapsed", lostValue: 5_000, net: 5_000 }),
      ],
      totals: { lostUnits: 4, lostValue: 35_000, foundUnits: 2, foundValue: 8_000, movements: 4, estimated: 0, missing: 1, net: 27_000, incomplete: true },
    }));
    await render(createElement(StockValuationView));
    await click(tab("Losses"));
    expect(lastCall(name(sm.losses))).toEqual({ branchId, month: resortMonth(Date.now()) });
    expect([...document.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["Reason", "Lost", "Found", "Net loss (lost − found)", "Movements"]);
    const firstCells = (label: string) => [...document.querySelectorAll("tr")].find((row) => row.querySelector("td")?.textContent?.startsWith(label))!.querySelectorAll("td");
    // Found stock counts apart: its own Found cell, nothing lost.
    const found = firstCells("Found");
    expect([found[0].textContent, found[1].textContent, found[2].textContent, found[3].textContent]).toEqual(["FoundStock count", "฿0.00", "฿80.00", "-฿80.00"]);
    expect(firstCells("Lost in transit")[0].textContent).toBe("Lost in transitTransfer shortageNo cost");
    expect(firstCells("Shelf collapsed")[0].textContent).toBe("Shelf collapsedAdjustment");
    for (const label of ["Damaged", "Write-off", "฿350.00", "฿270.00"]) expect(text()).toContain(label);
    expect(text()).toContain("1 movement was valued at an estimated cost, or with no cost recorded.");
    expect(text()).toContain("so these totals count only part of the month.");
    expect(text()).toContain("Each row matches Activity filtered by the same branch, month, type and reason.");

    await act(async () => root.render(createElement(IntlProvider, { ...intl, locale: "th", messages: thai as typeof commerce }, createElement(StockValuationView))));
    await click(tab("ของสูญเสีย"));
    expect(text()).toContain("สูญหายระหว่างโอน");
    expect(text()).toContain("2569");
  });

  it("calls more found than lost a net gain, and names the branches an all-branches partial total counted in full", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    mock.queries.set(name(sm.losses), lossReport({
      partial: true, counted: ["Beach shop"],
      rows: [lossRow({ kind: "count", reasonCode: "found", lostUnits: 0, lostValue: 0, foundUnits: 2, foundValue: 8_000, net: -8_000 })],
      totals: { lostUnits: 0, lostValue: 0, foundUnits: 2, foundValue: 8_000, movements: 1, estimated: 0, missing: 0, net: -8_000, incomplete: false },
    }));
    await render(createElement(StockValuationView));
    await click(tab("Losses"));
    await click(tab("All branches"));
    expect(text()).toContain("Net gain฿80.00");
    expect(text()).not.toContain("Net loss฿");
    expect(text()).toContain("so these totals count Beach shop in full and only part of the rest.");
  });

  it("dates the method in the reader's language", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started }));
    setTotals();
    await act(async () => root.render(createElement(IntlProvider, { ...intl, locale: "th", messages: thai as typeof commerce }, createElement(StockValuationView))));
    expect(text()).toContain("2569");
    expect(text()).not.toContain("Dec 2026");
  });
});

/** Words a shop typed (SKUs, a document number, the branch's name) and the method's loanword: not ours to translate. */
const SHOP_TEXT = /OIL-1|BOX-1|SHA-1|GR-0001|Beach shop|FIFO|SKU/g;
const renderThai = (node: ReactNode) =>
  act(async () => root.render(createElement(IntlProvider, { ...intl, locale: "th", messages: thai as typeof commerce }, createElement(ConfirmProvider, null, node))));
/** Every Latin word still on screen: the visible text, screen-reader text, and the labels and placeholders on controls. */
function englishLeft() {
  const labels = [...document.querySelectorAll("[aria-label],[placeholder],[title]")]
    .flatMap((element) => ["aria-label", "placeholder", "title"].map((attribute) => element.getAttribute(attribute) ?? ""));
  // Radix adds a <style> to an open select: CSS, not words on screen.
  const shown = [...document.body.querySelectorAll("*:not(style, script)")].flatMap((element) => [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? ""));
  return [shown.join(" "), ...labels].join(" ").replace(SHOP_TEXT, " ").match(/[A-Za-z]{2,}/g) ?? [];
}

describe("stock valuation in Thai", () => {
  it("leaves no English on the Value tab: totals, callouts, filters, the item list and its flags", async () => {
    mock.queries.set(name(sv.overview), overview({
      method: "fifo", since: started, pendingChange: { to: "average", effectiveAt: started + 86_400_000 * 30 },
      backfill: { state: "running", variantsDone: 3, oversized: 2, stopped: false },
    }));
    setTotals({ value: 142_000, items: 3, needsCost: 2, belowZero: 1, inTransit: 13_500 });
    mock.paginated.set(name(sv.listItems), [{
      id: "values_1", branchId, branchName: "Beach shop", variantId: "variant_1", itemLabel: "น้ำมันนวด · 1 ลิตร", sku: "OIL-1",
      stockUnit: "มล.", purchasePack: { label: "ขวด 1 ลิตร", size: 1000 }, quantity: 3000, value: 142_000, estimatedQty: 1000, missingQty: 0, estimatedRows: 1, missingRows: 1,
    }, {
      // A pack but no unit of its own: the quantity says "units" and the cost "per unit".
      id: "values_2", branchId, branchName: "Beach shop", variantId: "variant_2", itemLabel: "ถุงมือ", sku: "BOX-1",
      purchasePack: { label: "กล่อง", size: 3 }, quantity: 7, value: 2_100, estimatedQty: 3, missingQty: 0, estimatedRows: 1, missingRows: 0,
    }, {
      id: "values_3", branchId, branchName: "Beach shop", variantId: "variant_3", itemLabel: "แชมพู", sku: "SHA-1",
      quantity: -2, value: -2_000, estimatedQty: 0, missingQty: 0, estimatedRows: 0, missingRows: 0,
    }]);
    await renderThai(createElement(StockValuationView));
    expect(text()).toContain("ถัวเฉลี่ยถ่วงน้ำหนัก");
    // The owner's all-branches totals, with in transit and the branch column.
    await click(tab("ทุกสาขา"));
    expect(text()).toContain("2 × กล่อง + 1 หน่วย (7 หน่วย)");
    expect(text()).toContain("฿3.00 ต่อ หน่วย · ฿9.00 ต่อ กล่อง");
    expect(text()).toContain("ประมาณการ · 3 หน่วย");
    expect(text()).toContain("ประมาณการ · 1,000 มล.");
    expect(text()).toContain("ไม่มีต้นทุน · ใช้หมดแล้ว");
    expect(text()).toContain("ติดลบ");
    expect(text()).toContain("ตีมูลค่าแล้ว 3 รายการ");
    expect(text()).toContain("มีประวัติที่แอปย้อนคำนวณไม่ได้");
    expect(text()).not.toContain("Dec 2026");
    expect(englishLeft()).toEqual([]);

    // The filter's choices, open (the month picker is the page's other choice).
    const trigger = [...document.querySelectorAll<HTMLButtonElement>('button[role="combobox"]')].at(-1)!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(["สินค้าทั้งหมด", "ต้องใส่ต้นทุน", "ติดลบ", "ไม่ได้ใช้ 90 วัน"]);
    expect(englishLeft()).toEqual([]);
  });

  it("leaves no English on a stock list that is empty, filtered to nothing or not valued yet", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", since: started, isOwner: false }));
    setTotals();
    await renderThai(createElement(StockValuationView));
    expect(text()).toContain("ยังไม่มีสต็อกที่ตีมูลค่า");
    expect(englishLeft()).toEqual([]);
    mock.queries.set(name(sv.overview), { canRead: false, isOwner: false });
    await renderThai(createElement(StockValuationView));
    expect(text()).toContain("ต้องมีสิทธิ์ดูต้นทุน");
    expect(englishLeft()).toEqual([]);
  });

  it("leaves no English on Needs a cost: every source, state, note and the Enter cost sheet", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "average", since: started }));
    setTotals({ needsCost: 5 });
    const thaiRow = (over: Record<string, unknown> = {}) => needsCostRow({
      itemLabel: "น้ำมันนวด · 1 ลิตร", stockUnit: "มล.", purchasePack: { label: "ขวด 1 ลิตร", size: 1000 }, sourceRef: undefined, ...over,
    });
    mock.paginated.set(name(sv.listNeedsCost), [
      thaiRow({ layerId: "a", balance: "seed", kind: "opening", sourceId: undefined, cost: "missing", remainingValue: 0 }),
      thaiRow({ layerId: "b", balance: "merge", kind: "adjust" }),
      thaiRow({ layerId: "c", kind: "purchase_receipt" }),
      thaiRow({ layerId: "i", kind: "purchase_receipt", sourceRef: "GR-0001" }),
      thaiRow({ layerId: "d", kind: "direct_receipt", usedUp: true }),
      thaiRow({ layerId: "e", kind: "transfer_in", usedUp: true, returned: true, cost: "missing" }),
      thaiRow({ layerId: "f", kind: "write_off", returned: true }),
      thaiRow({ layerId: "g", kind: "correction", usedUp: true, returned: true }),
      thaiRow({ layerId: "h", kind: "transfer_out", stockUnit: undefined, purchasePack: undefined, remainingQty: 4 }),
    ]);
    await renderThai(createElement(StockValuationView));
    await click(tab("ต้องใส่ต้นทุน"));
    expect(text()).toContain("ใส่ต้นทุนของหน่วยเหล่านี้ หน่วยที่ขายไปแล้วใช้ต้นทุนเดิม");
    for (const label of ["สต็อกก่อนเริ่มตีมูลค่า", "รวมเมื่อเปลี่ยนวิธี", "รับของตามใบสั่งซื้อ", "รับของโดยตรง", "โอนเข้า", "ตัดทิ้ง", "แก้ไขรายการ", "โอนออก", "GR-0001"]) {
      expect(text(), label).toContain(label);
    }
    expect(text()).toContain("ใช้หมดแล้ว แต่ยังรวมอยู่ในค่าเฉลี่ย · รับเข้ามา 600 มล. ประมาณการ ฿270.00");
    expect(text()).toContain("คืนผู้ขายแล้ว แต่ยังมีผลต่อค่าเฉลี่ย · รับเข้ามา 600 มล. โดยไม่มีต้นทุน");
    expect(text()).toContain("ประมาณการ ฿270.00 · คืนผู้ขายบางส่วนแล้ว แต่ยังมีผลต่อค่าเฉลี่ย");
    // A plain item with no unit or pack keeps its bare number.
    expect(text()).toContain("4 · ประมาณการ ฿270.00");
    expect(text()).not.toContain("Dec");
    expect(englishLeft()).toEqual([]);

    // The sheet, for a plain item then a packed one, with its refusals and the note under the price.
    await click([...document.querySelectorAll("button")].filter((item) => item.textContent === "ใส่ต้นทุน").at(-1)!);
    expect(text()).toContain("ราคาต่อหน่วย (บาท)");
    expect(englishLeft()).toEqual([]);
    await submit();
    expect(text()).toContain("ใส่ราคา");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "12.345");
    await submit();
    expect(text()).toContain("ใส่จำนวนเงินบาทที่ถูกต้อง ทศนิยมไม่เกิน 2 ตำแหน่ง");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "12");
    await submit();
    expect(text()).toContain("ใส่ที่มาของต้นทุน");
    expect(englishLeft()).toEqual([]);
    const enterCost = mutation(sv.enterCost).mockResolvedValue({ revaluation: 3_000, units: 4 });
    await click(button("ได้รับใบแจ้งหนี้จากผู้ขายแล้ว")!);
    await submit();
    expect(enterCost).toHaveBeenCalledWith({ branchId, layerId: "h", unitCost: 1_200, per: "unit", reason: "ได้รับใบแจ้งหนี้จากผู้ขายแล้ว" });
    expect(text()).toContain("ใส่ต้นทุนของ น้ำมันนวด · 1 ลิตร จำนวน 600 แล้ว");
    expect(englishLeft()).toEqual([]);

    // A packed row: its pack and unit choice, and the note that goes with what its cost does to the average.
    await click([...document.querySelectorAll("button")].filter((item) => item.textContent === "ใส่ต้นทุน")[0]);
    expect(button("ขวด 1 ลิตร")!.getAttribute("data-state")).toBe("on");
    expect(text()).toContain("ราคาต่อ");
    expect(text()).toContain("หน่วยที่ออกไปแล้วจะคงต้นทุนเดิมตอนที่ออกไป โดยทำเครื่องหมายว่า ไม่มีต้นทุน");
    expect(englishLeft()).toEqual([]);
  });

  it("leaves no English in the Start sheet, its Cancel button or its confirm", async () => {
    mock.queries.set(name(sv.overview), overview());
    await renderThai(createElement(StockValuationView));
    expect(englishLeft()).toEqual([]);
    await click(button("เริ่มตีมูลค่าสต็อก…")!);
    expect(englishLeft()).toEqual([]);
    await click(button("ผู้ทำบัญชีของเรายืนยันวิธีนี้แล้ว")!);
    await submit();
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(englishLeft()).toEqual([]);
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
    expect(text()).not.toContain("Partial value");
    // More cost entries than one read takes: the sheet says its value isn't the whole one.
    mock.queries.set(name(sv.movementCost), { value: -48_500, cost: "actual", inTransit: false, partial: true });
    await render(createElement(MovementInspectSheet, { ...props, access: { read: true, lead: true, canReadCost: true } as Parameters<typeof MovementInspectSheet>[0]["access"] }));
    expect(text()).toContain("฿485.00 out · Partial value: too many cost entries to add up here");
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

  it.each([
    ["a lead, correctable", true, true, "correct", true],
    ["a lead, not correctable", true, false, "correct", false],
    ["someone who does not lead", false, true, "correct", false],
    ["no mode asked for", true, true, undefined, false],
  ] as const)("opens on the correction form only where it can: %s", async (_, lead, canCorrect, initialMode, open) => {
    const movement = { itemLabel: "Massage oil", kind: "adjust", delta: 2, before: 1, after: 3, actorLabel: "Till", createdAt: started, canCorrect, reversibleQuantity: 2, reports: [] };
    const sheet = () => createElement(MovementInspectSheet, {
      branchId, movementId: "movement_1" as Id<"stockMovements">, reportContext: null, onSuccess: vi.fn(), onClose: vi.fn(), initialMode,
      access: { read: true, lead, canReadCost: false } as Parameters<typeof MovementInspectSheet>[0]["access"],
    });
    // Still loading, then the movement arrives.
    await render(sheet());
    mock.queries.set(name(api.commerce.stock.getMovement), movement);
    await render(sheet());
    expect(document.querySelector("#corr-qty") !== null).toBe(open);
    if (open) {
      expect(document.querySelector<HTMLInputElement>("#corr-qty")!.value).toBe("2");
      expect(document.querySelector<HTMLInputElement>("#corr-reason")!.value).toBe("");
      // Cancel goes to the details and stays there.
      await click(button("Cancel")!);
      await render(sheet());
      expect(document.querySelector("#corr-qty")).toBeNull();
    }
  });
});
