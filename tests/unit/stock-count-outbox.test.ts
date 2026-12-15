// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, useEffect, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider, createTranslator } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commerce from "../../messages/commerce/en.json";
import type { CountHeader } from "@/components/stock/count-display";
import type { CountCopy } from "@/components/stock/count-errors";
import { clearOutbox, loadOutbox, saveOutbox } from "@/components/stock/count-outbox";
import { SendForReviewSheet } from "@/components/stock/SendForReviewSheet";
import { useCountAutosave, type CountAutosave } from "@/components/stock/use-count-autosave";

/*
 * The count sheet's outbox: counts typed on the phone are kept in its storage until the server answers
 * for their key, go out in order whenever the phone is connected, and come back after a reload.
 */

const branchId = "branch_1" as Id<"branches">;
let sessionId = "session_1" as Id<"stockCountSessions">;
// Without a staff provider the admin's view has no email; the outbox falls back to one key for it.
const stored = () => loadOutbox(sessionId, null);

const mock = vi.hoisted(() => ({ mutations: new Map<string, ReturnType<typeof vi.fn>>(), query: null as unknown as ReturnType<typeof vi.fn> }));
vi.mock("convex/react", () => ({
  useMutation: (ref: FunctionReference<"mutation">) => mutation(ref),
  useConvex: () => ({ query: mock.query }),
  useConvexConnectionState: () => ({ hasEverConnected: true, isWebSocketConnected: true }),
}));
function mutation(ref: FunctionReference<"mutation">) {
  const name = getFunctionName(ref);
  if (!mock.mutations.has(name)) mock.mutations.set(name, vi.fn());
  return mock.mutations.get(name)!;
}
const saveCounts = () => mutation(api.commerce.stockCount.saveCounts);

type Entry = { lineId: string; quantity: number; mode: string; clientKey: string; expectedRevision: number; matchSystem?: boolean };
const line = (id: string, revision = 0) => ({ _id: id as Id<"stockCountLines">, revision });

let online = true;
const goOffline = () => act(async () => { online = false; window.dispatchEvent(new Event("offline")); });
const goOnline = () => act(async () => { online = true; window.dispatchEvent(new Event("online")); });
const wait = (ms = 1000) => act(async () => { vi.advanceTimersByTime(ms); });

/**
 * A server that keeps a revision per line and the result of every key, like saveCounts: a replayed key
 * returns its stored result, a stale revision comes back as a conflict. `mode` decides what the phone
 * hears: the answer, nothing (`lose`: the save landed, the answer was lost), or an error before it landed.
 * `calls` are the batches it received; a page being torn down (`gone`) reaches nothing.
 */
function fakeServer() {
  const rows = new Map<string, { rev: number; qty: number | null }>();
  const results = new Map<string, unknown>();
  const applied: { lineId: string; quantity: number; key: string; matchSystem?: boolean }[] = [];
  const calls: Entry[][] = [];
  const held: (() => void)[] = [];
  const server = {
    rows, applied, calls, mode: "answer" as "answer" | "lose" | "fail" | "hold", gone: false, balance: 9,
    release: () => act(async () => held.shift()!()),
  };
  const apply = (entry: Entry) => {
    const prior = results.get(entry.clientKey);
    if (prior) return prior;
    const row = rows.get(entry.lineId) ?? { rev: 0, qty: null };
    if (row.rev !== entry.expectedRevision) {
      return { kind: "conflict", lineId: entry.lineId, clientKey: entry.clientKey, revision: row.rev, theirs: { countedQty: row.qty, byLabel: "nok@example.com", at: 1 } };
    }
    const countedQty = entry.matchSystem ? server.balance : entry.quantity;
    rows.set(entry.lineId, { rev: row.rev + 1, qty: countedQty });
    applied.push({ lineId: entry.lineId, quantity: countedQty, key: entry.clientKey, ...(entry.matchSystem ? { matchSystem: true } : {}) });
    const result = { kind: "saved", lineId: entry.lineId, clientKey: entry.clientKey, countedQty, revision: row.rev + 1 };
    results.set(entry.clientKey, result);
    return result;
  };
  saveCounts().mockImplementation(({ entries }: { entries: Entry[] }) => {
    if (server.gone) return new Promise(() => {});
    calls.push(entries);
    if (server.mode === "fail") return Promise.reject(new Error("offline"));
    const answer = { results: entries.map(apply), revision: 1 };
    if (server.mode === "lose") return Promise.reject(new Error("connection lost"));
    if (server.mode === "hold") return new Promise((resolve) => held.push(() => resolve(answer)));
    return Promise.resolve(answer);
  });
  current = server;
  return server;
}
let current: ReturnType<typeof fakeServer>;
const entriesOf = (call: number) => current.calls[call];

let root: Root;
const hook = { current: null as unknown as CountAutosave };
const delivered = vi.fn();
function Harness() {
  const autosave = useCountAutosave({ branchId, sessionId, onDelivered: delivered });
  useEffect(() => { hook.current = autosave; });
  return null;
}
const mount = () => act(async () => root.render(createElement(Harness)));
/** A reload: the page goes away (nothing it sends arrives, no answer comes back) and comes back with only what the phone kept. */
async function reload() {
  current.gone = true;
  await act(async () => root.unmount());
  current.gone = false;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await mount();
}
const edit = (row: ReturnType<typeof line>, text: string) => act(async () => hook.current.edit(row, text));

/** Storage that takes no writes, as in private browsing or when it is full. */
function storageFull() {
  const real = window.localStorage;
  const full = { getItem: (key: string) => real.getItem(key), removeItem: (key: string) => real.removeItem(key), setItem: () => { throw new Error("QuotaExceededError"); } };
  return vi.spyOn(window, "localStorage", "get").mockReturnValue(full as unknown as Storage);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  online = true;
  sessionId = "session_1" as Id<"stockCountSessions">;
  mock.mutations.clear();
  mock.query = vi.fn();
  delivered.mockReset();
  localStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("count outbox", () => {
  it("keeps counts typed offline in the order they were typed and sends them in that order when back", async () => {
    const server = fakeServer();
    await mount();
    await goOffline();
    await edit(line("line_b"), "5");
    await edit(line("line_a"), "3");
    await edit(line("line_c"), "0");
    await wait();
    expect(current.calls).toEqual([]);
    expect(stored().map((entry) => [entry.lineId, entry.text])).toEqual([["line_b", "5"], ["line_a", "3"], ["line_c", "0"]]);
    expect(hook.current.waiting("line_a" as Id<"stockCountLines">)).toBe(true);
    expect(hook.current.status.pending).toBe(3);

    await goOnline();
    expect(current.calls).toHaveLength(1);
    expect(entriesOf(0).map((entry) => [entry.lineId, entry.quantity])).toEqual([["line_b", 5], ["line_a", 3], ["line_c", 0]]);
    expect(server.applied).toHaveLength(3);
    expect(stored()).toEqual([]);
    expect(delivered).toHaveBeenCalledWith(3);
  });

  it("survives a reload: counts come back as drafts on the revision they were typed against, and keep their keys", async () => {
    fakeServer();
    await mount();
    await goOffline();
    await edit(line("line_a", 2), "4");
    const [kept] = stored();
    // Only the counter's own number and what it takes to send it: no system number, nothing else about the line.
    expect(Object.keys(kept).sort()).toEqual(["base", "key", "lineId", "seq", "text"]);
    expect(kept).toMatchObject({ lineId: "line_a", text: "4", base: 2 });

    await reload();
    expect(hook.current.draftOf("line_a" as Id<"stockCountLines">)).toMatchObject({ text: "4", base: 2, key: kept.key, state: "queued" });
    expect(hook.current.textOf(line("line_a", 2))).toBe("4");
    expect(current.calls).toEqual([]);

    await goOnline();
    expect(entriesOf(0)).toEqual([{ lineId: "line_a", quantity: 4, mode: "replace", clientKey: kept.key, expectedRevision: 2 }]);
  });

  it("shows the usual conflict when someone else counted the line while the phone was away", async () => {
    const server = fakeServer();
    await mount();
    await goOffline();
    await edit(line("line_a"), "4");
    await reload();
    server.rows.set("line_a", { rev: 1, qty: 6 });
    await goOnline();
    expect(hook.current.conflicts).toEqual([expect.objectContaining({ lineId: "line_a", mine: 4, theirs: expect.objectContaining({ countedQty: 6 }) })]);
    expect(stored()).toEqual([]);
  });

  it("doesn't count twice when an answer is lost: the resend carries the same key and gets the stored result", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "lose";
    await edit(line("line_a"), "6");
    await wait();
    expect(server.applied).toHaveLength(1);
    expect(hook.current.status.failed).toBe(1);
    expect(stored()).toEqual([expect.objectContaining({ lineId: "line_a", text: "6", sent: true })]);

    server.mode = "answer";
    await reload();
    expect(current.calls).toHaveLength(2);
    expect(entriesOf(1)[0].clientKey).toBe(entriesOf(0)[0].clientKey);
    expect(server.applied).toHaveLength(1);
    expect(hook.current.countedOf(line("line_a"))).toBe(6);
    expect(stored()).toEqual([]);
  });

  it("reuses the key on Retry and when the connection comes back", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "fail";
    await edit(line("line_a"), "2");
    await wait();
    await act(async () => hook.current.retry());
    await goOffline();
    await goOnline();
    expect(current.calls).toHaveLength(3);
    const keys = [0, 1, 2].map((call) => entriesOf(call)[0].clientKey);
    expect(new Set(keys).size).toBe(1);
    expect(stored()[0].key).toBe(keys[0]);

    server.mode = "answer";
    await act(async () => hook.current.retry());
    expect(entriesOf(3)[0].clientKey).toBe(keys[0]);
    expect(server.applied).toEqual([expect.objectContaining({ key: keys[0], quantity: 2 })]);
  });

  it("removes an entry only when the server answers for its key: saved, conflict or refused", async () => {
    const server = fakeServer();
    server.rows.set("line_b", { rev: 1, qty: 8 });
    await mount();
    server.mode = "hold";
    await edit(line("line_a"), "1");
    await edit(line("line_b"), "2");
    await wait();
    expect(stored().map((entry) => entry.lineId)).toEqual(["line_a", "line_b"]);
    await server.release();
    // Saved (line_a) and conflict (line_b) both answer for their keys.
    expect(stored()).toEqual([]);
    expect(hook.current.conflicts).toHaveLength(1);

    saveCounts().mockImplementationOnce(({ entries }: { entries: Entry[] }) => Promise.resolve({
      results: [{ kind: "refused", lineId: entries[0].lineId, clientKey: entries[0].clientKey, code: "COUNT_NOT_TAKING", message: "This line takes no count now." }],
      revision: 1,
    }));
    await edit(line("line_c"), "3");
    await wait();
    expect(hook.current.draftOf("line_c" as Id<"stockCountLines">)?.state).toBe("refused");
    expect(stored()).toEqual([]);
  });

  it("sends a save that was on its way at a reload before the newer number, so it never conflicts with your own count", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "hold";
    await edit(line("line_a"), "1");
    await wait();
    await edit(line("line_a"), "12");
    expect(stored().map((entry) => [entry.text, entry.sent ?? false])).toEqual([["1", true], ["12", false]]);

    server.mode = "answer";
    await reload();
    // The first number goes again with its own key; the newer one follows on the revision it returned.
    expect(entriesOf(1)).toEqual([expect.objectContaining({ quantity: 1, clientKey: entriesOf(0)[0].clientKey, expectedRevision: 0 })]);
    await wait();
    expect(entriesOf(2)).toEqual([expect.objectContaining({ quantity: 12, expectedRevision: 1 })]);
    expect(hook.current.conflicts).toEqual([]);
    expect(server.applied.map((entry) => entry.quantity)).toEqual([1, 12]);
    expect(stored()).toEqual([]);
  });

  it("sends a kept save that may have landed before a number typed over it after a reload", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "lose";
    await edit(line("line_a"), "6");
    await wait();
    server.mode = "answer";
    await goOffline();
    await reload();
    await edit(line("line_a"), "8");
    expect(stored().map((entry) => [entry.text, entry.sent ?? false])).toEqual([["6", true], ["8", false]]);
    await goOnline();
    await wait();
    expect(entriesOf(1)).toEqual([expect.objectContaining({ quantity: 6, clientKey: entriesOf(0)[0].clientKey })]);
    expect(entriesOf(2)).toEqual([expect.objectContaining({ quantity: 8, expectedRevision: 1 })]);
    expect(hook.current.conflicts).toEqual([]);
    expect(server.applied.map((entry) => entry.quantity)).toEqual([6, 8]);
  });

  it("keeps nothing for a closed round and replays nothing into it after a reload", async () => {
    sessionId = "session_closed" as Id<"stockCountSessions">;
    fakeServer();
    await mount();
    await goOffline();
    await edit(line("line_a"), "5");
    expect(stored()).toHaveLength(1);
    await act(async () => clearOutbox(sessionId, null));
    expect(stored()).toEqual([]);
    await edit(line("line_b"), "2");
    expect(stored()).toEqual([]);
    // Nothing is lost by leaving: the round takes no more counts.
    expect(hook.current.durable).toBe(true);
    await reload();
    await goOnline();
    await wait();
    expect(current.calls).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it("says when the phone can't keep what waits, and again once it can", async () => {
    fakeServer();
    await mount();
    await goOffline();
    const full = storageFull();
    try {
      await edit(line("line_a"), "5");
      expect(hook.current.durable).toBe(false);
    } finally {
      full.mockRestore();
    }
    await edit(line("line_b"), "2");
    expect(hook.current.durable).toBe(true);
    expect(stored().map((entry) => entry.text)).toEqual(["5", "2"]);
  });
});

describe("All lots match on the phone", () => {
  const match = (row: ReturnType<typeof line>, shown: number) => act(async () => hook.current.match(row, shown));

  it("saves the balance when the save lands while the phone is connected", async () => {
    const server = fakeServer();
    await mount();
    await match(line("line_a"), 7);
    await wait();
    expect(entriesOf(0)).toEqual([expect.objectContaining({ quantity: 7, matchSystem: true })]);
    expect(server.applied).toEqual([expect.objectContaining({ quantity: 9, matchSystem: true })]);
  });

  it("keeps a match tapped offline as the number shown, since the balance when it lands is a number nobody saw", async () => {
    const server = fakeServer();
    await mount();
    await goOffline();
    await match(line("line_a"), 7);
    await goOnline();
    expect(entriesOf(0)).toEqual([{ lineId: "line_a", quantity: 7, mode: "replace", clientKey: expect.any(String), expectedRevision: 0 }]);
    expect(server.applied).toEqual([expect.objectContaining({ quantity: 7 })]);
  });

  it("turns a match that hadn't gone out when the connection dropped into the number shown", async () => {
    fakeServer();
    await mount();
    await match(line("line_a"), 7);
    await goOffline();
    await goOnline();
    expect(entriesOf(0)).toEqual([{ lineId: "line_a", quantity: 7, mode: "replace", clientKey: expect.any(String), expectedRevision: 0 }]);
  });

  it("turns a match back from the phone that never went out into the number shown", async () => {
    saveOutbox(sessionId, null, [{ lineId: "line_a" as Id<"stockCountLines">, text: "7", base: 0, key: "count-kept-1", seq: 1, matchSystem: true }]);
    fakeServer();
    await mount();
    expect(entriesOf(0)).toEqual([{ lineId: "line_a", quantity: 7, mode: "replace", clientKey: "count-kept-1", expectedRevision: 0 }]);
  });

  it("resends a match that already went out with its details unchanged, so the server returns its stored result", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "lose";
    await match(line("line_a"), 7);
    await wait();
    server.mode = "answer";
    await reload();
    expect(entriesOf(1)).toEqual([expect.objectContaining({ clientKey: entriesOf(0)[0].clientKey, quantity: 7, matchSystem: true })]);
    expect(server.applied).toHaveLength(1);
    expect(hook.current.countedOf(line("line_a"))).toBe(9);
  });
});

describe("send for review", () => {
  const head = (counted: number, revision: number) => ({
    _id: sessionId, state: "counting", scope: { kind: "branch" }, scopeLabel: "Whole branch", blind: true, salesMode: "keep", partial: false,
    recountUnits: 4, recountRound: 0, counters: [], createdByLabel: "Ploy", startedAt: 1, lastActivityAt: 1, selfApproved: false,
    lineCapReached: false, prepareFailed: false, revision, totals: { lines: 3, counted, newStock: 0 },
    permissions: { canCount: true, notCounter: false, canLead: true, canSend: true, canCancel: true, canAddItems: false },
  }) as unknown as CountHeader;
  const settled = { online: true, status: { unsaved: 0, invalid: 0, failed: 0, savedAt: 5 }, retry: vi.fn() } as unknown as CountAutosave;
  const button = (name: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === name);

  it("reads the round again before Send unlocks, and decides on the newer counts", async () => {
    let answer: (value: unknown) => void = () => {};
    mock.query.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const t = createTranslator({ locale: "en", messages: commerce, namespace: "Commerce.stock.count" }) as unknown as CountCopy;
    const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
    await act(async () => root.render(createElement(IntlProvider, intl, createElement(SendForReviewSheet, {
      t, branchId, branchName: "Koh Samui", header: head(2, 1), autosave: settled, onClose: vi.fn(),
    }))));
    expect(mock.query).toHaveBeenCalledWith(api.commerce.stockCount.countSession, { branchId, sessionId });
    // The phone's view says one line is left, and Send waits for the server's answer.
    expect(button("Send as partial")!.disabled).toBe(true);
    await act(async () => answer(head(3, 2)));
    expect(document.body.textContent).toContain("All 3 counted.");
    expect(button("Send for review")!.disabled).toBe(false);
  });
});
