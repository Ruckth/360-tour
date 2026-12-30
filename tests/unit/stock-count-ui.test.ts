// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { CountSheet } from "@/components/stock/CountSheet";
import type { CountHeader, CountLine } from "@/components/stock/count-display";
import { loadOutbox, saveOutbox } from "@/components/stock/count-outbox";
import { StartCountSheet } from "@/components/stock/StartCountSheet";
import { StockCountsView } from "@/components/stock/StockCountsView";
import { STOCK_PAGE_SIZE } from "@/components/stock/stock-format";
import { firstPage } from "@/shared/convex/first-page";
import { hasDirtyUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { askedAhead } from "../support/asked-ahead";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

const branchId = "branch_1" as Id<"branches">;
const sessionId = "session_1" as Id<"stockCountSessions">;
type Answer = (args: Record<string, unknown>) => unknown;
const mock = vi.hoisted(() => ({
  queries: new Map<string, (args: Record<string, unknown>) => unknown>(),
  pages: new Map<string, (args: Record<string, unknown>) => unknown[]>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  picker: null as null | { onSelectMany?: (rows: unknown[]) => void },
  push: vi.fn(),
  /** The sheet's paging: Exhausted unless a test says there is more. */
  status: "Exhausted" as string,
  loadMore: vi.fn(),
  online: true,
}));

const answer = (ref: FunctionReference<"query">, args: Record<string, unknown>) => mock.queries.get(getFunctionName(ref))?.(args);
// These tests press a sheet's button the moment it opens; the double-tap guard has its own tests.
vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
const ahead = askedAhead();
const client = { ...ahead.client, query: async (ref: FunctionReference<"query">, args: Record<string, unknown>) => answer(ref, args) };
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: Record<string, unknown> | "skip") => (args === "skip" ? undefined : answer(ref, args)),
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: Record<string, unknown> }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, answer(query, args)])),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: Record<string, unknown> | "skip") => ({
    results: args === "skip" ? [] : mock.pages.get(getFunctionName(ref))?.(args) ?? [],
    status: args === "skip" ? "LoadingFirstPage" : mock.status,
    loadMore: mock.loadMore,
  }),
  useConvex: () => client,
  useConvexConnectionState: () => ({ hasEverConnected: true, isWebSocketConnected: mock.online }),
  useMutation: (ref: FunctionReference<"mutation">) => mutation(ref),
}));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => {
    const branch = { id: "branch_1", key: "samui", name: "Koh Samui", slug: "koh-samui", state: "active" };
    return { current: branch, branches: [branch] };
  },
}));
vi.mock("@/platform/navigation", () => ({
  useSelectedLayoutSegment: () => "counts",
  useRouter: () => ({ push: mock.push, replace: vi.fn(), prefetch: vi.fn() }),
  crossesSecretBoundary: () => false,
}));
vi.mock("@/platform/link", async () => {
  const { createElement: h } = await import("react");
  return { default: ({ children, href, ...props }: { children: ReactNode; href: string }) => h("a", { href, ...props }, children) };
});
vi.mock("@/components/stock/StockVariantPicker", () => ({
  StockVariantPickerDialog: (props: { onSelectMany?: (rows: unknown[]) => void }) => {
    mock.picker = props;
    return null;
  },
}));

function mutation(ref: FunctionReference<"mutation">) {
  const name = getFunctionName(ref);
  if (!mock.mutations.has(name)) mock.mutations.set(name, vi.fn());
  return mock.mutations.get(name)!;
}
const query = (ref: FunctionReference<"query">, fn: Answer) => mock.queries.set(getFunctionName(ref), fn);
const saveCounts = () => mutation(api.commerce.stockCount.saveCounts);

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node))));
const text = () => document.body.textContent ?? "";
const button = (name: string | RegExp) => [...document.querySelectorAll("button")].find((item) =>
  typeof name === "string" ? item.textContent?.trim() === name : name.test(item.textContent?.trim() ?? ""));
const click = (element: HTMLElement) => act(async () => element.click());
const box = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="Count of ${name}"]`)!;
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const typeAndWait = async (input: HTMLInputElement, value: string, ms = 1000) => {
  await act(async () => type(input, value));
  await act(async () => { vi.advanceTimersByTime(ms); });
};

function header(over: Record<string, unknown> = {}): CountHeader {
  const blind = (over.blind as boolean | undefined) ?? true;
  return {
    _id: sessionId, state: "counting", scope: { kind: "branch" }, scopeLabel: "Whole branch", blind, salesMode: "keep",
    partial: false, recountUnits: 4, recountRound: 0, counters: [], createdByLabel: "Ploy", startedAt: Date.UTC(2026, 11, 15, 2), lastActivityAt: Date.UTC(2026, 11, 15, 2),
    selfApproved: false, lineCapReached: false, prepareFailed: false, revision: 1,
    totals: blind ? { lines: 3, counted: 0, newStock: 0 } : { lines: 3, counted: 0, newStock: 0, changed: 0, overRule: 0 },
    permissions: { canCount: true, notCounter: false, canLead: true, canSend: true, canCancel: true, canAddItems: false },
    ...over,
  } as unknown as CountHeader;
}

let lineSeq = 0;
function line(label: string, over: Record<string, unknown> = {}): CountLine {
  lineSeq += 1;
  return {
    _id: `line_${lineSeq}`, variantId: `variant_${label}`, foundLot: false, label, sku: `SKU-${lineSeq}`, status: "pending",
    recountRound: 0, revision: 0, addedAfterStart: false, ...over,
  } as unknown as CountLine;
}

function showSheet(head: CountHeader, lines: CountLine[]) {
  query(api.commerce.stockCount.countSession, () => head);
  mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => lines);
  query(api.commerce.stockCount.countItemLines, (args) => lines.filter((row) => row.variantId === args.variantId));
  return render(createElement(CountSheet, { sessionId }));
}

type Entry = { lineId: string; quantity: number; mode: string; clientKey: string; expectedRevision: number; matchSystem?: boolean; clear?: boolean };
const entriesOf = (call: number) => (saveCounts().mock.calls[call] as [{ entries: Entry[] }])[0].entries;
const conflictCard = () => document.querySelector('[data-testid="count-conflict"]');
const rowOf = (variantId: string) => document.querySelector(`[data-variant="${variantId}"]`)!.textContent ?? "";

/** Storage that takes no writes, as in private browsing or when it is full. */
function storageFull() {
  const real = window.localStorage;
  const full = { getItem: (key: string) => real.getItem(key), removeItem: (key: string) => real.removeItem(key), setItem: () => { throw new Error("QuotaExceededError"); } };
  return vi.spyOn(window, "localStorage", "get").mockReturnValue(full as unknown as Storage);
}

/** A server that keeps one revision per line and answers each save, in order, when the test says so. */
function fakeServer() {
  const lines = new Map<string, { rev: number; qty: number | null }>();
  const waiting: (() => void)[] = [];
  saveCounts().mockImplementation(({ entries }: { entries: Entry[] }) => new Promise((resolve) => {
    waiting.push(() => resolve({
      revision: 0,
      results: entries.map((entry) => {
        const row = lines.get(entry.lineId) ?? { rev: 0, qty: null };
        if (entry.expectedRevision !== row.rev) {
          return { kind: "conflict", lineId: entry.lineId, clientKey: entry.clientKey, revision: row.rev, theirs: { countedQty: row.qty, byLabel: "me@example.com", at: 1 } };
        }
        const qty = entry.clear ? null : entry.quantity;
        lines.set(entry.lineId, { rev: row.rev + 1, qty });
        return { kind: "saved", lineId: entry.lineId, clientKey: entry.clientKey, countedQty: qty, revision: row.rev + 1 };
      }),
    }));
  }));
  return {
    lines,
    answerNext: () => act(async () => waiting.shift()!()),
    /** Answers whatever has been sent so far; nothing when nothing has. */
    answerAll: async () => { while (waiting.length) await act(async () => waiting.shift()!()); },
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.queries.clear();
  mock.pages.clear();
  mock.mutations.clear();
  mock.picker = null;
  mock.push.mockReset();
  mock.status = "Exhausted";
  mock.online = true;
  mock.loadMore = vi.fn();
  lineSeq = 0;
  // Counts a test left on the "phone" would come back in the next one.
  localStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a round opens in one wait", () => {
  it("asks for the first lines together with the round, exactly as the sheet then reads them", async () => {
    mock.queries.delete(getFunctionName(api.commerce.stockCount.countSession));
    ahead.asked.length = 0;
    await render(createElement(CountSheet, { sessionId }));
    expect(ahead.asked).toEqual([["commerce/stockCount:countLines", firstPage({ branchId, sessionId }, STOCK_PAGE_SIZE)]]);
    const rows = [line("Robe")];
    const read = vi.fn<Answer & (() => CountLine[])>(() => rows);
    query(api.commerce.stockCount.countSession, () => header());
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), read);
    await render(createElement(CountSheet, { sessionId }));
    expect(read.mock.calls[0]).toEqual([{ branchId, sessionId }]);
  });
});

describe("Counts page", () => {
  const access = (over: Record<string, unknown>) => ({
    read: true, sellMode: "warn", blockUnlocked: false, canChangeMode: false, policyRevision: 1, countRecountUnits: 4,
    lastFullCountAt: null, canStartCount: false, canCount: true, ...over,
  });

  it("gives a receiver the list but no Start", async () => {
    query(api.commerce.stock.access, () => access({ canStartCount: false, canCount: true }));
    await render(createElement(StockCountsView));
    expect(text()).toContain("No counts yet at Koh Samui");
    expect(button(/Start a count/)).toBeUndefined();
  });

  it("gives a stock lead Start a count", async () => {
    query(api.commerce.stock.access, () => access({ canStartCount: true }));
    await render(createElement(StockCountsView));
    expect(button(/Start a count/)).toBeDefined();
  });

  it("tags an open round that pauses sales, and only while it is open", async () => {
    query(api.commerce.stock.access, () => access({ read: true }));
    const round = (id: string, state: string, salesMode: string) => ({
      _id: id, state, scope: { kind: "branch" }, scopeLabel: "Whole branch", blind: true, partial: false, salesMode,
      createdByLabel: "Ploy", startedAt: Date.UTC(2026, 11, 15, 2), totals: { lines: 3, counted: 1 },
    });
    mock.pages.set(getFunctionName(api.commerce.stockCount.listCounts), () => [
      round("session_open", "counting", "pause"), round("session_old", "cancelled", "pause"), round("session_kept", "posted", "keep"),
    ]);
    await render(createElement(StockCountsView));
    expect(text()).toContain("Counting");
    expect(text().match(/Sales paused/g)).toHaveLength(1);
    expect(document.querySelector('a[href="/admin/stock/counts/session_open"]')!.textContent).toContain("Sales paused");
  });
});

describe("start sheet", () => {
  const sheet = (onClose = vi.fn()) => createElement(StartCountSheet, { branchId, branchName: "Koh Samui", canStart: true, recountUnits: 4, onClose });
  beforeEach(() => {
    query(api.commerce.stockCount.countStartOptions, () => ({ bins: [], counters: [] }));
    query(api.commerce.stockCount.previewCountStart, () => ({ openCount: null, estimate: 120, estimateCapped: false, emptyBin: false }));
  });

  it("asks for at least one item before it starts an Items count", async () => {
    await render(sheet());
    await click(button("Items")!);
    await click(button("Start count")!);
    expect(text()).toContain("Pick at least one item to count.");
    expect(mutation(api.commerce.stockCount.startCount)).not.toHaveBeenCalled();
  });

  it("keeps the first 500 picks and says where the limit is", async () => {
    await render(sheet());
    await click(button("Items")!);
    const rows = Array.from({ length: 501 }, (_, index) => ({ variantId: `variant_${index}`, productName: `Item ${index}`, label: "" }));
    await act(async () => mock.picker!.onSelectMany!(rows));
    expect(document.querySelector('[data-testid="picked-count"]')!.textContent).toBe("Picked · 500 of 500");
    expect(text()).toContain("You can count up to 500 items in one round. Start another round for the rest.");
    expect(button(/Find items/)!.disabled).toBe(true);
    expect(button("Start count · 500 items")).toBeDefined();
  });

  it("starts a blind whole-branch count and opens it", async () => {
    const onClose = vi.fn();
    mutation(api.commerce.stockCount.startCount).mockResolvedValue("session_9");
    await render(sheet(onClose));
    expect(document.querySelector<HTMLInputElement>("#count-blind")!.checked).toBe(true);
    await click(button("Start count · 120 items")!);
    expect(text()).toContain("Sales go on. Each difference uses the stock at the moment the item was counted.");
    expect(document.querySelector('[data-testid="cashier-sees"]')).toBeNull();
    expect(mutation(api.commerce.stockCount.startCount)).toHaveBeenCalledWith(expect.objectContaining({ branchId, scope: { kind: "branch" }, blind: true, salesMode: "keep" }));
    expect(onClose).toHaveBeenCalled();
    expect(mock.push).toHaveBeenCalledWith("/admin/stock/counts/session_9");
  });

  it("pauses a whole branch only after a second confirm, and shows what the cashier sees", async () => {
    query(api.commerce.stockCount.countStartOptions, () => ({ bins: [], counters: [], leads: ["Nok", "Ploy"] }));
    const start = mutation(api.commerce.stockCount.startCount).mockResolvedValue("session_9");
    const confirmDialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')]
      .find((node) => node.textContent?.includes("Pause every product sale at Koh Samui?"));
    const inDialog = (name: string) => [...confirmDialog()!.querySelectorAll("button")].find((item) => item.textContent?.trim() === name)!;
    await render(sheet());
    await click(button("Pause counted items")!);
    expect(text()).toContain("The till refuses these items until the count is posted or cancelled.");
    expect(text()).toContain("The till will refuse every product at Koh Samui until a lead approves or cancels this count.");
    const cashier = document.querySelector('[data-testid="cashier-sees"]')!.textContent;
    expect(cashier).toContain("What the cashier sees");
    expect(cashier).toContain("Being counted. This item can't be sold until the count at Koh Samui is finished. Ask Nok or Ploy.");

    await click(button("Start count and pause sales")!);
    expect(confirmDialog()!.textContent).toContain("A whole-branch count with Pause stops all retail at Koh Samui until a lead approves or cancels the count.");
    await click(inDialog("Cancel"));
    expect(confirmDialog()).toBeUndefined();
    expect(start).not.toHaveBeenCalled();

    await click(button("Start count and pause sales")!);
    await click(inDialog("Pause all sales"));
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ scope: { kind: "branch" }, salesMode: "pause" }));
    expect(mock.push).toHaveBeenCalledWith("/admin/stock/counts/session_9");
  });

  it("pauses picked items without a second confirm, naming the first pick for the cashier", async () => {
    query(api.commerce.stockCount.countStartOptions, () => ({ bins: [], counters: [], leads: [] }));
    const start = mutation(api.commerce.stockCount.startCount).mockResolvedValue("session_9");
    await render(sheet());
    await click(button("Items")!);
    await act(async () => mock.picker!.onSelectMany!([
      { variantId: "variant_1", productName: "Sun cream", label: "50 ml" }, { variantId: "variant_2", productName: "Beach tote", label: "" },
    ]));
    await click(button("Pause counted items")!);
    expect(text()).toContain("The till will refuse 2 items from Koh Samui until a lead approves or cancels this count.");
    expect(document.querySelector('[data-testid="cashier-sees"]')!.textContent)
      .toContain("Being counted. Sun cream · 50 ml can't be sold until the count at Koh Samui is finished. Ask a stock lead.");
    await click(button("Start count and pause sales")!);
    expect(text()).not.toContain("Pause every product sale");
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ scope: { kind: "items", variantIds: ["variant_1", "variant_2"] }, salesMode: "pause" }));
  });

  it("names a pick without options once for the cashier, as the till does", async () => {
    await render(sheet());
    await click(button("Items")!);
    await act(async () => mock.picker!.onSelectMany!([{ variantId: "variant_1", productName: "Kettle chips", label: "Kettle chips" }]));
    await click(button("Pause counted items")!);
    expect(document.querySelector('[data-testid="cashier-sees"]')!.textContent)
      .toContain("Being counted. Kettle chips can't be sold until the count at Koh Samui is finished.");
  });

  it("reuses the start key when a failed start is tried again", async () => {
    const start = mutation(api.commerce.stockCount.startCount).mockRejectedValueOnce(new Error("offline")).mockResolvedValue("session_9");
    await render(sheet());
    await click(button("Start count · 120 items")!);
    expect(text()).toContain("Couldn't start the count. Try again.");
    await click(button("Start count · 120 items")!);
    const keys = start.mock.calls.map((call) => (call[0] as { operationKey: string }).operationKey);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it("shows every picked item for review once +N more is opened", async () => {
    await render(sheet());
    await click(button("Items")!);
    await act(async () => mock.picker!.onSelectMany!(Array.from({ length: 8 }, (_, index) => ({ variantId: `variant_${index}`, productName: `Item ${index}`, label: "" }))));
    expect(document.querySelector('button[aria-label="Remove Item 7"]')).toBeNull();
    await click(button("+ 2 more")!);
    expect(document.querySelector('button[aria-label="Remove Item 7"]')).not.toBeNull();
  });

  it("names at most 20 counters and says why the rest are off", async () => {
    const counters = Array.from({ length: 21 }, (_, index) => ({ staffGrantId: `grant_${index}`, label: `Staff ${String(index).padStart(2, "0")}` }));
    query(api.commerce.stockCount.countStartOptions, () => ({ bins: [], counters }));
    await render(sheet());
    for (const row of counters.slice(0, 20)) await click(button(row.label)!);
    expect(button("Staff 20")!.disabled).toBe(true);
    expect(text()).toContain("Name at most 20 counters.");
  });

  it("says when the server refuses too many counters", async () => {
    mutation(api.commerce.stockCount.startCount).mockRejectedValue(new ConvexError({ code: "COUNT_COUNTERS_LIMIT", message: "Name at most 20 counters.", max: 20 }));
    await render(sheet());
    await click(button("Start count · 120 items")!);
    expect(document.querySelector('[data-testid="start-count"] [role="alert"]')!.textContent).toBe("Name at most 20 counters.");
  });

  it("points to the open count instead of starting another", async () => {
    query(api.commerce.stockCount.previewCountStart, () => ({ openCount: { sessionId: "session_open", state: "counting", scopeLabel: "Whole branch" }, estimate: 0, estimateCapped: false, emptyBin: false }));
    await render(sheet());
    expect(text()).toContain("Koh Samui already has a count open.");
    expect(document.querySelector('a[href="/admin/stock/counts/session_open"]')!.textContent).toBe("Continue that count");
    expect(button(/Start count/)).toBeUndefined();
  });
});

describe("count sheet autosave", () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: false, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] }); });
  const status = () => document.querySelector('[data-testid="count-save-status"]')!.textContent;

  it("saves a typed total a second after the last change: Saving…, then Saved", async () => {
    const shampoo = line("Shampoo");
    let finish: (value: unknown) => void = () => {};
    saveCounts().mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await showSheet(header(), [shampoo]);
    await typeAndWait(box("Shampoo"), "7", 999);
    expect(saveCounts()).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(saveCounts()).toHaveBeenCalledTimes(1);
    const [{ entries }] = saveCounts().mock.calls[0] as [{ entries: { lineId: string; quantity: number; mode: string; clientKey: string; expectedRevision: number }[] }];
    expect(entries).toEqual([{ lineId: shampoo._id, quantity: 7, mode: "replace", clientKey: expect.stringMatching(/^count/), expectedRevision: 0 }]);
    expect(status()).toBe("Saving…");
    await act(async () => finish({ results: [{ kind: "saved", lineId: shampoo._id, clientKey: entries[0].clientKey, countedQty: 7, revision: 1 }], revision: 2 }));
    expect(status()).toMatch(/^Saved \d{2}:\d{2}$/);
    expect(box("Shampoo").value).toBe("7");
  });

  it("treats empty as not counted and 0 as a count", async () => {
    const shampoo = line("Shampoo");
    saveCounts().mockResolvedValue({ results: [], revision: 1 });
    await showSheet(header(), [shampoo]);
    await typeAndWait(box("Shampoo"), "");
    expect(saveCounts()).not.toHaveBeenCalled();
    await typeAndWait(box("Shampoo"), "0");
    expect(saveCounts()).toHaveBeenCalledWith(expect.objectContaining({ entries: [expect.objectContaining({ quantity: 0 })] }));
  });

  it("never saves a bad number and says what to fix", async () => {
    await showSheet(header(), [line("Shampoo")]);
    await typeAndWait(box("Shampoo"), "2.5");
    expect(saveCounts()).not.toHaveBeenCalled();
    expect(text()).toContain("Enter a whole number, 0 or more.");
    expect(button("Review and send")!.disabled).toBe(true);
  });

  it("keeps a failed save on the phone as 1 not saved, and Retry resends the same key", async () => {
    const shampoo = line("Shampoo");
    saveCounts().mockRejectedValueOnce(new Error("offline"));
    await showSheet(header(), [shampoo]);
    await typeAndWait(box("Shampoo"), "5");
    expect(status()).toContain("1 not saved");
    expect(text()).toContain("Not saved");
    const first = (saveCounts().mock.calls[0] as [{ entries: { clientKey: string }[] }])[0].entries[0].clientKey;
    saveCounts().mockResolvedValueOnce({ results: [{ kind: "saved", lineId: shampoo._id, clientKey: first, countedQty: 5, revision: 1 }], revision: 2 });
    await click(button("Retry")!);
    expect((saveCounts().mock.calls[1] as [{ entries: { clientKey: string }[] }])[0].entries[0].clientKey).toBe(first);
    expect(status()).toMatch(/^Saved/);
  });
});

describe("blind count", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });

  it("shows no system number, Different filter or difference, even if a response carries one", async () => {
    const leaked = line("Shampoo", { systemAtCount: 12, snapshotOnHand: 12, diff: -5, changed: true });
    await showSheet(header({ blind: true }), [leaked]);
    expect(text()).not.toContain("System");
    expect(button(/^Different/)).toBeUndefined();
    await typeAndWait(box("Shampoo"), "7");
    expect(text()).not.toMatch(/Short|Over|Matches/);
  });

  it("shows no Different chip or difference totals on a blind count, even if the totals carry them", async () => {
    await showSheet(header({ blind: true, totals: { lines: 3, counted: 3, newStock: 0, changed: 2, overRule: 1 } }), [line("Shampoo", { status: "counted", countedQty: 1 })]);
    expect(button(/^Different/)).toBeUndefined();
    await click(button("Review and send")!);
    expect(document.querySelector('[data-testid="send-count"]')!.textContent).not.toContain("different");
  });

  it("offers no All lots match on a blind count", async () => {
    const lots = [line("Serum", { variantId: "variant_serum", lotId: "lot_1", lotCode: "L-1", systemAtCount: 3 }), line("Serum", { variantId: "variant_serum", lotId: "lot_2", lotCode: "L-2", systemAtCount: 2 })];
    await showSheet(header({ blind: true }), lots);
    await click(button(/Count lots/)!);
    expect(document.querySelector('[data-testid="count-lots"]')).not.toBeNull();
    expect(button("All lots match the system")).toBeUndefined();
    expect(text()).not.toContain("System 3");
  });

  it("shows the system number, Different and All lots match when blind is off", async () => {
    const lots = [line("Serum", { variantId: "variant_serum", lotId: "lot_1", lotCode: "L-1", systemAtCount: 3 }), line("Serum", { variantId: "variant_serum", lotId: "lot_2", lotCode: "L-2", systemAtCount: 2 })];
    await showSheet(header({ blind: false }), lots);
    expect(button(/^Different/)).toBeDefined();
    await click(button(/Count lots/)!);
    expect(text()).toContain("System 3");
    expect(button("All lots match the system")).toBeDefined();
  });

  it("names the lot of units returned before lot tracking as not identified, with no date", async () => {
    const lots = [
      line("Serum", { variantId: "variant_serum", lotId: "lot_1", lotCode: "Pre-tracking stock (verify lot)", unidentified: true }),
      line("Serum", { variantId: "variant_serum", lotId: "lot_2", lotCode: "L-2", lotExpiresAt: Date.UTC(2030, 0, 1) }),
    ];
    await showSheet(header({ blind: true }), lots);
    await click(button(/Count lots/)!);
    const screen = document.querySelector('[data-testid="count-lots"]')!.textContent;
    expect(screen).toContain("Lot not identified—");
    expect(screen).toContain("L-2");
    expect(screen).not.toContain("Pre-tracking");
    expect(screen).not.toContain("Expired");
  });
});

describe("two counters on one line", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });

  it.each([
    ["Add mine · total 11", "add"],
    ["Use mine · 7", "use"],
    ["Keep theirs · 4", "keep"],
  ])("offers %s, with their count and never the system number", async (label, choice) => {
    const shampoo = line("Shampoo", { systemAtCount: 9 });
    saveCounts().mockImplementation(async ({ entries }: { entries: { lineId: string; clientKey: string }[] }) => ({
      results: [{ kind: "conflict", lineId: entries[0].lineId, clientKey: entries[0].clientKey, revision: 3, theirs: { countedQty: 4, byLabel: "Nok", at: Date.UTC(2026, 11, 15, 7, 2) } }],
      revision: 4,
    }));
    const resolve = mutation(api.commerce.stockCount.resolveCountConflict).mockResolvedValue({ kind: "saved", lineId: shampoo._id, clientKey: "k", countedQty: 11, revision: 4 });
    await showSheet(header({ blind: true }), [shampoo]);
    await typeAndWait(box("Shampoo"), "7");
    const card = document.querySelector('[data-testid="count-conflict"]')!;
    expect(card.textContent).toContain("Nok already counted Shampoo: 4 at 14:02.");
    expect(card.textContent).toContain("Your count: 7.");
    expect(card.textContent).not.toContain("9");
    await click(button(label)!);
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ lineId: shampoo._id, choice, quantity: 7, expectedRevision: 3, clientKey: expect.stringMatching(/^count/) }));
    expect(document.querySelector('[data-testid="count-conflict"]')).toBeNull();
  });

  it("says inside the card why a choice was refused, and announces cards politely", async () => {
    saveCounts().mockImplementation(async ({ entries }: { entries: Entry[] }) => ({
      results: [{ kind: "conflict", lineId: entries[0].lineId, clientKey: entries[0].clientKey, revision: 3, theirs: { countedQty: 4, byLabel: "Nok", at: 1 } }],
      revision: 4,
    }));
    const resolve = mutation(api.commerce.stockCount.resolveCountConflict);
    resolve.mockRejectedValueOnce(new ConvexError({ code: "STALE_COUNT", message: "This count changed since you opened it." }));
    await showSheet(header(), [line("Shampoo")]);
    await typeAndWait(box("Shampoo"), "7");
    expect(conflictCard()!.closest('[aria-live="polite"]')).not.toBeNull();
    await click(button("Add mine · total 11")!);
    expect(conflictCard()!.querySelector('[role="alert"]')!.textContent).toBe("This count changed since you opened it. Reload to see the latest.");
    resolve.mockResolvedValueOnce({ kind: "refused", lineId: "line_1", clientKey: "k", code: "COUNT_TOO_LARGE", message: "That number is too large." });
    await click(button("Add mine · total 11")!);
    expect(conflictCard()!.querySelector('[role="alert"]')!.textContent).toBe("That number is too large.");
  });

  it("turns a counter's card into a count not taken once the round is sent, so OK lets them wait", async () => {
    saveCounts().mockImplementation(async ({ entries }: { entries: Entry[] }) => ({
      results: [{ kind: "conflict", lineId: entries[0].lineId, clientKey: entries[0].clientKey, revision: 3, theirs: { countedQty: 4, byLabel: "Nok", at: 1 } }],
      revision: 4,
    }));
    mutation(api.commerce.stockCount.resolveCountConflict).mockImplementation(async (args: { lineId: string; clientKey: string }) => (
      { kind: "refused", lineId: args.lineId, clientKey: args.clientKey, code: "COUNT_NOT_COUNTING", message: "This count isn’t taking counts now." }
    ));
    const counter = { canCount: true, notCounter: false, canLead: false, canSend: false, canCancel: false, canAddItems: false };
    await showSheet(header({ permissions: counter }), [line("Shampoo")]);
    await typeAndWait(box("Shampoo"), "7");
    expect(conflictCard()).not.toBeNull();
    // A lead sends the round for review while the card is open.
    query(api.commerce.stockCount.countSession, () => header({ state: "review", submittedAt: 1, permissions: { ...counter, canCount: false } }));
    await render(createElement(CountSheet, { sessionId }));
    await click(button("Add mine · total 11")!);
    expect(conflictCard()).toBeNull();
    expect(text()).toContain("1 count wasn't taken: the round was sent.");
    expect(rowOf("variant_Shampoo")).toContain("Yours: 7 · not taken");
    expect(hasDirtyUnsavedGuard()).toBe(false);
    await click(button("OK")!);
    expect(document.querySelector('[data-testid="count-waiting"]')).not.toBeNull();
    expect(loadOutbox(sessionId, null)).toEqual([]);
  });
});

describe("counts the server didn't take while the round is open", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });

  it("offers OK on a count a line didn't take, and OK clears it from the screen and the phone", async () => {
    saveCounts().mockImplementation(async ({ entries }: { entries: Entry[] }) => ({
      results: entries.map((entry) => ({ kind: "refused", lineId: entry.lineId, clientKey: entry.clientKey, code: "COUNT_LINE_LOCKED", message: "x" })),
      revision: 2,
    }));
    await showSheet(header(), [line("Shampoo")]);
    await typeAndWait(box("Shampoo"), "5");
    expect(text()).toContain("1 count wasn't taken. Its row says why.");
    expect(loadOutbox(sessionId, null)).toHaveLength(1);
    expect(hasDirtyUnsavedGuard()).toBe(false);
    await click(button("OK")!);
    expect(text()).not.toContain("wasn't taken");
    expect(loadOutbox(sessionId, null)).toEqual([]);
  });

  it("shows counts the server won't take from this counter as not taken, and stops asking before leaving", async () => {
    saveCounts().mockRejectedValue(new ConvexError({ code: "COUNT_NOT_COUNTER", message: "You’re not a counter on this count." }));
    await showSheet(header(), [line("Shampoo")]);
    await typeAndWait(box("Shampoo"), "5");
    expect(rowOf("variant_Shampoo")).toContain("You're not a counter on this count.");
    expect(text()).toContain("1 count wasn't taken. Its row says why.");
    expect(button("Retry")).toBeUndefined();
    expect(hasDirtyUnsavedGuard()).toBe(false);
    await click(button("OK")!);
    expect(text()).not.toContain("wasn't taken");
    expect(loadOutbox(sessionId, null)).toEqual([]);
  });

  it("says a count that went out before may not have been taken, on its row and above the list", async () => {
    const shampoo = line("Shampoo");
    const unsure = { kind: "refused" as const, code: "COUNT_NOT_COUNTER", message: "You’re not a counter on this count.", unsure: true as const };
    saveOutbox(sessionId, null, [{ lineId: shampoo._id, text: "5", base: 0, key: "count-unsure", seq: 1, sent: true, answer: unsure }]);
    await showSheet(header(), [shampoo]);
    expect(rowOf("variant_Shampoo")).toContain("This count may not have been taken. Check the count after it's reviewed.");
    expect(rowOf("variant_Shampoo")).not.toContain("not a counter");
    expect(text()).toContain("1 count may not have been taken. Check the count after it's reviewed.");
    await click(button("OK")!);
    expect(text()).not.toContain("may not have been taken");
    expect(loadOutbox(sessionId, null)).toEqual([]);
  });

  it("says so on the row of a round that was sent too", async () => {
    const shampoo = line("Shampoo");
    const unsure = { kind: "refused" as const, code: "COUNT_NOT_COUNTING", message: "This count isn’t taking counts now.", unsure: true as const };
    saveOutbox(sessionId, null, [{ lineId: shampoo._id, text: "5", base: 0, key: "count-unsure", seq: 1, sent: true, answer: unsure }]);
    const counter = { canCount: false, notCounter: false, canLead: false, canSend: false, canCancel: false, canAddItems: false };
    await showSheet(header({ state: "review", submittedAt: Date.UTC(2026, 11, 15, 3), permissions: counter }), [shampoo]);
    expect(rowOf("variant_Shampoo")).toContain("Yours: 5 · may not have been taken");
    expect(text()).toContain("1 count may not have been taken. Check the count after it's reviewed.");
  });

  it("lets a lead who can still count clear a count the round didn't take, and the review doesn't wait on it", async () => {
    const shampoo = line("Shampoo");
    const notTaken = { kind: "refused" as const, code: "COUNT_NOT_COUNTING", message: "This count isn’t taking counts now." };
    saveOutbox(sessionId, null, [{ lineId: shampoo._id, text: "5", base: 0, key: "count-refused", seq: 1, sent: true, answer: notTaken }]);
    const lead = { canCount: true, notCounter: false, canLead: true, canSend: false, canCancel: true, canAddItems: false };
    await showSheet(header({ state: "review", submittedAt: Date.UTC(2026, 11, 15, 3), permissions: lead }), [shampoo]);
    expect(saveCounts()).not.toHaveBeenCalled();
    expect(text()).toContain("1 count wasn't taken. Its row says why.");
    // Back on the review, a count not taken isn't one to send.
    await click(button("Back to review")!);
    expect(document.querySelector('[data-testid="count-sheet"]')).toBeNull();
    expect(text()).not.toContain("hasn't gone in yet");
    expect(loadOutbox(sessionId, null)).toHaveLength(1);
  });
});

describe("one sheet per round on the phone", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });

  it("says the count is open in another tab, and Use it here brings it over", async () => {
    const shampoo = line("Shampoo");
    saveCounts().mockImplementation(async ({ entries }: { entries: Entry[] }) => ({
      results: entries.map((entry) => ({ kind: "saved", lineId: entry.lineId, clientKey: entry.clientKey, countedQty: entry.quantity, revision: 1 })),
      revision: 2,
    }));
    await showSheet(header(), [shampoo]);
    const first = document.body.firstElementChild!;
    const second = document.body.appendChild(document.createElement("div"));
    const other = createRoot(second);
    try {
      await act(async () => other.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(CountSheet, { sessionId })))));
      const notice = (container: Element) => container.querySelector('[data-testid="count-elsewhere"]');
      expect(notice(second)!.textContent).toContain("This count is open in another tab.");
      expect(second.querySelector("input[data-count-entry]")).toBeNull();
      expect(notice(first)).toBeNull();
      await click(second.querySelector<HTMLButtonElement>('[data-testid="count-elsewhere"] button')!);
      expect(notice(second)).toBeNull();
      expect(notice(first)!.textContent).toContain("Use it here");
      await typeAndWait(second.querySelector<HTMLInputElement>('input[aria-label="Count of Shampoo"]')!, "4");
      expect(entriesOf(0)).toEqual([expect.objectContaining({ lineId: shampoo._id, quantity: 4 })]);
    } finally {
      await act(async () => other.unmount());
    }
  });

  it("gives a lead who opens the sheet from the review while another tab holds it a heading and Back to review", async () => {
    Object.defineProperty(window.navigator, "locks", { configurable: true, value: undefined });
    try {
      // Another tab holds the round (a fresh lease) and keeps a count on the phone.
      localStorage.setItem(`stock.countSheet:${sessionId}:me:lease`, JSON.stringify({ id: "other-tab", at: Date.now() }));
      saveOutbox(sessionId, null, [{ lineId: "line_1" as Id<"stockCountLines">, text: "5", base: 0, key: "count-other", seq: 1 }], "other-holder", true);
      await showSheet(header({ state: "review", submittedAt: 1 }), [line("Shampoo")]);
      await click(button("Open count sheet")!);
      const elsewhere = document.querySelector('[data-testid="count-elsewhere"]')!;
      expect(elsewhere.querySelector("h2")!.textContent).toBe("Count · Koh Samui");
      await click(button("Back to review")!);
      expect(document.querySelector('[data-testid="count-elsewhere"]')).toBeNull();
      expect(text()).toContain("1 count on this phone hasn't gone in yet.");
    } finally {
      Reflect.deleteProperty(window.navigator, "locks");
    }
  });

  it("keeps the count boxes off until this sheet holds the round, so nothing typed meanwhile is lost", async () => {
    // A Web Locks request that hasn't answered yet (the sheet that just closed still lets go).
    Object.defineProperty(window.navigator, "locks", { configurable: true, value: { request: () => new Promise(() => {}) } });
    try {
      await showSheet(header(), [line("Shampoo")]);
      expect(box("Shampoo").disabled).toBe(true);
      expect(document.querySelector<HTMLButtonElement>('button[aria-label="One more Shampoo"]')!.disabled).toBe(true);
    } finally {
      Reflect.deleteProperty(window.navigator, "locks");
    }
  });

  it("names no one on a conflict card back from the phone", async () => {
    const shampoo = line("Shampoo");
    const theirs = { countedQty: 4, byLabel: null, at: Date.UTC(2026, 11, 15, 7, 2) };
    saveOutbox(sessionId, null, [{ lineId: shampoo._id, text: "2", base: 0, key: "count-kept-c", seq: 1, sent: true, answer: { kind: "conflict", revision: 1, theirs } }]);
    await showSheet(header(), [shampoo]);
    expect(conflictCard()!.textContent).toContain("Another counter already counted Shampoo: 4 at 14:02.");
  });
});

describe("autosave on a slow connection", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });
  const status = () => document.querySelector('[data-testid="count-save-status"]')!.textContent;

  it("sends one save per line at a time, so typing on never conflicts with your own save", async () => {
    const shampoo = line("Shampoo");
    const server = fakeServer();
    await showSheet(header(), [shampoo]);
    await typeAndWait(box("Shampoo"), "1");
    await typeAndWait(box("Shampoo"), "12");
    expect(saveCounts()).toHaveBeenCalledTimes(1);
    await server.answerNext();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(entriesOf(1)).toMatchObject([{ quantity: 12, expectedRevision: 1 }]);
    await server.answerNext();
    expect(conflictCard()).toBeNull();
    expect(server.lines.get(shampoo._id)).toEqual({ rev: 2, qty: 12 });
    expect(box("Shampoo").value).toBe("12");
  });

  it("turns two + taps a second apart into two saves, one after the other", async () => {
    const shampoo = line("Shampoo");
    const server = fakeServer();
    await showSheet(header(), [shampoo]);
    const more = () => document.querySelector<HTMLButtonElement>('button[aria-label="One more Shampoo"]')!;
    await click(more());
    await act(async () => { vi.advanceTimersByTime(1000); });
    await click(more());
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(saveCounts()).toHaveBeenCalledTimes(1);
    await server.answerNext();
    await act(async () => { vi.advanceTimersByTime(1000); });
    await server.answerNext();
    expect(entriesOf(1)).toMatchObject([{ quantity: 2, expectedRevision: 1 }]);
    expect(conflictCard()).toBeNull();
    expect(server.lines.get(shampoo._id)?.qty).toBe(2);
  });

  it("marks only the line the server refused and saves the rest of the batch", async () => {
    saveCounts().mockImplementation(async ({ entries }: { entries: Entry[] }) => ({
      results: [
        { kind: "saved", lineId: entries[0].lineId, clientKey: entries[0].clientKey, countedQty: 3, revision: 1 },
        { kind: "refused", lineId: entries[1].lineId, clientKey: entries[1].clientKey, code: "COUNT_LINE_LOCKED", message: "Only the lines sent back can be counted now." },
      ],
      revision: 2,
    }));
    await showSheet(header(), [line("Shampoo"), line("Serum")]);
    await act(async () => { type(box("Shampoo"), "3"); type(box("Serum"), "4"); });
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(rowOf("variant_Serum")).toContain("Only the lines sent back can be counted now.");
    expect(rowOf("variant_Shampoo")).not.toContain("Only the lines sent back");
    expect(box("Serum").value).toBe("4");
    expect(status()).toMatch(/^Saved/);
  });

  it("resends a failed count when the sheet closes, and asks before leaving while a count failed online", async () => {
    const shampoo = line("Shampoo");
    saveCounts().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ results: [], revision: 1 });
    await showSheet(header(), [shampoo]);
    expect(hasDirtyUnsavedGuard()).toBe(false);
    await typeAndWait(box("Shampoo"), "5");
    expect(status()).toContain("1 not saved");
    expect(loadOutbox(sessionId, null)).toEqual([expect.objectContaining({ lineId: shampoo._id, text: "5" })]);
    // Online, a failed save is a server error the counter should see before going.
    expect(hasDirtyUnsavedGuard()).toBe(true);
    await act(async () => root.unmount());
    expect(saveCounts()).toHaveBeenCalledTimes(2);
    expect(entriesOf(1)[0].clientKey).toBe(entriesOf(0)[0].clientKey);
    expect(hasDirtyUnsavedGuard()).toBe(false);
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });

  it("asks before leaving while a count waits to save online: its answer may be a card to see", async () => {
    const server = fakeServer();
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => type(box("Shampoo"), "5"));
    expect(hasDirtyUnsavedGuard()).toBe(true);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(hasDirtyUnsavedGuard()).toBe(true);
    await server.answerNext();
    expect(hasDirtyUnsavedGuard()).toBe(false);
  });

  it("asks before leaving while a conflict card is open, and not once it is settled", async () => {
    saveCounts().mockImplementation(async ({ entries }: { entries: Entry[] }) => ({
      results: [{ kind: "conflict", lineId: entries[0].lineId, clientKey: entries[0].clientKey, revision: 3, theirs: { countedQty: 4, byLabel: "Nok", at: 1 } }],
      revision: 4,
    }));
    mutation(api.commerce.stockCount.resolveCountConflict).mockResolvedValue({ kind: "saved", lineId: "line_1", clientKey: "k", countedQty: 11, revision: 4 });
    await showSheet(header(), [line("Shampoo")]);
    await typeAndWait(box("Shampoo"), "7");
    expect(conflictCard()).not.toBeNull();
    // The card is kept on the phone for when the round opens again, but the counter is asked to settle it first.
    expect(loadOutbox(sessionId, null)).toEqual([expect.objectContaining({ text: "7", answer: expect.objectContaining({ kind: "conflict" }) })]);
    expect(hasDirtyUnsavedGuard()).toBe(true);
    await click(button("Add mine · total 11")!);
    expect(conflictCard()).toBeNull();
    expect(hasDirtyUnsavedGuard()).toBe(false);
  });


  it("keeps N not saved · Retry on screen after the round stops taking counts", async () => {
    saveCounts().mockRejectedValueOnce(new Error("offline"));
    await showSheet(header(), [line("Shampoo")]);
    await typeAndWait(box("Shampoo"), "5");
    query(api.commerce.stockCount.countSession, () => header({ state: "review", permissions: { canCount: false, notCounter: false, canLead: false, canSend: false, canCancel: false, canAddItems: false } }));
    await render(createElement(CountSheet, { sessionId }));
    expect(box("Shampoo")).toBeNull();
    expect(status()).toContain("1 not saved");
    expect(button("Retry")).toBeDefined();
  });

  // Someone else sent the round while these counts waited to go out: the server takes none of them.
  const refuseAll = () => saveCounts().mockImplementation(async ({ entries }: { entries: Entry[] }) => ({
    results: entries.map((entry) => ({ kind: "refused", lineId: entry.lineId, clientKey: entry.clientKey, code: "COUNT_NOT_COUNTING", message: "x" })),
    revision: 2,
  }));
  const sentBy = (canLead: boolean) => header({
    state: "review", submittedAt: Date.UTC(2026, 11, 15, 7, 2),
    permissions: { canCount: false, notCounter: false, canLead, canSend: false, canCancel: canLead, canAddItems: false },
  });

  it("keeps a counter's counts the round didn't take on screen, says so, then waits", async () => {
    refuseAll();
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => type(box("Shampoo"), "5"));
    query(api.commerce.stockCount.countSession, () => sentBy(false));
    await render(createElement(CountSheet, { sessionId }));
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(document.querySelector('[data-testid="count-waiting"]')).toBeNull();
    expect(text()).toContain("1 count wasn't taken: the round was sent.");
    expect(rowOf("variant_Shampoo")).toContain("Yours: 5 · not taken");
    await click(button("OK")!);
    expect(document.querySelector('[data-testid="count-waiting"]')).not.toBeNull();
  });

  it("says why a count wasn't taken from someone who can't count in the round now", async () => {
    saveCounts().mockRejectedValue(new ConvexError({ code: "COUNT_NOT_COUNTER", message: "You’re not a counter on this count." }));
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => type(box("Shampoo"), "5"));
    // A lead names the counters, without this person, while the count waits for the pause.
    query(api.commerce.stockCount.countSession, () => header({ permissions: { canCount: false, notCounter: true, canLead: false, canSend: false, canCancel: false, canAddItems: false } }));
    await render(createElement(CountSheet, { sessionId }));
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(text()).toContain("1 count wasn't taken: you can't count in this round now.");
    expect(text()).not.toContain("the round was sent");
  });

  it("keeps a lead on the sheet while their counts go out after someone else sent the round", async () => {
    refuseAll();
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => type(box("Shampoo"), "5"));
    query(api.commerce.stockCount.countSession, () => sentBy(true));
    await render(createElement(CountSheet, { sessionId }));
    expect(document.querySelector('[data-testid="count-sheet"]')).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(text()).toContain("1 count wasn't taken: the round was sent.");
    await click(button("Back to review")!);
    expect(document.querySelector('[data-testid="count-sheet"]')).toBeNull();
  });

  it("counts a lot whose save is on its way, so lot progress never steps back", async () => {
    fakeServer();
    const lots = [line("Serum", { variantId: "variant_serum", lotId: "lot_1", lotCode: "L-1" }), line("Serum", { variantId: "variant_serum", lotId: "lot_2", lotCode: "L-2" })];
    await showSheet(header(), lots);
    await click(button(/Count lots/)!);
    await act(async () => type(document.querySelector<HTMLInputElement>('input[aria-label="Count of Serum · L-1"]')!, "3"));
    expect(text()).toContain("Counted 1 of 2 lots");
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(saveCounts()).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Counted 1 of 2 lots");
  });
});

describe("open count", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });

  it("shows stock as it is now as System, and measures the difference from it", async () => {
    saveCounts().mockResolvedValue({ results: [], revision: 1 });
    await showSheet(header({ blind: false }), [line("Robe", { snapshotOnHand: 10, onHand: 9 })]);
    expect(text()).toContain("System 9");
    expect(text()).not.toContain("System 10");
    await typeAndWait(box("Robe"), "9");
    expect(rowOf("variant_Robe")).toContain("Matches");
  });

  it("saves All lots match as matching the system, so the server records stock at the save", async () => {
    saveCounts().mockResolvedValue({ results: [], revision: 1 });
    const lots = [
      line("Serum", { variantId: "variant_serum", lotId: "lot_1", lotCode: "L-1", snapshotOnHand: 5, onHand: 3 }),
      line("Serum", { variantId: "variant_serum", lotId: "lot_2", lotCode: "L-2", snapshotOnHand: 5, onHand: 2 }),
    ];
    await showSheet(header({ blind: false }), lots);
    await click(button(/Count lots/)!);
    await click(button("All lots match the system")!);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(entriesOf(0)).toEqual([
      expect.objectContaining({ lineId: lots[0]._id, quantity: 3, mode: "replace", matchSystem: true }),
      expect.objectContaining({ lineId: lots[1]._id, quantity: 2, mode: "replace", matchSystem: true }),
    ]);
  });
});

/** Stands in for the browser's scroll watcher; `reach` says the end of the list is near the screen. */
function scrollWatcher() {
  const watching = new Set<(entries: { isIntersecting: boolean }[]) => void>();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() { watching.add(this.tell); }
    disconnect() { watching.delete(this.tell); }
  });
  return { watching, reach: () => act(async () => { for (const tell of [...watching]) tell([{ isIntersecting: true }]); }) };
}

describe("a slow or failed load", () => {
  it("keeps the box being typed in when the list starts over", async () => {
    vi.useFakeTimers();
    await showSheet(header(), [line("Shampoo"), line("Conditioner")]);
    const input = box("Shampoo");
    await act(async () => { input.focus(); type(input, "12"); });
    // The paging starts again from the top (its cursor went stale): nothing loaded for a moment.
    mock.status = "LoadingFirstPage";
    await showSheet(header(), []);
    expect(box("Shampoo")).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("12");
  });

  it("asks for the next 25 before the end is reached, and keeps the button", async () => {
    const { reach, watching } = scrollWatcher();
    mock.status = "CanLoadMore";
    const lines = [line("Shampoo"), line("Conditioner")];
    await showSheet(header(), lines);
    expect(mock.loadMore).not.toHaveBeenCalled();
    await reach();
    expect(mock.loadMore).toHaveBeenCalledTimes(1);
    expect(mock.loadMore).toHaveBeenCalledWith(25);
    expect(watching.size).toBe(0);
    mock.status = "LoadingMore";
    await showSheet(header(), lines);
    expect(button("Load more items")!.disabled).toBe(true);
    mock.status = "CanLoadMore";
    await showSheet(header(), [...lines, line("Towel")]);
    await reach();
    expect(mock.loadMore).toHaveBeenCalledTimes(2);
    await click(button("Load more items")!);
    expect(mock.loadMore).toHaveBeenCalledTimes(3);
  });

  it("doesn't load by itself while a search narrows the list", async () => {
    const { reach } = scrollWatcher();
    mock.status = "CanLoadMore";
    await showSheet(header(), [line("Shampoo"), line("Conditioner")]);
    await act(async () => type(document.querySelector<HTMLInputElement>('input[type="search"]')!, "sham"));
    await reach();
    expect(mock.loadMore).not.toHaveBeenCalled();
  });

  it("waits for a tap after pages in a row that add nothing to see", async () => {
    const { reach } = scrollWatcher();
    const open = header({ blind: false, permissions: { canCount: false, notCounter: false, canLead: true, canSend: false, canCancel: false, canAddItems: false } });
    const hidden: CountLine[] = [];
    mock.status = "CanLoadMore";
    await showSheet(open, hidden);
    await click(button(/^Different/)!);
    for (let page = 0; page < 9; page += 1) {
      await reach();
      hidden.push(line(`Same ${page}`, { status: "counted", changed: false }));
      await showSheet(open, [...hidden]);
    }
    expect(mock.loadMore).toHaveBeenCalledTimes(5);
    await click(button("Load more items")!);
    expect(mock.loadMore).toHaveBeenCalledTimes(6);
  });

  it("keeps the rows and what was typed when a page fails, with a way to try again", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    saveCounts().mockImplementation(({ entries }: { entries: Entry[] }) => Promise.resolve({
      revision: 1, results: entries.map((entry) => ({ kind: "saved", lineId: entry.lineId, clientKey: entry.clientKey, countedQty: entry.quantity, revision: 1 })),
    }));
    mock.status = "CanLoadMore";
    const lines = [line("Shampoo"), line("Conditioner")];
    await showSheet(header(), lines);
    const input = box("Shampoo");
    await act(async () => { input.focus(); type(input, "12"); });
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => { throw new Error("Server Error"); });
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("Couldn't load more items. What you typed is kept.");
    expect(button("Load more items")).toBeUndefined();
    expect(box("Shampoo")).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("12");
    // Saving doesn't depend on the list.
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(entriesOf(0)).toEqual([expect.objectContaining({ lineId: lines[0]._id, quantity: 12 })]);
    const more = [...lines, line("Towel")];
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => more);
    await click(button("Retry")!);
    expect(text()).not.toContain("Couldn't load more items");
    expect(box("Shampoo")).toBe(input);
    expect(box("Towel")).not.toBeNull();
    vi.mocked(console.error).mockRestore();
  });

  it("loads as far as before after a retry, so the rows below the first page don't stay stale", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mock.status = "CanLoadMore";
    const lines = Array.from({ length: 50 }, (_, index) => line(`Item ${index}`));
    await showSheet(header(), lines);
    const answer = async (rows: () => CountLine[]) => {
      mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), rows);
      await render(createElement(CountSheet, { sessionId }));
    };
    await answer(() => { throw new Error("Server Error"); });
    // The retry starts the list again with one page.
    const first = lines.slice(0, 25);
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => first);
    mock.loadMore.mockClear();
    await click(button("Retry")!);
    expect(mock.loadMore).toHaveBeenCalledWith(25);
    mock.loadMore.mockClear();
    await answer(() => lines);
    // Caught up: a list that gets shorter later (a line leaving a filter) asks for nothing.
    const shorter = lines.slice(0, 49);
    await answer(() => shorter);
    expect(mock.loadMore).not.toHaveBeenCalled();
    vi.mocked(console.error).mockRestore();
  });

  it("says a first page failed instead of loading for ever", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await showSheet(header(), []);
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => { throw new Error("Server Error"); });
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("Couldn't load more items");
    expect(text()).not.toContain("No items here.");
    vi.mocked(console.error).mockRestore();
  });
});

describe("on to the next box", () => {
  const enter = (input: HTMLInputElement) => act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  const bar = () => document.querySelector<HTMLElement>('[data-testid="count-next-bar"]');
  /** A phone with its keyboard up: it covers the lowest 300 px of the page. */
  function keyboard(height = 300) {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, scale: 1, height: window.innerHeight - height });
    vi.stubGlobal("visualViewport", viewport);
    return {
      hide: () => act(async () => { viewport.height = window.innerHeight; viewport.dispatchEvent(new Event("resize")); }),
      /** An iPhone moves what is visible down the page to show a low box. */
      pan: (px: number) => act(async () => { viewport.offsetTop = px; viewport.dispatchEvent(new Event("scroll")); }),
    };
  }

  it("goes on to the first new item once it arrives after Enter in the last box", async () => {
    mock.status = "CanLoadMore";
    const lines = [line("Shampoo"), line("Conditioner")];
    await showSheet(header(), lines);
    const last = box("Conditioner");
    await act(async () => { last.focus(); type(last, "4"); });
    await enter(last);
    expect(mock.loadMore).toHaveBeenCalledWith(25);
    expect(document.activeElement).toBe(last);
    await showSheet(header(), [...lines, line("Towel")]);
    expect(document.activeElement).toBe(box("Towel"));
  });

  /** A digit as a keyboard would put it in: the key goes down, and a read-only box takes nothing. */
  const key = (input: HTMLInputElement, digit: string) => act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: digit, bubbles: true }));
    if (input instanceof HTMLInputElement && !input.readOnly) type(input, input.value + digit);
  });
  const saved = () => saveCounts().mock.calls.flatMap((_, call) => entriesOf(call)).map((entry) => entry.quantity);
  const notice = () => document.querySelector('[data-testid="count-next-wait"]')?.textContent ?? "";
  /** Retry buttons other than the one for a failed save. */
  const listRetries = () => [...document.querySelectorAll("button")].filter((item) => item.textContent === "Retry" && !item.closest('[data-testid="count-save-status"]'));

  /** 12 typed in the last box on screen, then Next or Enter while the next page is still not here. */
  async function typeThenNext(status: string, how: "next" | "enter" = "next") {
    mock.status = status;
    const lines = [line("Shampoo"), line("Conditioner")];
    await showSheet(header(), lines);
    const last = box("Conditioner");
    await act(async () => { last.focus(); type(last, "12"); });
    if (how === "next") await click(button("Next")!);
    else await enter(last);
    return { lines, last };
  }

  it.each([["next", "CanLoadMore"], ["enter", "CanLoadMore"], ["next", "LoadingMore"], ["next", "LoadingFirstPage"]] as const)(
    "takes no key in the box left behind while the next page is held back (%s, %s)", async (how, status) => {
      if (how === "next") keyboard();
      const { lines, last } = await typeThenNext(status, how);
      // Nothing is typed meanwhile: a key in the locked box would leave the next move to the person.
      expect(last.value).toBe("12");
      expect(last.readOnly).toBe(true);
      expect(document.activeElement).toBe(last);
      expect(notice()).toContain("Loading the next items…");
      if (how === "next") expect(button("Loading…")!.getAttribute("aria-disabled")).toBe("true");
      await showSheet(header(), [...lines, line("Towel")]);
      expect(document.activeElement).toBe(box("Towel"));
      expect(last.readOnly).toBe(false);
      expect(last.value).toBe("12");
      expect(notice()).toBe("");
      expect(saved()).toEqual([12]);
    });

  it("says when the next page takes long, and gives the box back on a tap but not on a scroll", async () => {
    vi.useFakeTimers();
    keyboard();
    const { last } = await typeThenNext("LoadingMore");
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(notice()).toContain("Next items not loaded yet.");
    expect(bar()!.textContent).toBe("Next items not loaded yet.");
    // Asking again does nothing while a page is on its way, so there is nothing to press.
    expect(listRetries()).toHaveLength(0);
    // A finger that scrolls from the box.
    await act(async () => {
      for (const type of ["pointerdown", "touchstart", "pointercancel", "touchend"]) last.dispatchEvent(new Event(type, { bubbles: true }));
    });
    expect(last.readOnly).toBe(true);
    await click(last);
    expect(last.readOnly).toBe(false);
    expect(button("Next")).toBeDefined();
    expect(saved()).toEqual([12]);
  });

  it("holds the box after a page that failed, and the list's Retry goes on without taking the focus", async () => {
    keyboard();
    const { lines, last } = await typeThenNext("CanLoadMore");
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => { throw new Error("offline"); });
    await render(createElement(CountSheet, { sessionId }));
    expect(last.value).toBe("12");
    expect(last.readOnly).toBe(true);
    expect(notice()).toContain("Next items not loaded yet.");
    // Enter and Next again don't move the hold off the box, either.
    await enter(last);
    expect(last.readOnly).toBe(true);
    expect(listRetries()).toHaveLength(1);
    // A press that doesn't take the focus: the box, the keyboard and the wait stay as they are.
    for (const press of [new MouseEvent("pointerdown", { bubbles: true, cancelable: true }), new MouseEvent("mousedown", { bubbles: true, cancelable: true })]) {
      listRetries()[0].dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
    }
    mock.status = "CanLoadMore";
    const more = [...lines, line("Towel")];
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => more);
    await click(listRetries()[0]);
    expect(document.activeElement).toBe(box("Towel"));
    expect(saved()).toEqual([12]);
    spy.mockRestore();
  });

  /*
   * After 12 and Next with the page held: what happens, in order. Then what each box shows, where the focus is, and
   * every count that was sent. "7" is a key on whatever has the focus.
   */
  type Step = "page" | "7" | "tap" | "scroll" | "other" | "focusBack" | "nextAbove" | "button" | "done" | "appAway" | "appBack"
    | "fail" | "retry" | "removed" | "recounted";
  it.each<[string, Step[], { left: string | null; first: string; next: string; focus: "left" | "first" | "next" | "none"; sent: number[] }]>([
    ["the page, then a digit", ["page", "7"], { left: "12", first: "", next: "7", focus: "next", sent: [12, 7] }],
    ["a key while locked, the page, a key", ["7", "page", "7"], { left: "12", first: "", next: "", focus: "left", sent: [12] }],
    ["a scroll from the box, the page, a digit", ["scroll", "page", "7"], { left: "12", first: "", next: "7", focus: "next", sent: [12, 7] }],
    ["a tap back, the page, a digit", ["tap", "page", "7"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["another box, the page, a digit", ["other", "page", "7"], { left: "12", first: "7", next: "", focus: "first", sent: [12, 7] }],
    ["another box, Shift+Tab back, a digit, the page", ["other", "focusBack", "7", "page"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["Next from the item above back, a digit", ["other", "nextAbove", "7", "page"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["a button, back to the box, a digit", ["button", "focusBack", "7", "page"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["the keyboard's Done, back to the box, a digit, the page", ["done", "focusBack", "7", "page"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["the focus moves on, back by a tap, a digit", ["page", "tap", "7"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["the focus moves on, back by Shift+Tab, a digit", ["page", "focusBack", "7"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["the focus moves on, back by Next from above, a digit", ["page", "other", "nextAbove", "7"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["another app and back, a digit", ["appAway", "appBack", "7", "page"], { left: "12", first: "", next: "", focus: "left", sent: [12] }],
    ["another app and back, the page, a digit", ["appAway", "appBack", "page", "7"], { left: "12", first: "", next: "7", focus: "next", sent: [12, 7] }],
    ["another app, the page, back, a digit", ["appAway", "page", "appBack", "7"], { left: "12", first: "", next: "7", focus: "next", sent: [12, 7] }],
    ["another box, back with a tap, a digit, the page", ["other", "tap", "7", "page"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["the page fails, Retry, then the page", ["fail", "retry", "page"], { left: "12", first: "", next: "", focus: "next", sent: [12] }],
    ["the page fails, a key, Retry, the page", ["fail", "7", "retry", "page", "7"], { left: "12", first: "", next: "", focus: "left", sent: [12] }],
    ["the page fails, a tap back, Retry, the page", ["fail", "tap", "retry", "page", "7"], { left: "127", first: "", next: "", focus: "left", sent: [12, 127] }],
    ["the line goes to another counter, then the page", ["removed", "page", "7"], { left: null, first: "", next: "", focus: "none", sent: [12] }],
    ["someone else recounts the line, then the page", ["recounted", "page", "7"], { left: "9", first: "", next: "7", focus: "next", sent: [12, 7] }],
  ])("%s", async (_, steps, expected) => {
    vi.useFakeTimers();
    keyboard();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    saveCounts().mockImplementation(({ entries }: { entries: Entry[] }) => Promise.resolve({
      revision: 1, results: entries.map((entry) => ({ kind: "saved", lineId: entry.lineId, clientKey: entry.clientKey, countedQty: entry.quantity, revision: entry.expectedRevision + 1 })),
    }));
    const { lines, last } = await typeThenNext("LoadingMore");
    await act(async () => { vi.advanceTimersByTime(1000); });
    let current = lines;
    const towel = line("Towel");
    const update = async (rows: CountLine[]) => { current = rows; await showSheet(header(), rows); };
    for (const step of steps) {
      if (step === "page") { mock.status = "CanLoadMore"; await update([...current, towel]); }
      else if (step === "7") await key(document.activeElement as HTMLInputElement, "7");
      else if (step === "tap") await act(async () => { last.focus(); last.click(); });
      else if (step === "scroll") await act(async () => { for (const type of ["pointerdown", "pointercancel"]) last.dispatchEvent(new Event(type, { bubbles: true })); });
      else if (step === "other") await act(async () => box("Shampoo").focus());
      else if (step === "focusBack") await act(async () => last.focus());
      else if (step === "nextAbove") await click(button("Next")!);
      else if (step === "button") await act(async () => button("Review and send")!.focus());
      else if (step === "done") await act(async () => last.blur());
      // As a phone leaving the app: the box hears a blur, the document has no focus, and the box stays the active one.
      else if (step === "appAway") {
        vi.spyOn(document, "hasFocus").mockReturnValue(false);
        await act(async () => { last.dispatchEvent(new FocusEvent("blur")); });
      } else if (step === "appBack") {
        vi.mocked(document.hasFocus).mockRestore();
        await act(async () => { document.activeElement!.dispatchEvent(new FocusEvent("focus")); });
      }
      else if (step === "fail") {
        mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => { throw new Error("Server Error"); });
        await render(createElement(CountSheet, { sessionId }));
      } else if (step === "retry") {
        const rows = current;
        mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => rows);
        await click(listRetries()[0]);
      } else if (step === "removed") await update([current[0], { ...current[1], canCount: false }]);
      else await update([current[0], { ...current[1], countedQty: 9, status: "counted", revision: 5 }]);
      await act(async () => { vi.advanceTimersByTime(1000); });
    }
    const left = document.querySelector<HTMLInputElement>('input[aria-label="Count of Conditioner"]');
    expect(left?.value ?? null).toBe(expected.left);
    expect(box("Shampoo").value).toBe(expected.first);
    expect(box("Towel").value).toBe(expected.next);
    const focused = document.activeElement;
    expect(focused === left ? "left" : focused === box("Shampoo") ? "first" : focused === box("Towel") ? "next" : "none").toBe(expected.focus);
    expect(saved()).toEqual(expected.sent);
    spy.mockRestore();
  });

  it("says at once when the phone is offline, and keeps the count", async () => {
    mock.online = false;
    keyboard();
    const { last } = await typeThenNext("LoadingMore");
    expect(last.value).toBe("12");
    expect(last.readOnly).toBe(true);
    expect(notice()).toContain("Next items not loaded yet.");
    expect(loadOutbox(sessionId, null)?.map((entry) => entry.text)).toEqual(["12"]);
  });

  it("keeps the box locked where the phone won't move the focus by itself, for as long as it has it", async () => {
    const { lines, last } = await typeThenNext("LoadingMore", "enter");
    mock.status = "Exhausted";
    const all = [...lines, line("Towel")];
    // As iOS can: focus() outside a tap does nothing.
    const still = vi.spyOn(HTMLInputElement.prototype, "focus").mockImplementation(() => undefined);
    const select = vi.spyOn(HTMLInputElement.prototype, "select").mockImplementation(() => undefined);
    await showSheet(header(), all);
    still.mockRestore();
    select.mockRestore();
    await key(last, "7");
    expect(last.value).toBe("12");
    expect(document.activeElement).toBe(last);
    await act(async () => box("Towel").focus());
    expect(last.readOnly).toBe(false);
  });

  it("closes the keyboard when there was nothing more to come", async () => {
    keyboard();
    const { lines, last } = await typeThenNext("LoadingMore");
    mock.status = "Exhausted";
    await showSheet(header(), lines);
    expect(document.activeElement).not.toBe(last);
    expect(last.value).toBe("12");
    expect(last.readOnly).toBe(false);
  });

  it("keeps the bar and its room until after a tap on something else has landed", async () => {
    vi.useFakeTimers();
    keyboard();
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => box("Shampoo").focus());
    // As a tap does in most browsers: the focus moves to the button before the click.
    await act(async () => button("Review and send")!.focus());
    expect(bar()).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(bar()).toBeNull();
  });

  it("puts Next above an on-screen keyboard, and Done on the last box", async () => {
    vi.useFakeTimers();
    keyboard(300);
    await showSheet(header(), [line("Shampoo"), line("Conditioner")]);
    expect(bar()).toBeNull();
    const first = box("Shampoo");
    await act(async () => { first.focus(); type(first, "12"); });
    expect(bar()!.style.bottom).toBe("300px");
    // The tap leaves the focus in the box, so the keyboard stays up.
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    bar()!.querySelector("button")!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    await click(button("Next")!);
    expect(document.activeElement).toBe(box("Conditioner"));
    // Like Enter, it saves without waiting for the pause after typing.
    expect(saveCounts()).toHaveBeenCalledTimes(1);
    expect(entriesOf(0)).toEqual([expect.objectContaining({ quantity: 12 })]);
    expect(button("Next")).toBeUndefined();
    await click(button("Done")!);
    expect(document.activeElement).not.toBe(box("Conditioner"));
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(bar()).toBeNull();
  });

  it("keeps Next on the last loaded box while more items are to come", async () => {
    keyboard();
    mock.status = "CanLoadMore";
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => box("Shampoo").focus());
    await click(button("Next")!);
    expect(mock.loadMore).toHaveBeenCalledWith(25);
  });

  it("shows no bar without an on-screen keyboard", async () => {
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => box("Shampoo").focus());
    expect(bar()).toBeNull();
  });

  it("shows no bar for the search box, and takes it away with the keyboard", async () => {
    const phone = keyboard();
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => document.querySelector<HTMLInputElement>('input[type="search"]')!.focus());
    expect(bar()).toBeNull();
    await act(async () => box("Shampoo").focus());
    expect(bar()).not.toBeNull();
    await phone.hide();
    expect(bar()).toBeNull();
  });

  it("stays above the keyboard when the phone moves the page up for a low box", async () => {
    const phone = keyboard(300);
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => box("Shampoo").focus());
    await phone.pan(120);
    expect(bar()!.style.bottom).toBe("180px");
    await phone.pan(300);
    expect(bar()!.style.bottom).toBe("0px");
    expect(button("Done")).toBeDefined();
  });

  it("sits on an iPhone's keyboard, where Safari shrinks the window's own height too", async () => {
    // Measured on iOS 26.5: the page is 695 px high, 385 of them stay visible, and innerHeight follows the scroll.
    const phone = Object.assign(new EventTarget(), { offsetTop: 95, scale: 1, height: 385 });
    vi.stubGlobal("visualViewport", phone);
    vi.stubGlobal("innerHeight", 621);
    const page = vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(695);
    await showSheet(header(), [line("Shampoo")]);
    await act(async () => box("Shampoo").focus());
    expect(bar()!.style.bottom).toBe("215px");
    vi.stubGlobal("innerHeight", 385);
    await act(async () => { phone.offsetTop = 310; phone.dispatchEvent(new Event("scroll")); });
    expect(bar()!.style.bottom).toBe("0px");
    page.mockRestore();
  });

  it("works through an item's lots, inside its own screen", async () => {
    keyboard();
    const lots = [line("Serum", { variantId: "variant_serum", lotId: "lot_1", lotCode: "L-1" }), line("Serum", { variantId: "variant_serum", lotId: "lot_2", lotCode: "L-2" })];
    await showSheet(header(), [...lots, line("Shampoo")]);
    await click(button(/Count lots/)!);
    const boxes = [...document.querySelectorAll<HTMLInputElement>('[data-testid="count-lots"] input[data-count-entry]')];
    await act(async () => boxes[0].focus());
    expect(document.querySelectorAll('[data-testid="count-next-bar"]')).toHaveLength(1);
    await click(button("Next")!);
    expect(document.activeElement).toBe(boxes[1]);
    expect(button("Done")).toBeDefined();
    expect(document.querySelector('[data-testid="count-lots"]')).not.toBeNull();
  });
});

describe("scan", () => {
  const scan = async (code: string) => {
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => type(search, code));
    await act(async () => { search.form!.requestSubmit(); });
    for (let i = 0; i < 5; i += 1) await act(async () => {});
    // The found box is focused a tick later, after whatever closed has handed the focus on.
    await act(() => new Promise<void>((done) => setTimeout(done)));
  };

  it("pins a scanned item from far down the sheet, ready to count, without paging through the sheet", async () => {
    mock.status = "CanLoadMore";
    const far = line("Far item", { variantId: "variant_far" });
    await showSheet(header(), [line("Shampoo")]);
    query(api.commerce.stockCount.findCountItem, () => ({ kind: "match", variantId: "variant_far", label: "Far item", lineIds: [far._id], lots: false }));
    query(api.commerce.stockCount.countItemLines, (args) => (args.variantId === "variant_far" ? [far] : []));
    await scan("8850009");
    expect(mock.loadMore).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="count-pinned"]')!.textContent).toContain("Far item");
    expect(document.activeElement).toBe(box("Far item"));
  });

  it("opens a scanned lot item on the lot screen", async () => {
    const lots = [line("Serum", { variantId: "variant_serum", lotId: "lot_1", lotCode: "L-1" }), line("Serum", { variantId: "variant_serum", lotId: "lot_2", lotCode: "L-2" })];
    await showSheet(header(), [line("Shampoo")]);
    query(api.commerce.stockCount.findCountItem, () => ({ kind: "match", variantId: "variant_serum", label: "Serum", lineIds: lots.map((row) => row._id), lots: true }));
    query(api.commerce.stockCount.countItemLines, () => lots);
    await scan("8850002");
    expect(document.querySelector('[data-testid="count-lots"]')!.textContent).toContain("L-2");
  });

  it("builds the lot screen from every lot of the item, not only the rows the filter loaded", async () => {
    const first = line("Serum", { variantId: "variant_serum", lotId: "lot_1", lotCode: "L-1" });
    const counted = line("Serum", { variantId: "variant_serum", lotId: "lot_2", lotCode: "L-2", status: "counted", countedQty: 2 });
    await showSheet(header(), [first]);
    query(api.commerce.stockCount.countItemLines, () => [first, counted]);
    await click(button(/Count lots/)!);
    expect(document.querySelector('[data-testid="count-lots"]')!.textContent).toContain("L-2");
    expect(text()).toContain("Counted 1 of 2 lots");
  });
});

describe("a scan while a save is on its way", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] }); });
  let clock = 100_000;
  /** A handheld scanner: real key events with their own times, each typing into the box unless something stops it. */
  async function keys(input: HTMLInputElement, pressed: string[], gap = 10) {
    for (const key of pressed) {
      await act(async () => { vi.advanceTimersByTime(gap); });
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: (clock += gap) });
      await act(async () => {
        input.dispatchEvent(event);
        if (!event.defaultPrevented && key.length === 1 && input instanceof HTMLInputElement) type(input, input.value + key);
      });
    }
  }
  const barcode = [..."8850000000017"];
  /** Types `7`, lets it be sent, then scans into the same box and answers the save before the scan has ended. */
  async function scanOverSave(answerEarly: () => Promise<void>) {
    const input = box("Shampoo");
    await act(async () => input.focus());
    await keys(input, ["7"], 2000);
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(saveCounts()).toHaveBeenCalledTimes(1);
    // Three digits in: "7885", a number the line could hold.
    await keys(input, barcode.slice(0, 3), 10);
    await answerEarly();
    await keys(input, barcode.slice(3), 10);
    await keys(input, ["Enter"]);
    for (let i = 0; i < 5; i += 1) await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(5000); });
  }
  beforeEach(() => { query(api.commerce.stockCount.findCountItem, () => ({ kind: "none" })); });

  it("shows the number that was typed on a conflict, never one with the barcode's digits", async () => {
    const shampoo = line("Shampoo");
    const server = fakeServer();
    server.lines.set(shampoo._id, { rev: 3, qty: 4 });
    await showSheet(header(), [shampoo]);
    await scanOverSave(async () => {
      await server.answerNext();
      // Held until the keys are judged: no card ever offers "7885".
      expect(conflictCard()).toBeNull();
    });
    expect(conflictCard()!.textContent).toContain("Your count: 7.");
    expect(saveCounts()).toHaveBeenCalledTimes(1);
  });

  it("keeps a refusal of the typed number on the line", async () => {
    const shampoo = line("Shampoo");
    let finish = () => {};
    saveCounts().mockImplementation(({ entries }: { entries: Entry[] }) => new Promise((resolve) => {
      finish = () => resolve({ revision: 1, results: [{ kind: "refused", lineId: shampoo._id, clientKey: entries[0].clientKey, code: "STOCK_COUNT_LINE_CLOSED", message: "This line no longer takes counts." }] });
    }));
    await showSheet(header(), [shampoo]);
    await scanOverSave(async () => act(async () => finish()));
    expect(box("Shampoo").value).toBe("7");
    expect(rowOf("variant_Shampoo")).toContain("Something went wrong");
    expect(saveCounts()).toHaveBeenCalledTimes(1);
  });

  it("sends nothing while the keys may still be a scan, and only the typed number after", async () => {
    const shampoo = line("Shampoo");
    const server = fakeServer();
    await showSheet(header(), [shampoo]);
    await scanOverSave(server.answerNext);
    expect(saveCounts()).toHaveBeenCalledTimes(1);
    expect(entriesOf(0)[0].quantity).toBe(7);
    expect(box("Shampoo").value).toBe("7");
  });

  // One stop too long for the two halves to be read as one run: the first half looks like typing and is even saved.
  describe("with one long stop inside the code", () => {
    const whole = "8850000000017";
    const messages = () => document.querySelector('[data-testid="count-find"]')?.textContent ?? "";
    beforeEach(() => {
      query(api.commerce.stockCount.findCountItem, ({ code }) => (code === whole ? { kind: "match", variantId: "variant_Shampoo", label: "Shampoo", lots: false } : { kind: "none" }));
      query(api.commerce.stock.access, () => ({ canManageProducts: true }));
    });

    /** The lookups answer, and whatever is saved for them goes out and is answered. */
    async function settle(server: ReturnType<typeof fakeServer>) {
      for (let turn = 0; turn < 4; turn += 1) {
        for (let i = 0; i < 6; i += 1) await act(async () => {});
        await act(async () => { vi.advanceTimersByTime(3000); });
        await server.answerAll();
      }
    }

    /** `before` characters, a stop, then the rest and Enter; every save on the way is answered. */
    async function stalledScan({ counted, before, stall, code = whole }: { counted?: number; before: number; stall: number; code?: string }) {
      const shampoo = line("Shampoo", counted === undefined ? {} : { status: "counted", countedQty: counted, revision: 3 });
      const server = fakeServer();
      if (counted !== undefined) server.lines.set(shampoo._id, { rev: 3, qty: counted });
      await showSheet(header(), [shampoo]);
      await act(async () => box("Shampoo").focus());
      await act(async () => box("Shampoo").setSelectionRange(box("Shampoo").value.length, box("Shampoo").value.length));
      await keys(box("Shampoo"), [...code.slice(0, before)], 10);
      await act(async () => { vi.advanceTimersByTime(stall); });
      clock += stall;
      await server.answerAll();
      // Wherever the cursor is by now: a scanner types there.
      await keys((document.activeElement instanceof HTMLInputElement ? document.activeElement : document.body) as HTMLInputElement, [...code.slice(before), "Enter"], 10);
      await settle(server);
      return { server, shampoo };
    }

    it.each([
      [1, 500], [1, 1200], [3, 600], [5, 1200], [7, 1200],
    ])("leaves an empty box empty and nothing counted, %i characters then %i ms", async (before, stall) => {
      const { server, shampoo } = await stalledScan({ before, stall });
      expect(box("Shampoo").value).toBe("");
      expect(server.lines.get(shampoo._id)?.qty ?? null).toBeNull();
      expect(document.activeElement).toBe(box("Shampoo"));
    });

    it.each([
      [1, 500], [1, 1200], [5, 1200], [7, 1200],
    ])("leaves a count of 24 as 24, %i characters then %i ms", async (before, stall) => {
      const { server, shampoo } = await stalledScan({ counted: 24, before, stall });
      expect(box("Shampoo").value).toBe("24");
      expect(server.lines.get(shampoo._id)!.qty).toBe(24);
    });

    it("names the box and its number when neither half is an item, and puts the old number back on a tap", async () => {
      const { server, shampoo } = await stalledScan({ before: 1, stall: 1200, code: "4000000000006" });
      expect(messages()).toContain("No item has this code. Check Shampoo: it now says 4.");
      expect(button("Add this barcode to an item")).toBeUndefined();
      expect(server.lines.get(shampoo._id)!.qty).toBe(4);
      await click(button("Clear it")!);
      await settle(server);
      expect(box("Shampoo").value).toBe("");
      expect(server.lines.get(shampoo._id)!.qty).toBeNull();
    });

    // The half that looked like typing was saved, met another counter's count and raised a card offering it.
    it("leaves no conflict card offering the half of a code", async () => {
      for (const [before, stall] of [[1, 1200], [5, 1200]]) {
        const shampoo = line("Shampoo");
        const server = fakeServer();
        server.lines.set(shampoo._id, { rev: 3, qty: 4 });
        await showSheet(header(), [shampoo]);
        await act(async () => box("Shampoo").focus());
        await keys(box("Shampoo"), [...whole.slice(0, before)], 10);
        await act(async () => { vi.advanceTimersByTime(stall); });
        clock += stall;
        await server.answerAll();
        // The stop was long enough for the half to be saved and answered with a card.
        expect(conflictCard()?.textContent, `${before} characters`).toContain(`Your count: ${Number(whole.slice(0, before))}.`);
        await keys((document.activeElement instanceof HTMLInputElement ? document.activeElement : document.body) as HTMLInputElement, [...whole.slice(before), "Enter"], 10);
        await settle(server);
        expect(conflictCard()?.textContent ?? "", `${before} characters`).not.toContain("Your count: 8");
        expect(box("Shampoo").value, `${before} characters`).toBe("");
        expect(server.lines.get(shampoo._id)!.qty, `${before} characters`).toBe(4);
        saveCounts().mockReset();
        window.localStorage.clear();
        await act(async () => root.unmount());
        root = createRoot(document.body.appendChild(document.createElement("div")));
      }
    });

    it("keeps the card for a number a person typed, through a scan that stops", async () => {
      const shampoo = line("Shampoo");
      const server = fakeServer();
      server.lines.set(shampoo._id, { rev: 3, qty: 4 });
      await showSheet(header(), [shampoo]);
      await act(async () => box("Shampoo").focus());
      await keys(box("Shampoo"), ["7"], 2000);
      await act(async () => { vi.advanceTimersByTime(1500); });
      clock += 1500;
      await server.answerAll();
      expect(conflictCard()!.textContent).toContain("Your count: 7.");
      await keys(box("Shampoo"), [whole[0]], 800);
      await act(async () => { vi.advanceTimersByTime(1200); });
      clock += 1200;
      await server.answerAll();
      await keys((document.activeElement instanceof HTMLInputElement ? document.activeElement : document.body) as HTMLInputElement, [...whole.slice(1), "Enter"], 10);
      await settle(server);
      expect(conflictCard()!.textContent).toContain("Your count: 7.");
      expect(box("Shampoo").value).toBe("7");
      expect(server.lines.get(shampoo._id)!.qty).toBe(4);
    });

    it("saves nothing for a barcode pasted into a box", async () => {
      const shampoo = line("Shampoo");
      const server = fakeServer();
      await showSheet(header(), [shampoo]);
      for (const code of ["96385074", whole]) {
        await typeAndWait(box("Shampoo"), code);
        await settle(server);
        expect(rowOf("variant_Shampoo"), code).toContain("That looks like a barcode.");
      }
      expect(saveCounts()).not.toHaveBeenCalled();
    });

    it("keeps a 7 a person typed before scanning a known item", async () => {
      const shampoo = line("Shampoo");
      const server = fakeServer();
      await showSheet(header(), [shampoo]);
      await act(async () => box("Shampoo").focus());
      await keys(box("Shampoo"), ["7"], 2000);
      await act(async () => { vi.advanceTimersByTime(1500); });
      clock += 1500;
      await server.answerAll();
      await keys(box("Shampoo"), [whole[0]], 800);
      await keys(box("Shampoo"), [...whole.slice(1), "Enter"], 10);
      await settle(server);
      expect(box("Shampoo").value).toBe("7");
      expect(server.lines.get(shampoo._id)!.qty).toBe(7);
      expect(saveCounts()).toHaveBeenCalledTimes(1);
    });
  });
});

describe("which lines take a count", () => {
  const sent = { state: "review", submittedAt: Date.UTC(2026, 11, 15, 7, 2), totals: { lines: 2, counted: 1, newStock: 1 } };
  const reviewing = (canCount: boolean) => ({ canCount, notCounter: false, canLead: false, canSend: false, canCancel: false, canAddItems: false });

  it("takes no counts in review once no new stock waits: the header turns canCount off and the counter waits", async () => {
    const fresh = line("Toner", { addedAfterStart: true, newStockPending: true });
    await showSheet(header({ ...sent, permissions: reviewing(false) }), [fresh, line("Shampoo", { status: "counted", countedQty: 4 })]);
    expect(box("Toner")).toBeNull();
    expect(document.querySelector('[data-testid="count-waiting"]')).not.toBeNull();
    expect(text()).toContain("Sent for review at 14:02.");
  });

  // The header keeps canCount on in review while new stock never sent back waits; such a line stays countable
  // after its first save until the lead approves the round or sends the line back.
  it("lets a counter count new stock in review, before and after its first save, and nothing else", async () => {
    const fresh = line("Toner", { addedAfterStart: true, newStockPending: true });
    const savedFresh = line("Mask", { addedAfterStart: true, status: "counted", countedQty: 1 });
    const recounted = line("Balm", { addedAfterStart: true, status: "counted", countedQty: 2, recountRound: 1 });
    const done = line("Shampoo", { status: "counted", countedQty: 4 });
    await showSheet(header({ ...sent, recountRound: 1, permissions: reviewing(true) }), [fresh, savedFresh, recounted, done]);
    expect(box("Toner")).not.toBeNull();
    expect(box("Mask")).not.toBeNull();
    expect(box("Balm")).toBeNull();
    expect(box("Shampoo")).toBeNull();
    expect(text()).toContain("Not counted · new stock");
  });

  it("opens a recount on the lines sent back in it, keeps new stock countable and the rest read-only", async () => {
    const sentBack = line("Shampoo", { status: "recount", recountRound: 2 });
    const recounted = line("Cream", { status: "counted", countedQty: 3, recountRound: 2 });
    const earlier = line("Soap", { status: "counted", countedQty: 5, recountRound: 1 });
    const fresh = line("Toner", { addedAfterStart: true, newStockPending: true });
    const savedFresh = line("Mask", { addedAfterStart: true, status: "counted", countedQty: 1 });
    const kept = line("Serum", { status: "counted", countedQty: 2 });
    // A counter: a lead lands on the review and opens the sheet from there.
    await showSheet(header({ state: "recount", recountRound: 2, totals: { lines: 6, counted: 5, newStock: 1 }, permissions: { ...reviewing(true), canSend: true } }),
      [sentBack, recounted, earlier, fresh, savedFresh, kept]);
    expect(button("Recount")!.getAttribute("aria-pressed")).toBe("true");
    expect(box("Shampoo")).not.toBeNull();
    expect(box("Cream")).not.toBeNull();
    expect(box("Soap")).toBeNull();
    expect(box("Toner")).not.toBeNull();
    expect(box("Mask")).not.toBeNull();
    expect(box("Serum")).toBeNull();
    expect(text()).toContain("New stock arrived after the count started: 1 not counted yet.");
  });

  it("says so when the server refuses a line sent back to another counter", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    saveCounts().mockImplementation(async ({ entries }: { entries: Entry[] }) => ({
      results: [{ kind: "refused", lineId: entries[0].lineId, clientKey: entries[0].clientKey, code: "COUNT_RECOUNT_NOT_YOURS", message: "x" }],
      revision: 2,
    }));
    await showSheet(header({ state: "recount", recountRound: 1, permissions: { ...reviewing(true), canSend: true } }),
      [line("Shampoo", { status: "recount", recountRound: 1, recountAssignee: "grant_other" })]);
    await typeAndWait(box("Shampoo"), "3");
    expect(rowOf("variant_Shampoo")).toContain("This line was sent back to another counter.");
    expect(box("Shampoo").value).toBe("3");
  });

  it("follows canCount: a viewer gets no boxes", async () => {
    await showSheet(header({ permissions: { canCount: false, notCounter: false, canLead: false, canSend: false, canCancel: false, canAddItems: false } }), [line("Shampoo")]);
    expect(box("Shampoo")).toBeNull();
    expect(text()).toContain("You can view this count.");
  });
});

describe("send for review", () => {
  const send = () => mutation(api.commerce.stockCount.sendCountForReview);
  const sheet = () => document.querySelector('[data-testid="send-count"]')!;

  it("sends a whole-branch count with every line counted", async () => {
    send().mockResolvedValue({ kind: "sent" });
    await showSheet(header({ totals: { lines: 3, counted: 3, newStock: 0 } }), [line("Shampoo", { countedQty: 2, status: "counted" })]);
    await click(button("Review and send")!);
    expect(sheet().textContent).toContain("All 3 counted.");
    await click(button("Send for review")!);
    expect(send()).toHaveBeenCalledWith({ branchId, sessionId });
    expect(text()).toContain("A stock lead will review it.");
  });

  it("says one lot and one line in the singular", async () => {
    await showSheet(header({ totals: { lines: 1, counted: 1, newStock: 0 } }), [line("Serum", { lotId: "lot_1", lotCode: "L-1" })]);
    expect(rowOf("variant_Serum")).toContain("Counted 0 of 1 lot");
    expect(rowOf("variant_Serum")).not.toContain("1 lots");
    await click(button("Review and send")!);
    expect(sheet().textContent).toContain("1 of 1 counted.");
  });

  it("offers Send as partial when the whole branch isn't counted", async () => {
    send().mockResolvedValue({ kind: "sent" });
    await showSheet(header({ totals: { lines: 3, counted: 1, newStock: 0 } }), [line("Shampoo")]);
    await click(button("Review and send")!);
    expect(sheet().textContent).toContain("Count all 3, or send it as a partial count. Not on the shelf? Enter 0.");
    expect(button("Count them")).toBeDefined();
    await click(button("Send as partial")!);
    expect(send()).toHaveBeenCalledWith({ branchId, sessionId, asPartial: true });
  });

  it("sends only the counted items of a partial-scope count", async () => {
    await showSheet(header({ scope: { kind: "items", variantIds: [] }, totals: { lines: 3, counted: 2, newStock: 0 } }), [line("Shampoo")]);
    await click(button("Review and send")!);
    expect(sheet().textContent).toContain("2 of 3 counted.");
    expect(sheet().textContent).toContain("The other one stays as it is.");
    expect(button("Send 2 for review")).toBeDefined();
  });

  it("names uncounted new stock, capped at 100+, and the server's refusal offers a partial send", async () => {
    await showSheet(header({ totals: { lines: 3, counted: 3, newStock: 140 } }), [line("Shampoo", { addedAfterStart: true, newStockPending: true })]);
    expect(text()).toContain("New stock arrived after the count started: 100+ not counted yet.");
    expect(text()).toContain("Not counted · new stock");
    await click(button("Review and send")!);
    expect(sheet().textContent).toContain("Count them, or send it as a partial count.");
    expect(button("Send as partial")).toBeDefined();
  });

  it("sends a whole branch past the line limit only as partial", async () => {
    await showSheet(header({ partial: true, lineCapReached: true, totals: { lines: 5001, counted: 5001, newStock: 0 } }), [line("Shampoo", { countedQty: 1, status: "counted" })]);
    await click(button("Review and send")!);
    expect(sheet().textContent).toContain("This count reached its line limit, so it can only go as a partial count.");
    expect(button("Send as partial")).toBeDefined();
    expect(button("Send for review")).toBeUndefined();
    expect(button("Keep counting")).toBeDefined();
  });

  it("turns COUNT_NOT_FINISHED into the partial choice", async () => {
    send().mockRejectedValueOnce(new ConvexError({ code: "COUNT_NOT_FINISHED", message: "Count all 3 items, or send it as a partial count.", lines: 3 }));
    await showSheet(header({ totals: { lines: 3, counted: 3, newStock: 0 } }), [line("Shampoo", { countedQty: 1, status: "counted" })]);
    await click(button("Review and send")!);
    await click(button("Send for review")!);
    expect(sheet().textContent).toContain("Count all 3, or send it as a partial count.");
    expect(sheet().querySelector('[role="alert"]')).toBeNull();
    expect(button("Send as partial")).toBeDefined();
  });

  it("turns COUNT_NEW_STOCK into the partial choice", async () => {
    send().mockRejectedValueOnce(new ConvexError({ code: "COUNT_NEW_STOCK", message: "2 items got stock after the count started.", items: 2 }));
    await showSheet(header({ totals: { lines: 3, counted: 3, newStock: 0 } }), [line("Shampoo", { countedQty: 1, status: "counted" })]);
    await click(button("Review and send")!);
    await click(button("Send for review")!);
    expect(sheet().textContent).toContain("New stock arrived after the count started: 2 not counted yet.");
    expect(button("Send as partial")).toBeDefined();
  });

  it("waits for unsaved counts before it sends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    saveCounts().mockRejectedValue(new Error("offline"));
    await showSheet(header({ totals: { lines: 3, counted: 3, newStock: 0 } }), [line("Shampoo")]);
    await typeAndWait(box("Shampoo"), "4");
    await click(button("Review and send")!);
    expect(sheet().textContent).toContain("1 count hasn't saved yet.");
    expect(button("Send for review")!.disabled).toBe(true);
  });
});

describe("offline", () => {
  let online = true;
  const goOffline = () => act(async () => { online = false; window.dispatchEvent(new Event("offline")); });
  const goOnline = () => act(async () => { online = true; window.dispatchEvent(new Event("online")); });
  const status = () => document.querySelector('[data-testid="count-save-status"]')!.textContent;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    online = true;
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  });
  afterEach(() => { online = true; });

  it("keeps counting with no connection: the banner says how many wait on the phone, rows say Waiting, Send is blocked", async () => {
    const lots = [line("Serum", { variantId: "variant_serum", lotId: "lot_1", lotCode: "L-1" }), line("Serum", { variantId: "variant_serum", lotId: "lot_2", lotCode: "L-2" })];
    await showSheet(header(), [line("Shampoo"), line("Robe"), ...lots]);
    await goOffline();
    expect(text()).toContain("No connection. Counts you enter are kept on this phone, even if you leave. They send when you're back online with this count open.");
    await typeAndWait(box("Shampoo"), "7");
    await typeAndWait(box("Robe"), "2");
    expect(saveCounts()).not.toHaveBeenCalled();
    expect(text()).toContain("No connection. 2 counts are kept on this phone, even if you leave. They send when you're back online with this count open.");
    expect(rowOf("variant_Shampoo")).toContain("Waiting");
    expect(rowOf("variant_Robe")).toContain("Waiting");
    expect(status()).toBe("Offline · 2 waiting to send");
    // An item with lots says so on its row too, once a lot's count waits.
    expect(rowOf("variant_serum")).not.toContain("Waiting");
    await click(button(/Count lots/)!);
    await typeAndWait(document.querySelector<HTMLInputElement>('input[aria-label="Count of Serum · L-1"]')!, "3");
    expect(document.querySelector('[data-testid="count-lots"]')!.textContent).toContain("Waiting");
    await click(button("Done · next item")!);
    expect(rowOf("variant_serum")).toContain("Waiting");
    expect(status()).toBe("Offline · 3 waiting to send");
    expect(button("Review and send")!.disabled).toBe(true);
    expect(document.querySelector('[data-testid="count-send-bar"]')!.textContent).toContain("Connect to send your counts first.");
    // Leaving loses nothing: the counts are kept on the phone.
    expect(loadOutbox(sessionId, null)).toHaveLength(3);
    expect(hasDirtyUnsavedGuard()).toBe(false);
    // One live region says how many wait: the status line, not the banner.
    const live = [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].map((item) => item.textContent ?? "");
    expect(live.filter((value) => value.includes("No connection"))).toEqual([]);
    expect(live.filter((value) => value.includes("3 waiting to send"))).toHaveLength(1);
  });

  it("says when the phone can't keep the counts, and asks before leaving", async () => {
    const full = storageFull();
    try {
      await showSheet(header(), [line("Shampoo")]);
      await goOffline();
      await typeAndWait(box("Shampoo"), "5");
      expect(text()).toContain("No connection, and this phone can't keep counts right now. Stay on this page: 1 count sends when you're back online.");
      expect(text()).not.toContain("even if you leave");
      expect(hasDirtyUnsavedGuard()).toBe(true);
    } finally {
      full.mockRestore();
    }
  });

  it("gives another staff member on this phone a fresh sheet, without the last one's counts or choices", async () => {
    const shampoo = line("Shampoo");
    query(api.commerce.stockCount.countSession, () => header());
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => [shampoo]);
    const as = (email: string) => render(createElement(StaffAccessProvider, { access: { email } as StaffAccessView }, createElement(CountSheet, { sessionId })));
    const pressed = () => document.querySelector('[aria-pressed="true"]')!.textContent;
    await as("ann@example.com");
    await goOffline();
    await typeAndWait(box("Shampoo"), "5");
    await click(button(/^Counted/)!);
    expect(pressed()).toMatch(/^Counted/);
    await as("ben@example.com");
    expect(box("Shampoo").value).toBe("");
    expect(pressed()).toBe("All");
    await as("ann@example.com");
    expect(box("Shampoo").value).toBe("5");
  });

  it("tells a lead back on the review about counts still on the phone, and opens the sheet to send them", async () => {
    const shampoo = line("Shampoo");
    await showSheet(header(), [shampoo]);
    await goOffline();
    await typeAndWait(box("Shampoo"), "5");
    // Someone else sent the round while the count waited on the phone.
    query(api.commerce.stockCount.countSession, () => header({ state: "review", submittedAt: Date.UTC(2026, 11, 15, 3), permissions: { canCount: false, notCounter: false, canLead: true, canSend: false, canCancel: true, canAddItems: false } }));
    await render(createElement(CountSheet, { sessionId }));
    await click(button("Back to review")!);
    expect(document.querySelector('[data-testid="count-sheet"]')).toBeNull();
    expect(text()).toContain("1 count on this phone hasn't gone in yet. Open the count sheet to send it.");
    await click(button("Open count sheet")!);
    expect(document.querySelector('[data-testid="count-sheet"]')).not.toBeNull();
  });

  it("counts lines, not saves, when it tells a lead about counts still on the phone", async () => {
    const shampoo = line("Shampoo");
    // An older number that went out with no answer, and a newer one typed over it: one line to send.
    saveOutbox(sessionId, null, [
      { lineId: shampoo._id, text: "5", base: 0, key: "count-older", seq: 1, sent: true },
      { lineId: shampoo._id, text: "6", base: 0, key: "count-newer", seq: 2 },
    ]);
    await goOffline();
    await showSheet(header({ state: "review", submittedAt: Date.UTC(2026, 11, 15, 3), permissions: { canCount: false, notCounter: false, canLead: true, canSend: false, canCancel: true, canAddItems: false } }), [shampoo]);
    await click(button("Back to review")!);
    expect(text()).toContain("1 count on this phone hasn't gone in yet.");
  });

  it("says plainly how many kept counts went in when the round opens online", async () => {
    const shampoo = line("Shampoo");
    saveOutbox(sessionId, null, [{ lineId: shampoo._id, text: "5", base: 0, key: "count-kept-3", seq: 1 }]);
    saveCounts().mockResolvedValue({ results: [{ kind: "saved", lineId: shampoo._id, clientKey: "count-kept-3", countedQty: 5, revision: 1 }], revision: 2 });
    await showSheet(header(), [shampoo]);
    expect(document.querySelector('[data-testid="toast"]')!.textContent).toBe("1 count sent");
  });

  it("blocks Send in the send sheet once the connection drops", async () => {
    saveCounts().mockResolvedValue({ results: [], revision: 1 });
    await showSheet(header({ totals: { lines: 3, counted: 3, newStock: 0 } }), [line("Shampoo", { countedQty: 2, status: "counted" })]);
    await click(button("Review and send")!);
    expect(button("Send for review")!.disabled).toBe(false);
    await goOffline();
    expect(document.querySelector('[data-testid="send-count"]')!.textContent).toContain("Connect to send your counts first.");
    expect(button("Send for review")!.disabled).toBe(true);
  });

  it("back online: sends what waited, says how many went in, and asks about a line someone else counted meanwhile", async () => {
    const server = fakeServer();
    const shampoo = line("Shampoo");
    const robe = line("Robe");
    server.lines.set(robe._id, { rev: 1, qty: 4 });
    await showSheet(header(), [shampoo, robe]);
    await goOffline();
    await typeAndWait(box("Shampoo"), "7");
    await typeAndWait(box("Robe"), "2");
    await goOnline();
    expect(entriesOf(0).map((entry) => [entry.lineId, entry.quantity])).toEqual([[shampoo._id, 7], [robe._id, 2]]);
    await server.answerNext();
    expect(document.querySelector('[data-testid="toast"]')!.textContent).toBe("Back online · 1 count sent");
    expect(conflictCard()!.textContent).toContain("already counted Robe: 4");
    expect(conflictCard()!.textContent).toContain("Your count: 2");
    expect(rowOf("variant_Shampoo")).not.toContain("Waiting");
    expect(text()).not.toContain("No connection.");
  });

  it("brings a counter's kept counts back after a reload and sends them, even once the round is sent", async () => {
    const shampoo = line("Shampoo");
    saveOutbox(sessionId, null, [{ lineId: shampoo._id, text: "5", base: 0, key: "count-kept-1", seq: 1 }]);
    saveCounts().mockResolvedValue({ results: [{ kind: "saved", lineId: shampoo._id, clientKey: "count-kept-1", countedQty: 5, revision: 1 }], revision: 2 });
    const waitingCounter = { canCount: false, notCounter: false, canLead: false, canSend: false, canCancel: false, canAddItems: false };
    await showSheet(header({ state: "review", submittedAt: Date.UTC(2026, 11, 15, 3), permissions: waitingCounter }), [shampoo]);
    expect(entriesOf(0)).toEqual([{ lineId: shampoo._id, quantity: 5, mode: "replace", clientKey: "count-kept-1", expectedRevision: 0 }]);
    expect(loadOutbox(sessionId, null)).toEqual([]);
    // Nothing left on the phone: the counter waits for the lead, as before.
    expect(document.querySelector('[data-testid="count-waiting"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="count-sheet"]')).toBeNull();
  });

  it("keeps counts the round didn't take on screen while it posts, after the phone has forgotten the round", async () => {
    // Its own round: this page remembers a posting round as closed for as long as it lives.
    const id = "session_posting" as Id<"stockCountSessions">;
    const shampoo = line("Shampoo");
    const waitingCounter = { canCount: false, notCounter: false, canLead: false, canSend: false, canCancel: false, canAddItems: false };
    const round = (over: Record<string, unknown> = {}) => query(api.commerce.stockCount.countSession, () => header({ _id: id, ...over }));
    const sent = (state: string) => round({ state, submittedAt: Date.UTC(2026, 11, 15, 3), permissions: waitingCounter });
    saveCounts().mockImplementation(async ({ entries }: { entries: Entry[] }) => ({
      results: entries.map((entry) => ({ kind: "refused", lineId: entry.lineId, clientKey: entry.clientKey, code: "COUNT_NOT_COUNTING", message: "x" })),
      revision: 2,
    }));
    round();
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => [shampoo]);
    const show = () => render(createElement(CountSheet, { sessionId: id }));
    await show();
    await goOffline();
    await typeAndWait(box("Shampoo"), "5");
    expect(loadOutbox(id, null)).toHaveLength(1);
    // Someone sent the round while the count waited on the phone.
    sent("review");
    await show();
    await goOnline();
    expect(entriesOf(0)).toEqual([expect.objectContaining({ lineId: shampoo._id, quantity: 5 })]);
    expect(text()).toContain("1 count wasn't taken: the round was sent.");
    sent("posting");
    await show();
    expect(loadOutbox(id, null)).toEqual([]);
    expect(text()).toContain("1 count wasn't taken: the round was approved.");
    // Said once: by the sheet still on screen, not again for the phone it was cleared from.
    expect(text().split("wasn't taken")).toHaveLength(2);
    expect(rowOf("variant_Shampoo")).toContain("Yours: 5 · not taken");
    await click(button("OK")!);
    expect(document.querySelector('[data-testid="count-waiting"]')).not.toBeNull();
  });

  it.each([
    ["cancelled", "the round was cancelled"],
    ["posted", "the round was approved"],
  ])("says once, until OK, how many counts kept on the phone a %s round never took", async (state, why) => {
    const id = `session_dropped_${state}` as Id<"stockCountSessions">;
    const [shampoo, robe, towel] = [line("Shampoo"), line("Robe"), line("Towel")];
    saveOutbox(id, null, [
      { lineId: shampoo._id, text: "5", base: 0, key: "count-kept-a", seq: 1 },
      { lineId: shampoo._id, text: "6", base: 0, key: "count-kept-b", seq: 2 },
      { lineId: robe._id, text: "2", base: 0, key: "count-kept-c", seq: 3, sent: true, answer: { kind: "conflict", revision: 1, theirs: { countedQty: 4, byLabel: null, at: 1 } } },
      // It went out before, so it may be in the round: not one to name.
      { lineId: towel._id, text: "1", base: 0, key: "count-kept-d", seq: 4, sent: true },
    ]);
    query(api.commerce.stockCount.countSession, () => header({ _id: id, state, cancelReason: "Started by mistake", postedAt: 1 }));
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => [shampoo, robe, towel]);
    await render(createElement(CountSheet, { sessionId: id }));
    expect(loadOutbox(id, null)).toEqual([]);
    expect(text()).toContain(`2 counts weren't taken: ${why}.`);
    await click(button("OK")!);
    expect(text()).not.toContain("weren't taken");
    await render(createElement(CountSheet, { sessionId: id }));
    expect(text()).not.toContain("weren't taken");
  });

  it("clears a cancelled round's outbox and sends nothing into it", async () => {
    const shampoo = line("Shampoo");
    saveOutbox("session_cancelled" as Id<"stockCountSessions">, null, [{ lineId: shampoo._id, text: "5", base: 0, key: "count-kept-2", seq: 1 }]);
    query(api.commerce.stockCount.countSession, () => header({ _id: "session_cancelled", state: "cancelled", cancelReason: "Started by mistake" }));
    mock.pages.set(getFunctionName(api.commerce.stockCount.countLines), () => [shampoo]);
    await render(createElement(CountSheet, { sessionId: "session_cancelled" }));
    expect(loadOutbox("session_cancelled" as Id<"stockCountSessions">, null)).toEqual([]);
    expect(saveCounts()).not.toHaveBeenCalled();
  });
});

describe("stale round card", () => {
  const day = 86_400_000;
  const access = (over: Record<string, unknown> = {}) => ({
    read: true, sellMode: "warn", blockUnlocked: false, canChangeMode: false, policyRevision: 1, countRecountUnits: 4,
    lastFullCountAt: null, canStartCount: true, canCount: true, ...over,
  });
  const openRound = (idle: number, over: Record<string, unknown> = {}) => mock.pages.set(getFunctionName(api.commerce.stockCount.listCounts), () => [{
    _id: "session_old", state: "counting", scope: { kind: "bin", binId: "bin_1" }, scopeLabel: "Shop shelf A", blind: true, partial: false, salesMode: "keep",
    createdByLabel: "Ploy", startedAt: Date.now() - idle - day, lastActivityAt: Date.now() - idle, totals: { lines: 40, counted: 12 }, ...over,
  }]);
  const card = () => document.querySelector('[data-testid="count-card-stale"]');

  it("tells a lead after 7 days with no new counts, with Open and Cancel count", async () => {
    query(api.commerce.stock.access, () => access());
    openRound(7 * day + 3_600_000);
    const cancel = mutation(api.commerce.stockCount.cancelCount).mockResolvedValue(null);
    await render(createElement(StockCountsView));
    expect(card()!.textContent).toContain("The Koh Samui count has had no new counts for 7 days.");
    expect(card()!.textContent).toContain("Bin: Shop shelf A · last activity");
    expect(card()!.textContent).toContain("Finish it or cancel it. An open count blocks a new one at Koh Samui.");
    expect(card()!.querySelector('a[href="/admin/stock/counts/session_old"]')!.textContent).toBe("Open");
    await click([...card()!.querySelectorAll("button")].find((item) => item.textContent === "Cancel count")!);
    const reason = document.querySelector<HTMLTextAreaElement>("#cancel-count-reason")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(reason, "Abandoned");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const confirm = [...document.querySelectorAll("button")].filter((item) => item.textContent?.trim() === "Cancel count").at(-1)!;
    await click(confirm);
    expect(cancel).toHaveBeenCalledWith({ branchId, sessionId: "session_old", reason: "Abandoned" });
  });

  it("keeps the reminder and Cancel count on a round that has waited a week for this person's approval", async () => {
    query(api.commerce.stock.access, () => access());
    openRound(8 * day + 3_600_000, { state: "review", submittedAt: Date.now() - 8 * day });
    query(api.commerce.stockCount.countApproval, () => ({ canApprove: true }));
    const cancel = mutation(api.commerce.stockCount.cancelCount).mockResolvedValue(null);
    await render(createElement(StockCountsView));
    const approve = () => document.querySelector('[data-testid="count-card-approve"]');
    expect(card()).toBeNull();
    expect(approve()!.textContent).toContain("The Koh Samui count has had no new counts for 8 days.");
    expect(approve()!.querySelector('a[href="/admin/stock/counts/session_old"]')!.textContent).toBe("Review");
    await click([...approve()!.querySelectorAll("button")].find((item) => item.textContent === "Cancel count")!);
    const reason = document.querySelector<HTMLTextAreaElement>("#cancel-count-reason")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(reason, "Abandoned");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click([...document.querySelectorAll("button")].filter((item) => item.textContent?.trim() === "Cancel count").at(-1)!);
    expect(cancel).toHaveBeenCalledWith({ branchId, sessionId: "session_old", reason: "Abandoned" });
  });

  it("says nothing before 7 days, nor about a round that is posting", async () => {
    query(api.commerce.stock.access, () => access());
    openRound(7 * day - 60_000);
    await render(createElement(StockCountsView));
    expect(card()).toBeNull();
    openRound(30 * day, { state: "posting" });
    await render(createElement(StockCountsView));
    expect(card()).toBeNull();
  });

  it("isn't shown to a counter, who can't finish or cancel the round", async () => {
    query(api.commerce.stock.access, () => access({ canStartCount: false, canCount: true }));
    openRound(9 * day);
    await render(createElement(StockCountsView));
    expect(text()).toContain("Counting");
    expect(card()).toBeNull();
  });
});
