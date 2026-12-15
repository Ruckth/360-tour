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
 * returns its stored result, and the whole batch fails with STOCK_KEY_CONFLICT if it comes back with
 * different details. A stale revision comes back as a conflict; `refuse` refuses every new key, as a
 * round that was sent does. `mode` decides what the phone hears: the answer, nothing (`lose`: the save
 * landed, the answer was lost), an error before it landed, or nothing yet (`hold`: `release` answers,
 * `drop` loses the answer of a save that landed). `calls` are the batches it received; a page being torn
 * down (`gone`) reaches nothing.
 */
function fakeServer() {
  const rows = new Map<string, { rev: number; qty: number | null }>();
  const results = new Map<string, { fingerprint: string; result: unknown }>();
  const applied: { lineId: string; quantity: number; key: string; matchSystem?: boolean }[] = [];
  const calls: Entry[][] = [];
  const held: { answer: () => void; lose: () => void }[] = [];
  const server = {
    rows, applied, calls, mode: "answer" as "answer" | "lose" | "fail" | "hold", gone: false, balance: 9, refuse: false,
    release: () => act(async () => held.shift()!.answer()),
    drop: () => act(async () => held.shift()!.lose()),
  };
  const fingerprintOf = (entry: Entry) => JSON.stringify([entry.lineId, entry.quantity, entry.mode, entry.expectedRevision, entry.matchSystem === true]);
  const apply = (entry: Entry) => {
    const prior = results.get(entry.clientKey);
    if (prior) return prior.result;
    if (server.refuse) return { kind: "refused", lineId: entry.lineId, clientKey: entry.clientKey, code: "COUNT_NOT_COUNTING", message: "This count isn’t taking counts now." };
    const row = rows.get(entry.lineId) ?? { rev: 0, qty: null };
    if (row.rev !== entry.expectedRevision) {
      return { kind: "conflict", lineId: entry.lineId, clientKey: entry.clientKey, revision: row.rev, theirs: { countedQty: row.qty, byLabel: "nok@example.com", at: 1 } };
    }
    const countedQty = entry.matchSystem ? server.balance : entry.quantity;
    rows.set(entry.lineId, { rev: row.rev + 1, qty: countedQty });
    applied.push({ lineId: entry.lineId, quantity: countedQty, key: entry.clientKey, ...(entry.matchSystem ? { matchSystem: true } : {}) });
    const result = { kind: "saved", lineId: entry.lineId, clientKey: entry.clientKey, countedQty, revision: row.rev + 1 };
    results.set(entry.clientKey, { fingerprint: fingerprintOf(entry), result });
    return result;
  };
  saveCounts().mockImplementation(({ entries }: { entries: Entry[] }) => {
    if (server.gone) return new Promise(() => {});
    calls.push(entries);
    if (server.mode === "fail") return Promise.reject(new Error("offline"));
    // A key sent again with different details: the whole batch fails, and nothing in it is saved.
    if (entries.some((entry) => results.has(entry.clientKey) && results.get(entry.clientKey)!.fingerprint !== fingerprintOf(entry))) {
      return Promise.reject(new Error("STOCK_KEY_CONFLICT"));
    }
    const answer = { results: entries.map(apply), revision: 1 };
    if (server.mode === "lose") return Promise.reject(new Error("connection lost"));
    if (server.mode === "hold") {
      return new Promise((resolve, reject) => held.push({ answer: () => resolve(answer), lose: () => reject(new Error("connection lost")) }));
    }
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
const lineId = (id: string) => id as Id<"stockCountLines">;
/** The sheet leaves (Back, a link): what it holds goes out as it closes, and the answers still arrive. */
const leave = () => act(async () => root.unmount());
async function reopen() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await mount();
}

/** Another sheet on the same round and staff member: another tab, or the same page opening the sheet again. */
type Sheet = { root: Root; hook: { current: CountAutosave } };
const sheets: Sheet[] = [];
function OtherSheet({ onRender }: { onRender: (autosave: CountAutosave) => void }) {
  const autosave = useCountAutosave({ branchId, sessionId });
  useEffect(() => onRender(autosave));
  return null;
}
async function openSheet(): Promise<Sheet> {
  const sheet: Sheet = { root: createRoot(document.body.appendChild(document.createElement("div"))), hook: { current: null as unknown as CountAutosave } };
  await act(async () => sheet.root.render(createElement(OtherSheet, { onRender: (autosave) => { sheet.hook.current = autosave; } })));
  sheets.push(sheet);
  return sheet;
}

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
  for (const sheet of sheets.splice(0)) await act(async () => sheet.root.unmount());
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
    expect(delivered).toHaveBeenCalledWith(3, true);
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
    expect(stored()).toEqual([expect.objectContaining({ lineId: "line_a", text: "4", answer: expect.objectContaining({ kind: "conflict", revision: 1 }) })]);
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

  it("removes an entry once its key is saved, and keeps a conflict or refusal, marked, for the counter to see", async () => {
    const server = fakeServer();
    server.rows.set("line_b", { rev: 1, qty: 8 });
    await mount();
    server.mode = "hold";
    await edit(line("line_a"), "1");
    await edit(line("line_b"), "2");
    await wait();
    expect(stored().map((entry) => entry.lineId)).toEqual(["line_a", "line_b"]);
    await server.release();
    // Saved (line_a) leaves; the conflict (line_b) stays, marked, until the counter chooses.
    expect(stored()).toEqual([expect.objectContaining({ lineId: "line_b", text: "2", answer: expect.objectContaining({ kind: "conflict" }) })]);
    expect(hook.current.conflicts).toHaveLength(1);

    saveCounts().mockImplementationOnce(({ entries }: { entries: Entry[] }) => Promise.resolve({
      results: [{ kind: "refused", lineId: entries[0].lineId, clientKey: entries[0].clientKey, code: "COUNT_NOT_TAKING", message: "This line takes no count now." }],
      revision: 1,
    }));
    await edit(line("line_c"), "3");
    await wait();
    expect(hook.current.draftOf("line_c" as Id<"stockCountLines">)?.state).toBe("refused");
    expect(stored().map((entry) => [entry.lineId, entry.answer?.kind])).toEqual([["line_b", "conflict"], ["line_c", "refused"]]);
    await act(async () => hook.current.dismissRefused());
    expect(stored().map((entry) => entry.lineId)).toEqual(["line_b"]);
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

describe("answers that come back after the sheet closed", () => {
  it("keeps a conflict that comes back after leaving, and shows its card when the round opens again", async () => {
    const server = fakeServer();
    // Nok counted the line meanwhile.
    server.rows.set("line_a", { rev: 1, qty: 4 });
    mutation(api.commerce.stockCount.resolveCountConflict).mockResolvedValue({ kind: "saved", lineId: "line_a", clientKey: "k", countedQty: 2, revision: 2 });
    await mount();
    await edit(line("line_a"), "2");
    await leave();
    expect(current.calls).toHaveLength(1);
    expect(stored()).toEqual([expect.objectContaining({ lineId: "line_a", text: "2", answer: expect.objectContaining({ kind: "conflict", revision: 1 }) })]);
    await reopen();
    expect(hook.current.conflicts).toEqual([expect.objectContaining({ lineId: "line_a", mine: 2, revision: 1, theirs: expect.objectContaining({ countedQty: 4 }) })]);
    await wait();
    // The card waits for the counter: nothing goes out again on its own.
    expect(current.calls).toHaveLength(1);
    await act(async () => hook.current.resolve(lineId("line_a"), "use"));
    expect(hook.current.conflicts).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it("keeps a refusal that comes back after leaving until the counter has seen it", async () => {
    const server = fakeServer();
    server.refuse = true;
    await mount();
    await edit(line("line_a"), "5");
    await leave();
    expect(stored()).toEqual([expect.objectContaining({ text: "5", answer: { kind: "refused", code: "COUNT_NOT_COUNTING", message: "This count isn’t taking counts now." } })]);
    await reopen();
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ state: "refused", text: "5" });
    expect(hook.current.status.refused).toBe(1);
    await act(async () => hook.current.dismissRefused());
    expect(hook.current.status.refused).toBe(0);
    expect(stored()).toEqual([]);
  });
});

describe("saves to send again", () => {
  it("sends a lost save again before the newer number typed while it was on its way", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "hold";
    await edit(line("line_a"), "6");
    await wait();
    await edit(line("line_a"), "8");
    // The 6 landed, but its answer was lost.
    await server.drop();
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ text: "8", state: "failed" });
    server.mode = "answer";
    await act(async () => hook.current.retry());
    await wait();
    expect(entriesOf(1)).toEqual([expect.objectContaining({ quantity: 6, clientKey: entriesOf(0)[0].clientKey, expectedRevision: 0 })]);
    expect(entriesOf(2)).toEqual([expect.objectContaining({ quantity: 8, expectedRevision: 1 })]);
    expect(hook.current.conflicts).toEqual([]);
    expect(server.applied.map((entry) => entry.quantity)).toEqual([6, 8]);
  });

  it("still counts a save to send again after its box was cleared, and shows it if the round refuses it", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "fail";
    await edit(line("line_a"), "5");
    await wait();
    await edit(line("line_a"), "");
    await act(async () => hook.current.settle(lineId("line_a")));
    expect(stored().map((entry) => [entry.text, entry.sent])).toEqual([["5", true]]);
    expect(hook.current.status).toMatchObject({ failed: 1, pending: 1, unsaved: 1 });
    await goOffline();
    expect(hook.current.waiting(lineId("line_a"))).toBe(true);
    // The round is sent meanwhile: the resend is refused, and the counter sees it.
    server.mode = "answer";
    server.refuse = true;
    await goOnline();
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ state: "refused", text: "5" });
    expect(hook.current.status).toMatchObject({ refused: 1, pending: 0, unsaved: 0 });
    expect(stored()).toEqual([expect.objectContaining({ text: "5", answer: expect.objectContaining({ kind: "refused" }) })]);
  });

  it("marks saves sent one batch at a time, as each batch goes out", async () => {
    const server = fakeServer();
    await mount();
    await goOffline();
    for (let index = 0; index < 51; index += 1) await edit(line(`line_${index}`), "1");
    server.mode = "hold";
    await goOnline();
    expect(current.calls).toHaveLength(1);
    expect(stored()).toHaveLength(51);
    expect(stored().filter((entry) => entry.sent)).toHaveLength(50);
    await server.release();
    expect(current.calls).toHaveLength(2);
    expect(stored().map((entry) => [entry.lineId, entry.sent])).toEqual([["line_50", true]]);
    await server.release();
    expect(stored()).toEqual([]);
  });
});

describe("two sheets on one round", () => {
  it("keeps both sheets' counts on the phone: each writes only its own, and the other's show and send there too", async () => {
    const server = fakeServer();
    const a = await openSheet();
    const b = await openSheet();
    await goOffline();
    await act(async () => a.hook.current.edit(line("line_a"), "5"));
    await act(async () => b.hook.current.edit(line("line_b"), "3"));
    expect(stored().map((entry) => entry.text)).toEqual(["5", "3"]);
    expect(b.hook.current.waiting(lineId("line_a"))).toBe(true);
    expect(a.hook.current.waiting(lineId("line_b"))).toBe(true);
    await act(async () => a.root.unmount());
    await act(async () => b.root.unmount());
    sheets.length = 0;
    await goOnline();
    await mount();
    expect(server.applied.map((entry) => entry.quantity)).toEqual([5, 3]);
    expect(stored()).toEqual([]);
  });

  it("shows and sends counts another tab keeps for the round", async () => {
    const server = fakeServer();
    await mount();
    await goOffline();
    const key = `stock.countOutbox:${sessionId}:me`;
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), entries: [{ lineId: "line_b", text: "7", base: 0, key: "count-other-tab", seq: 1 }] }));
    await act(async () => window.dispatchEvent(Object.assign(new Event("storage"), { key })));
    expect(hook.current.waiting(lineId("line_b"))).toBe(true);
    expect(hook.current.status.pending).toBe(1);
    await edit(line("line_a"), "2");
    expect(stored().map((entry) => entry.key)).toEqual(["count-other-tab", expect.any(String)]);
    await goOnline();
    expect(server.applied.map((entry) => [entry.key, entry.quantity])).toEqual([["count-other-tab", 7], [expect.any(String), 2]]);
  });

  it("lands a save once when the sheet closes and opens again before its answer comes", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "hold";
    await edit(line("line_a"), "4");
    await wait();
    // A lead goes back to the review and opens the sheet again while the save is on its way.
    await leave();
    await reopen();
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ text: "4", sent: true });
    expect(current.calls).toHaveLength(2);
    // The closed sheet hears it saved: the count is on the server, so the phone needn't keep it.
    await server.release();
    expect(stored()).toEqual([]);
    expect(server.applied).toHaveLength(1);
    // The open sheet's resend gets the stored result: nothing counts twice.
    await server.release();
    expect(server.applied).toHaveLength(1);
    expect(stored()).toEqual([]);
    expect(hook.current.status.pending).toBe(0);
  });
});

describe("what the phone keeps", () => {
  it("keeps each staff member's counts apart, under a key that isn't their email", () => {
    saveOutbox(sessionId, "Ann@Example.com", [{ lineId: lineId("line_a"), text: "5", base: 0, key: "count-ann", seq: 1 }]);
    expect(loadOutbox(sessionId, "ann@example.com")).toHaveLength(1);
    expect(loadOutbox(sessionId, "ben@example.com")).toEqual([]);
    expect(Object.keys(localStorage).join(" ")).not.toContain("example.com");
  });

  it("never leaves an older set in storage when it fills up", async () => {
    fakeServer();
    await mount();
    await goOffline();
    await edit(line("line_a"), "5");
    const full = storageFull();
    try {
      await edit(line("line_a"), "8");
      expect(hook.current.durable).toBe(false);
    } finally {
      full.mockRestore();
    }
    // Nothing is left in storage that a reload would bring back; this page still holds the 8.
    expect(Object.keys(localStorage).filter((key) => key.startsWith("stock.countOutbox:"))).toEqual([]);
    expect(stored().map((entry) => entry.text)).toEqual(["8"]);
    await edit(line("line_a"), "9");
    expect(hook.current.durable).toBe(true);
    expect(JSON.parse(localStorage.getItem(`stock.countOutbox:${sessionId}:me`)!).entries).toEqual([expect.objectContaining({ text: "9" })]);
  });

  it("drops what the phone kept for rounds untouched for 30 days", async () => {
    const kept = (days: number) => JSON.stringify({ at: Date.now() - days * 86_400_000, entries: [{ lineId: "line_a", text: "5", base: 0, key: `count-${days}`, seq: 1 }] });
    localStorage.setItem("stock.countOutbox:session_old:me", kept(31));
    localStorage.setItem("stock.countOutbox:session_recent:me", kept(29));
    vi.resetModules();
    const fresh = await import("@/components/stock/count-outbox");
    expect(fresh.loadOutbox("session_recent" as Id<"stockCountSessions">, null)).toHaveLength(1);
    expect(localStorage.getItem("stock.countOutbox:session_old:me")).toBeNull();
  });

  it("says 'Back online' only after a drop, and counts only the counts kept when it reconnected", async () => {
    const server = fakeServer();
    await mount();
    await goOffline();
    await edit(line("line_a"), "1");
    await edit(line("line_b"), "2");
    server.mode = "hold";
    await goOnline();
    // Typed while they go in: not one of the kept counts.
    await edit(line("line_c"), "3");
    await server.release();
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(delivered).toHaveBeenCalledWith(2, true);
    await wait();
    await server.release();
    expect(delivered).toHaveBeenCalledTimes(1);
  });

  it("says plainly how many went in when the round opens with counts kept and the phone online", async () => {
    fakeServer();
    await mount();
    await goOffline();
    await edit(line("line_a"), "1");
    current.gone = true;
    await leave();
    current.gone = false;
    online = true;
    await reopen();
    expect(delivered).toHaveBeenCalledWith(1, false);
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

  it("reads again each time the phone settles, and says it is checking meanwhile", async () => {
    let answer: (value: unknown) => void = () => {};
    mock.query.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const t = createTranslator({ locale: "en", messages: commerce, namespace: "Commerce.stock.count" }) as unknown as CountCopy;
    const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
    const show = (autosave: CountAutosave) => act(async () => root.render(createElement(IntlProvider, intl, createElement(SendForReviewSheet, {
      t, branchId, branchName: "Koh Samui", header: head(3, 1), autosave, onClose: vi.fn(),
    }))));
    const checking = () => document.querySelector('[data-testid="send-checking"]')?.textContent;
    await show(settled);
    expect(checking()).toBe("Checking the latest counts…");
    await act(async () => answer(head(3, 1)));
    expect(checking()).toBeUndefined();
    expect(button("Send for review")!.disabled).toBe(false);
    // A save goes out and comes back with nothing new saved: Send waits for a fresh read all the same.
    await show({ ...settled, status: { ...settled.status, saving: true } } as CountAutosave);
    expect(button("Send for review")!.disabled).toBe(true);
    await show(settled);
    expect(mock.query).toHaveBeenCalledTimes(2);
    expect(checking()).toBe("Checking the latest counts…");
    expect(button("Send for review")!.disabled).toBe(true);
    await act(async () => answer(head(3, 1)));
    expect(button("Send for review")!.disabled).toBe(false);
  });
});
