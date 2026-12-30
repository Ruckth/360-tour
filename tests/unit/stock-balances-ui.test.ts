// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { BranchStockAccessSheet } from "@/components/stock/BranchStockAccessSheet";
import { OpeningStockSheet } from "@/components/stock/OpeningStockSheet";
import { StockAdjustSheet, StockCountSheet } from "@/components/stock/StockBalanceSheets";
import { StockBalancesView } from "@/components/stock/StockBalancesView";
import { ReorderPointDialog } from "@/components/stock/ReorderPointDialog";
import { StockCountMode } from "@/components/stock/StockCountMode";
import { useScanTarget } from "@/components/stock/scan/use-scan-target";
import { balanceStatusBadges } from "@/components/stock/stock-format";
import { useFilledList } from "@/components/stock/use-filled-list";
import { ReasonField } from "@/components/ui/reason-field";
import { commerceIntl } from "../support/commerce-intl";
import { StaffAccessProvider, type useStaffAccess } from "@/components/admin/staff-access";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

const mockNav = vi.hoisted(() => ({
  segment: "balances" as string | null,
  searchParams: new URLSearchParams(),
  push: vi.fn(),
  replace: vi.fn(),
}));
const mockBranch = vi.hoisted(() => ({
  current: { id: "branch_1" as Id<"branches">, key: "samui", name: "Koh Samui", slug: "koh-samui", state: "active" as const },
  select: vi.fn(),
}));
const mockConvex = vi.hoisted(() => ({
  query: vi.fn<(name: string, args: unknown) => unknown>(() => undefined),
  queries: vi.fn<(requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) => Record<string, unknown>>(() => ({})),
  paginated: vi.fn<(name: string, args: unknown) => { results: unknown[]; status: string; loadMore: () => void }>(() => ({
    results: [],
    status: "Exhausted",
    loadMore: vi.fn(),
  })),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

// These tests press a sheet's button the moment it opens; the double-tap guard has its own tests.
vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
/** What the Balances rows wait for besides their own list, answered with nothing to show. */
const aboveBalances: Record<string, unknown> = { "commerce/stockCompare:branches": { branches: [] } };
vi.mock("convex/react", () => ({
  useConvex: () => ({
    query: (ref: FunctionReference<"query">, args: unknown) => Promise.resolve(mockConvex.query(getFunctionName(ref), args)),
  }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) =>
    args === "skip" ? undefined : mockConvex.query(getFunctionName(ref), args) ?? aboveBalances[getFunctionName(ref)],
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) =>
    ({ ...mockConvex.queries(requests), ...(requests.expired && { expired: { canWriteOff: false, more: false, lots: [] } }) }),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: unknown) =>
    args === "skip" ? { results: [], status: "Exhausted", loadMore: vi.fn() } : mockConvex.paginated(getFunctionName(ref), args),
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    let fn = mockConvex.mutations.get(name);
    if (!fn) {
      fn = vi.fn();
      mockConvex.mutations.set(name, fn);
    }
    return fn;
  },
}));

vi.mock("@/components/stock/MovementInspectSheet", () => ({
  MovementInspectSheet: ({ movementId, initialMode }: { movementId: string; initialMode?: string }) =>
    createElement("div", { "data-testid": "movement", "data-mode": initialMode }, movementId),
}));
vi.mock("@/platform/navigation", () => ({
  useSelectedLayoutSegment: () => mockNav.segment,
  usePathname: () => "/admin/stock/balances",
  usePageSearchParams: () => mockNav.searchParams,
  // One history entry: the page writes its own URL with replace.
  useSettledEntry: () => 0,
  // Staff are on Stock balances, so its URL writes go ahead.
  useRouter: () => ({ push: mockNav.push, replace: mockNav.replace, latestLocation: () => ({ pathname: "/admin/stock/balances", search: "" }) }),
}));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({
    current: mockBranch.current,
    branches: [mockBranch.current],
    select: mockBranch.select,
  }),
}));

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function wrap(node: ReactNode) {
  return commerceIntl(createElement(ConfirmProvider, null, node));
}

function getMutationSpy(ref: FunctionReference<"mutation">) {
  const name = getFunctionName(ref);
  let fn = mockConvex.mutations.get(name);
  if (!fn) {
    fn = vi.fn();
    mockConvex.mutations.set(name, fn);
  }
  return fn;
}

function makeRow(overrides: Partial<{
  variantId: Id<"productVariants">;
  productName: string;
  label: string;
  sku: string;
  onHand: number;
  onOrder: number;
  revision: number;
  needsRecount: boolean;
  hasBalance: boolean;
  lotTracked: boolean;
  reorderPoint: number;
  reorderPointRevision: number;
}> = {}) {
  return {
    variantId: ("var_1" as Id<"productVariants">),
    productId: ("prod_1" as Id<"products">),
    productName: "Aloe after-sun gel",
    label: "120 mL",
    sku: "SPA-ALOE-120",
    status: "active" as const,
    price: 31000,
    onHand: 8,
    onOrder: 0,
    revision: 1,
    needsRecount: false,
    hasBalance: true,
    lotTracked: false,
    ...overrides,
  };
}

/** Answers the open-count lookup; other live reads stay pending. */
const openCount = (round: { sessionId: string; scopeLabel: string; variantIds: string[] } | null, preview?: () => unknown) =>
  (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) => Object.fromEntries(Object.entries(requests).map(([key, { query }]) => [
    key,
    getFunctionName(query) === getFunctionName(api.commerce.stockCount.itemsInOpenCount) ? round
      : getFunctionName(query) === getFunctionName(api.commerce.stock.previewOperation) ? preview?.() : undefined,
  ]));

/** Long enough that the next tap isn't the second of a double tap. */
const pause = () => vi.setSystemTime(Date.now() + 600);

/** What a row's menu offers, in order; the menu is closed again. */
async function rowMenu(row: Element) {
  const trigger = row.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  await act(async () => { trigger.focus(); trigger.click(); });
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent?.trim() ?? "");
  await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  return items;
}
const submitForm = () => act(async () => {
  document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
});

describe("Balances, counts, adjustments, opening & access improvements (S01-S24)", () => {
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, val: string) => { store.set(key, String(val)); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => { store.clear(); },
    });
    mockNav.searchParams = new URLSearchParams();
    mockNav.push.mockReset();
    mockNav.replace.mockReset();
    mockConvex.query.mockReset().mockImplementation(() => undefined);
    mockConvex.queries.mockReset().mockImplementation(openCount(null));
    mockConvex.paginated.mockReset().mockImplementation(() => ({
      results: [],
      status: "Exhausted",
      loadMore: vi.fn(),
    }));
    mockConvex.mutations.clear();
    // Only the clock is faked, so a test can step past the half second in which a second tap is ignored.
    vi.useFakeTimers({ toFake: ["Date"] });
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("derives attention-only balance badges with no Tracked badge (S03)", () => {
    expect(balanceStatusBadges({ hasBalance: true, onHand: 8, needsRecount: false })).toEqual([]);
    expect(balanceStatusBadges({ hasBalance: true, onHand: 0, needsRecount: false })).toEqual([{ label: "Out", tone: "danger" }]);
    expect(balanceStatusBadges({ hasBalance: true, onHand: -2, needsRecount: true })).toEqual([
      { label: "Needs recount", tone: "warning" },
      { label: "Negative", tone: "danger" },
    ]);
    expect(balanceStatusBadges({ hasBalance: false, onHand: 0, needsRecount: false })).toEqual([{ label: "Never stocked", tone: "neutral" }]);
  });

  it("renders Record opening stock on never-stocked rows, Open lots once on lot-tracked rows, incoming chip/em-dash, recount count & positive empty state, and header vs bulk scoping (S01-S07, S10, S20)", async () => {
    const rows = [
      makeRow({ variantId: "var_open" as Id<"productVariants">, productName: "Aloe travel", label: "60 mL", sku: "SPA-ALOE-060", onHand: 0, hasBalance: false }),
      makeRow({ variantId: "var_lot" as Id<"productVariants">, productName: "Lemongrass oil", label: "250 mL", sku: "SPA-OIL-250", onHand: 12, onOrder: 7, hasBalance: true, lotTracked: true }),
      makeRow({ variantId: "var_out" as Id<"productVariants">, productName: "Sea balm", label: "50 g", sku: "SPA-BALM-50", onHand: 0, onOrder: 0, hasBalance: true }),
    ];
    mockConvex.query.mockImplementation((name) => {
      if (name === getFunctionName(api.commerce.stock.access)) {
        return {
          read: true, requester: true, approver: true, buyer: true, receiver: true, lead: true,
          directOrder: true, directReceipt: true, canManageGrants: true, canManageProducts: true,
          branchName: "Koh Samui",
        };
      }
      if (name === getFunctionName(api.commerce.stock.recountSummary)) return { recountCount: 3, lastVerifiedCountAt: null };
      return undefined;
    });
    mockConvex.paginated.mockImplementation((name, args) => ({
      results: name === getFunctionName(api.commerce.stock.listBalances) && !(args as { recountOnly?: boolean }).recountOnly ? rows : [],
      status: "Exhausted",
      loadMore: vi.fn(),
    }));

    await act(async () => root.render(wrap(createElement(StockBalancesView))));

    // S05: Needs recount tab shows warning count pill "3"
    const recountTab = [...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes("Needs recount"));
    expect(recountTab?.textContent).toContain("3");

    // S03: No "Tracked" badge anywhere; "Out" badge shown for 0 onHand with balance
    expect(document.body.textContent).not.toContain("Tracked");
    expect(document.body.textContent).toContain("Out");

    // S10: +7 incoming chip with accessible label and em-dash for 0
    const incomingLink = document.querySelector<HTMLAnchorElement>('a[aria-label="+7 incoming · 7 units on open orders"]');
    expect(incomingLink?.textContent).toContain("+7 incoming");
    expect(document.querySelector('[aria-label="No units on open orders"]')?.textContent).toBe("—");

    const tableRows = [...document.querySelectorAll("tbody tr")];
    // S01: Never stocked row shows Record opening stock as its only visible action button
    const neverStockedButtons = [...tableRows[0].querySelectorAll("button")].filter((b) => !b.getAttribute("aria-label")?.startsWith("More actions"));
    expect(neverStockedButtons.map((b) => b.textContent?.trim())).toEqual(["Record opening stock"]);

    // S02: a lot-tracked row's jobs are one menu, "Open lots" first in it; a wide table has that one in the row too
    expect([...tableRows[1].querySelectorAll("td:last-child a")].map((link) => link.textContent)).toEqual(["Open lots"]);
    expect((await rowMenu(tableRows[1])).filter((item) => /lots|Adjust/.test(item))).toEqual(["Open lots"]);

    // S06 + S20: Select never-stocked row -> BulkActionBar shows Receive 1, Request 1, Record opening stock (1); header Receive still opens empty form
    const checkbox = tableRows[0].querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => checkbox.click());
    const toolbar = document.querySelector('[role="toolbar"]')!;
    expect(toolbar.textContent).toContain("Receive 1");
    expect(toolbar.textContent).toContain("Request 1");
    expect(toolbar.textContent).toContain("Record opening stock (1)");

    // On a phone an ordinary row has the one menu button beside its number, a wide table its everyday jobs too; Write off needs something on hand
    const jobs = [...tableRows[2].querySelectorAll("td:last-child button")];
    expect(jobs.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Count", expect.stringMatching(/^More actions for /)]);
    expect(jobs.map((b) => b.classList.contains("hidden"))).toEqual([true, false]);
    expect(await rowMenu(tableRows[2])).toContain("Count");
    expect(await rowMenu(tableRows[2])).not.toContain("Write off");

    const headerReceive = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Receive")!;
    await act(async () => headerReceive.click());
    expect(mockNav.push).toHaveBeenCalledWith(expect.not.stringContaining("variants="));

    // S07: Empty recount view shows positive branch confirmation and no false last-count time
    await act(async () => (recountTab as HTMLButtonElement).click());
    expect(mockNav.replace).toHaveBeenCalledWith("/admin/stock/balances?view=recount", { scroll: false, onlyWhileOn: "/admin/stock/balances" });
    mockNav.searchParams = new URLSearchParams("view=recount");
    await act(async () => root.render(wrap(createElement(StockBalancesView))));
    expect(document.body.textContent).toContain("0 items need a recount at Koh Samui");
    expect(document.body.textContent).not.toContain("Last verified count");
    expect(document.body.textContent).not.toContain("Post a verified count to clear the flag");
  });

  it("supports StockCountSheet compact grid (>3 items), blind count, variance badges, stable reason field, and pinned stale baseline (S11-S16)", async () => {
    const items = Array.from({ length: 4 }, (_, i) =>
      makeRow({ variantId: `var_${i + 1}` as Id<"productVariants">, productName: `Item ${i + 1}`, onHand: 8, revision: 1 }),
    );
    const liveChanged = [
      { ...items[0], onHand: 7, revision: 2 },
      ...items.slice(1),
    ];

    await act(async () =>
      root.render(
        wrap(
          createElement(StockCountSheet, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items,
            liveItems: liveChanged,
            onClose: vi.fn(),
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );

    // S11: Compact table rendered for >3 items
    expect(document.querySelector("table")).not.toBeNull();
    // No reason to give until a count differs
    expect(document.getElementById("count-reason")).toBeNull();

    // S16: Stale banner button names the new balance (7) and baseline stays pinned at 8 until accepted
    const staleBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Use new balance (7)"));
    expect(staleBtn).toBeDefined();

    const firstInput = document.getElementById("count-qty-var_1") as HTMLInputElement;
    await act(async () => setInputValue(firstInput, "8"));
    // Before accepting: 8 against pinned 8 -> Matches!
    expect(document.body.textContent).toContain("Matches");
    expect(document.body.textContent).toContain("live: 7");

    // Enter moves focus to next row (S11)
    await act(async () => {
      firstInput.focus();
      firstInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.activeElement?.id).toBe("count-qty-var_2");

    // Accept updated balance -> baseline updates to 7, live marker disappears, variance becomes +1 and a reason is asked for
    await act(async () => staleBtn!.click());
    expect(document.body.textContent).not.toContain("live: 7");
    expect(document.body.textContent).toContain("+1");
    expect((document.getElementById("count-reason") as HTMLInputElement).required).toBe(true);

    // S12: Toggle Blind count hides Expected on unentered rows and persists per staffKey
    const blindBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Blind count"))!;
    await act(async () => blindBtn.click());
    expect(window.localStorage.getItem("stock:blind-count-pref")).toBe("true");
    expect(document.querySelector('[aria-label="Hidden in blind count"]')).not.toBeNull();
  });

  it("isolates blind count preference per staff identity and suppresses stale balance numbers before entry (S12, S16)", async () => {
    const item = makeRow({ variantId: "var_blind" as Id<"productVariants">, productName: "Blind Serum", onHand: 8, revision: 1 });
    const liveItem = { ...item, onHand: 7, revision: 2 };

    // Alice turns blind count ON on a shared device
    await act(async () =>
      root.render(
        wrap(
          createElement(StockCountSheet, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items: [item],
            liveItems: [liveItem],
            staffKey: "alice@example.com",
            onClose: vi.fn(),
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );
    const aliceBlindBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Blind count"))!;
    await act(async () => aliceBlindBtn.click());
    expect(window.localStorage.getItem("stock:blind-count-pref:alice@example.com")).toBe("true");
    // While blind & unentered: stale banner must NOT leak old (8) or new (7) balance quantities
    expect(document.body.textContent).toContain("Blind Serum (balance updated)");
    expect(document.body.textContent).toContain("Use updated balance");
    expect(document.body.textContent).not.toContain("8 → 7");
    expect(document.body.textContent).not.toContain("Use new balance (7)");

    // Entering a count reveals the stale numbers and action label
    const input = document.getElementById("count-qty-var_blind") as HTMLInputElement;
    await act(async () => { input.focus(); setInputValue(input, "8"); });
    expect(document.body.textContent).not.toContain("8 → 7");
    await act(async () => input.blur());
    expect(document.body.textContent).toContain("8 → 7");
    expect(document.body.textContent).toContain("Use new balance (7)");

    // Bob opens Count sheet on the same device: blind preference is isolated and starts OFF
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root.render(
        wrap(
          createElement(StockCountSheet, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items: [item],
            liveItems: [item],
            staffKey: "bob@example.com",
            onClose: vi.fn(),
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );
    const bobBlindBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Blind count"))!;
    expect(bobBlindBtn.getAttribute("aria-pressed")).toBe("false");
  });

  it("recovers when a bulk opening row is stocked elsewhere by removing only the ineligible line while keeping drafts (S20)", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_open_2");
    const itemA = makeRow({ variantId: "var_a" as Id<"productVariants">, productName: "Item A", hasBalance: false, onHand: 0 });
    const itemB = makeRow({ variantId: "var_b" as Id<"productVariants">, productName: "Item B", hasBalance: false, onHand: 0 });

    await act(async () =>
      root.render(
        wrap(
          createElement(OpeningStockSheet, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items: [itemA, itemB],
            liveItems: [itemA, itemB],
            onClose: vi.fn(),
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );
    await act(async () => {
      setInputValue(document.getElementById("opening-qty-var_a") as HTMLInputElement, "10");
      setInputValue(document.getElementById("opening-qty-var_b") as HTMLInputElement, "5");
    });

    // Item A gains a balance elsewhere mid-review
    await act(async () =>
      root.render(
        wrap(
          createElement(OpeningStockSheet, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items: [itemA, itemB],
            liveItems: [{ ...itemA, hasBalance: true, onHand: 4, revision: 1 }, itemB],
            onClose: vi.fn(),
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );

    expect(document.body.textContent).toContain("Some items were stocked elsewhere");
    // Submit blocked while ineligible item remains
    await act(async () => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(postOp).not.toHaveBeenCalled();

    // Remove the stocked item -> Item B draft ("5") is preserved and submits atomically
    const removeBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Remove stocked item"))!;
    await act(async () => removeBtn.click());
    expect((document.getElementById("opening-qty-var_b") as HTMLInputElement).value).toBe("5");

    await act(async () => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(postOp).toHaveBeenCalledWith(expect.objectContaining({
      kind: "opening",
      lines: [expect.objectContaining({ variantId: "var_b", quantity: 5 })],
    }));
  });

  it("caps Count mode at 50 frozen items, validates invalid drafts before summary, and marks invalid drafts dirty (S08)", async () => {
    const manyItems = Array.from({ length: 55 }, (_, i) =>
      makeRow({ variantId: `var_${i + 1}` as Id<"productVariants">, productName: `SKU ${i + 1}`, onHand: 2 }),
    );
    const onClose = vi.fn();
    await act(async () =>
      root.render(
        wrap(
          createElement(StockCountMode, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items: manyItems,
            liveItems: manyItems,
            scopeLabel: "Visible catalog",
            batchInfo: { batchNumber: 1, totalBatches: 2, remainingCount: 5 },
            onClose,
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );
    // Capped at 50 items with up-front scope & batch label
    expect(document.body.textContent).toContain("Count mode · 1 of 50");
    expect(document.body.textContent).toContain("Batch 1/2");

    // Re-rendering with a shifted live array does NOT shift frozen target 1
    await act(async () =>
      root.render(
        wrap(
          createElement(StockCountMode, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items: manyItems.slice(10),
            liveItems: manyItems.slice(10),
            scopeLabel: "Visible catalog",
            batchInfo: { batchNumber: 1, totalBatches: 2, remainingCount: 5 },
            onClose,
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );
    expect(document.body.textContent).toContain("SKU 1");

    // Typing invalid draft text blocks Review and triggers dirty-discard confirmation on close
    const input = document.getElementById("count-mode-input") as HTMLInputElement;
    await act(async () => setInputValue(input, "abc"));
    const reviewBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Review"))!;
    await act(async () => reviewBtn.click());
    expect(document.body.textContent).not.toContain("Count summary");
    expect(document.body.textContent).toContain("whole number");

    const exitBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Exit count mode"]')!;
    await act(async () => exitBtn.click());
    expect(document.body.textContent).toContain("Discard unsaved changes?");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("serializes simultaneous same-staff role toggles with merged roles and advancing revisions while running independent staff in parallel (S23)", async () => {
    const resolvers: Record<string, (rev: number) => void> = {};
    const setGrant = getMutationSpy(api.commerce.stock.setGrant).mockImplementation(
      (args: { staffGrantId: string; expectedRevision: number }) =>
        new Promise<number>((resolve) => {
          resolvers[`${args.staffGrantId}:${args.expectedRevision}`] = resolve;
        }),
    );
    mockConvex.query.mockImplementation((name) =>
      name === getFunctionName(api.commerce.stock.branchPolicy)
        ? { directOrder: false, directReceipt: false, revision: 0 }
        : undefined,
    );
    mockConvex.paginated.mockImplementation((name) => ({
      results: name === getFunctionName(api.commerce.stock.listGrants)
        ? [
            { staffGrantId: "staff_1", email: "one@example.com", name: "One", role: "cashier" },
            { staffGrantId: "staff_2", email: "two@example.com", name: "Two", role: "cashier" },
          ]
        : [],
      status: "Exhausted",
      loadMore: vi.fn(),
    }));

    await act(async () =>
      root.render(
        wrap(
          createElement(BranchStockAccessSheet, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            onClose: vi.fn(),
            onSaved: vi.fn(),
          }),
        ),
      ),
    );

    expect(document.body.textContent).toContain("Choose who can do which stock jobs here");
    const s1Req = document.querySelector<HTMLInputElement>('input[aria-label="Requester for one@example.com"]')!;
    const s1Buyer = document.querySelector<HTMLInputElement>('input[aria-label="Buyer for one@example.com"]')!;
    const s2Req = document.querySelector<HTMLInputElement>('input[aria-label="Requester for two@example.com"]')!;

    // Trigger two sibling roles on staff_1 AND one role on staff_2 simultaneously
    await act(async () => {
      s1Req.click();
      s1Buyer.click();
      s2Req.click();
    });

    // staff_1 call #2 waits for call #1; staff_2 starts immediately in parallel
    expect(setGrant).toHaveBeenCalledTimes(2);
    expect(setGrant).toHaveBeenNthCalledWith(1, expect.objectContaining({
      staffGrantId: "staff_1",
      expectedRevision: 0,
      roles: expect.objectContaining({ requester: true, buyer: false }),
    }));
    expect(setGrant).toHaveBeenNthCalledWith(2, expect.objectContaining({
      staffGrantId: "staff_2",
      expectedRevision: 0,
      roles: expect.objectContaining({ requester: true }),
    }));

    // Resolve staff_1 call #1 with revision 1 -> call #2 automatically sends merged roles with expectedRevision: 1
    await act(async () => {
      resolvers["staff_1:0"](1);
    });
    expect(setGrant).toHaveBeenCalledTimes(3);
    expect(setGrant).toHaveBeenNthCalledWith(3, expect.objectContaining({
      staffGrantId: "staff_1",
      expectedRevision: 1,
      roles: expect.objectContaining({ requester: true, buyer: true }),
    }));

    await act(async () => {
      resolvers["staff_1:1"](2);
      resolvers["staff_2:0"](1);
    });
    expect(s1Req.disabled).toBe(false);
    expect(s1Buyer.disabled).toBe(false);
  });

  it("reverts optimistic role and policy overlays when the first of two queued writes fails (S23)", async () => {
    let rejectFirstRole!: (err: Error) => void;
    const setGrant = getMutationSpy(api.commerce.stock.setGrant).mockImplementation(
      () =>
        new Promise<number>((_resolve, reject) => {
          rejectFirstRole = reject;
        }),
    );
    let rejectFirstPolicy!: (err: Error) => void;
    const setPolicy = getMutationSpy(api.commerce.stock.setBranchPolicy).mockImplementation(
      () =>
        new Promise<number>((_resolve, reject) => {
          rejectFirstPolicy = reject;
        }),
    );
    mockConvex.query.mockImplementation((name) =>
      name === getFunctionName(api.commerce.stock.branchPolicy)
        ? { directOrder: false, directReceipt: false, separateReceiving: false, revision: 0 }
        : undefined,
    );
    mockConvex.paginated.mockImplementation((name) => ({
      results: name === getFunctionName(api.commerce.stock.listGrants)
        ? [{ staffGrantId: "staff_1", email: "one@example.com", name: "One", role: "cashier" }]
        : [],
      status: "Exhausted",
      loadMore: vi.fn(),
    }));

    await act(async () =>
      root.render(
        wrap(
          createElement(BranchStockAccessSheet, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            onClose: vi.fn(),
            onSaved: vi.fn(),
          }),
        ),
      ),
    );

    const s1Req = document.querySelector<HTMLInputElement>('input[aria-label="Requester for one@example.com"]')!;
    const s1Buyer = document.querySelector<HTMLInputElement>('input[aria-label="Buyer for one@example.com"]')!;

    // Queue 2 role writes on staff_1; both show optimistically checked while pending
    await act(async () => {
      s1Req.click();
      s1Buyer.click();
    });
    expect(s1Req.checked).toBe(true);
    expect(s1Buyer.checked).toBe(true);
    expect(setGrant).toHaveBeenCalledTimes(1);

    // First write rejects -> second queued write is skipped AND optimistic overlay clears back to false
    await act(async () => {
      rejectFirstRole(new Error("STALE_STOCK_GRANT"));
    });
    expect(setGrant).toHaveBeenCalledTimes(1);
    expect(s1Req.checked).toBe(false);
    expect(s1Buyer.checked).toBe(false);
    expect(s1Req.disabled).toBe(false);
    expect(s1Buyer.disabled).toBe(false);
    expect(document.body.textContent).toContain("STALE_STOCK_GRANT");

    // Same queued-failure cleanup for branch policies (separateReceiving + directOrder after confirm)
    const policyBoxes = [...document.querySelectorAll<HTMLInputElement>('section[aria-label="Branch policies"] input[type="checkbox"]')];
    const directOrderBox = policyBoxes[0];
    const separateReceivingBox = policyBoxes[2];
    await act(async () => {
      separateReceivingBox.click();
      directOrderBox.click();
    });
    const confirmBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Enable direct orders")!;
    await act(async () => {
      confirmBtn.click();
    });
    expect(separateReceivingBox.checked).toBe(true);
    expect(directOrderBox.checked).toBe(true);
    expect(setPolicy).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectFirstPolicy(new Error("STALE_STOCK_POLICY"));
    });
    expect(setPolicy).toHaveBeenCalledTimes(1);
    expect(separateReceivingBox.checked).toBe(false);
    expect(directOrderBox.checked).toBe(false);
    expect(document.body.textContent).toContain("STALE_STOCK_POLICY");
  });

  it("auto-advances empty non-terminal staff grant pages and offers manual Search more staff after cap without false empty copy (S24)", async () => {
    vi.useFakeTimers();
    try {
      const loadMore = vi.fn();
      mockConvex.query.mockImplementation((name) =>
        name === getFunctionName(api.commerce.stock.branchPolicy)
          ? { directOrder: false, directReceipt: false, revision: 0 }
          : undefined,
      );
      mockConvex.paginated.mockImplementation(() => ({
        results: [],
        status: "CanLoadMore",
        loadMore,
      }));

      await act(async () =>
        root.render(
          wrap(
            createElement(BranchStockAccessSheet, {
              branchId: "branch_1" as Id<"branches">,
              branchName: "Koh Samui",
              onClose: vi.fn(),
              onSaved: vi.fn(),
            }),
          ),
        ),
      );

      // Must show loading while auto-advancing, never false "No eligible staff members assigned"
      expect(document.body.textContent).toContain("Searching more staff");
      expect(document.body.textContent).not.toContain("No eligible staff members assigned");

      // Advance through the 4 bounded auto-advance steps
      for (let i = 0; i < 4; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10);
        });
      }
      expect(loadMore).toHaveBeenCalledTimes(4);

      // After cap with still-empty non-terminal page: shows honest continuation message + accessible manual button
      expect(document.body.textContent).toContain("More staff records remain");
      const manualBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Search more staff")!;
      expect(manualBtn).toBeDefined();
      await act(async () => manualBtn.click());
      expect(loadMore).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows selected ReasonField chip with check icon and inverted contrast style (S15)", async () => {
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(ReasonField, {
          id: "rf-test",
          value: "Shelf recount",
          onChange,
          chips: ["Shelf recount", "Display sample"],
        }),
      ),
    );
    const pressed = document.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!;
    expect(pressed.textContent).toContain("Shelf recount");
    expect(pressed.className).toContain("bg-foreground");
    expect(pressed.querySelector("svg")).not.toBeNull();
  });

  it("starts a write-off at one unit with no reason chosen, and the button names the result (S17, S18)", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_1");
    // The live preview has not landed: posting reads it instead of failing.
    mockConvex.query.mockReturnValue({ lines: [{ variantId: "var_1", quantity: -1, before: 8, after: 7, delta: -1, revision: 1 }], requiresReason: true });
    const onSuccess = vi.fn();
    await act(async () => root.render(wrap(createElement(StockAdjustSheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", item: makeRow({ onHand: 8 }), direction: "remove", onClose: vi.fn(), onSuccess,
    }))));
    const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const reasons = () => [...document.querySelectorAll<HTMLInputElement>('input[name="adjust-reason"]')];
    expect(submit.textContent).toBe("Write off 1");
    expect(document.body.textContent).toContain("8 → 7");
    expect(reasons().some((reason) => reason.checked)).toBe(false);
    expect(document.body.textContent).not.toMatch(/adjust/i);

    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Choose a reason.");

    // "Other" still needs its own words
    await act(async () => reasons().find((reason) => reason.value === "other")!.click());
    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Say what happened.");

    await act(async () => reasons().find((reason) => reason.value === "damaged")!.click());
    await submitForm();
    expect(postOp).toHaveBeenCalledWith(expect.objectContaining({
      kind: "adjust", reasonCode: "damaged", reason: "Damaged", lines: [{ variantId: "var_1", quantity: -1, expectedRevision: 1 }],
    }));
    expect(onSuccess).toHaveBeenCalledWith({ operationId: "op_1", kind: "write_off", quantity: 1, before: 8, after: 7 });
  });

  it("sends an unanswered post again with its own key, and starts a new one once the entry changes", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockRejectedValue(new Error("Connection lost"));
    mockConvex.query.mockReturnValue({ lines: [{ variantId: "var_1", quantity: -1, before: 8, after: 7, delta: -1, revision: 1 }], requiresReason: true });
    const item = makeRow({ onHand: 8 });
    const sheet = (liveItem: typeof item) => wrap(createElement(StockAdjustSheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", item, liveItem, direction: "remove", onClose: vi.fn(), onSuccess: vi.fn(),
    }));
    await act(async () => root.render(sheet(item)));
    await act(async () => document.querySelector<HTMLInputElement>('input[value="lost"]')!.click());
    await submitForm();
    // It had posted: the balance moved, and the retry still sends exactly the same request.
    await act(async () => root.render(sheet({ ...item, onHand: 7, revision: 2 })));
    await submitForm();
    expect(postOp).toHaveBeenCalledTimes(2);
    expect(postOp.mock.calls[1][0]).toEqual(postOp.mock.calls[0][0]);

    // A changed entry is a new attempt, held back by the moved balance until staff accept it.
    await act(async () => setInputValue(document.getElementById("adjust-qty") as HTMLInputElement, "2"));
    await submitForm();
    expect(postOp).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("On hand went from 8 to 7.");
  });

  const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
  const submitButton = () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  const typeInto = (id: string, value: string) => act(async () => { field(id).focus(); setInputValue(field(id), value); });
  const flagged = (count: number) => Array.from({ length: count }, (_, i) =>
    makeRow({ variantId: `flag_${i}` as Id<"productVariants">, productName: `Flag ${i}`, needsRecount: true }));
  /** The preview the server would give: every item shows 8 on hand at revision 1. */
  const preview = (args: unknown) => ({
    lines: (args as { lines: { variantId: string; quantity: number }[] }).lines.map((line) => ({ ...line, before: 8, after: line.quantity, delta: line.quantity - 8, revision: 1 })),
    requiresReason: (args as { lines: { quantity: number }[] }).lines.some((line) => line.quantity !== 8),
  });
  const countSheet = (items: ReturnType<typeof makeRow>[], onSuccess = vi.fn()) => act(async () => root.render(wrap(createElement(StockCountSheet, {
    branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess,
  }))));

  it("posts only the 12 of 50 filled in, and says the blank ones stay flagged", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_1");
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    const onSuccess = vi.fn();
    const items = flagged(50);
    await countSheet(items, onSuccess);
    expect(submitButton().disabled).toBe(true);
    for (let i = 0; i < 12; i++) await typeInto(`count-qty-flag_${i}`, "8");
    expect(submitButton().disabled).toBe(false);
    expect(submitButton().textContent).toBe("Post 12 counts");
    expect(document.body.textContent).toContain("38 not counted stay flagged");
    await submitForm();
    expect(postOp.mock.calls[0][0].lines).toEqual(items.slice(0, 12).map((item) => ({ variantId: item.variantId, quantity: 8, expectedRevision: 1 })));
    expect(onSuccess).toHaveBeenCalledWith(expect.anything(), []);
  });

  it("posts nothing while a filled line is wrong, and goes to it", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation);
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    await countSheet(flagged(4));
    await typeInto("count-qty-flag_0", "8");
    await typeInto("count-qty-flag_2", "-1");
    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("count-qty-flag_2"));
    expect(field("count-qty-flag_2").getAttribute("aria-invalid")).toBe("true");
    expect(field("count-qty-flag_1").getAttribute("aria-invalid")).toBeNull();
  });

  it("shows nothing about the expected number while a hidden count is typed, and shows it before posting a difference", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_1");
    mockConvex.query.mockImplementation((_name, args) => ({ ...preview(args), lines: [{ variantId: "flag_0", quantity: 9, before: 4731, after: 9, delta: -4722, revision: 1 }] }));
    mockConvex.queries.mockImplementation(openCount(null, () => ({ lines: [{ variantId: "flag_0", quantity: 9, before: 4731, after: 9, delta: -4722, revision: 1 }], requiresReason: true })));
    await countSheet([makeRow({ variantId: "flag_0" as Id<"productVariants">, onHand: 4731, needsRecount: true })]);
    await typeInto("count-qty-flag_0", "9");
    expect(document.body.innerHTML).not.toContain("4731");
    expect(document.body.innerHTML).not.toContain("4,731");
    expect(document.getElementById("count-reason")).toBeNull();
    expect(submitButton().textContent).toBe("Post count");
    // The press on the button keeps the field focused, so nothing moves or changes under it.
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => { submitButton().dispatchEvent(press); });
    expect(press.defaultPrevented).toBe(true);
    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("4731 → 9");
    expect(submitButton().textContent).toBe("Set 4,731 → 9");
    expect(document.activeElement).toBe(field("count-reason"));
  });

  it("shows a hidden line once its field is left, and hides it again when retyped", async () => {
    await countSheet(flagged(4).map((item) => ({ ...item, onHand: 4731 })));
    await typeInto("count-qty-flag_0", "9");
    expect(document.body.textContent).not.toContain("4731");
    await act(async () => field("count-qty-flag_1").focus());
    expect(document.body.textContent).toContain("4731 → 9");
    await typeInto("count-qty-flag_0", "90");
    expect(document.body.textContent).not.toContain("4731");
  });

  it("does not post a changed number on the old reason before it has been shown", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_1");
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    await countSheet(flagged(1));
    await typeInto("count-qty-flag_0", "7");
    await submitForm();
    await act(async () => setInputValue(field("count-reason"), "Recounted"));
    pause();
    await typeInto("count-qty-flag_0", "3");
    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Check the difference, then post.");
    pause();
    await submitForm();
    expect(postOp.mock.calls[0][0].lines).toEqual([{ variantId: "flag_0", quantity: 3, expectedRevision: 1 }]);
  });

  it("ignores the second tap of a double tap that would post a difference it has only just shown", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_1");
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    await countSheet(flagged(1));
    await typeInto("count-qty-flag_0", "7");
    await submitForm();
    await act(async () => setInputValue(field("count-reason"), "Recounted"));
    pause();
    await typeInto("count-qty-flag_0", "3");
    await submitForm();
    vi.setSystemTime(Date.now() + 200);
    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    pause();
    await submitForm();
    expect(postOp).toHaveBeenCalledTimes(1);
  });

  it("keeps the lines it opened with when a round closes, and keeps a typed line a new round takes", async () => {
    const items = flagged(60);
    const round = (from: number, to: number) => openCount({ sessionId: "session_1", scopeLabel: "Shelf A", variantIds: items.slice(from, to).map((item) => item.variantId) });
    const fields = () => [...document.querySelectorAll('input[id^="count-qty-"]')].map((input) => input.id);
    const ids = (from: number, to: number) => items.slice(from, to).map((item) => `count-qty-${item.variantId}`);
    mockConvex.queries.mockImplementation(round(0, 5));
    await countSheet(items);
    expect(fields()).toEqual(ids(5, 55));
    await typeInto("count-qty-flag_54", "8");
    // The round closes: its five stay for the next count, and push nothing out of this one.
    mockConvex.queries.mockImplementation(openCount(null));
    await countSheet(items);
    expect(fields()).toEqual(ids(5, 55));
    expect(field("count-qty-flag_54").value).toBe("8");
    // Another takes two lines: the blank one goes, the typed one stays.
    mockConvex.queries.mockImplementation(round(53, 55));
    await countSheet(items);
    expect(fields()).toEqual([...ids(5, 53), "count-qty-flag_54"]);
  });

  it("takes only a blank, unfocused held line off the sheet when the lookup answers, and none after that", async () => {
    const items = flagged(4);
    const fields = () => [...document.querySelectorAll('input[id^="count-qty-"]')].map((input) => input.id.slice("count-qty-".length));
    mockConvex.queries.mockImplementation(() => ({}));
    await countSheet(items);
    expect(fields()).toEqual(["flag_0", "flag_1", "flag_2", "flag_3"]);
    await typeInto("count-qty-flag_0", "7");
    await act(async () => field("count-qty-flag_1").focus());
    mockConvex.queries.mockImplementation(openCount({ sessionId: "session_1", scopeLabel: "Shelf A", variantIds: ["flag_0", "flag_1", "flag_2"] }));
    await countSheet(items);
    expect(fields()).toEqual(["flag_0", "flag_1", "flag_3"]);
    expect(document.activeElement).toBe(field("count-qty-flag_1"));
    expect(field("count-qty-flag_0").value).toBe("7");
    // Emptied and left, a line that stayed is still there.
    await typeInto("count-qty-flag_0", "");
    await act(async () => field("count-qty-flag_3").focus());
    expect(fields()).toEqual(["flag_0", "flag_1", "flag_3"]);
  });

  it("keeps the item on screen in Count mode when the lookup answers, and drops it once it is left", async () => {
    const items = flagged(4);
    const mode = () => act(async () => root.render(wrap(createElement(StockCountMode, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess: vi.fn(),
    }))));
    const press = (label: string) => act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!.click());
    mockConvex.queries.mockImplementation(() => ({}));
    await mode();
    await press("Next");
    await press("Next");
    expect(document.body.textContent).toContain("Count mode · 3 of 4");
    mockConvex.queries.mockImplementation(openCount({ sessionId: "session_1", scopeLabel: "Shelf A", variantIds: ["flag_0", "flag_2"] }));
    await mode();
    expect(document.body.textContent).toContain("Count mode · 2 of 3");
    expect(document.querySelector('[role="dialog"] p.text-xl')!.textContent).toBe("Flag 2");
    await press("Back");
    expect(document.body.textContent).toContain("Count mode · 1 of 2");
    expect(document.querySelector('[role="dialog"] p.text-xl')!.textContent).toBe("Flag 1");
  });

  it("ignores the second tap of a double tap on Summary, when everything matches too", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_1");
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    const items = flagged(1);
    await act(async () => root.render(wrap(createElement(StockCountMode, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess: vi.fn(),
    }))));
    await typeInto("count-mode-input", "8");
    await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Summary")!.click());
    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    pause();
    await submitForm();
    expect(postOp).toHaveBeenCalledTimes(1);
  });

  /** A round that holds these items, as the lookup answers it. */
  const holding = (...variantIds: string[]) => openCount({ sessionId: "session_1", scopeLabel: "Shelf A", variantIds });
  const lookupOut = () => ({});
  /** Nothing in the dialog, seen or read aloud, gives the 22 on hand or says whether a count differs from it. */
  const showsNoSystemNumber = () => {
    const sheet = document.querySelector('[role="dialog"]')!;
    const said = [sheet.textContent, ...[...sheet.querySelectorAll("[aria-label]")].map((node) => node.getAttribute("aria-label"))].join(" ");
    expect(said).not.toMatch(/22|→|Matches|differ|[−+]\d|Set |Confirm/);
  };
  const previewsAsked = () => mockConvex.query.mock.calls.filter(([name]) => name === getFunctionName(api.commerce.stock.previewOperation))
    .flatMap(([, args]) => (args as { lines: { variantId: string }[] }).lines.map((line) => line.variantId));
  const countMode = (items: ReturnType<typeof makeRow>[]) => act(async () => root.render(wrap(createElement(StockCountMode, {
    branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess: vi.fn(),
  }))));
  const press = (label: string | RegExp) => act(async () => [...document.querySelectorAll("button")]
    .find((b) => typeof label === "string" ? b.textContent?.trim() === label : label.test(b.textContent ?? ""))!.click());
  const arrivals = ["before typing", "while in the box", "after typing"] as const;

  it.each(arrivals.flatMap((arrival) => [[arrival, true], [arrival, false]] as const))(
    "shows nothing of a held line's number in the sheet when the answer comes %s (blind %s)",
    async (arrival, blind) => {
      const postOp = getMutationSpy(api.commerce.stock.postOperation);
      mockConvex.query.mockImplementation((_name, args) => preview(args));
      const items = [makeRow({ onHand: 22, needsRecount: blind })];
      const answer = async () => { mockConvex.queries.mockImplementation(holding("var_1")); await countSheet(items); };
      mockConvex.queries.mockImplementation(arrival === "after typing" ? openCount(null) : lookupOut);
      await countSheet(items);
      await act(async () => field("count-qty-var_1").focus());
      if (arrival === "before typing") await answer();
      await typeInto("count-qty-var_1", "5");
      if (arrival === "while in the box") await answer();
      await act(async () => field("count-qty-var_1").blur());
      if (arrival === "after typing") {
        // No round held it yet, so it showed; the round starts and it goes.
        expect(document.body.textContent).toContain("22 → 5");
        await answer();
      } else expect(previewsAsked()).toEqual([]);
      showsNoSystemNumber();
      expect(submitButton().textContent).toBe("Post count");
      expect(field("count-qty-var_1").value).toBe("5");
      pause();
      await submitForm();
      expect(postOp).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Aloe after-sun gel · 120 mL — In the open count “Shelf A”: count them there");
      showsNoSystemNumber();
    },
  );

  it("shows no expected number and posts nothing until the open-count lookup answers", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation);
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    mockConvex.queries.mockImplementation(lookupOut);
    const items = [makeRow({ onHand: 22 })];
    await countSheet(items);
    showsNoSystemNumber();
    await typeInto("count-qty-var_1", "5");
    await act(async () => field("count-qty-var_1").blur());
    showsNoSystemNumber();
    expect(submitButton().disabled).toBe(true);
    expect(document.body.textContent).toContain("Checking open counts…");
    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    expect(previewsAsked()).toEqual([]);
    mockConvex.queries.mockImplementation(openCount(null));
    await countSheet(items);
    expect(document.body.textContent).toContain("22 → 5");
    expect(submitButton().disabled).toBe(false);
    expect(document.body.textContent).not.toContain("Checking open counts…");
  });

  it("leaves a held line out of the button, the summary, the reason and the preview", async () => {
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    mockConvex.queries.mockImplementation(lookupOut);
    const items = flagged(3);
    await countSheet(items);
    await typeInto("count-qty-flag_0", "7");
    mockConvex.queries.mockImplementation(holding("flag_0"));
    await countSheet(items);
    await typeInto("count-qty-flag_1", "8");
    await typeInto("count-qty-flag_2", "8");
    await act(async () => field("count-qty-flag_2").blur());
    expect(submitButton().textContent).toBe("Confirm 2 counts");
    expect(document.body.textContent).toContain("2 of 2 counted · 0 differ");
    expect(document.getElementById("count-reason")).toBeNull();
    expect(previewsAsked()).not.toContain("flag_0");
  });

  it.each(arrivals)("shows nothing of a held item's number in Count mode when the answer comes %s", async (arrival) => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation);
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    const items = [makeRow({ onHand: 22 })];
    const answer = async () => { mockConvex.queries.mockImplementation(holding("var_1")); await countMode(items); };
    const input = () => field("count-mode-input");
    mockConvex.queries.mockImplementation(arrival === "after typing" ? openCount(null) : lookupOut);
    await countMode(items);
    await act(async () => input().focus());
    if (arrival === "before typing") await answer();
    await typeInto("count-mode-input", "5");
    if (arrival === "while in the box") await answer();
    await act(async () => input().blur());
    if (arrival === "after typing") {
      expect(document.body.textContent).toContain("22 → 5");
      await answer();
    }
    showsNoSystemNumber();
    await press("Summary");
    showsNoSystemNumber();
    expect(submitButton().textContent).toBe("Post count");
    pause();
    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Aloe after-sun gel · 120 mL — In the open count “Shelf A”: count them there");
    showsNoSystemNumber();
  });

  /** The open-count lookup fails: which lines a round holds is not known. */
  const lookupFailed = (requests: Parameters<ReturnType<typeof openCount>>[0]) => Object.fromEntries(Object.entries(requests).map(([key, { query }]) => [
    key, getFunctionName(query) === getFunctionName(api.commerce.stockCount.itemsInOpenCount) ? new Error("Server Error") : undefined,
  ]));
  const refused = (code: string, message: string) => Object.assign(new Error(message), { data: { code, message } });

  it.each(["sheet", "Count mode"] as const)("posts from the %s without showing or previewing anything when the lookup fails, and asks for a reason only when the server does", async (screen) => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation)
      .mockRejectedValueOnce(refused("STOCK_REASON_REQUIRED", "Enter a reason for this stock change.")).mockResolvedValue("op_1");
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    mockConvex.queries.mockImplementation(lookupFailed);
    const items = [makeRow({ onHand: 22 })];
    const reason = screen === "sheet" ? "count-reason" : "count-mode-reason";
    const why = "Couldn't check open counts, so stock numbers are hidden.";
    if (screen === "sheet") {
      await countSheet(items);
      await typeInto("count-qty-var_1", "5");
      await act(async () => field("count-qty-var_1").blur());
    } else {
      await countMode(items);
      expect(document.body.textContent).toContain(why);
      await typeInto("count-mode-input", "5");
      await act(async () => field("count-mode-input").blur());
      await press("Summary");
    }
    expect(document.body.textContent).toContain(why);
    showsNoSystemNumber();
    expect(submitButton().textContent).toBe("Post count");
    expect(document.getElementById(reason)).toBeNull();
    pause();
    await submitForm();
    // As typed, against the revision the screen opened with: the server refuses a held line before it reads a number.
    expect(postOp).toHaveBeenCalledTimes(1);
    expect(postOp.mock.calls[0][0]).toMatchObject({ reasonCode: "count_variance", lines: [{ variantId: "var_1", quantity: 5, expectedRevision: items[0].revision }] });
    expect(document.getElementById(reason)).not.toBeNull();
    await act(async () => setInputValue(field(reason), "Shelf check"));
    pause();
    await submitForm();
    expect(postOp.mock.calls[1][0]).toMatchObject({ reason: "Shelf check", reasonCode: "count_variance" });
    expect(previewsAsked()).toEqual([]);
  });

  it.each(["sheet", "Count mode"] as const)("says a held line's refusal in the %s, with no number, when the lookup had failed", async (screen) => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation)
      .mockRejectedValue(refused("stock_in_open_count", "Aloe after-sun gel · 120 mL is in the open count at Shelf A. Count it there."));
    mockConvex.queries.mockImplementation(lookupFailed);
    const items = [makeRow({ onHand: 22 })];
    if (screen === "sheet") { await countSheet(items); await typeInto("count-qty-var_1", "5"); }
    else { await countMode(items); await typeInto("count-mode-input", "5"); await press("Summary"); }
    pause();
    await submitForm();
    expect(postOp).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("is in the open count at Shelf A. Count it there.");
    expect(document.getElementById(screen === "sheet" ? "count-reason" : "count-mode-reason")).toBeNull();
    showsNoSystemNumber();
  });

  it.each(["sheet", "Count mode"] as const)("tells of a moved balance in the %s without its numbers when the lookup had failed", async (screen) => {
    mockConvex.queries.mockImplementation(lookupFailed);
    const items = [makeRow({ onHand: 22 })];
    const moved = [{ ...items[0], onHand: 27, revision: items[0].revision + 1 }];
    const Screen = screen === "sheet" ? StockCountSheet : StockCountMode;
    const show = (liveItems: typeof items) => act(async () => root.render(wrap(createElement(Screen, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems, onClose: vi.fn(), onSuccess: vi.fn(),
    }))));
    await show(items);
    await typeInto(screen === "sheet" ? "count-qty-var_1" : "count-mode-input", "5");
    if (screen === "Count mode") await press("Summary");
    await show(moved);
    const said = document.querySelector('[role="dialog"]')!.textContent!;
    expect(said).toContain("Stock balance changed while counting");
    expect(said).not.toMatch(/22|27|→/);
  });

  it("shows no expected number in Count mode, not on its summary either, until the lookup answers", async () => {
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    mockConvex.queries.mockImplementation(lookupOut);
    const items = [makeRow({ onHand: 22 })];
    await countMode(items);
    showsNoSystemNumber();
    await typeInto("count-mode-input", "5");
    await press("Summary");
    showsNoSystemNumber();
    expect(submitButton().disabled).toBe(true);
    expect(previewsAsked()).toEqual([]);
    mockConvex.queries.mockImplementation(openCount(null));
    await countMode(items);
    expect(document.body.textContent).toContain("22 → 5");
    expect(submitButton().disabled).toBe(false);
  });

  it("asks about the open count in one live read, however many items it is given", async () => {
    await countSheet(flagged(260));
    const asked = mockConvex.queries.mock.calls.flatMap(([requests]) => Object.values(requests))
      .filter((request) => getFunctionName(request.query) === getFunctionName(api.commerce.stockCount.itemsInOpenCount))
      .map((request) => (request.args as { variantIds: string[] }).variantIds);
    expect(new Set(asked.map((ids) => ids.join())).size).toBe(1);
    expect(Math.max(...asked.map((ids) => ids.length))).toBe(100);
  });

  it("keeps saying a lost post may have gone through after the entry changes, without the old error", async () => {
    getMutationSpy(api.commerce.stock.postOperation).mockRejectedValueOnce(new Error("Connection lost"));
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    await countSheet(flagged(2));
    await typeInto("count-qty-flag_0", "8");
    await submitForm();
    await typeInto("count-qty-flag_1", "8");
    expect(document.body.textContent).toContain("The last try got no answer, so it may have posted.");
    expect(document.body.textContent).not.toContain("Connection lost");
    expect(document.body.textContent).not.toContain("it won't post twice");
  });

  it("keeps the same warning on a write-off, and drops it once a resend is refused", async () => {
    const refusal = Object.assign(new Error("refused"), { data: { code: "STALE_STOCK", message: "Stock changed." } });
    getMutationSpy(api.commerce.stock.postOperation).mockRejectedValueOnce(new Error("Connection lost")).mockRejectedValueOnce(refusal);
    mockConvex.query.mockReturnValue({ lines: [{ variantId: "var_1", quantity: -1, before: 8, after: 7, delta: -1, revision: 1 }], requiresReason: true });
    await act(async () => root.render(wrap(createElement(StockAdjustSheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", item: makeRow(), direction: "remove", onClose: vi.fn(), onSuccess: vi.fn(),
    }))));
    await act(async () => document.querySelector<HTMLInputElement>('input[value="lost"]')!.click());
    await submitForm();
    await act(async () => setInputValue(field("adjust-qty"), "2"));
    expect(document.body.textContent).toContain("The last try got no answer, so it may have posted.");
    expect(document.body.textContent).not.toContain("Connection lost");

    // Lost again, and this time the resend is answered: nothing posted.
    getMutationSpy(api.commerce.stock.postOperation).mockReset().mockRejectedValueOnce(new Error("Connection lost")).mockRejectedValueOnce(refusal);
    await submitForm();
    await submitForm();
    expect(document.body.textContent).toContain("Stock changed.");
    expect(document.body.textContent).not.toContain("may have posted");
  });

  it("sends a count that got no answer again with the same key, even when the preview now refuses it", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockRejectedValueOnce(new Error("Connection lost")).mockResolvedValue("op_1");
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    const onSuccess = vi.fn();
    const items = flagged(2);
    await countSheet(items, onSuccess);
    await typeInto("count-qty-flag_0", "8");
    await submitForm();
    expect(document.body.textContent).toContain("No answer came back, so it may have posted. Tap again: it won't post twice.");
    mockConvex.queries.mockImplementation(openCount(null, () => new Error("Not enough stock")));
    await countSheet(items.map((item) => ({ ...item, onHand: 3, revision: 2 })), onSuccess);
    expect(document.body.textContent).not.toContain("Not enough stock");
    await submitForm();
    expect(postOp).toHaveBeenCalledTimes(2);
    expect(postOp.mock.calls[1][0]).toEqual(postOp.mock.calls[0][0]);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  /** The page behind a sheet: its scan target is what hears keys at all, and says a sheet is in the way. */
  function ScanPage({ onIgnored, children }: { onIgnored: () => void; children?: ReactNode }) {
    const scan = useScanTarget({ onScan: () => {}, onIgnored });
    return createElement(Fragment, null, scan.marker, children);
  }
  let scanClock = 50_000;
  /** A handheld scanner into the focused box: real keys with their own times, each typing unless something stops it. */
  async function scanInto(id: string) {
    await act(async () => field(id).focus());
    for (const key of [..."8850000000017", "Enter"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: (scanClock += 10) });
      await act(async () => {
        field(id).dispatchEvent(event);
        if (!event.defaultPrevented && key.length === 1) setInputValue(field(id), field(id).value + key);
      });
    }
  }

  it.each(["write-off", "count"] as const)("keeps an unanswered %s and its key through a scan, so it can't post twice", async (kind) => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockRejectedValueOnce(new Error("Connection lost")).mockResolvedValue("op_1");
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    const onIgnored = vi.fn();
    const onSuccess = vi.fn();
    const items = flagged(2);
    const sheet = kind === "count"
      ? createElement(StockCountSheet, { branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess })
      : createElement(StockAdjustSheet, { branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", item: makeRow({ onHand: 8 }), direction: "remove", onClose: vi.fn(), onSuccess });
    await act(async () => root.render(wrap(createElement(ScanPage, { onIgnored }, sheet))));
    const id = kind === "count" ? "count-qty-flag_0" : "adjust-qty";
    if (kind === "count") await typeInto(id, "8");
    else await act(async () => document.querySelector<HTMLInputElement>('input[value="lost"]')!.click());
    const typed = field(id).value;
    await submitForm();
    expect(document.body.textContent).toContain("so it may have posted");

    await scanInto(id);
    // The sheet says it itself, so the page behind is not asked to.
    expect(document.querySelector('[data-testid="sheet-scan-note"]')!.textContent).toContain("Close this window before scanning.");
    expect(onIgnored).not.toHaveBeenCalled();
    expect(field(id).value).toBe(typed);
    expect(document.body.textContent).toContain("so it may have posted");
    await submitForm();
    expect(postOp).toHaveBeenCalledTimes(2);
    expect(postOp.mock.calls[1][0]).toEqual(postOp.mock.calls[0][0]);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it.each(["remove", "add"] as const)("sends an unanswered %s again when the preview now says there is not enough stock", async (direction) => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockRejectedValueOnce(new Error("Connection lost")).mockResolvedValue("op_1");
    mockConvex.query.mockReturnValue({ lines: [{ variantId: "var_1", quantity: -1, before: 1, after: 0, delta: -1, revision: 1 }], requiresReason: true });
    const onSuccess = vi.fn();
    const item = makeRow({ onHand: 1 });
    const sheet = (liveItem: typeof item) => act(async () => root.render(wrap(createElement(StockAdjustSheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", item, liveItem, direction, onClose: vi.fn(), onSuccess,
    }))));
    await sheet(item);
    await act(async () => document.querySelector<HTMLInputElement>('input[name="adjust-reason"]')!.click());
    await submitForm();
    expect(document.body.textContent).toContain("No answer came back, so it may have posted.");
    mockConvex.queries.mockImplementation(openCount(null, () => new Error("Not enough stock")));
    await sheet({ ...item, onHand: 0, revision: 2 });
    expect(document.body.textContent).not.toContain("Not enough stock");
    await submitForm();
    expect(postOp.mock.calls[1][0]).toEqual(postOp.mock.calls[0][0]);
    expect(onSuccess).toHaveBeenCalledWith(expect.objectContaining({ operationId: "op_1", quantity: 1 }));
  });

  // A scanner that stops long enough inside a code leaves its first digits looking like typing.
  describe("a long stop inside a code, on every sheet with a box", () => {
    const whole = "8850000000017";
    const items = flagged(3);
    let known = true;
    beforeEach(() => {
      mockConvex.query.mockImplementation((name, args) => {
        if (name === "commerce/stockScan:find") {
          return known && (args as { code: string }).code === whole ? [{ variantId: "flag_1", productName: "Flag 1", label: "Each" }] : [];
        }
        if (name === "commerce/stock:access") return { canManageProducts: true };
        return preview(args);
      });
      known = true;
    });

    const active = () => (document.activeElement instanceof HTMLInputElement ? document.activeElement : null);
    async function press(key: string, gap: number) {
      const target = active() ?? document.body;
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: (scanClock += gap) });
      await act(async () => {
        target.dispatchEvent(event);
        if (!event.defaultPrevented && key.length === 1 && target instanceof HTMLInputElement) setInputValue(target, target.value + key);
      });
    }
    /** `before` digits of the code into the box, a stop, then the rest and Enter. */
    async function stalled(id: string, before: number, stall: number) {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await act(async () => field(id).focus());
      for (const key of whole.slice(0, before)) await press(key, 10);
      await act(async () => { vi.advanceTimersByTime(stall); });
      scanClock += stall;
      for (const key of [...whole.slice(before), "Enter"]) await press(key, 10);
      for (let turn = 0; turn < 3; turn += 1) {
        for (let i = 0; i < 6; i += 1) await act(async () => {});
        await act(async () => { vi.advanceTimersByTime(2000); });
      }
      vi.useRealTimers();
    }
    const behind = (node: ReactNode) => act(async () => root.render(wrap(createElement(ScanPage, { onIgnored: () => {} }, node))));
    const sheets = {
      "the Balances count": { id: "count-qty-flag_0", name: "Flag 0 · 120 mL", open: () => behind(createElement(StockCountSheet, { branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess: vi.fn() })) },
      "Opening stock": { id: "opening-qty", name: "Flag 0 · 120 mL", open: () => behind(createElement(OpeningStockSheet, { branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items: items.slice(0, 1), onClose: vi.fn(), onSuccess: vi.fn() })) },
      "Add or remove": { id: "adjust-qty", name: "Flag 0 · 120 mL", open: () => behind(createElement(StockAdjustSheet, { branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", item: items[0], direction: "add", onClose: vi.fn(), onSuccess: vi.fn() })) },
    };

    it.each(Object.entries(sheets))("leaves %s as it was, and says to close the window first", async (_, sheet) => {
      await sheet.open();
      const initial = field(sheet.id).value;
      for (const [before, stall] of [[1, 500], [1, 1200], [5, 1200]]) {
        await stalled(sheet.id, before, stall);
        expect(field(sheet.id).value, `${before} digits, ${stall} ms`).toBe(initial);
        expect(document.querySelector('[data-testid="sheet-scan-note"]')!.textContent).toContain("Close this window before scanning.");
      }
    });

    it.each(Object.entries(sheets))("names the box in %s when no item matches, and clears it on a tap", async (_, sheet) => {
      known = false;
      await sheet.open();
      const initial = field(sheet.id).value;
      await stalled(sheet.id, 1, 1200);
      expect(field(sheet.id).value).toBe(`${initial}8`);
      expect(document.querySelector('[data-testid="sheet-scan-note"]')!.textContent).toContain(`No item has this code. Check ${sheet.name}: it now says ${initial}8.`);
      await act(async () => button(initial ? `Put back ${initial}` : "Clear it")!.click());
      expect(field(sheet.id).value).toBe(initial);
    });

    // A paste is no scan: nothing takes it back, so the box has to refuse it.
    it.each(Object.entries(sheets))("never posts a barcode pasted into %s", async (_, sheet) => {
      const post = getMutationSpy(api.commerce.stock.postOperation);
      await sheet.open();
      for (const code of ["96385074", whole]) {
        await act(async () => setInputValue(field(sheet.id), code));
        await submitForm();
        expect(document.body.textContent, code).toContain("That looks like a barcode.");
        expect(post, code).not.toHaveBeenCalled();
      }
    });

    it("never posts a barcode pasted into Count mode", async () => {
      const post = getMutationSpy(api.commerce.stock.postOperation);
      await act(async () => root.render(wrap(createElement(StockCountMode, {
        branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess: vi.fn(),
      }))));
      await act(async () => setInputValue(field("count-mode-input"), whole));
      await act(async () => button("Next")!.click());
      expect(document.body.textContent).toContain("That looks like a barcode.");
      expect(field("count-mode-input").value).toBe(whole);
      expect(post).not.toHaveBeenCalled();
    });

    it("leaves Count mode's box as it was and goes to the item, showing no expected number", async () => {
      const counted = items.map((item) => ({ ...item, onHand: 4731 }));
      await act(async () => root.render(wrap(createElement(StockCountMode, {
        branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items: counted, liveItems: counted, onClose: vi.fn(), onSuccess: vi.fn(),
      }))));
      await stalled("count-mode-input", 1, 1200);
      expect(document.body.textContent).toContain("Flag 1");
      expect(field("count-mode-input").value).toBe("");
      await act(async () => button("Back")!.click());
      expect(field("count-mode-input").value).toBe("");
      expect(document.body.innerHTML).not.toContain("4731");
    });

    it("names the item in Count mode when no item matches, and offers no new barcode", async () => {
      known = false;
      await act(async () => root.render(wrap(createElement(StockCountMode, {
        branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess: vi.fn(),
      }))));
      await stalled("count-mode-input", 1, 1200);
      expect(document.body.textContent).toContain("Check Flag 0 · 120 mL: it now says 8.");
      expect(button("Add this barcode to an item")).toBeUndefined();
      await act(async () => button("Clear it")!.click());
      expect(field("count-mode-input").value).toBe("");
    });
  });

  it("keeps Count mode's expected number hidden until an item is left, and resends an unanswered post", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockRejectedValueOnce(new Error("Connection lost")).mockResolvedValue("op_1");
    mockConvex.query.mockImplementation((_name, args) => preview(args));
    const onSuccess = vi.fn();
    const items = flagged(3).map((item) => ({ ...item, onHand: 4731 }));
    await act(async () => root.render(wrap(createElement(StockCountMode, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess,
    }))));
    await typeInto("count-mode-input", "9");
    expect(document.body.innerHTML).not.toContain("4731");
    await act(async () => button("Next")!.click());
    expect(document.body.innerHTML).not.toContain("4731");
    await act(async () => button("Back")!.click());
    expect(document.body.textContent).toContain("Expected on shelf: 4731");
    await typeInto("count-mode-input", "4731");
    expect(document.body.textContent).not.toContain("Expected on shelf");
    await act(async () => button("Review (1)")!.click());
    expect(document.body.textContent).toContain("2 not counted stay flagged");
    mockConvex.query.mockImplementation((_name, args) => ({ requiresReason: false, lines: preview(args).lines.map((line) => ({ ...line, before: 4731 })) }));
    pause();
    await submitForm();
    expect(document.body.textContent).toContain("No answer came back, so it may have posted.");
    mockConvex.queries.mockImplementation(openCount(null, () => new Error("Not enough stock")));
    await submitForm();
    expect(postOp).toHaveBeenCalledTimes(2);
    expect(postOp.mock.calls[1][0]).toEqual(postOp.mock.calls[0][0]);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("never lets a write-off pass what is on hand", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation);
    await act(async () => root.render(wrap(createElement(StockAdjustSheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", item: makeRow({ onHand: 2 }), direction: "remove", onClose: vi.fn(), onSuccess: vi.fn(),
    }))));
    await act(async () => setInputValue(document.getElementById("adjust-qty") as HTMLInputElement, "3"));
    await act(async () => document.querySelector<HTMLInputElement>('input[value="lost"]')!.click());
    await submitForm();
    expect(document.body.textContent).toContain("Only 2 on hand.");
    expect(postOp).not.toHaveBeenCalled();
  });

  it("keeps a blind count blind until staff type, then names the change and posts without waiting for the preview", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_1");
    mockConvex.query.mockReturnValue({ lines: [{ variantId: "var_1", quantity: 9, before: 4731, after: 9, delta: -4722, revision: 1 }], requiresReason: true });
    const onSuccess = vi.fn();
    await act(async () => root.render(wrap(createElement(StockCountSheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items: [makeRow({ onHand: 4731, needsRecount: true })], liveItems: [], onClose: vi.fn(), onSuccess,
    }))));
    const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.textContent).toBe("Post count");
    expect(document.body.innerHTML).not.toContain("4731");

    const input = document.getElementById("count-qty-var_1") as HTMLInputElement;
    // The button names the number once the field is left, not while it is typed.
    await act(async () => { input.focus(); setInputValue(input, "4731"); });
    expect(submit.textContent).toBe("Post count");
    await act(async () => input.blur());
    expect(submit.textContent).toBe("Confirm 4,731");
    expect(document.getElementById("count-reason")).toBeNull();
    await act(async () => { input.focus(); setInputValue(input, "9"); });
    expect(document.getElementById("count-reason")).toBeNull();
    await act(async () => input.blur());
    expect(submit.textContent).toBe("Set 4,731 → 9");
    pause();
    await submitForm();
    expect(postOp).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Say why the count is different.");
    await act(async () => setInputValue(document.getElementById("count-reason") as HTMLInputElement, "Shelf recount"));
    await submitForm();
    expect(postOp).toHaveBeenCalledWith(expect.objectContaining({
      kind: "count", reasonCode: "count_variance", reason: "Shelf recount", lines: [{ variantId: "var_1", quantity: 9, expectedRevision: 1 }],
    }));
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("says when the sheet opens that an item is in an open count, and leaves it out", async () => {
    mockConvex.queries.mockImplementation(openCount({ sessionId: "session_1", scopeLabel: "Whole branch", variantIds: ["var_2"] }));
    const items = [makeRow(), makeRow({ variantId: "var_2" as Id<"productVariants">, productName: "Held balm" })];
    await act(async () => root.render(wrap(createElement(StockCountSheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess: vi.fn(),
    }))));
    expect(document.body.textContent).toContain("In the open count “Whole branch”: count them there");
    expect(document.querySelector('a[href="/admin/stock/counts/session_1"]')).not.toBeNull();
    expect(document.getElementById("count-qty-var_1")).not.toBeNull();
    expect(document.getElementById("count-qty-var_2")).toBeNull();
  });

  describe("asking for the list alongside stock access", () => {
    const asked = () => mockConvex.paginated.mock.calls.some(([name]) => name === getFunctionName(api.commerce.stock.listBalances));
    const account = (stockBranchIds?: string[]) => ({
      email: "nok@example.com", role: "manager", capabilities: { operations: true }, branches: [], ...(stockBranchIds ? { stockBranchIds } : {}),
    }) as unknown as ReturnType<typeof useStaffAccess>;
    const show = async (stockBranchIds: string[] | undefined, access: unknown) => {
      mockConvex.paginated.mockClear();
      mockConvex.query.mockImplementation((name) => name === getFunctionName(api.commerce.stock.access) ? access : undefined);
      await act(async () => root.render(wrap(createElement(StaffAccessProvider, { access: account(stockBranchIds) }, createElement(StockBalancesView)))));
    };

    it("asks before access answers when the account names a stock role at this branch", async () => {
      await show(["branch_1"], undefined);
      expect(asked()).toBe(true);
    });

    it("waits for access for anyone else, including a role at another branch", async () => {
      await show(undefined, undefined);
      await show(["branch_2"], undefined);
      expect(asked()).toBe(false);
    });

    // Rows are asked for early; a scan has to wait for the roles themselves.
    it("does nothing with a scan until access has answered", async () => {
      await show(["branch_1"], undefined);
      mockConvex.query.mockClear();
      let clock = 40_000;
      for (const key of [..."8850000000017", "Enter"]) {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        Object.defineProperty(event, "timeStamp", { value: (clock += 10) });
        await act(async () => { document.body.dispatchEvent(event); });
      }
      expect(mockConvex.query.mock.calls.filter(([name]) => name === getFunctionName(api.commerce.stockScan.find))).toEqual([]);
      expect(mockNav.replace).not.toHaveBeenCalled();
      // No window is open, so nothing to say about closing one, now or once the page is up.
      await show(["branch_1"], { read: true, receiver: true });
      expect(document.body.textContent).not.toContain("Close this window before scanning.");
    });

    it("drops the list and shows the quiet no-access page when access says no", async () => {
      await show(["branch_1"], { read: false, canManageGrants: false });
      expect(asked()).toBe(false);
      expect(document.body.textContent).toContain("Stock access required");
    });
  });

  describe("jobs opened by a link", () => {
    const roles = { read: true, requester: false, approver: false, buyer: false, receiver: false, lead: false, directOrder: false, directReceipt: false, canManageGrants: false };
    const load = async (params: string, access: Partial<typeof roles>, rows = [makeRow({ needsRecount: true })]) => {
      mockNav.searchParams = new URLSearchParams(params);
      mockConvex.query.mockImplementation((name) =>
        name === getFunctionName(api.commerce.stock.access) ? { ...roles, ...access }
        : name === getFunctionName(api.commerce.stock.selectedBalances) ? rows : undefined);
      mockConvex.paginated.mockImplementation((name) => ({ results: name === getFunctionName(api.commerce.stock.listBalances) ? rows : [], status: "Exhausted", loadMore: vi.fn() }));
      await act(async () => root.render(wrap(createElement(StockBalancesView))));
    };
    const dialog = () => document.querySelector('[role="dialog"]')?.textContent ?? null;

    it("opens the count sheet for a receiver, once", async () => {
      await load("view=recount&job=count", { receiver: true });
      expect(dialog()).toContain("Count stock · Koh Samui");
      // Blind: the list behind it never showed what is on hand.
      expect(document.querySelector("tbody tr")).toBeNull();
      expect(mockNav.replace).toHaveBeenCalledWith("/admin/stock/balances?view=recount", expect.anything());
    });

    it("tells a lead without the receiver role who counts, and opens nothing", async () => {
      await load("view=recount&job=count", { lead: true });
      expect(dialog()).toBeNull();
      expect(document.body.textContent).toContain("Receivers post these counts");
      expect(document.querySelector('a[href="/admin/stock/counts"]')).not.toBeNull();
      expect(mockNav.replace).toHaveBeenCalledWith("/admin/stock/balances?view=recount", expect.anything());
    });

    it("opens a write-off for a lead only", async () => {
      await load("writeOffVariantId=var_1", { receiver: true });
      expect(dialog()).toBeNull();
      expect(document.body.textContent).toContain("Only a stock lead can write off here.");
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      await load("writeOffVariantId=var_1", { lead: true });
      expect(dialog()).toContain("Write off · Koh Samui");
    });

    it("tells a receiver that a lead counts lot-tracked items instead of sending them to the lots", async () => {
      const lots = [makeRow({ lotTracked: true })];
      await load("countVariantId=var_1", { receiver: true }, lots);
      expect(mockNav.replace).not.toHaveBeenCalledWith(expect.stringContaining("/admin/stock/expansion"), expect.anything());
      expect(document.body.textContent).toContain("A stock lead does this lot by lot.");
      expect((await rowMenu(document.querySelector("tbody tr")!))).toContain("View lots");
    });

    it("opens the expired lots review for a lead, and says who reviews them to others", async () => {
      await load("job=expired", { receiver: true });
      expect(document.body.textContent).toContain("Only a stock lead can review expired lots here.");
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      await load("job=expired", { lead: true });
      expect(document.querySelector('[data-testid="expired-lots-review"]')).not.toBeNull();
    });

    it("opens the correction form when an Undo would take stock below zero", async () => {
      await load("writeOffVariantId=var_1", { lead: true });
      getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_1");
      const answers: Record<string, unknown> = {
        [getFunctionName(api.commerce.stock.previewOperation)]: { lines: [{ variantId: "var_1", quantity: -1, before: 8, after: 7, delta: -1, revision: 1 }], requiresReason: true },
        [getFunctionName(api.commerce.stock.getOperation)]: { lines: [{ movementId: "move_1" }] },
        [getFunctionName(api.commerce.stock.getMovement)]: { kind: "write_off", delta: -1, reversibleQuantity: 1 },
        [getFunctionName(api.commerce.stock.previewCorrection)]: { requiresReconciliation: true, line: { revision: 2 } },
      };
      const page = mockConvex.query.getMockImplementation()!;
      mockConvex.query.mockImplementation((name, args) => answers[name] ?? page(name, args));
      await act(async () => document.querySelector<HTMLInputElement>('input[value="lost"]')!.click());
      await submitForm();
      expect(document.body.textContent).toContain("Wrote off 1: Aloe after-sun gel · 120 mL · 8 → 7");
      await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Undo")!.click());
      const form = document.querySelector<HTMLElement>('[data-testid="movement"]')!;
      expect([form.textContent, form.dataset.mode]).toEqual(["move_1", "correct"]);
    });

    it("requests every low item in place, without the ones open orders already cover", async () => {
      const low = (id: string, onHand: number, onOrder: number) => makeRow({ variantId: id as Id<"productVariants">, productName: `Low ${id}`, onHand, onOrder, reorderPoint: 10 });
      await load("view=low-stock", { requester: true }, [low("a", 2, 0), low("b", 4, 3), low("c", 1, 24)]);
      expect(document.body.textContent).toContain("1 item is left out: open orders already cover it.");
      await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Request all 2")!.click());
      expect(dialog()).toContain("Low a");
      expect(dialog()).toContain("Low b");
      expect(dialog()).not.toContain("Low c");
      expect(mockNav.push).not.toHaveBeenCalled();
    });

    describe("ordering from Low stock", () => {
      const low = (id: string, onHand: number) => makeRow({ variantId: id as Id<"productVariants">, productName: `Low ${id}`, onHand, reorderPoint: 10 });
      const buttons = () => [...document.querySelectorAll("button")];
      const press = (text: string) => act(async () => buttons().find((b) => b.textContent === text)!.click());

      it("shows the reorder point and an Order button on the row, with writing off in the menu", async () => {
        await load("view=low-stock", { lead: true, buyer: true, directOrder: true }, [low("a", 2)]);
        const row = document.querySelector("tbody tr")!;
        expect(row.textContent).toContain("Reorder at 10");
        expect([...row.querySelectorAll("button")].map((b) => b.textContent)).toContain("Order");
        expect([...row.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Write off");
      });

      it("offers a request where this person can't order, and neither to someone who can do neither", async () => {
        await load("view=low-stock", { requester: true }, [low("a", 2)]);
        expect([...document.querySelectorAll("tbody button")].map((b) => b.textContent)).toContain("Request");
        await load("view=low-stock", { lead: true }, [low("a", 2)]);
        expect([...document.querySelectorAll("tbody button")].map((b) => b.textContent)).not.toContain("Request");
        expect(document.body.textContent).not.toContain("Order 1 low item");
      });

      type Held = { variantId: string; reference: string; orderId?: string; requestId?: string };
      /** What the Order sheet reads, all from `state` as it is now. */
      const answerOrdering = (state: { rows: ReturnType<typeof low>[]; suppliers: Record<string, string>; waiting: Held[]; onOrder: Record<string, number> }) => {
        const page = mockConvex.query.getMockImplementation()!;
        mockConvex.query.mockImplementation((name, args) => {
          if (name === getFunctionName(api.commerce.purchasingShortcuts.lastPurchases)) {
            return state.rows.map(({ variantId }) => ({
              variantId, price: null,
              supplier: state.suppliers[variantId] ? { id: state.suppliers[variantId], name: state.suppliers[variantId] } : null,
            }));
          }
          if (name === getFunctionName(api.commerce.purchasingShortcuts.waitingItems)) return state.waiting;
          if (name === getFunctionName(api.commerce.purchasingShortcuts.itemLevels)) {
            return (args as { variantIds: string[] }).variantIds.map((variantId) => ({
              variantId, onHand: state.rows.find((row) => row.variantId === variantId)!.onHand, onOrder: state.onOrder[variantId] ?? 0, reorderPoint: 10,
            }));
          }
          return page(name, args);
        });
        return () => act(async () => root.render(wrap(createElement(StockBalancesView))));
      };

      it("saves one draft for each supplier at the suggested quantity and issues nothing", async () => {
        const rows = [low("a", 2), low("b", 7), low("c", 1), low("d", 4)];
        await load("view=low-stock", { buyer: true, directOrder: true }, rows);
        answerOrdering({
          rows, suppliers: { a: "sup_1", b: "sup_2", d: "sup_1" },
          waiting: [{ variantId: "d", orderId: "po_old", reference: "PO-OLD" }], onOrder: {},
        });
        const save = getMutationSpy(api.commerce.purchasingShortcuts.saveLowStockOrder).mockReset();
        save.mockResolvedValueOnce({ id: "po_1", reference: "PO-1" }).mockResolvedValueOnce({ id: "po_2", reference: "PO-2" });
        const issue = getMutationSpy(api.commerce.purchasing.issuePurchaseOrder).mockReset();

        await act(async () => root.render(wrap(createElement(StockBalancesView))));
        await press("Order 3 low items");
        expect(dialog()).toContain("1 item with no supplier on record");
        expect(dialog()).toContain("Already on a draft order");
        expect(dialog()).toContain("PO-OLD");
        await press("Save 2 drafts");

        expect(save.mock.calls.map(([args]) => [args.supplierId, args.lines])).toEqual([
          ["sup_1", [{ variantId: "a", quantity: 9, pack: undefined }]],
          ["sup_2", [{ variantId: "b", quantity: 4, pack: undefined }]],
        ]);
        expect(issue).not.toHaveBeenCalled();
        expect(dialog()).toContain("Saved 2 drafts. Nothing has been sent.");
      });

      it("never offers again what it saved, and drops what a colleague's order now covers", async () => {
        const rows = [low("a", 2), low("b", 7), low("c", 1)];
        await load("view=low-stock", { buyer: true, directOrder: true }, rows);
        const state = { rows, suppliers: { a: "sup_1", b: "sup_1" } as Record<string, string>, waiting: [] as Held[], onOrder: {} as Record<string, number> };
        const rerender = answerOrdering(state);
        const save = getMutationSpy(api.commerce.purchasingShortcuts.saveLowStockOrder).mockReset().mockResolvedValue({ id: "po_1", reference: "PO-1" });
        await rerender();
        await press("Order 3 low items");
        await press("Save 1 draft");
        expect(save).toHaveBeenCalledTimes(1);

        // The draft is issued: it is no longer a draft, and its items are on order.
        state.onOrder = { a: 9, b: 4 };
        await rerender();
        expect(dialog()).not.toContain("Low a");
        expect(buttons().some((b) => /^Save \d/.test(b.textContent ?? ""))).toBe(false);

        // Part of what is needed is on the way: only the rest is suggested. All of it on the way: nothing to save.
        state.suppliers = { ...state.suppliers, c: "sup_2" };
        state.onOrder = { ...state.onOrder, c: 4 };
        await rerender();
        expect(dialog()).toContain("Low c · 120 mL6");
        state.onOrder = { ...state.onOrder, c: 12 };
        await rerender();
        expect(dialog()).toContain("Already on orderLow c");
        expect(buttons().some((b) => /^Save \d/.test(b.textContent ?? ""))).toBe(false);
      });

      it("counts only what it will order, and says Requested where a request is open", async () => {
        const rows = [low("a", 2), low("b", 3), low("c", 4)];
        await load("view=low-stock", { buyer: true, directOrder: true }, rows);
        const rerender = answerOrdering({
          rows, suppliers: { a: "sup_1" }, onOrder: {},
          waiting: [{ variantId: "b", requestId: "req_1", reference: "PR-1" }, { variantId: "c", orderId: "po_1", reference: "PO-1" }],
        });
        await rerender();
        expect(document.body.textContent).toContain("2 items are already on a draft order or requested.");
        const rowOf = (name: string) => [...document.querySelectorAll("tbody tr")].find((row) => row.textContent?.includes(name))!;
        expect([...rowOf("Low b").querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Order");
        expect([...rowOf("Low b").querySelectorAll("a")].find((a) => a.textContent === "Requested")?.getAttribute("href"))
          .toContain("/admin/stock/purchasing/requests/req_1");
        await press("Order 1 low item");
        expect(dialog()).toContain("Low a · 120 mL9");
        expect(dialog()).toContain("RequestedLow b");
        expect(dialog()).toContain("PR-1");
        expect(dialog()).toContain("Already on a draft order");
      });
    });

    it("leaves out of the next Request all exactly what was saved, not what was removed in the editor", async () => {
      const low = (i: number) => makeRow({ variantId: `low_${i}` as Id<"productVariants">, productName: `Low ${i}`, onHand: 1, reorderPoint: 10 });
      await load("view=low-stock", { requester: true }, [low(0), low(1), low(2)]);
      const press = (text: string) => act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!.click());
      const save = getMutationSpy(api.commerce.purchasing.saveRequest).mockResolvedValue("req_1");
      getMutationSpy(api.commerce.purchasing.submitRequestForApproval).mockResolvedValue({});
      await press("Request all 3");
      await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Remove Low 1 120 mL"]')!.click());
      await submitForm();
      expect(save.mock.calls[0][0].lines.map((line: { variantId: string }) => line.variantId)).toEqual(["low_0", "low_2"]);

      await press("Request 1 more");
      expect(dialog()).toContain("Low 1");
      expect(dialog()).not.toContain("Low 2");
      await submitForm();
      expect(document.body.textContent).toContain("3 items requested. Nothing left to request here.");
      expect([...document.querySelectorAll("button")].some((b) => /^Request (all|these|\d)/.test(b.textContent ?? ""))).toBe(false);
    });

    it("fills the recount sheet with items it can post when the first 50 flagged are lot-tracked", async () => {
      const rows = Array.from({ length: 60 }, (_, i) => makeRow({
        variantId: `flag_${i}` as Id<"productVariants">, productName: `Flag ${i}`, needsRecount: true, lotTracked: i < 50,
      }));
      await load("view=recount&job=count", { receiver: true }, rows);
      const fields = [...document.querySelectorAll('[role="dialog"] input[id^="count-qty-"]')].map((field) => field.id);
      expect(fields).toEqual(rows.slice(50).map((row) => `count-qty-${row.variantId}`));
    });

    it("counts on Count all only what an open count doesn't hold", async () => {
      const rows = Array.from({ length: 4 }, (_, i) => makeRow({ variantId: `flag_${i}` as Id<"productVariants">, productName: `Flag ${i}`, needsRecount: true }));
      mockConvex.queries.mockImplementation(openCount({ sessionId: "session_1", scopeLabel: "Shelf A", variantIds: ["flag_1"] }));
      await load("view=recount", { receiver: true }, rows);
      const labels = [...document.querySelectorAll("button")].map((b) => b.textContent);
      expect(labels).toContain("Count all 3");
      expect(labels).not.toContain("Count all 4");
    });

    it("keeps Count all's number while a longer list is being looked up", async () => {
      const rows = Array.from({ length: 5 }, (_, i) => makeRow({ variantId: `flag_${i}` as Id<"productVariants">, productName: `Flag ${i}`, needsRecount: true }));
      const labels = () => [...document.querySelectorAll("button")].map((b) => b.textContent);
      mockConvex.queries.mockImplementation(openCount({ sessionId: "session_1", scopeLabel: "Shelf A", variantIds: ["flag_1"] }));
      await load("view=recount", { receiver: true }, rows.slice(0, 4));
      expect(labels()).toContain("Count all 3");
      // Load more: the lookup starts again, and the held item stays out of the number meanwhile.
      mockConvex.queries.mockImplementation(lookupOut);
      await load("view=recount", { receiver: true }, rows);
      expect(labels()).toContain("Count all 4");
      mockConvex.queries.mockImplementation(openCount({ sessionId: "session_1", scopeLabel: "Shelf A", variantIds: ["flag_1", "flag_4"] }));
      await load("view=recount", { receiver: true }, rows);
      expect(labels()).toContain("Count all 3");
    });

    it("leaves items in an open count out before cutting the recount sheet to 50, and says more are waiting", async () => {
      const rows = Array.from({ length: 60 }, (_, i) => makeRow({ variantId: `flag_${i}` as Id<"productVariants">, productName: `Flag ${i}`, needsRecount: true }));
      mockConvex.queries.mockImplementation(openCount({ sessionId: "session_1", scopeLabel: "Shelf A", variantIds: rows.slice(0, 5).map((row) => row.variantId) }));
      await load("view=recount&job=count", { receiver: true }, rows);
      const fields = [...document.querySelectorAll('[role="dialog"] input[id^="count-qty-"]')].map((field) => field.id);
      expect(fields).toEqual(rows.slice(5, 55).map((row) => `count-qty-${row.variantId}`));
      expect(dialog()).toContain("More items are waiting after these 50.");
    });
  });

  it("saves a reorder point with the revision staff saw, and its Undo sends the one the save left", async () => {
    // The server answers with the revision it wrote.
    const save = getMutationSpy(api.commerce.stock.setReorderPoint).mockResolvedValue(5);
    const onSaved = vi.fn<(saved: { restore?: () => Promise<unknown> }) => void>();
    const item = makeRow({ reorderPoint: 10, reorderPointRevision: 4 });
    await act(async () => root.render(wrap(createElement(ReorderPointDialog, { branchId: "branch_1" as Id<"branches">, item, onClose: vi.fn(), onSaved }))));
    const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    // It posts no stock, so it asks the Stock key guard for a typed Enter back.
    expect(submit.form!.hasAttribute("data-enter-submits")).toBe(true);
    await act(async () => setInputValue(document.getElementById("reorder-point") as HTMLInputElement, "15"));
    expect(submit.textContent).toBe("Save 15");
    await submitForm();
    expect(save).toHaveBeenLastCalledWith({ branchId: "branch_1", variantId: "var_1", quantity: 15, expectedRevision: 4 });
    await onSaved.mock.calls[0][0].restore!();
    expect(save).toHaveBeenLastCalledWith({ branchId: "branch_1", variantId: "var_1", quantity: 10, expectedRevision: 5 });
  });

  it("offers no Undo for a reorder point someone else had already saved", async () => {
    getMutationSpy(api.commerce.stock.setReorderPoint).mockResolvedValue(null);
    const onSaved = vi.fn<(saved: { restore?: () => Promise<unknown> }) => void>();
    const item = makeRow({ reorderPoint: 10, reorderPointRevision: 4 });
    await act(async () => root.render(wrap(createElement(ReorderPointDialog, { branchId: "branch_1" as Id<"branches">, item, onClose: vi.fn(), onSaved }))));
    await act(async () => setInputValue(document.getElementById("reorder-point") as HTMLInputElement, "15"));
    await submitForm();
    expect(onSaved.mock.calls[0][0].restore).toBeUndefined();
  });

  it("keeps a filtered list loading until it is full, stops after six pages, and goes on when asked", async () => {
    type Props = { count: number; status: "CanLoadMore" | "LoadingMore" | "Exhausted" };
    const loadMore = vi.fn();
    let list!: ReturnType<typeof useFilledList>;
    function Probe(props: Props) {
      list = useFilledList({ active: true, listKey: "a", loadMore, ...props });
      return null;
    }
    const show = (props: Props) => act(async () => root.render(createElement(Probe, props)));
    await show({ count: 0, status: "CanLoadMore" });
    for (let page = 0; page < 6; page++) {
      expect(loadMore).toHaveBeenCalledTimes(page + 1);
      expect(list.looking).toBe(true);
      await show({ count: 0, status: "LoadingMore" });
      await show({ count: 0, status: "CanLoadMore" });
    }
    expect(list).toMatchObject({ looking: false, paused: true });
    expect(loadMore).toHaveBeenCalledTimes(6);
    await act(async () => list.more());
    expect(loadMore).toHaveBeenCalledTimes(7);
    await show({ count: 25, status: "LoadingMore" });
    await show({ count: 25, status: "CanLoadMore" });
    expect(list).toMatchObject({ looking: false, paused: false });
  });

  it.each([1, 2])("gives the expiry calendar of opening stock a year list, with %i lot-tracked item(s)", async (count) => {
    const items = Array.from({ length: count }, (_, i) => makeRow({ variantId: `lot_${i}` as Id<"productVariants">, lotTracked: true, hasBalance: false, onHand: 0 }));
    await act(async () => root.render(wrap(createElement(OpeningStockSheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess: vi.fn(),
    }))));
    await act(async () => document.querySelector<HTMLButtonElement>('button[id^="opening-expiry"]')!.click());
    // An expiry date can be years away.
    expect(document.querySelector('select[aria-label="year"]')).not.toBeNull();
  });

  it("renders OpeningStockSheet single dialog with 0→16 preview + unit cost and bulk multi-line post (S19, S20)", async () => {
    const postOp = getMutationSpy(api.commerce.stock.postOperation).mockResolvedValue("op_open");
    const item1 = makeRow({ variantId: "var_a" as Id<"productVariants">, productName: "Item A", hasBalance: false, onHand: 0 });
    const item2 = makeRow({ variantId: "var_b" as Id<"productVariants">, productName: "Item B", hasBalance: false, onHand: 0 });

    // Single item dialog (S19)
    await act(async () =>
      root.render(
        wrap(
          createElement(OpeningStockSheet, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items: [item1],
            onClose: vi.fn(),
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );
    expect(document.body.textContent).toContain("Never stocked at Koh Samui");
    const qty = document.getElementById("opening-qty") as HTMLInputElement;
    const cost = document.getElementById("opening-cost") as HTMLInputElement;
    await act(async () => {
      setInputValue(qty, "16");
      setInputValue(cost, "125");
    });
    expect(document.body.textContent).toContain("0 → 16");
    expect(document.querySelector('button[type="submit"]')?.textContent).toBe("Record 16 as opening stock");
    await act(async () => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(postOp).toHaveBeenCalledWith(expect.objectContaining({
      kind: "opening",
      lines: [expect.objectContaining({ variantId: "var_a", quantity: 16, unitCost: 12500 })],
    }));

    // Bulk mode (S20)
    postOp.mockClear();
    await act(async () =>
      root.render(
        wrap(
          createElement(OpeningStockSheet, {
            key: "bulk",
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items: [item1, item2],
            onClose: vi.fn(),
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );
    await act(async () => {
      setInputValue(document.getElementById("opening-qty-var_a") as HTMLInputElement, "10");
      setInputValue(document.getElementById("opening-qty-var_b") as HTMLInputElement, "5");
    });
    await act(async () => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(postOp).toHaveBeenCalledWith(expect.objectContaining({
      kind: "opening",
      lines: [
        expect.objectContaining({ variantId: "var_a", quantity: 10 }),
        expect.objectContaining({ variantId: "var_b", quantity: 5 }),
      ],
    }));
  });

  it("steps through items one-by-one in mobile StockCountMode and shows variance summary (S08)", async () => {
    const items = [
      makeRow({ variantId: "var_1" as Id<"productVariants">, productName: "Gel 120mL", onHand: 8 }),
      makeRow({ variantId: "var_2" as Id<"productVariants">, productName: "Balm 50g", onHand: 4 }),
    ];
    await act(async () =>
      root.render(
        wrap(
          createElement(StockCountMode, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            items,
            liveItems: items,
            onClose: vi.fn(),
            onSuccess: vi.fn(),
          }),
        ),
      ),
    );
    expect(document.body.textContent).toContain("Count mode · 1 of 2");
    expect(document.body.textContent).toContain("Gel 120mL");
    const input = document.getElementById("count-mode-input") as HTMLInputElement;
    await act(async () => {
      setInputValue(input, "7");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.body.textContent).toContain("Count mode · 2 of 2");
    expect(document.body.textContent).toContain("Balm 50g");
    const input2 = document.getElementById("count-mode-input") as HTMLInputElement;
    await act(async () => {
      setInputValue(input2, "4");
      input2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.body.textContent).toContain("Count summary");
    expect(document.body.textContent).toContain("−1");
    expect(document.body.textContent).toContain("Matches");
  });

  it("stops counting a skipped item as skipped once staff go back and count it", async () => {
    const items = [
      makeRow({ variantId: "var_1" as Id<"productVariants">, productName: "Gel 120mL", onHand: 8 }),
      makeRow({ variantId: "var_2" as Id<"productVariants">, productName: "Balm 50g", onHand: 4 }),
    ];
    await act(async () =>
      root.render(wrap(createElement(StockCountMode, {
        branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", items, liveItems: items, onClose: vi.fn(), onSuccess: vi.fn(),
      }))),
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label)) as HTMLButtonElement;
    await act(async () => button("Skip").click());
    expect(document.body.textContent).toContain("Count mode · 2 of 2");
    await act(async () => button("Back").click());
    await act(async () => setInputValue(document.getElementById("count-mode-input") as HTMLInputElement, "7"));
    expect(document.body.textContent).toContain("Koh Samui · 1 counted");
    expect(document.body.textContent).not.toContain("skipped");
    await act(async () => button("Review").click());
    expect(document.body.textContent).toContain("Count summary");
    expect(document.body.textContent).toContain("1 counted · 0 skipped · 1 not visited");
  });

  it("confirms before enabling direct policies and keeps sibling checkboxes enabled while saving one role (S21-S24)", async () => {
    let resolveGrant!: (v: number) => void;
    const setGrant = getMutationSpy(api.commerce.stock.setGrant).mockImplementation(
      () => new Promise<number>((resolve) => { resolveGrant = resolve; }),
    );
    const setPolicy = getMutationSpy(api.commerce.stock.setBranchPolicy).mockResolvedValue(1);
    mockConvex.query.mockImplementation((name) =>
      name === getFunctionName(api.commerce.stock.branchPolicy)
        ? { directOrder: false, directReceipt: false, revision: 0 }
        : undefined,
    );
    mockConvex.paginated.mockImplementation((name) => ({
      results: name === getFunctionName(api.commerce.stock.listGrants)
        ? [{ staffGrantId: "staff_1", email: "cashier@example.com", name: "Nadia", role: "cashier" }]
        : [],
      status: "Exhausted",
      loadMore: vi.fn(),
    }));

    await act(async () =>
      root.render(
        wrap(
          createElement(BranchStockAccessSheet, {
            branchId: "branch_1" as Id<"branches">,
            branchName: "Koh Samui",
            onClose: vi.fn(),
            onSaved: vi.fn(),
          }),
        ),
      ),
    );

    // S22: Matrix headers have keyboard-reachable role descriptions (InfoTip buttons)
    expect(document.querySelector('button[aria-label="About Approver"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="About Stock lead"]')).not.toBeNull();

    // S23: Enabling direct policy opens a confirm dialog before calling mutation
    const directOrderBox = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][0];
    await act(async () => directOrderBox.click());
    expect(setPolicy).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Enable direct purchase orders?");
    const confirmBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Enable direct orders")!;
    await act(async () => confirmBtn.click());
    expect(setPolicy).toHaveBeenCalledTimes(1);

    // S23: Toggling one role disables ONLY that checkbox, leaving sibling roles enabled
    const requesterBox = document.querySelector<HTMLInputElement>('input[aria-label="Requester for cashier@example.com"]')!;
    const buyerBox = document.querySelector<HTMLInputElement>('input[aria-label="Buyer for cashier@example.com"]')!;
    await act(async () => requesterBox.click());
    expect(setGrant).toHaveBeenCalledTimes(1);
    expect(requesterBox.disabled).toBe(true);
    expect(buyerBox.disabled).toBe(false);
    await act(async () => { resolveGrant(1); });
    expect(requesterBox.disabled).toBe(false);
    expect(document.body.textContent).toContain("Saved");
  });
});
