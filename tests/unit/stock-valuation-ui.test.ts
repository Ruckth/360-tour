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
import { formatValuationUnitCost, StockValuationView } from "@/components/stock/StockValuationView";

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
const name = (ref: FunctionReference<"query"> | FunctionReference<"mutation">) => getFunctionName(ref);
const mutation = (ref: FunctionReference<"mutation">) => {
  if (!mock.mutations.has(name(ref))) mock.mutations.set(name(ref), vi.fn());
  return mock.mutations.get(name(ref))!;
};
const overview = (over: Record<string, unknown> = {}) => ({
  canRead: true, isOwner: true, settingsRevision: 4, method: null, startedAt: null, since: null, pendingChange: null, backfill: null, branches: [], ...over,
});
const started = Date.UTC(2026, 11, 18, 3);

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } as const;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node))));
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
const click = (element: HTMLElement) => act(async () => element.click());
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
  it("shows unit costs per base unit and per pack", () => {
    expect(formatValuationUnitCost(142_000, 3000, { stockUnit: "ml", purchasePack: BOTTLE })).toBe("฿0.47 / ml · ฿473.33 per 1 L bottle");
    expect(formatValuationUnitCost(88_000, 7, { stockUnit: "piece" })).toBe("฿125.71 / piece");
    expect(formatValuationUnitCost(0, -2, { stockUnit: "piece" })).toBe("—");
  });

  it("tells staff without a cost role that costs are not theirs to see", async () => {
    mock.queries.set(name(sv.overview), { canRead: false, isOwner: false });
    await render(createElement(StockValuationView));
    expect(text()).toContain("Cost access required");
    expect(text()).toContain("owner, buyers and stock leads");
  });

  it("lets only the owner start, suggesting FIFO, with the lock warning and a reason", async () => {
    mock.queries.set(name(sv.overview), overview({ isOwner: false }));
    await render(createElement(StockValuationView));
    expect(text()).toContain("Ask your accountant which one your books use.");
    expect(text()).toContain("The owner starts it.");
    expect(button("Start valuation…")).toBeUndefined();

    mock.queries.set(name(sv.overview), overview());
    await render(createElement(StockValuationView));
    await click(button("Start valuation…")!);
    expect(text()).toContain("The method locks for the whole company. Changing it later needs Revenue Department approval.");
    expect(button("FIFO (suggested)")!.getAttribute("data-state")).toBe("on");
    const start = mutation(sv.start).mockResolvedValue({ method: "average", startedAt: started });
    await submit();
    expect(start).not.toHaveBeenCalled();
    expect(text()).toContain("Enter a reason");
    await click(button("Weighted average")!);
    await type(document.querySelector<HTMLInputElement>("#valuation-start-reason")!, "Accountant confirmed");
    await submit();
    expect(start).toHaveBeenCalledWith({ method: "average", reason: "Accountant confirmed", settingsRevision: 4, key: expect.stringMatching(/^valuation-start:/) });
  });

  it("shows the locked method, totals and items, and every branch for the owner", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "fifo", startedAt: started, since: started, backfill: { state: "done", variantsDone: 3, oversized: 0 } }));
    mock.queries.set(name(sv.totals), { value: 142_000, units: 3000, needsCost: 1, belowZero: 0, inTransit: { value: 13_500, units: 300 }, partial: false });
    mock.paginated.set(name(sv.listItems), [{
      id: "values_1", branchId, branchName: "Beach shop", variantId: "variant_1", itemLabel: "Massage oil · 1 L", sku: "OIL-1",
      stockUnit: "ml", purchasePack: BOTTLE, quantity: 3000, value: 142_000, estimatedQty: 1000, missingQty: 0,
    }]);
    await render(createElement(StockValuationView));
    expect(text()).toContain("FIFO · since 18 Dec 2026");
    expect(text()).toContain("฿1,420.00");
    expect(text()).toContain("฿0.47 / ml · ฿473.33 per 1 L bottle");
    expect(text()).toContain("Estimated · 1,000");
    expect(text()).not.toContain("In transit");
    await click([...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === "All branches")!);
    expect(mock.queryArgs).toContainEqual([name(sv.totals), { branchId, allBranches: true }]);
    expect(text()).toContain("In transit");
    expect(text()).toContain("฿135.00");
  });

  it("enters a cost per pack for a needs-a-cost row and previews the new value", async () => {
    mock.queries.set(name(sv.overview), overview({ method: "average", startedAt: started, since: started }));
    mock.queries.set(name(sv.totals), { value: 27_000, units: 600, needsCost: 1, belowZero: 0, inTransit: null, partial: false });
    mock.paginated.set(name(sv.listNeedsCost), [{
      layerId: "layer_1", branchId, branchName: "Beach shop", variantId: "variant_1", itemLabel: "Massage oil · 1 L", sku: "OIL-1",
      stockUnit: "ml", purchasePack: BOTTLE, kind: "purchase_receipt", sourceRef: "GR-0001", createdAt: started,
      remainingQty: 600, remainingValue: 27_000, cost: "estimated",
    }]);
    await render(createElement(StockValuationView));
    await click([...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === "Needs a cost")!);
    expect(text()).toContain("GR-0001");
    expect(text()).toContain("Estimated ฿270.00");
    await click(button("Enter cost")!);
    expect(button("1 L bottle")!.getAttribute("data-state")).toBe("on");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-price")!, "500");
    expect(text()).toContain("New value ฿300.00");
    await type(document.querySelector<HTMLInputElement>("#enter-cost-reason")!, "Supplier invoice arrived");
    const enterCost = mutation(sv.enterCost).mockResolvedValue({ revaluation: 3_000, units: 600 });
    await submit();
    expect(enterCost).toHaveBeenCalledWith({ branchId, layerId: "layer_1", unitCost: 50_000, per: "pack", reason: "Supplier invoice arrived" });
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
    await render(createElement(MovementInspectSheet, { ...props, access: { read: true, lead: true } as Parameters<typeof MovementInspectSheet>[0]["access"] }));
    expect(text()).toContain("-฿485.00");
    expect(text()).toContain("Estimated");
    mock.queryArgs = [];
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render(createElement(MovementInspectSheet, { ...props, access: { read: true, receiver: true } as Parameters<typeof MovementInspectSheet>[0]["access"] }));
    expect(mock.queryArgs.map(([query]) => query)).not.toContain(name(sv.movementCost));
    expect(text()).not.toContain("-฿485.00");
  });
});
