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
import { CountSheet } from "@/components/stock/CountSheet";
import type { CountHeader, CountLine } from "@/components/stock/count-display";
import { StartCountSheet } from "@/components/stock/StartCountSheet";
import { StockCountsView } from "@/components/stock/StockCountsView";

const branchId = "branch_1" as Id<"branches">;
const sessionId = "session_1" as Id<"stockCountSessions">;
type Answer = (args: Record<string, unknown>) => unknown;
const mock = vi.hoisted(() => ({
  queries: new Map<string, (args: Record<string, unknown>) => unknown>(),
  pages: new Map<string, (args: Record<string, unknown>) => unknown[]>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  picker: null as null | { onSelectMany?: (rows: unknown[]) => void },
  push: vi.fn(),
}));

const answer = (ref: FunctionReference<"query">, args: Record<string, unknown>) => mock.queries.get(getFunctionName(ref))?.(args);
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: Record<string, unknown> | "skip") => (args === "skip" ? undefined : answer(ref, args)),
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: Record<string, unknown> }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, answer(query, args)])),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: Record<string, unknown> | "skip") => ({
    results: args === "skip" ? [] : mock.pages.get(getFunctionName(ref))?.(args) ?? [],
    status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
    loadMore: vi.fn(),
  }),
  useConvex: () => ({ query: async (ref: FunctionReference<"query">, args: Record<string, unknown>) => answer(ref, args) }),
  useConvexConnectionState: () => ({ hasEverConnected: true, isWebSocketConnected: true }),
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
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, node)));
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
    partial: false, recountUnits: 4, counters: [], createdByLabel: "Ploy", startedAt: Date.UTC(2026, 11, 15, 2), lastActivityAt: Date.UTC(2026, 11, 15, 2),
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
  return render(createElement(CountSheet, { sessionId }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.queries.clear();
  mock.pages.clear();
  mock.mutations.clear();
  mock.picker = null;
  mock.push.mockReset();
  lineSeq = 0;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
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
    expect(mutation(api.commerce.stockCount.startCount)).toHaveBeenCalledWith(expect.objectContaining({ branchId, scope: { kind: "branch" }, blind: true }));
    expect(onClose).toHaveBeenCalled();
    expect(mock.push).toHaveBeenCalledWith("/admin/stock/counts/session_9");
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
});

describe("which lines take a count", () => {
  it("lets a counter count new stock while the round waits for review, and nothing else", async () => {
    const fresh = line("Toner", { addedAfterStart: true, newStockPending: true });
    const done = line("Shampoo", { status: "counted", countedQty: 4 });
    await showSheet(header({ state: "review", submittedAt: Date.UTC(2026, 11, 15, 7, 2), totals: { lines: 2, counted: 1, newStock: 1 } }), [fresh, done]);
    expect(box("Toner")).not.toBeNull();
    expect(box("Shampoo")).toBeNull();
    expect(text()).toContain("Sent for review at 14:02.");
    expect(text()).toContain("Not counted · new stock");
  });

  it("opens a recount on the lines sent back, keeps new stock countable and the rest read-only", async () => {
    const sentBack = line("Shampoo", { status: "recount", recountRound: 1 });
    const fresh = line("Toner", { addedAfterStart: true, newStockPending: true });
    const kept = line("Serum", { status: "counted", countedQty: 2 });
    await showSheet(header({ state: "recount", totals: { lines: 3, counted: 2, newStock: 1 } }), [sentBack, fresh, kept]);
    expect(button("Recount")!.getAttribute("aria-pressed")).toBe("true");
    expect(box("Shampoo")).not.toBeNull();
    expect(box("Toner")).not.toBeNull();
    expect(box("Serum")).toBeNull();
    expect(text()).toContain("New stock arrived after the count started: 1 not counted yet.");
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
    expect(sheet().textContent).toContain("The other 1 stay as they are.");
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
