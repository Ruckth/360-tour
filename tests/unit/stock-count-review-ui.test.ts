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
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CountSheet } from "@/components/stock/CountSheet";
import type { CountHeader, CountLine } from "@/components/stock/count-display";
import type { CountReview, CountReviewLine } from "@/components/stock/count-review";
import { StockCountsView } from "@/components/stock/StockCountsView";
import { askedAhead } from "../support/asked-ahead";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

/*
 * Stock › Counts › one round after it was sent: the lead's review (reasons, ticks, approver states, the
 * confirm step, posting and the posted summary), the counter's waiting view, the recount phone view,
 * the round's history and the Counts list cards. A counter's views never read or show system numbers.
 */

const branchId = "branch_1" as Id<"branches">;
const sessionId = "session_1" as Id<"stockCountSessions">;
type Args = Record<string, unknown>;
const mock = vi.hoisted(() => ({
  queries: new Map<string, (args: Record<string, unknown>) => unknown>(),
  pages: new Map<string, (args: Record<string, unknown>) => unknown[]>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  /** Every query a view asked for, by function name. */
  asked: [] as string[],
  /** Paged queries with more pages to load (CanLoadMore); the rest are Exhausted. */
  more: new Set<string>(),
  loadMore: vi.fn(),
  /** Like Convex, a page keeps its rows from one render to the next until the test answers with others. */
  kept: new Map<string, { from: unknown; rows: unknown[] }>(),
}));
const keptRows = (name: string, args: Args) => {
  const from = mock.pages.get(name);
  const key = `${name}:${JSON.stringify(args)}`;
  if (!mock.kept.has(key) || mock.kept.get(key)!.from !== from) mock.kept.set(key, { from, rows: from?.(args) ?? [] });
  return mock.kept.get(key)!.rows;
};

const answer = (ref: FunctionReference<"query">, args: Args) => {
  mock.asked.push(getFunctionName(ref));
  return mock.queries.get(getFunctionName(ref))?.(args);
};
// These tests press a sheet's button the moment it opens; the double-tap guard has its own tests.
vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
const ahead = askedAhead();
const client = { ...ahead.client, query: async (ref: FunctionReference<"query">, args: Args) => answer(ref, args) };
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: Args | "skip") => (args === "skip" ? undefined : answer(ref, args)),
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: Args }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => {
      try { return [key, answer(query, args)]; } catch (error) { return [key, error]; }
    })),
  // A page answer that throws fails the hook, as a refused paged query does.
  usePaginatedQuery: (ref: FunctionReference<"query">, args: Args | "skip") => {
    if (args !== "skip") mock.asked.push(getFunctionName(ref));
    return {
      results: args === "skip" ? [] : keptRows(getFunctionName(ref), args),
      status: args === "skip" ? "LoadingFirstPage" : mock.more.has(getFunctionName(ref)) ? "CanLoadMore" : "Exhausted",
      loadMore: mock.loadMore,
    };
  },
  useConvex: () => client,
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
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  crossesSecretBoundary: () => false,
}));
vi.mock("@/platform/link", async () => {
  const { createElement: h } = await import("react");
  return { default: ({ children, href, ...props }: { children: ReactNode; href: string }) => h("a", { href, ...props }, children) };
});

function mutation(ref: FunctionReference<"mutation">) {
  const name = getFunctionName(ref);
  if (!mock.mutations.has(name)) mock.mutations.set(name, vi.fn(async () => ({ revision: 9 })));
  return mock.mutations.get(name)!;
}
const query = (ref: FunctionReference<"query">, fn: (args: Args) => unknown) => mock.queries.set(getFunctionName(ref), fn);
const pages = (ref: FunctionReference<"query">, fn: (args: Args) => unknown[]) => mock.pages.set(getFunctionName(ref), fn);
const moreToLoad = (ref: FunctionReference<"query">) => mock.more.add(getFunctionName(ref));
const count = api.commerce.stockCount;

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node))));
const text = () => document.body.textContent ?? "";
const buttons = () => [...document.querySelectorAll("button")];
const button = (name: string | RegExp) => buttons().find((item) =>
  typeof name === "string" ? item.textContent?.trim() === name : name.test(item.textContent?.trim() ?? ""));
const click = (element: Element) => act(async () => (element as HTMLElement).click());
function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}
const row = (label: string) => document.querySelector(`[data-line-label="${label}"]`)!;
/** Any digit run that could be a system quantity of the test's lines (25, 23 and the rest). */
const SYSTEM_NUMBERS = /System at count|System \d|\b(25|48|47|80)\b/;

const sent = Date.UTC(2026, 11, 15, 7, 51);
function header(over: Record<string, unknown> = {}): CountHeader {
  return {
    _id: sessionId, state: "review", scope: { kind: "branch" }, scopeLabel: "Whole branch", blind: true, salesMode: "keep",
    partial: false, recountUnits: 4, recountRound: 0, counters: [], createdByLabel: "nok@example.com",
    startedAt: Date.UTC(2026, 11, 15, 7, 5), lastActivityAt: sent, submittedAt: sent, selfApproved: false,
    lineCapReached: false, prepareFailed: false, revision: 7, totals: { lines: 148, counted: 148, newStock: 0 }, recountForYou: null,
    permissions: { canCount: false, notCounter: false, canLead: true, canSend: false, canCancel: true, canAddItems: false },
    ...over,
  } as unknown as CountHeader;
}

function review(over: Record<string, unknown> = {}, totals: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): CountReview {
  return {
    _id: sessionId, state: "review", revision: 7, scope: { kind: "branch" }, scopeLabel: "Whole branch", blind: true, partial: false,
    recountUnits: 4, createdByLabel: "nok@example.com", startedAt: Date.UTC(2026, 11, 15, 7, 5), submittedAt: sent,
    totals: {
      lines: 148, counted: 148, changed: 3, overRule: 1, match: 145, short: { lines: 2, units: 6 }, over: { lines: 1, units: 20 },
      missingReasons: 0, newStock: 0, lotCodeTaken: 0, tooManyFoundLots: false,
      belowZero: { lines: 0, atLeast: false }, recountLines: { lines: 0, atLeast: false }, ...totals,
    },
    approval: { status: "ready", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 },
    posting: { posted: 0, skipped: 0, selfApproved: false, stopped: false, skipsLineOnRetry: false, fullCount: false, unlockedBlock: false },
    permissions: { canSendBack: true, canSetReasons: true, canApprove: true, canRetryPosting: false },
    ...over, ...extra,
  } as unknown as CountReview;
}

let lineSeq = 0;
function reviewLine(label: string, over: Record<string, unknown> = {}): CountReviewLine {
  lineSeq += 1;
  return {
    _id: `line_${lineSeq}`, variantId: `variant_${label}`, label, status: "counted", countedQty: 23, countedAt: sent - 600_000,
    countedByLabel: "nok@example.com", snapshotOnHand: 25, systemAtCount: 25, diff: -2, overRule: false, recountRound: 0, revision: 3,
    onHandNow: 25, afterPosting: 23, negativeAfterPosting: false, posted: false, ...over,
  } as unknown as CountReviewLine;
}

function sheetLine(label: string, over: Record<string, unknown> = {}): CountLine {
  lineSeq += 1;
  return {
    _id: `line_${lineSeq}`, variantId: `variant_${label}`, label, status: "counted", countedQty: 5, countedAt: sent - 600_000,
    recountRound: 0, revision: 1, canCount: false, countedByYou: false, ...over,
  } as unknown as CountLine;
}

const scrub = reviewLine("Coconut body scrub 250 ml", { lotId: "lot_1", lotCode: "L-0415" });
const singha = reviewLine("Singha 330 ml", { systemAtCount: 48, countedQty: 44, diff: -4, overRule: true, countedByLabel: "ben@example.com" });
const sheets = reviewLine("Disposable massage sheet", { systemAtCount: 80, countedQty: 100, diff: 20, overRule: true, reasonCode: "entry_error" });

function showReview(head: Record<string, unknown> = {}, rev: CountReview = review(), lines: CountReviewLine[] = [scrub, singha, sheets]) {
  query(count.countSession, () => header({ ...head }));
  query(count.countReview, () => rev);
  pages(count.countReviewLines, () => lines);
  return render(createElement(CountSheet, { sessionId }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.queries.clear();
  mock.pages.clear();
  mock.mutations.clear();
  mock.asked.length = 0;
  mock.more.clear();
  mock.kept.clear();
  mock.loadMore = vi.fn();
  query(count.countStartOptions, () => ({ bins: [], counters: [{ staffGrantId: "grant_ben", label: "Ben" }, { staffGrantId: "grant_nok", label: "Nok" }] }));
  // Nothing to ask about the date: the count was made this month.
  query(count.countDating, () => null);
  query(api.commerce.stock.access, () => ({ read: true, lead: true, blockUnlocked: false, countRecountUnits: 4, lastFullCountAt: null, canStartCount: true, canCount: true }));
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("review (lead)", () => {
  it("shows the units summary and the changed lines with their system numbers and the Over rule tag", async () => {
    await showReview();
    expect(text()).toContain("Review count · Koh Samui");
    const tiles = document.querySelector('[data-testid="count-review-tiles"]')!.textContent;
    expect(tiles).toContain("Match145");
    expect(tiles).toContain("Short2");
    expect(tiles).toContain("6 units short");
    expect(tiles).toContain("Over1");
    expect(tiles).toContain("20 units over");
    expect(tiles).not.toMatch(/฿/);
    expect(row("Singha 330 ml").textContent).toContain("Over rule");
    expect(row("Singha 330 ml").textContent).toMatch(/48.*44.*−4/);
    expect(row("Coconut body scrub 250 ml").textContent).toContain("L-0415");
    expect(text()).toContain("1 line is 4 units or more off (the recount rule).");
  });

  it("offers the reasons that fit each direction and asks for a note on Other", async () => {
    await showReview({}, review({}, { missingReasons: 2 }));
    expect(button("Approve and adjust stock")!.disabled).toBe(true);
    expect(button("2 without a reason")).toBeDefined();
    const short = row("Singha 330 ml");
    const over = row("Disposable massage sheet");
    const labels = (el: Element) => [...el.querySelectorAll("[data-reason]")].map((item) => item.textContent);
    expect(labels(short)).toEqual(["Damaged / lost", "Used, not recorded", "Expired, thrown away", "Entry error", "Other"]);
    expect(labels(over)).toEqual(["Found", "Entry error", "Other"]);
    expect(over.querySelector('[data-reason="entry_error"]')!.getAttribute("aria-pressed")).toBe("true");

    await click(short.querySelector('[data-reason="damaged"]')!);
    expect(mutation(count.setCountReasons)).toHaveBeenLastCalledWith({
      branchId, sessionId, entries: [{ lineId: singha._id, reasonCode: "damaged", expectedRevision: 3 }],
    });
    // Other waits for a note.
    await click(short.querySelector('[data-reason="other"]')!);
    expect(mutation(count.setCountReasons)).toHaveBeenCalledTimes(1);
    const note = short.querySelector<HTMLInputElement>('input[aria-label="Note for Singha 330 ml"]')!;
    await act(async () => type(note, "Bottles broken in the fridge"));
    await click(button(/Save note/)!);
    expect(mutation(count.setCountReasons)).toHaveBeenLastCalledWith({
      branchId, sessionId, entries: [{ lineId: singha._id, reasonCode: "other", note: "Bottles broken in the fridge", expectedRevision: 3 }],
    });
  });

  it("waits to approve while a line is ticked, and sends ticked lines back to a counter", async () => {
    await showReview();
    const approve = () => button("Approve and adjust stock")!;
    expect(approve().disabled).toBe(false);
    await click(row("Singha 330 ml").querySelector('input[type="checkbox"]')!);
    expect(approve().disabled).toBe(true);
    expect(text()).toContain("Choose a reason for the selected lines, send them back, or untick them.");
    await click(button("Send 1 line back for recount")!);
    expect(text()).toContain("Send back for recount?");
    expect(text()).toContain("still blind");
    await click(button("Send back")!);
    expect(mutation(count.sendBackForRecount)).toHaveBeenCalledWith({ branchId, sessionId, lineIds: [singha._id], expectedRevision: 7 });
    expect(approve().disabled).toBe(false);
  });

  describe("one reason for many lines", () => {
    const card = () => document.querySelector('[data-testid="count-bulk-reasons"]');
    const result = () => document.querySelector('[data-testid="count-bulk-result"]')?.textContent?.trim();
    const chip = (scope: string, reason: string, from: Element | null = card()) => from!.querySelector(`[role="group"][aria-label="${scope}"] [data-reason="${reason}"]`)!;
    const oil = reviewLine("Massage oil 1 L", { diff: -1, revision: 5 });
    const refusal = (code: string) => new ConvexError({ code, message: code });

    it("gives every line without one a reason in one tap, with nothing chosen beforehand", async () => {
      await showReview({}, review({}, { missingReasons: 3 }), [scrub, singha, oil]);
      expect(card()!.textContent).toContain("One reason for all 3 lines without one");
      expect(card()!.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
      expect(mutation(count.setCountReasons)).not.toHaveBeenCalled();
      await click(chip("Short · 3", "damaged"));
      expect(mutation(count.setCountReasons)).toHaveBeenCalledTimes(1);
      expect(mutation(count.setCountReasons)).toHaveBeenCalledWith({
        branchId, sessionId, entries: [scrub, singha, oil].map((line) => ({ lineId: line._id, reasonCode: "damaged", expectedRevision: line.revision })),
      });
      expect(result()).toBe("Reason saved for 3 lines.");
      expect(text()).not.toMatch(/Undo/);
    });

    it("splits short and over lines, and leaves a line that has its reason alone", async () => {
      const found = reviewLine("Bath salt 500 g", { diff: 2 });
      await showReview({}, review({}, { missingReasons: 3 }), [scrub, singha, found, sheets]);
      expect([...card()!.querySelectorAll('[role="group"]')].map((group) => [group.getAttribute("aria-label"), [...group.querySelectorAll("[data-reason]")].map((item) => item.textContent)])).toEqual([
        ["All 3", ["Entry error", "Other"]],
        ["Short · 2", ["Damaged / lost", "Used, not recorded", "Expired, thrown away"]],
        ["Over · 1", ["Found"]],
      ]);
      await click(chip("Short · 2", "unrecorded_use"));
      const sent = () => (mutation(count.setCountReasons).mock.lastCall![0] as { entries: { lineId: string }[] }).entries.map((entry) => entry.lineId);
      expect(sent()).toEqual([scrub._id, singha._id]);
      await click(chip("All 3", "entry_error"));
      expect(sent()).toEqual([scrub._id, singha._id, found._id]);
    });

    it("asks for the note on Other before it saves", async () => {
      await showReview({}, review({}, { missingReasons: 2 }), [scrub, singha]);
      await click(chip("Short · 2", "other"));
      expect(mutation(count.setCountReasons)).not.toHaveBeenCalled();
      const note = card()!.querySelector<HTMLInputElement>('input[aria-label="Note for Short · 2"]')!;
      await click(button("Save note")!);
      expect(card()!.textContent).toContain("Add a note");
      expect(mutation(count.setCountReasons)).not.toHaveBeenCalled();
      await act(async () => type(note, " Flood in the store "));
      await click(button("Save note")!);
      expect(mutation(count.setCountReasons)).toHaveBeenCalledWith(expect.objectContaining({
        entries: [scrub, singha].map((line) => expect.objectContaining({ lineId: line._id, reasonCode: "other", note: "Flood in the store" })),
      }));
    });

    it("gives the selected lines a reason from the bar, then lets the lead approve", async () => {
      await showReview();
      expect(card()).toBeNull();
      await click(row("Singha 330 ml").querySelector('input[type="checkbox"]')!);
      await click(row("Coconut body scrub 250 ml").querySelector('input[type="checkbox"]')!);
      await click(button("Choose a reason")!);
      const sheet = document.querySelector('[data-testid="count-bulk-sheet"]');
      expect(document.querySelector('[role="dialog"]')!.textContent).toContain("One reason for 2 selected lines");
      await click(chip("Short · 2", "expired", sheet));
      expect(mutation(count.setCountReasons)).toHaveBeenCalledWith(expect.objectContaining({
        entries: [scrub, singha].map((line) => expect.objectContaining({ lineId: line._id, reasonCode: "expired" })),
      }));
      expect(document.querySelector('[data-testid="count-bulk-sheet"]')).toBeNull();
      expect(document.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(0);
      expect(button("Approve and adjust stock")!.disabled).toBe(false);
    });

    it("says which ticked lines already have a reason before it is replaced, and never writes an unticked one", async () => {
      const note = { ...oil, reasonCode: "other" as const, note: "Broke in transit" };
      await showReview({}, review({}, { missingReasons: 2 }), [scrub, singha, note, sheets]);
      expect(card()!.textContent).not.toContain("will change");
      for (const label of ["Singha 330 ml", "Massage oil 1 L", "Disposable massage sheet"]) await click(row(label).querySelector('input[type="checkbox"]')!);
      const rowOf = (scope: string) => card()!.querySelector(`[role="group"][aria-label="${scope}"]`)!.textContent;
      // The sheets count over and the oil has its note: each row says what it would replace.
      expect(rowOf("All 3")).toContain("2 of 3 already have a reason and will change");
      expect(rowOf("Short · 2")).toContain("1 of 2 already has a reason and will change");
      expect(rowOf("Over · 1")).toContain("1 of 1 already has a reason and will change");
      await click(button("Choose a reason")!);
      const sheet = document.querySelector('[data-testid="count-bulk-sheet"]')!;
      expect(sheet.textContent).toContain("2 of 3 already have a reason and will change");
      expect(mutation(count.setCountReasons)).not.toHaveBeenCalled();
      await click(chip("All 3", "entry_error", sheet));
      expect((mutation(count.setCountReasons).mock.lastCall![0] as { entries: { lineId: string }[] }).entries.map((entry) => entry.lineId))
        .toEqual([singha._id, note._id, sheets._id]);
    });

    it("saves the others when a line changed meanwhile, keeps that one selected and says so", async () => {
      await showReview({}, review({}, { missingReasons: 3 }), [scrub, singha, oil]);
      mutation(count.setCountReasons).mockImplementation(async ({ entries }: { entries: { lineId: string }[] }) => {
        if (entries.some((entry) => entry.lineId === singha._id)) throw refusal("STALE_COUNT");
      });
      for (const label of ["Singha 330 ml", "Massage oil 1 L"]) await click(row(label).querySelector('input[type="checkbox"]')!);
      expect(card()!.textContent).toContain("One reason for 2 selected lines");
      await click(chip("Short · 2", "damaged"));
      expect(result()).toBe("Reason saved for 1 line. 1 line changed meanwhile. Check it, then choose its reason.");
      expect(row("Singha 330 ml").querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
      expect(row("Massage oil 1 L").querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
    });

    it("reaches the lines on pages not loaded yet", async () => {
      const later = [
        reviewLine("Towel", { diff: -1 }), reviewLine("Robe", { diff: 3 }), reviewLine("Slippers", { diff: -2, reasonCode: "damaged" }),
        reviewLine("Serum", { variantId: "serum", lotId: "l1", diff: -2 }), reviewLine("Serum", { variantId: "serum", lotId: "l2", diff: 2 }),
      ];
      moreToLoad(count.countReviewLines);
      await showReview({}, review({}, { missingReasons: 60 }), [scrub, singha]);
      query(count.countReviewLines, (args) => ((args.paginationOpts as { cursor: string | null }).cursor === null
        ? { page: [scrub, singha], isDone: false, continueCursor: "next" } : { page: later, isDone: true, continueCursor: "" }));
      expect(card()!.textContent).toContain("One reason for all 60 lines without one");
      await click(chip("Short", "damaged"));
      // Only short lines without a reason; the lots of one item that even out need none.
      expect((mutation(count.setCountReasons).mock.lastCall![0] as { entries: { lineId: string }[] }).entries.map((entry) => entry.lineId))
        .toEqual([scrub._id, singha._id, later[0]._id]);
    });

    it("says so when every line a reason would go to already has one", async () => {
      moreToLoad(count.countReviewLines);
      await showReview({}, review({}, { missingReasons: 1 }), [sheets]);
      query(count.countReviewLines, () => ({ page: [sheets, { ...scrub, reasonCode: "damaged" }, reviewLine("Robe", { diff: 3 })], isDone: true, continueCursor: "" }));
      await click(chip("Short", "expired"));
      expect(mutation(count.setCountReasons)).not.toHaveBeenCalled();
      expect(result()).toBe("None of those lines needed a reason.");
    });

    it("says why nothing was saved once the round left review", async () => {
      await showReview({}, review({}, { missingReasons: 2 }), [scrub, singha]);
      mutation(count.setCountReasons).mockRejectedValue(refusal("COUNT_NOT_IN_REVIEW"));
      await click(chip("Short · 2", "damaged"));
      expect(mutation(count.setCountReasons)).toHaveBeenCalledTimes(1);
      expect(result()).toBe(commerce.Commerce.stock.count.errors.notInReview);
    });

    it("isn't offered to someone who can't set reasons, nor for a single changed line", async () => {
      const rights = { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false };
      await showReview({}, review({ permissions: rights }, { missingReasons: 2 }), [scrub, singha]);
      expect(card()).toBeNull();
      await showReview({}, review({}, { missingReasons: 1 }), [scrub]);
      expect(card()).toBeNull();
    });
  });

  describe("to the next line without a reason", () => {
    const focused = () => document.activeElement?.getAttribute("data-line-label");
    const scroll = vi.fn();
    beforeEach(() => { scroll.mockReset(); HTMLElement.prototype.scrollIntoView = scroll; });

    it("goes down the list in the count's order, then round to the top", async () => {
      await showReview({}, review({}, { missingReasons: 2 }), [scrub, sheets, singha]);
      await click(button("2 without a reason")!);
      expect(focused()).toBe(scrub.label);
      await click(button("2 without a reason")!);
      expect(focused()).toBe(singha.label);
      await click(button("2 without a reason")!);
      expect(focused()).toBe(scrub.label);
      expect(scroll).toHaveBeenCalledWith({ block: "center" });
    });

    it("loads further pages until it finds one, and offers reasons for lines it hasn't loaded", async () => {
      moreToLoad(count.countReviewLines);
      await showReview({}, review({}, { missingReasons: 1 }), [sheets, { ...scrub, reasonCode: "damaged" }]);
      const card = document.querySelector('[data-testid="count-bulk-reasons"]')!;
      expect([...card.querySelectorAll('[role="group"]')].map((group) => group.getAttribute("aria-label"))).toEqual(["All", "Short", "Over"]);
      await click(button("1 without a reason")!);
      expect(mock.loadMore).toHaveBeenCalledWith(25);
      mock.more.clear();
      await showReview({}, review({}, { missingReasons: 1 }), [sheets, { ...scrub, reasonCode: "damaged" }, singha]);
      expect(focused()).toBe(singha.label);
    });

    it("doesn't stop at a lot line while later pages could still net it to zero", async () => {
      const lotA = reviewLine("Serum", { variantId: "serum", lotId: "l1", diff: -2 });
      const lotB = reviewLine("Serum", { variantId: "serum", lotId: "l2", diff: 2 });
      moreToLoad(count.countReviewLines);
      await showReview({}, review({}, { missingReasons: 1 }), [lotA]);
      await click(button("1 without a reason")!);
      expect(focused()).toBeNull();
      expect(mock.loadMore).toHaveBeenCalledWith(25);
      mock.more.clear();
      await showReview({}, review({}, { missingReasons: 1 }), [lotA, lotB, singha]);
      expect(focused()).toBe(singha.label);
    });

    it("is only words for someone who can't set reasons", async () => {
      const rights = { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false };
      await showReview({}, review({ permissions: rights }, { missingReasons: 2 }), [scrub, singha]);
      expect(button("2 without a reason")).toBeUndefined();
      expect(text()).toContain("Choose a reason for 2 lines before approving.");
    });
  });

  it("unticks: Approve opens again without sending anything back", async () => {
    await showReview();
    const tick = row("Singha 330 ml").querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await click(tick);
    await click(tick);
    expect(button("Approve and adjust stock")!.disabled).toBe(false);
    expect(mutation(count.sendBackForRecount)).not.toHaveBeenCalled();
  });

  it("confirms before approving, and approves with the round's revision and one operation key", async () => {
    await showReview();
    await click(button("Approve and adjust stock")!);
    expect(text()).toContain("Approve and adjust stock?");
    expect(text()).toContain("3 lines change. 145 match.");
    expect(text()).toContain("48 → 44");
    const confirm = [...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent === "Approve and adjust stock")!;
    await click(confirm);
    const call = mutation(count.approveCount).mock.calls[0][0] as Args;
    expect(call).toMatchObject({ branchId, sessionId, expectedRevision: 7 });
    expect(call.operationKey).toEqual(expect.any(String));
    expect(call).not.toHaveProperty("confirmSelfApproval");
    expect(call).not.toHaveProperty("asPartial");
  });

  describe("a count made in an earlier month", () => {
    const december = { month: "2026-12", closed: false, checked: 3, today: 0, more: false };
    const confirm = () => [...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent === "Approve and adjust stock")! as HTMLButtonElement;
    async function open(dating: unknown) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.parse("2027-01-05T03:00:00Z"));
      query(count.countDating, () => dating);
      await showReview({}, { ...review(), startedAt: Date.parse("2026-12-29T03:00:00Z") });
      await click(button("Approve and adjust stock")!);
    }
    const sent = () => mutation(count.approveCount).mock.calls[0][0] as Args;
    afterEach(() => { vi.useRealTimers(); });

    it("asks which month it counts in, with the month it was counted already chosen", async () => {
      await open({ ...december, today: 1 });
      expect(text()).toContain("Count it in");
      expect(text()).toContain("December 2026, dated the day it was counted");
      expect(text()).toContain("January 2027, dated today (5 Jan)");
      expect(text()).toContain("1 item changed since it was counted and is dated today.");
      await click(confirm());
      expect(sent()).toMatchObject({ dateAsCounted: true });
    });

    it("dates it today when the lead chooses this month", async () => {
      await open(december);
      await click([...document.querySelectorAll('input[name="count-date"]')][1]);
      await click(confirm());
      expect(sent()).not.toHaveProperty("dateAsCounted");
    });

    it.each([
      ["closed", { ...december, closed: true, checked: 0 }, "December 2026 is closed, so this count is dated today, 5 Jan."],
      ["changed since", { ...december, today: 3 }, "Stock changed since this count, so it is dated today, 5 Jan."],
    ])("only says the date when the month is %s", async (_why, dating, sentence) => {
      await open(dating);
      expect(text()).toContain(sentence);
      expect(document.querySelector('input[name="count-date"]')).toBeNull();
      await click(confirm());
      expect(sent()).not.toHaveProperty("dateAsCounted");
    });

    it("waits for the date before it can approve", async () => {
      await open(undefined);
      expect(confirm().disabled).toBe(true);
    });
  });

  it("approves a whole-branch round with uncounted new stock only as partial", async () => {
    await showReview({}, review({}, { newStock: 2 }));
    expect(text()).toContain("2 items got stock after the count started.");
    await click(button("Approve and adjust stock")!);
    await click(button("Approve as partial")!);
    expect(mutation(count.approveCount).mock.calls[0][0]).toMatchObject({ asPartial: true });
  });

  it("says when another lead must approve", async () => {
    await showReview({}, review({ approval: { status: "anotherLead", selfApproval: true, counted: { lines: 81, atLeast: false }, activeLeads: 2 }, permissions: { canSendBack: true, canSetReasons: true, canApprove: false, canRetryPosting: false } }));
    expect(text()).toContain("You counted 81 items in this count, so another lead must approve it.");
    expect(button("Approve and adjust stock")!.disabled).toBe(true);
    // Sending back and reasons stay open.
    expect(row("Singha 330 ml").querySelector('input[type="checkbox"]')).not.toBeNull();
  });

  it("says when only the owner can approve", async () => {
    await showReview({}, review({ approval: { status: "ownerOnly", selfApproval: true, counted: { lines: 3, atLeast: false }, activeLeads: 2 }, permissions: { canSendBack: true, canSetReasons: true, canApprove: false, canRetryPosting: false } }));
    expect(text()).toContain("Every lead here counted in this count, so only the owner can approve it.");
    expect(button("Approve and adjust stock")!.disabled).toBe(true);
  });

  it("lets the only lead approve their own count as self-approved, after a warning", async () => {
    await showReview({}, review({ approval: { status: "confirmSelfApproval", selfApproval: true, counted: { lines: 12, atLeast: false }, activeLeads: 1 } }));
    expect(text()).toContain("You're the only stock lead at Koh Samui, and you counted in this round.");
    await click(button("Approve as self-approved")!);
    const confirm = [...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent === "Approve as self-approved")!;
    await click(confirm);
    expect(mutation(count.approveCount).mock.calls[0][0]).toMatchObject({ confirmSelfApproval: true });
  });

  it("refuses approval on a found lot whose code is taken, with the way out", async () => {
    await showReview({}, review({}, { lotCodeTaken: 1 }));
    expect(text()).toContain("A found lot uses a code that already exists with another expiry, so it can't be added. Send it back and count it as 0, then count those units in a new round.");
    expect(button("Approve and adjust stock")!.disabled).toBe(true);
  });

  it("warns about a line that would end below 0, and can tick it to send back", async () => {
    const water = reviewLine("Coconut water 330 ml", { systemAtCount: 4, countedQty: 0, diff: -4, onHandNow: 3, afterPosting: -1, negativeAfterPosting: true });
    await showReview({}, review({}, { belowZero: { lines: 1, atLeast: false } }), [water, scrub]);
    const card = document.querySelector('[data-testid="count-negative"]')!;
    expect(card.textContent).toContain("1 line will be below 0 after posting.");
    expect(card.textContent).toContain("Coconut water 330 ml will be -1 after posting.");
    expect(card.textContent).toContain("Posting goes ahead and marks the item Needs recount.");
    expect(card.textContent).not.toContain("Among the lines loaded");
    await click([...card.querySelectorAll("button")].find((item) => item.textContent === "Send back for recount")!);
    expect(row("Coconut water 330 ml").querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
    expect(button("Approve and adjust stock")!.disabled).toBe(true);
  });

  it("warns from the server's count of lines below 0, not only the lines loaded, and keeps the count on request", async () => {
    // No below-0 line on the loaded page; the review header still counts them.
    await showReview({}, review({}, { belowZero: { lines: 15, atLeast: true } }), [scrub]);
    const card = () => document.querySelector('[data-testid="count-negative"]');
    expect(card()!.textContent).toContain("15 or more lines will be below 0 after posting.");
    expect(card()!.textContent).toContain("Load more lines to see the rest; each is marked in the table.");
    expect([...card()!.querySelectorAll("button")].map((item) => item.textContent)).toEqual(["Keep the count"]);
    await click(button("Keep the count")!);
    expect(card()).toBeNull();
    expect(button("Approve and adjust stock")!.disabled).toBe(false);
  });

  it("lists sales made during the count, each before or after its line was counted", async () => {
    pages(count.countSalesWindow, () => [
      { _id: "m1", variantId: "variant_Singha 330 ml", itemLabel: "Singha 330 ml", kind: "sale", delta: -1, createdAt: sent - 300_000, counted: "beforeSale" },
      { _id: "m2", variantId: "variant_Kettle chips", itemLabel: "Kettle chips 50 g", kind: "sale", delta: -2, createdAt: sent - 900_000, counted: "afterSale" },
    ]);
    await showReview();
    await click(button("See sales during the count")!);
    const sheet = document.querySelector('[data-testid="count-sales"]')!.textContent;
    expect(sheet).toContain("Singha 330 ml");
    expect(sheet).toContain("Counted before this sale");
    expect(sheet).toContain("Counted after this sale");
  });

  it("shows a recount with whom each line is, and lets the lead count them", async () => {
    pages(count.countLines, (args) => (args.status === "recount"
      ? [sheetLine("Singha 330 ml", { status: "recount", recountAssignee: "grant_ben", recountRound: 1, canCount: true })] : []));
    moreToLoad(count.countLines);
    await showReview({ state: "recount", recountRound: 1 }, review({ state: "recount", approval: { status: "closed", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 }, permissions: { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false } }, { recountLines: { lines: 30, atLeast: false } }));
    const panel = document.querySelector('[data-testid="count-recount"]')!.textContent;
    // The title counts every line the recount waits on, not the page loaded.
    expect(panel).toContain("Recount · 30 lines");
    expect(panel).toContain("Singha 330 ml");
    expect(panel).toContain("With Ben");
    expect(button("Approve and adjust stock")!.disabled).toBe(true);
    expect(text()).toContain("Approve opens again when the recount comes back.");
  });

  it("names the lot of units returned before lot tracking as not identified, and a found lot as found", async () => {
    const placeholder = { lotId: "lot_9", lotCode: "Pre-tracking stock (verify lot)", unidentified: true };
    pages(count.countLines, (args) => (args.status === "recount" ? [
      sheetLine("Serum", { status: "recount", recountRound: 1, ...placeholder }),
      sheetLine("Oil", { status: "recount", recountRound: 1, foundLot: { code: "L-0440", expiresAt: sent }, lotCode: "L-0440" }),
    ] : []));
    await showReview({ state: "recount", recountRound: 1 }, review({ state: "recount", approval: { status: "closed", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 }, permissions: { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false } }, { recountLines: { lines: 2, atLeast: false } }), [reviewLine("Serum", placeholder)]);
    const panel = document.querySelector('[data-testid="count-recount"]')!.textContent;
    expect(panel).toContain("Serum · Lot not identified");
    expect(panel).toContain("Oil · found lot L-0440");
    expect(row("Serum").textContent).toContain("Lot not identified");
    expect(text()).not.toContain("Pre-tracking");
  });

  it("drops the ticks once the round leaves review, and offers no send-back outside review", async () => {
    pages(count.countLines, () => []);
    await showReview();
    await click(row("Singha 330 ml").querySelector('input[type="checkbox"]')!);
    expect(button("Send 1 line back for recount")).toBeDefined();
    // Another lead sent lines back meanwhile: the server takes no send-back in a recount.
    await showReview({ state: "recount", recountRound: 1 }, review({ state: "recount", approval: { status: "closed", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 }, permissions: { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false } }));
    expect(button(/line back for recount/)).toBeUndefined();
    // The recount came back: the earlier ticks don't come back with it.
    await showReview({ recountRound: 1 }, review());
    expect(button(/line back for recount/)).toBeUndefined();
    expect(row("Singha 330 ml").querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
    expect(button("Approve and adjust stock")!.disabled).toBe(false);
  });

  it("claims no changes and no sales only once every page has loaded", async () => {
    moreToLoad(count.countReviewLines);
    moreToLoad(count.countSalesWindow);
    pages(count.countSalesWindow, () => []);
    await showReview({}, review(), []);
    expect(text()).not.toContain("Every counted line matches the system.");
    await click(button("See sales during the count")!);
    expect(document.querySelector('[data-testid="count-sales"]')!.textContent).not.toContain("No sales or room bills");
  });

  it("warns the owner who counted that approving stores the round as self-approved", async () => {
    await showReview({}, review({ approval: { status: "ready", selfApproval: true, counted: { lines: 4, atLeast: false }, activeLeads: 2 } }));
    const note = "You counted in this round, so approving it will show it as self-approved in the history.";
    expect(text()).toContain(note);
    await click(button("Approve and adjust stock")!);
    expect(document.querySelector('[data-testid="count-approve"]')!.textContent).toContain(note);
  });

  it("says only the owner can approve when the server refuses for that reason", async () => {
    await showReview();
    mutation(count.approveCount).mockRejectedValueOnce(new ConvexError({ code: "COUNT_APPROVER_COUNTED", message: "x", items: 3, approver: "owner" }));
    await click(button("Approve and adjust stock")!);
    await click([...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent === "Approve and adjust stock")!);
    expect(document.querySelector('[data-testid="count-approve"]')!.textContent).toContain("Every lead here counted in this count, so only the owner can approve it.");
    expect(text()).not.toContain("You counted in this count, so another lead must approve it.");
  });

  it("moves focus to the recount after sending lines back", async () => {
    pages(count.countLines, () => []);
    await showReview();
    await click(row("Singha 330 ml").querySelector('input[type="checkbox"]')!);
    await click(button("Send 1 line back for recount")!);
    await click(button("Send back")!);
    await showReview({ state: "recount", recountRound: 1 }, review({ state: "recount", approval: { status: "closed", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 }, permissions: { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false } }, { recountLines: { lines: 1, atLeast: false } }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(document.activeElement).toBe(document.querySelector('[data-testid="count-recount"]'));
  });

  it("moves focus to the posting status after approving", async () => {
    await showReview();
    await click(button("Approve and adjust stock")!);
    await click([...document.querySelectorAll('[role="dialog"] button')].find((item) => item.textContent === "Approve and adjust stock")!);
    await showReview({ state: "posting" }, review({ state: "posting", approval: { status: "closed", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 }, posting: { posted: 0, skipped: 0, selfApproved: false, stopped: false, skipsLineOnRetry: false, fullCount: false, unlockedBlock: false }, permissions: { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false } }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(document.activeElement).toBe(document.querySelector('[data-testid="count-posting"]'));
  });
});

describe("posting and the posted summary", () => {
  const posting = (posting: Record<string, unknown>, canRetryPosting = false) => review({
    state: "posting", approval: { status: "closed", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 },
    posting: { posted: 3, skipped: 0, selfApproved: false, stopped: false, skipsLineOnRetry: false, fullCount: false, approvedByLabel: "ploy@example.com", approvedAt: sent, ...posting },
    permissions: { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting },
  });

  it("shows progress while posting, and no Retry", async () => {
    await showReview({ state: "posting" }, posting({}));
    expect(text()).toContain("3 lines posted so far. You can leave this page.");
    expect(button(/Retry/)).toBeUndefined();
  });

  it("offers Retry when posting stopped", async () => {
    await showReview({ state: "posting" }, posting({ stopped: true }, true));
    expect(text()).toContain("Posting stopped");
    expect(text()).not.toContain("skips that line");
    await click(button("Retry")!);
    expect(mutation(count.retryCountPosting)).toHaveBeenCalledWith({ branchId, sessionId });
  });

  it("says before the click that the retry will skip a line, and that Block stays locked", async () => {
    await showReview({ state: "posting" }, posting({ stopped: true, skipsLineOnRetry: true }, true));
    expect(text()).toContain("Retry skips that line and leaves its item for a recount, so this count won't count as a full count for Block mode.");
    mutation(count.retryCountPosting).mockRejectedValueOnce(new ConvexError({ code: "COUNT_STILL_POSTING", message: "still" }));
    await click(button("Retry and skip that line")!);
    expect(text()).toContain("This count is still posting. Reload in a moment to see it.");
  });

  const posted = (postingOver: Record<string, unknown>, head: Record<string, unknown> = {}) => {
    query(count.countSession, () => header({ state: "posted", selfApproved: false, ...head }));
    query(count.countReview, () => review({
      state: "posted", approval: { status: "closed", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 },
      posting: { posted: 8, skipped: 0, selfApproved: false, stopped: false, skipsLineOnRetry: false, approvedByLabel: "ploy@example.com", approvedAt: sent, postedAt: sent, ...postingOver },
      permissions: { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false },
    }, {}, { partial: head.partial ?? false }));
    pages(count.countPostingNotes, () => []);
    pages(api.settings.recordHistory.list, () => []);
    pages(count.countPostedChanges, () => []);
    return render(createElement(CountSheet, { sessionId }));
  };

  it("says a full count unlocked Block mode", async () => {
    await posted({ fullCount: true, unlockedBlock: true });
    expect(text()).toContain("Count posted");
    expect(text()).toContain("Koh Samui is fully counted");
    expect(text()).toContain("Block mode is now available in Stock settings.");
  });

  it("says a later full count fully counted the branch, without claiming it unlocked Block", async () => {
    await posted({ fullCount: true, unlockedBlock: false });
    expect(text()).toContain("Koh Samui is fully counted (");
    expect(text()).not.toContain("Block mode is now available");
  });

  it("announces the posted round from a live region that was there while it posted", async () => {
    await showReview({ state: "posting" }, posting({}));
    const region = document.querySelector('[data-testid="count-announce"]');
    expect(region).not.toBeNull();
    expect(region!.textContent).toBe("");
    await posted({ fullCount: false });
    expect(document.querySelector('[data-testid="count-announce"]')).toBe(region);
    expect(region!.textContent).toBe("Count posted");
  });

  it("says skipped lines keep Block locked, and never that Block is available", async () => {
    await posted({ fullCount: false, skipped: 2 });
    expect(text()).toContain("2 lines were skipped and left for a recount.");
    expect(text()).toContain("Block mode stays locked until a whole-branch count posts with nothing skipped.");
    expect(text()).not.toContain("Block mode is now available");
  });

  it("says a partial count doesn't count for Block mode", async () => {
    await posted({ fullCount: false }, { partial: true });
    expect(text()).toContain("This was a partial count, so it doesn't count as a full count for Block mode.");
    expect(text()).not.toContain("Block mode is now available");
  });
});

describe("a counter's views", () => {
  const receiver = { canCount: false, notCounter: false, canLead: false, canSend: false, canCancel: false, canAddItems: false };

  it("waits for approval showing only the counter's own counts, never system numbers", async () => {
    query(count.countSession, () => header({ permissions: receiver }));
    const all = [
      sheetLine("Lemongrass massage oil 1 L", { countedQty: 5, countedByYou: true }),
      sheetLine("Shampoo amenity 30 ml", { countedQty: 230, countedByYou: true }),
      sheetLine("Singha 330 ml", { countedQty: 44, countedByYou: false }),
    ];
    // The server lists only the counter's own counts.
    pages(count.countLines, (args) => (args.mine ? all.filter((line) => line.countedByYou) : all));
    query(count.countReview, () => { throw new Error("a counter never reads the review"); });
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("Waiting for a lead to approve. You'll see the result here.");
    expect(text()).toContain("Lemongrass massage oil 1 L");
    expect(text()).toContain("230");
    expect(text()).not.toContain("Singha 330 ml");
    expect(text()).not.toMatch(SYSTEM_NUMBERS);
    expect(mock.asked).not.toContain(getFunctionName(count.countReview));
    expect(mock.asked).not.toContain(getFunctionName(count.countReviewLines));
  });

  it("lists a counter's own counts from the server, not from a page of everyone's", async () => {
    query(count.countSession, () => header({ permissions: receiver }));
    pages(count.countLines, (args) => (args.mine
      ? [sheetLine("Lemongrass massage oil 1 L", { countedQty: 5, countedByYou: true })]
      : [sheetLine("Singha 330 ml", { countedQty: 44, countedByYou: false })]));
    moreToLoad(count.countLines);
    await render(createElement(CountSheet, { sessionId }));
    const own = document.querySelector('[data-testid="count-own"]')!.textContent;
    expect(own).toContain("Lemongrass massage oil 1 L");
    expect(own).not.toContain("Singha 330 ml");
  });

  it("says a counter has no counts only once every page has loaded", async () => {
    query(count.countSession, () => header({ permissions: receiver }));
    pages(count.countLines, () => []);
    moreToLoad(count.countLines);
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).not.toContain("You haven't counted any items in this round.");
  });

  it("shows a counter the posted round of a blind count without numbers: no changes, no payloads", async () => {
    query(count.countSession, () => header({ state: "posted", permissions: receiver }));
    pages(count.countLines, () => [sheetLine("Lemongrass massage oil 1 L", { countedQty: 5, countedByYou: true })]);
    pages(api.settings.recordHistory.list, () => [
      { _id: "h2", kind: "count_approved", actor: "ploy@example.com", recordedAt: sent + 60_000 },
      { _id: "h1", kind: "count_started", actor: "nok@example.com", recordedAt: sent - 3_600_000 },
    ]);
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("Approved by ploy@example.com");
    expect(text()).toContain("Started by nok@example.com");
    expect(text()).toContain("Your counts");
    expect(text()).not.toMatch(SYSTEM_NUMBERS);
    expect(mock.asked).not.toContain(getFunctionName(count.countReview));
    expect(mock.asked).not.toContain(getFunctionName(count.countPostedChanges));
    expect(mock.asked).not.toContain(getFunctionName(api.commerce.stock.sourceActivity));
  });

  it("shows a cancelled round's reason and who cancelled it", async () => {
    query(count.countSession, () => header({ state: "cancelled", cancelReason: "Started by mistake", submittedAt: undefined, permissions: receiver, totals: { lines: 12, counted: 4, newStock: 0 } }));
    pages(count.countLines, () => []);
    pages(api.settings.recordHistory.list, () => [{ _id: "h1", kind: "count_cancelled", actor: "ploy@example.com", recordedAt: sent, reason: "Started by mistake" }]);
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("“Started by mistake”");
    expect(text()).toContain("Cancelled by ploy@example.com");
    expect(text()).toContain("4 of 12 had been counted.");
  });

  it("opens a recount on only the lines this counter may count, others hidden", async () => {
    query(count.countSession, () => header({ state: "recount", recountRound: 1, permissions: { ...receiver, canCount: true, canSend: true } }));
    const mine = sheetLine("Singha 330 ml", { status: "recount", recountRound: 1, countedQty: undefined, canCount: true });
    const theirs = sheetLine("Shampoo amenity 30 ml", { status: "recount", recountRound: 1, countedQty: undefined, canCount: false });
    pages(count.countLines, () => [mine, theirs]);
    query(count.countItemLines, () => []);
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("Recount · Koh Samui");
    expect(document.querySelector('input[aria-label="Count of Singha 330 ml"]')).not.toBeNull();
    expect(text()).not.toContain("Shampoo amenity 30 ml");
    expect(text()).toContain("Lines sent back to another counter aren't shown here.");
    expect(text()).not.toMatch(SYSTEM_NUMBERS);
  });

  it("tells a counter with nothing to recount that the lines went to someone else", async () => {
    query(count.countSession, () => header({ state: "recount", recountRound: 1, permissions: { ...receiver, canCount: true, canSend: true } }));
    pages(count.countLines, () => [sheetLine("Shampoo amenity 30 ml", { status: "recount", recountRound: 1, countedQty: undefined, canCount: false })]);
    query(count.countItemLines, () => []);
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("The lines in this recount went to another counter. There's nothing for you to recount.");
    expect(document.querySelector("input[data-count-entry]")).toBeNull();
  });
});

describe("history (lead)", () => {
  it("lists the timeline and the posted changes, each linking to Activity", async () => {
    query(count.countSession, () => header({ state: "posted", selfApproved: true }));
    query(count.countReview, () => review({ state: "posted", posting: { posted: 1, skipped: 0, selfApproved: true, stopped: false, skipsLineOnRetry: false, fullCount: false, approvedByLabel: "ploy@example.com", approvedAt: sent, postedAt: sent }, approval: { status: "closed", selfApproval: true, counted: { lines: 2, atLeast: false }, activeLeads: 1 }, permissions: { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false } }, {}, { scope: { kind: "items" } }));
    pages(count.countReviewLines, () => []);
    pages(api.settings.recordHistory.list, () => [
      { _id: "h3", kind: "count_approved", actor: "ploy@example.com", recordedAt: sent + 60_000, after: { selfApproved: true, partial: false, changed: 1 } },
      { _id: "h2", kind: "count_sent_back", actor: "ploy@example.com", recordedAt: sent + 30_000, after: { lines: 1, assigned: true } },
      { _id: "h1", kind: "count_sent", actor: "nok@example.com", recordedAt: sent, after: { counted: 12, lines: 12 } },
    ]);
    pages(count.countPostingNotes, () => []);
    pages(count.countPostedChanges, () => [
      { _id: "mv1", variantId: "variant_singha", itemLabel: "Singha 330 ml", delta: -1, reasonCode: "damaged", createdAt: sent + 61_000 },
    ]);
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("Self-approved");
    expect(text()).toContain("Approved by ploy@example.com · self-approved · 1 line changes");
    expect(text()).toContain("ploy@example.com sent 1 line back for a recount");
    expect(text()).toContain("Sent for review by nok@example.com · 12 of 12 counted");
    const link = document.querySelector<HTMLAnchorElement>('a[href="/admin/stock/activity?movementId=mv1"]');
    expect(link).not.toBeNull();
    expect(document.querySelector('[data-testid="count-changes"]')!.textContent).toMatch(/Singha 330 ml.*−1.*Damaged \/ lost/);
  });
});

describe("history (owner and leads)", () => {
  const postedReview = (posting: Record<string, unknown> = {}) => review({
    state: "posted", approval: { status: "closed", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 },
    posting: { posted: 3, skipped: 0, selfApproved: false, stopped: false, skipsLineOnRetry: false, fullCount: false, unlockedBlock: false, approvedByLabel: "ploy@example.com", approvedAt: sent, postedAt: sent, ...posting },
    permissions: { canSendBack: false, canSetReasons: false, canApprove: false, canRetryPosting: false },
  });

  it("opens a posted round for the owner, who holds no stock grant, with each zero move named", async () => {
    query(count.countSession, () => header({ state: "posted" }));
    query(count.countReview, () => postedReview());
    pages(api.settings.recordHistory.list, () => []);
    pages(count.countPostingNotes, () => []);
    // Activity refuses the owner: the round's changes come from the round.
    pages(api.commerce.stock.sourceActivity, () => { throw new ConvexError({ code: "STOCK_FORBIDDEN", message: "x" }); });
    pages(count.countPostedChanges, () => [
      { _id: "mv3", variantId: "variant_oil", itemLabel: "Lemongrass massage oil 1 L", delta: 0, recount: "cleared", createdAt: sent },
      { _id: "mv2", variantId: "variant_balm", itemLabel: "Tiger balm", delta: 0, recount: "marked", createdAt: sent },
      { _id: "mv1", variantId: "variant_robe", itemLabel: "Bath robe", delta: -1, reasonCode: "damaged", createdAt: sent },
    ]);
    await render(createElement(CountSheet, { sessionId }));
    const changes = document.querySelector('[data-testid="count-changes"]')!.textContent;
    expect(changes).toMatch(/Lemongrass massage oil 1 L.*Needs recount cleared/);
    expect(changes).toMatch(/Tiger balm.*Marked for recount/);
    expect(changes).toMatch(/Bath robe.*−1.*Damaged \/ lost/);
    expect(changes).not.toContain("No reason");
    expect(mock.asked).toContain(getFunctionName(count.countPostedChanges));
  });

  it("lists every line posting skipped, an unchanged one too", async () => {
    query(count.countSession, () => header({ state: "posted" }));
    query(count.countReview, () => postedReview({ skipped: 1 }));
    pages(api.settings.recordHistory.list, () => []);
    pages(count.countPostedChanges, () => []);
    pages(count.countReviewLines, () => []);
    pages(count.countPostingNotes, () => [reviewLine("Lemongrass massage oil 1 L", { diff: 0, countedQty: 25, postSkip: "item_missing" })]);
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("Lines posting skipped or changed");
    expect(text()).toContain("This item no longer exists.");
  });

  it("claims nothing happened or nothing moved only once every page has loaded", async () => {
    query(count.countSession, () => header({ state: "posted" }));
    query(count.countReview, () => postedReview());
    pages(api.settings.recordHistory.list, () => []);
    pages(count.countPostedChanges, () => []);
    pages(count.countPostingNotes, () => []);
    moreToLoad(api.settings.recordHistory.list);
    moreToLoad(count.countPostedChanges);
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).not.toContain("Nothing recorded yet.");
    expect(text()).not.toContain("No stock moved: every line matched.");
  });

  it("reads no review for a cancelled round", async () => {
    query(count.countSession, () => header({ state: "cancelled", cancelReason: "Started by mistake" }));
    query(count.countReview, () => { throw new Error("a cancelled round shows no review"); });
    pages(api.settings.recordHistory.list, () => []);
    await render(createElement(CountSheet, { sessionId }));
    expect(text()).toContain("Started by mistake");
    expect(mock.asked).not.toContain(getFunctionName(count.countReview));
  });
});

describe("Counts list cards", () => {
  const listRow = (state: string) => ({
    _id: sessionId, state, scope: { kind: "branch" }, scopeLabel: "Whole branch", blind: true, salesMode: "keep", partial: false, selfApproved: false,
    startedAt: sent - 3_600_000, lastActivityAt: sent, submittedAt: sent, createdByLabel: "nok@example.com", totals: { lines: 148, counted: 148 },
  });

  it("tells a lead who can approve that a count is waiting", async () => {
    pages(count.listCounts, () => [listRow("review")]);
    query(count.countApproval, () => ({ canApprove: true }));
    await render(createElement(StockCountsView));
    const card = document.querySelector('[data-testid="count-card-approve"]')!;
    expect(card.textContent).toContain("1 count waiting for your approval");
    // On top, once, with one button: no row or reminder about the same round under it.
    expect([...document.querySelectorAll(`a[href="/admin/stock/counts/${sessionId}"]`)].map((item) => item.textContent)).toEqual(["Review"]);
    expect(card.contains(document.querySelector(`a[href="/admin/stock/counts/${sessionId}"]`))).toBe(true);
    expect(document.querySelector('[data-testid="stock-counts"]')!.children[1]).toBe(card);
    expect(document.querySelector('[data-testid="count-card-stale"]')).toBeNull();
    expect(text()).not.toContain("Open count");
  });

  it("says nothing to a lead who can't approve it", async () => {
    pages(count.listCounts, () => [listRow("review")]);
    query(count.countApproval, () => ({ canApprove: false }));
    await render(createElement(StockCountsView));
    expect(mock.asked).toContain(getFunctionName(count.countApproval));
    expect(document.querySelector('[data-testid="count-card-approve"]')).toBeNull();
    expect(text()).toContain("Open count");
  });

  it("tells a counter a recount is with them, and not one sent to someone else", async () => {
    query(api.commerce.stock.access, () => ({ read: true, lead: false, blockUnlocked: false, countRecountUnits: 4, lastFullCountAt: null, canStartCount: false, canCount: true }));
    pages(count.listCounts, () => [listRow("recount")]);
    // The first page of recount lines holds none of theirs; the round's header counts them all.
    pages(count.countLines, () => [sheetLine("Singha 330 ml", { status: "recount", recountRound: 1, canCount: false })]);
    moreToLoad(count.countLines);
    query(count.countSession, () => header({ state: "recount", recountRound: 1, recountForYou: { lines: 3, atLeast: false } }));
    await render(createElement(StockCountsView));
    const card = () => document.querySelector('[data-testid="count-card-recount"]');
    expect(card()!.textContent).toContain("Recount with you");
    expect(card()!.textContent).toContain("3 lines were sent back for you to count again.");
    expect(mock.asked).not.toContain(getFunctionName(count.countApproval));

    query(count.countSession, () => header({ state: "recount", recountRound: 1, recountForYou: { lines: 0, atLeast: false } }));
    await render(createElement(StockCountsView));
    expect(card()).toBeNull();
  });
});
