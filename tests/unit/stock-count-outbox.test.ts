// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, useEffect, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider, createTranslator } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commerce from "../../messages/commerce/en.json";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import type { StaffAccessView } from "@/components/admin/admin-access";
import type { CountHeader } from "@/components/stock/count-display";
import type { CountCopy } from "@/components/stock/count-errors";
import { clearOutbox, loadOutbox, saveOutbox, type OutboxEntry } from "@/components/stock/count-outbox";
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
const outboxKey = () => `stock.countOutbox:${sessionId}:me`;
const leaseKey = () => `stock.countSheet:${sessionId}:me:lease`;
/** The phone's record for the round, as storage holds it: who holds it, and the counts. */
const record = () => JSON.parse(localStorage.getItem(outboxKey()) ?? "null") as { at: number; holder?: string; entries: OutboxEntry[] } | null;
/** Another tab's write, as only that tab would hear it here: a storage event. */
const storageEvent = (key: string) => act(async () => window.dispatchEvent(Object.assign(new Event("storage"), { key })));
const setLocks = (value: unknown) => Object.defineProperty(window.navigator, "locks", { configurable: true, value });

const mock = vi.hoisted(() => ({ mutations: new Map<string, ReturnType<typeof vi.fn>>(), query: null as unknown as ReturnType<typeof vi.fn> }));
// These tests press a sheet's button the moment it opens; the double-tap guard has its own tests.
vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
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
    rows, applied, calls, results, label: "nok@example.com", mode: "answer" as "answer" | "lose" | "fail" | "hold", gone: false, balance: 9, refuse: false,
    /** A batch error, as the server throws it, for every batch: the round, the counter or their access. */
    reject: null as string | null,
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
      return { kind: "conflict", lineId: entry.lineId, clientKey: entry.clientKey, revision: row.rev, theirs: { countedQty: row.qty, byLabel: server.label, at: 1 } };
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
    if (server.reject) return Promise.reject(new ConvexError({ code: server.reject, message: "Not taken." }));
    // A key sent again with different details: the whole batch fails, and nothing in it is saved.
    if (entries.some((entry) => results.has(entry.clientKey) && results.get(entry.clientKey)!.fingerprint !== fingerprintOf(entry))) {
      return Promise.reject(new ConvexError({ code: "STOCK_KEY_CONFLICT", message: "This save was already made with different details." }));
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
// Every lock state the sheet rendered with, so a test sees a notice that came and went.
const locks: string[] = [];
function Harness() {
  const autosave = useCountAutosave({ branchId, sessionId, onDelivered: delivered });
  useEffect(() => {
    hook.current = autosave;
    locks.push(autosave.lock);
  });
  return null;
}
const mount = () => act(async () => root.render(createElement(Harness)));
/** The signed-in staff member: the outbox and the lock are theirs. */
const asStaff = (email: string, node: ReactNode) => createElement(StaffAccessProvider, { access: { email } as StaffAccessView }, node);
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
/** A count the phone kept that already went out once. */
const kept = (key: string, row: string, text: string, seq: number) => ({ lineId: lineId(row), text, base: 0, key, seq, sent: true as const });
/** The sheet leaves (Back, a link): what it holds goes out as it closes, and the answers still arrive. */
const leave = () => act(async () => root.unmount());
async function reopen() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await mount();
  // The closed sheet's lock is let go.
  await wait(0);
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
  locks.length = 0;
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

/** How the version before `clear` read a kept entry, word for word: what it accepts it sends, an empty text as 0. */
const readBeforeClear = (value: unknown) => {
  const entry = value as Partial<OutboxEntry> | null;
  return typeof entry?.lineId === "string" && typeof entry.text === "string" && typeof entry.key === "string"
    && Number.isSafeInteger(entry.base) && Number.isSafeInteger(entry.seq);
};

describe("a count taken back, kept on the phone", () => {
  const takenBack = { lineId: lineId("line_a"), text: "", base: 1, key: "k_clear", seq: 2, clear: true as const };
  const typed = { lineId: lineId("line_b"), text: "4", base: 0, key: "k_typed", seq: 1 };

  it("is left out by a tab of the version before, which keeps the other counts", () => {
    saveOutbox(sessionId, null, [typed, takenBack]);
    expect(record()!.entries.filter(readBeforeClear)).toEqual([typed]);
    expect(stored()).toEqual([typed, takenBack]);
  });

  it("goes out as taken back, in this form and in the one kept before", async () => {
    for (const text of [null, ""]) {
      const server = fakeServer();
      server.rows.set("line_a", { rev: 1, qty: 1 });
      localStorage.setItem(outboxKey(), JSON.stringify({ at: Date.now(), entries: [{ ...takenBack, text }] }));
      expect(stored()).toEqual([takenBack]);
      await reopen();
      await wait();
      expect(server.calls[0]).toEqual([expect.objectContaining({ lineId: "line_a", clientKey: "k_clear", clear: true })]);
      await leave();
    }
  });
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
    // Another tab clears it too: this sheet still holds the round and what is on screen.
    await storageEvent(outboxKey());
    expect(hook.current.lock).toBe("owner");
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ text: "5" });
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
    // Who counted (their email) never reaches the phone's storage.
    expect(stored()[0].answer).toMatchObject({ theirs: { countedQty: 4, byLabel: null } });
    expect(JSON.stringify(localStorage)).not.toContain("nok@example.com");
    await reopen();
    expect(hook.current.conflicts).toEqual([expect.objectContaining({ lineId: "line_a", mine: 2, revision: 1, restored: true, theirs: expect.objectContaining({ countedQty: 4, byLabel: null }) })]);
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
    // A count not taken is only for the counter to see: it doesn't go out again.
    await wait();
    expect(current.calls).toHaveLength(1);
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

/**
 * Web Locks as browsers have them: one holder per name, waiters served in order, `ifAvailable`, `steal`
 * (the holder's request rejects with AbortError) and `signal`. A lock is let go in a task of its own once its
 * holder is done, so a sheet opened as another closes asks while the lock is still held. `notice`: how late a
 * holder hears it was taken over (a tab in the background).
 */
function webLocks(notice = 0) {
  type Callback = (lock: { name: string } | null) => unknown;
  const holders = new Map<string, { stolen: (error: unknown) => void }>();
  const queues = new Map<string, (() => void)[]>();
  const aborted = () => new DOMException("The lock request was aborted.", "AbortError");
  function grant(name: string, callback: Callback, resolve: (value: unknown) => void, reject: (error: unknown) => void) {
    const holder = { stolen: reject };
    holders.set(name, holder);
    const done = () => window.setTimeout(() => {
      if (holders.get(name) !== holder) return;
      holders.delete(name);
      queues.get(name)?.shift()?.();
    }, 0);
    void Promise.resolve().then(() => callback({ name })).then((value) => { done(); resolve(value); }, (error: unknown) => { done(); reject(error); });
  }
  return {
    request: (name: string, options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal }, callback: Callback) => new Promise((resolve, reject) => {
      if (options.steal) {
        const old = holders.get(name);
        if (old && notice) window.setTimeout(() => old.stolen(aborted()), notice);
        else old?.stolen(aborted());
        grant(name, callback, resolve, reject);
      } else if (!holders.has(name)) {
        grant(name, callback, resolve, reject);
      } else if (options.ifAvailable) {
        void Promise.resolve().then(() => callback(null)).then(resolve, reject);
      } else {
        const queue = queues.get(name) ?? [];
        const go = () => grant(name, callback, resolve, reject);
        queue.push(go);
        queues.set(name, queue);
        options.signal?.addEventListener("abort", () => {
          const index = queue.indexOf(go);
          if (index < 0) return;
          queue.splice(index, 1);
          reject(aborted());
        });
      }
    }),
  };
}

describe.each([
  ["Web Locks", true],
  ["a lease in storage, where the browser has no Web Locks", false],
])("one sheet per round and staff member on the phone, with %s", (_, withLocks) => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "locks", { configurable: true, value: withLocks ? webLocks() : undefined });
  });
  afterEach(async () => {
    for (const sheet of sheets.splice(0)) await act(async () => sheet.root.unmount());
    await act(async () => root.unmount());
    Reflect.deleteProperty(window.navigator, "locks");
  });

  it("says a second sheet is open elsewhere, and it keeps and sends nothing", async () => {
    const server = fakeServer();
    const a = await openSheet();
    expect(a.hook.current.lock).toBe("owner");
    const b = await openSheet();
    await wait(300);
    expect(b.hook.current.lock).toBe("elsewhere");
    await act(async () => b.hook.current.edit(line("line_b"), "3"));
    await act(async () => a.hook.current.edit(line("line_a"), "5"));
    await wait();
    expect(current.calls).toEqual([[expect.objectContaining({ lineId: "line_a", quantity: 5 })]]);
    expect(server.applied.map((entry) => entry.lineId)).toEqual(["line_a"]);
    expect(b.hook.current.draftOf(lineId("line_b"))).toBeUndefined();
    expect(b.hook.current.status.pending).toBe(0);
  });

  it("takes the round over with Use it here: the old sheet stops, and the new one sends what the phone kept", async () => {
    const server = fakeServer();
    const a = await openSheet();
    await goOffline();
    await act(async () => a.hook.current.edit(line("line_a"), "5"));
    const b = await openSheet();
    await wait(300);
    expect(b.hook.current.lock).toBe("elsewhere");
    await act(async () => b.hook.current.takeOver());
    expect(b.hook.current.lock).toBe("owner");
    expect(a.hook.current.lock).toBe("elsewhere");
    expect(b.hook.current.draftOf(lineId("line_a"))).toMatchObject({ text: "5", state: "queued" });
    // The old sheet holds nothing now, takes no counts and sends nothing.
    expect(a.hook.current.status.pending).toBe(0);
    await act(async () => a.hook.current.edit(line("line_c"), "1"));
    expect(stored().map((entry) => entry.lineId)).toEqual(["line_a"]);
    await goOnline();
    await wait();
    expect(current.calls).toHaveLength(1);
    expect(server.applied.map((entry) => [entry.lineId, entry.quantity])).toEqual([["line_a", 5]]);
    expect(stored()).toEqual([]);
  });

  it("hands the round to the next sheet on the page with saves on their way: each lands exactly once", async () => {
    const server = fakeServer();
    // The sheet, then the review, then the sheet again: one unmounts as the next mounts.
    const sheet = (key: string) => act(async () => root.render(createElement(Harness, { key })));
    await sheet("first");
    server.mode = "hold";
    await edit(line("line_a"), "4");
    await wait();
    // Typed just before leaving: it goes out as the sheet closes.
    await edit(line("line_b"), "6");
    await sheet("second");
    await wait(0);
    expect(hook.current.lock).toBe("owner");
    // It never says the count is open elsewhere while the closed sheet lets go.
    expect(locks).not.toContain("elsewhere");
    // The new sheet sends the same keys again; the server answers each once.
    expect(current.calls.map((call) => call.map((entry) => entry.lineId))).toEqual([["line_a"], ["line_b"], ["line_a", "line_b"]]);
    expect(current.calls[2].map((entry) => entry.clientKey)).toEqual([entriesOf(0)[0].clientKey, entriesOf(1)[0].clientKey]);
    for (let index = 0; index < 3; index += 1) await server.release();
    expect(server.applied.map((entry) => [entry.lineId, entry.quantity])).toEqual([["line_a", 4], ["line_b", 6]]);
    expect(hook.current.countedOf(line("line_a"))).toBe(4);
    expect(hook.current.countedOf(line("line_b"))).toBe(6);
    expect(hook.current.status).toMatchObject({ pending: 0, unsaved: 0, failed: 0 });
    expect(stored()).toEqual([]);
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

  it("sends no more batches from a sheet once another takes the round over: that one sends them all", async () => {
    const server = fakeServer();
    const a = await openSheet();
    await goOffline();
    for (let index = 0; index < 51; index += 1) await act(async () => a.hook.current.edit(line(`line_${index}`), "1"));
    server.mode = "hold";
    await goOnline();
    expect(current.calls.map((call) => call.length)).toEqual([50]);
    const b = await openSheet();
    await wait(300);
    await act(async () => b.hook.current.takeOver());
    expect(current.calls.map((call) => call.length)).toEqual([50, 50]);
    // The old sheet's first batch answers: it sends nothing more.
    await server.release();
    expect(current.calls.map((call) => call.length)).toEqual([50, 50]);
    await server.release();
    await server.release();
    expect(current.calls.map((call) => call.length)).toEqual([50, 50, 1]);
    expect(server.applied).toHaveLength(51);
    expect(stored()).toEqual([]);
  });

  it("lets a late answer to a closed sheet touch only its own key, never what the open sheet keeps", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "hold";
    await edit(line("line_a"), "4");
    await wait();
    await leave();
    await reopen();
    await edit(line("line_b"), "7");
    expect(stored().map((entry) => entry.lineId)).toEqual(["line_a", "line_b"]);
    // The closed sheet's answer: line_a saved. The 7 the open sheet holds stays on the phone.
    await server.release();
    expect(stored().map((entry) => [entry.lineId, entry.text])).toEqual([["line_b", "7"]]);
    server.mode = "answer";
    await server.release();
    await wait();
    expect(server.applied.map((entry) => entry.quantity)).toEqual([4, 7]);
    expect(stored()).toEqual([]);
  });

  it("gives another staff member on this phone their own sheet, outbox and lock", async () => {
    fakeServer();
    const show = async (email: string) => {
      await act(async () => root.render(asStaff(email, createElement(Harness))));
      await wait(0);
    };
    await goOffline();
    await show("ann@example.com");
    await edit(line("line_a"), "5");
    await show("ben@example.com");
    expect(hook.current.lock).toBe("owner");
    expect(hook.current.draftOf(lineId("line_a"))).toBeUndefined();
    expect(hook.current.textOf(line("line_a"))).toBe("");
    await show("ann@example.com");
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ text: "5" });
  });
});

describe("one sheet per round, without Web Locks", () => {
  const lease = leaseKey;
  beforeEach(() => {
    Object.defineProperty(window.navigator, "locks", { configurable: true, value: undefined });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(window.navigator, "locks");
  });

  it("waits while another tab holds the round, and takes it, with what the phone kept, once that tab lets go", async () => {
    localStorage.setItem(lease(), JSON.stringify({ id: "other-tab", at: Date.now() }));
    saveOutbox(sessionId, null, [{ lineId: lineId("line_a"), text: "5", base: 0, key: "count-other-tab", seq: 1 }]);
    const server = fakeServer();
    await mount();
    expect(hook.current.lock).toBe("elsewhere");
    await wait(2000);
    expect(current.calls).toEqual([]);
    localStorage.removeItem(lease());
    await storageEvent(lease());
    expect(hook.current.lock).toBe("owner");
    expect(server.applied.map((entry) => entry.key)).toEqual(["count-other-tab"]);
  });

  it("takes the round once another tab's lease runs out (a tab closed without letting go)", async () => {
    const start = Date.now();
    localStorage.setItem(lease(), JSON.stringify({ id: "other-tab", at: start }));
    fakeServer();
    await mount();
    expect(hook.current.lock).toBe("elsewhere");
    vi.spyOn(Date, "now").mockReturnValue(start + 7000);
    await wait(2000);
    expect(hook.current.lock).toBe("owner");
  });

  it("hands the round at once to a sheet waiting on the same page when the holder closes", async () => {
    fakeServer();
    const a = await openSheet();
    const b = await openSheet();
    expect(b.hook.current.lock).toBe("elsewhere");
    await act(async () => a.root.unmount());
    expect(b.hook.current.lock).toBe("owner");
  });

  it("treats a lease stamped far in the future (a clock set back) as run out", async () => {
    localStorage.setItem(lease(), JSON.stringify({ id: "gone-tab", at: Date.now() + 3_600_000 }));
    fakeServer();
    await mount();
    await wait(2000);
    expect(hook.current.lock).toBe("owner");
  });

  it("stops at once when another tab takes the round over", async () => {
    fakeServer();
    await mount();
    expect(hook.current.lock).toBe("owner");
    localStorage.setItem(lease(), JSON.stringify({ id: "other-tab", at: Date.now() }));
    await storageEvent(lease());
    expect(hook.current.lock).toBe("elsewhere");
    await edit(line("line_a"), "5");
    await wait();
    expect(current.calls).toEqual([]);
    expect(stored()).toEqual([]);
  });
});

describe("batch errors no resend fixes", () => {

  it("sends a batch again one save at a time when the server holds one key with other details, and lets that key go", async () => {
    // The server already holds count-held from this counter, with another number.
    saveOutbox(sessionId, null, [kept("count-a", "line_a", "1", 1), kept("count-held", "line_b", "5", 2), kept("count-c", "line_c", "3", 3)]);
    const server = fakeServer();
    server.results.set("count-held", { fingerprint: "another number", result: { kind: "saved", lineId: "line_b", clientKey: "count-held", countedQty: 6, revision: 1 } });
    await mount();
    expect(current.calls.map((call) => call.map((entry) => entry.clientKey))).toEqual([["count-a", "count-held", "count-c"], ["count-a"], ["count-held"], ["count-c"]]);
    expect(server.applied.map((entry) => entry.key)).toEqual(["count-a", "count-c"]);
    expect(hook.current.draftOf(lineId("line_b"))).toBeUndefined();
    expect(hook.current.status).toMatchObject({ failed: 0, pending: 0, unsaved: 0 });
    expect(stored()).toEqual([]);
    // Nothing goes out again on its own.
    await wait();
    expect(current.calls).toHaveLength(4);
  });

  it.each(["COUNT_NOT_COUNTER", "STOCK_FORBIDDEN", "COUNT_NOT_COUNTING", "COUNT_NOT_FOUND"])("shows counts the server won't take (%s) as not taken, for the counter to dismiss", async (code) => {
    const server = fakeServer();
    await mount();
    server.reject = code;
    await edit(line("line_a"), "5");
    await wait();
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ state: "refused", refusal: { data: { code, message: "Not taken." } } });
    // It never went out before, so it certainly wasn't taken.
    expect(hook.current.draftOf(lineId("line_a"))?.unsure).toBeUndefined();
    expect(hook.current.status).toMatchObject({ refused: 1, failed: 0, pending: 0, unsaved: 0 });
    expect(stored()).toEqual([expect.objectContaining({ text: "5", answer: { kind: "refused", code, message: "Not taken." } })]);
    // Retry and the connection send nothing more.
    await act(async () => hook.current.retry());
    await goOffline();
    await goOnline();
    expect(current.calls).toHaveLength(1);
    await act(async () => hook.current.dismissRefused());
    expect(stored()).toEqual([]);
  });

  it("says a count that went out before may not have been taken when the server refuses it outright", async () => {
    const server = fakeServer();
    await mount();
    // The 5 landed, but its answer was lost; the server then refuses this counter before it looks at the key.
    server.mode = "lose";
    await edit(line("line_a"), "5");
    await wait();
    server.mode = "answer";
    server.reject = "COUNT_NOT_COUNTER";
    await act(async () => hook.current.retry());
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ state: "refused", unsure: true });
    expect(hook.current.status).toMatchObject({ refused: 1, unsure: 1, pending: 0 });
    expect(stored()).toEqual([expect.objectContaining({ answer: { kind: "refused", code: "COUNT_NOT_COUNTER", message: "Not taken.", unsure: true } })]);
    expect(server.applied).toHaveLength(1);
    await reload();
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ state: "refused", unsure: true });
  });

  it("lets the newer number build on the counter's own save once the key the server held is let go", async () => {
    const ann = "ann@example.com";
    saveOutbox(sessionId, ann, [kept("count-held", "line_b", "5", 1), { lineId: lineId("line_b"), text: "8", base: 0, key: "count-new", seq: 2 }]);
    const server = fakeServer();
    server.label = ann;
    server.rows.set("line_b", { rev: 1, qty: 5 });
    server.results.set("count-held", { fingerprint: "other details", result: { kind: "saved", lineId: "line_b", clientKey: "count-held", countedQty: 5, revision: 1 } });
    await act(async () => root.render(asStaff(ann, createElement(Harness))));
    await wait();
    await wait();
    expect(hook.current.conflicts).toEqual([]);
    expect(server.applied.map((entry) => [entry.lineId, entry.quantity])).toEqual([["line_b", 8]]);
    expect(current.calls.at(-1)).toEqual([expect.objectContaining({ quantity: 8, expectedRevision: 1 })]);
    expect(loadOutbox(sessionId, ann)).toEqual([]);
  });

  it("still asks when someone else saved the line after the key the server held", async () => {
    const ann = "ann@example.com";
    saveOutbox(sessionId, ann, [kept("count-held", "line_b", "5", 1), { lineId: lineId("line_b"), text: "8", base: 0, key: "count-new", seq: 2 }]);
    const server = fakeServer();
    server.rows.set("line_b", { rev: 2, qty: 6 });
    server.results.set("count-held", { fingerprint: "other details", result: { kind: "saved", lineId: "line_b", clientKey: "count-held", countedQty: 5, revision: 1 } });
    await act(async () => root.render(asStaff(ann, createElement(Harness))));
    await wait();
    expect(hook.current.conflicts).toEqual([expect.objectContaining({ lineId: "line_b", mine: 8, theirs: { countedQty: 6, byLabel: "nok@example.com", at: 1 } })]);
    expect(server.applied).toEqual([]);
  });
});

describe("a tab that lost the round and hasn't heard yet", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(window.navigator, "locks");
  });

  it("writes and sends nothing over the sheet that took the round (Web Locks, the takeover heard late)", async () => {
    setLocks(webLocks(1500));
    const server = fakeServer();
    const a = await openSheet();
    // A's pause ends at 1000 ms.
    await act(async () => a.hook.current.edit(line("line_a"), "5"));
    const b = await openSheet();
    await wait(300);
    await act(async () => b.hook.current.takeOver());
    expect(a.hook.current.lock).toBe("owner");
    server.mode = "hold";
    await act(async () => b.hook.current.edit(line("line_b"), "7"));
    await wait(750);
    // A's pause has ended: it finds B's claim, stops and says so, before the lock tells it.
    expect(a.hook.current.lock).toBe("elsewhere");
    expect(current.calls.map((call) => call.map((entry) => entry.lineId))).toEqual([["line_a"]]);
    expect(stored().map((entry) => [entry.lineId, entry.text])).toEqual([["line_b", "7"]]);
    expect(b.hook.current.draftOf(lineId("line_b"))).toMatchObject({ text: "7" });
  });

  it("writes and sends nothing once another tab claimed the round, before its own lease check (lease)", async () => {
    setLocks(undefined);
    fakeServer();
    await mount();
    await edit(line("line_a"), "5");
    await wait(500);
    // Another tab took the round while this one was frozen: its lease, and its claim with a count of its own.
    localStorage.setItem(leaseKey(), JSON.stringify({ id: "other-tab", at: Date.now() }));
    localStorage.setItem(outboxKey(), JSON.stringify({ at: Date.now(), holder: "other-tab", entries: [...record()!.entries, { lineId: "line_z", text: "9", base: 0, key: "count-z", seq: 99 }] }));
    await wait(600);
    expect(hook.current.lock).toBe("elsewhere");
    expect(current.calls).toEqual([]);
    expect(stored().map((entry) => entry.lineId)).toEqual(["line_a", "line_z"]);
    expect(record()!.holder).toBe("other-tab");
  });

  it("sends no more single saves once another tab claimed the round", async () => {
    setLocks(undefined);
    saveOutbox(sessionId, null, [kept("count-held", "line_b", "5", 1), kept("count-c", "line_c", "3", 2), kept("count-d", "line_d", "4", 3)]);
    const server = fakeServer();
    server.results.set("count-held", { fingerprint: "other details", result: { kind: "saved", lineId: "line_b", clientKey: "count-held", countedQty: 6, revision: 1 } });
    server.mode = "hold";
    await mount();
    // The batch fails on the held key; the rest go one at a time, and count-c is on its way.
    expect(current.calls.map((call) => call.map((entry) => entry.clientKey))).toEqual([["count-held", "count-c", "count-d"], ["count-held"], ["count-c"]]);
    localStorage.setItem(outboxKey(), JSON.stringify({ at: Date.now(), holder: "other-tab", entries: record()!.entries }));
    await server.release();
    expect(current.calls).toHaveLength(3);
    expect(hook.current.lock).toBe("elsewhere");
  });

  it("stops when it finds another tab's claim as it keeps a count offline", async () => {
    setLocks(undefined);
    fakeServer();
    await mount();
    await goOffline();
    localStorage.setItem(outboxKey(), JSON.stringify({ at: Date.now(), holder: "other-tab", entries: [{ lineId: "line_z", text: "9", base: 0, key: "count-z", seq: 1 }] }));
    await edit(line("line_a"), "5");
    expect(hook.current.lock).toBe("elsewhere");
    expect(hook.current.draftOf(lineId("line_a"))).toBeUndefined();
    expect(record()).toMatchObject({ holder: "other-tab", entries: [expect.objectContaining({ lineId: "line_z" })] });
  });

  it("sends none of a failed batch one at a time once another tab claimed the round while it was out", async () => {
    setLocks(undefined);
    saveOutbox(sessionId, null, [kept("count-held", "line_b", "5", 1), kept("count-c", "line_c", "3", 2)]);
    const server = fakeServer();
    server.results.set("count-held", { fingerprint: "other details", result: { kind: "saved", lineId: "line_b", clientKey: "count-held", countedQty: 6, revision: 1 } });
    const real = saveCounts().getMockImplementation() as (args: { entries: Entry[] }) => Promise<unknown>;
    saveCounts().mockImplementationOnce((args: { entries: Entry[] }) => {
      localStorage.setItem(outboxKey(), JSON.stringify({ at: Date.now(), holder: "other-tab", entries: record()!.entries }));
      return real(args);
    });
    await mount();
    expect(current.calls).toHaveLength(1);
    expect(hook.current.lock).toBe("elsewhere");
    expect(record()!.holder).toBe("other-tab");
  });

  it("keeps its own counts there again when another tab changes them under its claim", async () => {
    fakeServer();
    await mount();
    await goOffline();
    await edit(line("line_a"), "5");
    const { holder } = record()!;
    localStorage.setItem(outboxKey(), JSON.stringify({ at: Date.now(), holder, entries: [] }));
    await storageEvent(outboxKey());
    expect(stored().map((entry) => entry.text)).toEqual(["5"]);
    // Removed altogether in another tab: kept again too.
    localStorage.removeItem(outboxKey());
    await storageEvent(outboxKey());
    expect(stored().map((entry) => entry.text)).toEqual(["5"]);
    expect(hook.current.lock).toBe("owner");
  });

  it("says the count is open elsewhere as soon as another tab claims the round", async () => {
    fakeServer();
    await mount();
    localStorage.setItem(outboxKey(), JSON.stringify({ at: Date.now(), holder: "other-tab", entries: [] }));
    await storageEvent(outboxKey());
    expect(hook.current.lock).toBe("elsewhere");
    await edit(line("line_a"), "5");
    await wait();
    expect(current.calls).toEqual([]);
    expect(record()).toMatchObject({ holder: "other-tab", entries: [] });
  });

  it("records how a card ended when the round moved to another sheet while the choice was on its way", async () => {
    const server = fakeServer();
    server.rows.set("line_a", { rev: 1, qty: 4 });
    let answer: (value: unknown) => void = () => {};
    mutation(api.commerce.stockCount.resolveCountConflict).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const a = await openSheet();
    await act(async () => a.hook.current.edit(line("line_a"), "2"));
    await wait();
    expect(stored()).toEqual([expect.objectContaining({ answer: expect.objectContaining({ kind: "conflict" }) })]);
    let choice: Promise<void> = Promise.resolve();
    await act(async () => { choice = a.hook.current.resolve(lineId("line_a"), "use"); });
    const b = await openSheet();
    await act(async () => b.hook.current.takeOver());
    expect(a.hook.current.lock).toBe("elsewhere");
    await act(async () => {
      answer({ kind: "saved", lineId: "line_a", clientKey: "k", countedQty: 2, revision: 2 });
      await choice;
    });
    expect(stored()).toEqual([]);
  });
});

describe("conflict choices", () => {
  const resolveCount = () => mutation(api.commerce.stockCount.resolveCountConflict);
  const choose = (choice: "add" | "use" | "keep") => act(async () => { await hook.current.resolve(lineId("line_a"), choice); });
  /** Someone else counted 9 on the line first: this counter's 4 comes back as a card. */
  async function cardOpen() {
    const server = fakeServer();
    server.rows.set("line_a", { rev: 1, qty: 9 });
    await mount();
    await edit(line("line_a"), "4");
    await wait();
    expect(hook.current.conflicts).toEqual([expect.objectContaining({ lineId: "line_a", mine: 4 })]);
    return server;
  }

  it.each(["add", "use"] as const)("turns the card into a count not taken when the line refuses %s mine, until OK", async (choice) => {
    await cardOpen();
    resolveCount().mockResolvedValue({ kind: "refused", lineId: "line_a", clientKey: "k", code: "COUNT_LINE_LOCKED", message: "Only the lines sent back can be counted now." });
    await choose(choice);
    expect(hook.current.conflicts).toEqual([]);
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ text: "4", state: "refused", refusal: { data: { code: "COUNT_LINE_LOCKED" } } });
    expect(hook.current.status).toMatchObject({ unsaved: 0, refused: 1 });
    // Kept on the phone until the counter has seen it, never as a card again.
    await reload();
    expect(hook.current.conflicts).toEqual([]);
    expect(hook.current.status).toMatchObject({ unsaved: 0, refused: 1 });
    await act(async () => hook.current.dismissRefused());
    expect(hook.current.status.refused).toBe(0);
    expect(stored()).toEqual([]);
  });

  it("turns the card into a count not taken when the round stopped taking counts", async () => {
    await cardOpen();
    resolveCount().mockRejectedValue(new ConvexError({ code: "COUNT_NOT_COUNTING", message: "This count isn’t taking counts now." }));
    await choose("use");
    expect(hook.current.conflicts).toEqual([]);
    expect(hook.current.status).toMatchObject({ unsaved: 0, refused: 1 });
    expect(stored()).toEqual([expect.objectContaining({ text: "4", answer: { kind: "refused", code: "COUNT_NOT_COUNTING", message: "This count isn’t taking counts now." } })]);
  });

  it("sends a choice tapped again after a lost answer under the same key, so Add mine never counts twice", async () => {
    const server = await cardOpen();
    // Like the server: a key it holds returns its stored result; a stale revision is a conflict; `add` adds.
    resolveCount().mockImplementation((args: { lineId: string; choice: string; quantity: number; expectedRevision: number; clientKey: string }) => {
      const prior = server.results.get(args.clientKey);
      if (prior) return Promise.resolve(prior.result);
      const row = server.rows.get(args.lineId)!;
      if (row.rev !== args.expectedRevision) {
        return Promise.resolve({ kind: "conflict", lineId: args.lineId, clientKey: args.clientKey, revision: row.rev, theirs: { countedQty: row.qty, byLabel: "me@example.com", at: 2 } });
      }
      const qty = args.choice === "add" ? (row.qty ?? 0) + args.quantity : args.quantity;
      server.rows.set(args.lineId, { rev: row.rev + 1, qty });
      const result = { kind: "saved", lineId: args.lineId, clientKey: args.clientKey, countedQty: qty, revision: row.rev + 1 };
      server.results.set(args.clientKey, { fingerprint: "", result });
      // The first one lands, and the page goes away before its answer.
      return resolveCount().mock.calls.length === 1 ? new Promise(() => {}) : Promise.resolve(result);
    });
    await act(async () => { void hook.current.resolve(lineId("line_a"), "add"); });
    expect(server.rows.get("line_a")).toEqual({ rev: 2, qty: 13 });
    await reload();
    expect(hook.current.conflicts).toEqual([expect.objectContaining({ mine: 4, revision: 1 })]);
    await choose("add");
    const keys = resolveCount().mock.calls.map(([args]) => (args as { clientKey: string }).clientKey);
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(hook.current.conflicts).toEqual([]);
    expect(hook.current.countedOf(line("line_a", 1))).toBe(13);
    expect(server.rows.get("line_a")).toEqual({ rev: 2, qty: 13 });
    expect(stored()).toEqual([]);
  });

  it("makes a new key once a choice is answered, and says a resent choice the round refuses may have landed", async () => {
    await cardOpen();
    resolveCount()
      .mockResolvedValueOnce({ kind: "conflict", lineId: "line_a", clientKey: "k", revision: 2, theirs: { countedQty: 10, byLabel: "nok@example.com", at: 2 } })
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockRejectedValueOnce(new ConvexError({ code: "COUNT_NOT_COUNTING", message: "This count isn’t taking counts now." }));
    await choose("add");
    await choose("add");
    expect(hook.current.conflicts).toEqual([expect.objectContaining({ revision: 2, failure: expect.anything() })]);
    await choose("add");
    const keys = resolveCount().mock.calls.map(([args]) => (args as { clientKey: string }).clientKey);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[1]);
    expect(hook.current.draftOf(lineId("line_a"))).toMatchObject({ state: "refused", unsure: true });
    expect(hook.current.status).toMatchObject({ refused: 1, unsure: 1 });
  });

  it("sends no choice once another tab claimed the round, before this sheet has heard", async () => {
    await cardOpen();
    localStorage.setItem(outboxKey(), JSON.stringify({ at: Date.now(), holder: "other-tab", entries: [] }));
    await choose("use");
    expect(resolveCount()).not.toHaveBeenCalled();
    expect(hook.current.lock).toBe("elsewhere");
    expect(record()).toMatchObject({ holder: "other-tab", entries: [] });
  });

  it("ends the card on Keep theirs once the round stopped taking counts: theirs stays either way", async () => {
    await cardOpen();
    resolveCount().mockRejectedValue(new ConvexError({ code: "COUNT_NOT_COUNTING", message: "This count isn’t taking counts now." }));
    await choose("keep");
    expect(hook.current.conflicts).toEqual([]);
    expect(hook.current.draftOf(lineId("line_a"))).toBeUndefined();
    expect(hook.current.status).toMatchObject({ unsaved: 0, refused: 0 });
    expect(stored()).toEqual([]);
  });
});

describe("Web Locks hand-offs", () => {
  beforeEach(() => setLocks(webLocks()));
  afterEach(() => Reflect.deleteProperty(window.navigator, "locks"));

  it("tells each sheet that loses the round, however often it changes hands", async () => {
    const server = fakeServer();
    const a = await openSheet();
    const b = await openSheet();
    await wait(300);
    await act(async () => b.hook.current.takeOver());
    expect([a.hook.current.lock, b.hook.current.lock]).toEqual(["elsewhere", "owner"]);
    await act(async () => a.hook.current.takeOver());
    expect([a.hook.current.lock, b.hook.current.lock]).toEqual(["owner", "elsewhere"]);
    await act(async () => b.hook.current.takeOver());
    expect([a.hook.current.lock, b.hook.current.lock]).toEqual(["elsewhere", "owner"]);
    await act(async () => a.hook.current.edit(line("line_a"), "5"));
    await wait();
    expect(server.calls).toEqual([]);
  });

  it("tells a sheet that got the round by waiting when a third takes it over", async () => {
    fakeServer();
    const a = await openSheet();
    const b = await openSheet();
    await wait(300);
    expect(b.hook.current.lock).toBe("elsewhere");
    await act(async () => a.root.unmount());
    await wait(0);
    expect(b.hook.current.lock).toBe("owner");
    const c = await openSheet();
    await wait(300);
    await act(async () => c.hook.current.takeOver());
    expect([b.hook.current.lock, c.hook.current.lock]).toEqual(["elsewhere", "owner"]);
  });

  it("falls back to a lease, once, where the page may not use Web Locks", async () => {
    let requests = 0;
    setLocks({ request: () => { requests += 1; return Promise.reject(new DOMException("Not allowed here.", "SecurityError")); } });
    const server = fakeServer();
    await mount();
    expect(requests).toBe(1);
    expect(hook.current.lock).toBe("owner");
    await edit(line("line_a"), "5");
    await wait();
    expect(server.applied).toHaveLength(1);
  });
});

describe("what the phone keeps", () => {
  it("keeps each staff member's counts apart, under a key that isn't their email", () => {
    saveOutbox(sessionId, "Ann@Example.com", [{ lineId: lineId("line_a"), text: "5", base: 0, key: "count-ann", seq: 1 }]);
    expect(loadOutbox(sessionId, "ann@example.com")).toHaveLength(1);
    expect(loadOutbox(sessionId, "ben@example.com")).toEqual([]);
    expect(Object.keys(localStorage).join(" ")).not.toContain("example.com");
  });

  it("keeps the counter's email out of a conflict kept on the phone, while the open card still names them", async () => {
    const server = fakeServer();
    server.rows.set("line_a", { rev: 1, qty: 4 });
    await mount();
    await edit(line("line_a"), "2");
    await wait();
    expect(hook.current.conflicts).toEqual([expect.objectContaining({ theirs: expect.objectContaining({ byLabel: "nok@example.com" }) })]);
    expect(hook.current.conflicts[0].restored).toBeUndefined();
    expect(stored()[0].answer).toMatchObject({ kind: "conflict", theirs: { byLabel: null } });
    expect(JSON.stringify(localStorage)).not.toContain("nok@example.com");
  });

  it("claims the round's record while the sheet is open, and leaves nothing once it closes with nothing kept", async () => {
    fakeServer();
    await mount();
    expect(record()).toMatchObject({ holder: expect.any(String), entries: [] });
    await leave();
    expect(record()).toBeNull();
  });

  it("names no one on a card back from storage kept before names were left out, and drops the name from it", async () => {
    saveOutbox(sessionId, null, [{
      lineId: lineId("line_a"), text: "2", base: 0, key: "count-old", seq: 1, sent: true,
      answer: { kind: "conflict", revision: 1, theirs: { countedQty: 4, byLabel: "nok@example.com", at: 1 } },
    }]);
    fakeServer();
    await mount();
    expect(hook.current.conflicts).toEqual([expect.objectContaining({ restored: true, theirs: expect.objectContaining({ byLabel: null }) })]);
    expect(JSON.stringify(localStorage)).not.toContain("nok@example.com");
  });

  it("drops a kept entry whose answer it can't read, so a card never breaks on it", () => {
    const entry = { lineId: "line_a", text: "5", base: 0, key: "count-1", seq: 1 };
    localStorage.setItem(`stock.countOutbox:${sessionId}:me`, JSON.stringify({ at: Date.now(), entries: [
      entry,
      { ...entry, key: "count-2", seq: 2, answer: { kind: "conflict" } },
      { ...entry, key: "count-3", seq: 3, answer: { kind: "conflict", revision: 1, theirs: { countedQty: "4", byLabel: null, at: 1 } } },
      { ...entry, key: "count-4", seq: 4, answer: { kind: "refused", code: "COUNT_NOT_COUNTING" } },
      { ...entry, key: "count-5", seq: 5, answer: { kind: "conflict", revision: 1, theirs: { countedQty: 4, byLabel: null, at: 1 } } },
    ] }));
    expect(stored().map((kept) => kept.key)).toEqual(["count-1", "count-5"]);
  });

  it("tries a write again once the older set is gone, before it keeps counts in this page only", async () => {
    fakeServer();
    await mount();
    await goOffline();
    await edit(line("line_a"), "5");
    // Full until the older set is removed, as storage over its quota.
    const real = window.localStorage;
    let full = true;
    const quota = {
      getItem: (key: string) => real.getItem(key),
      removeItem: (key: string) => { full = false; real.removeItem(key); },
      setItem: (key: string, value: string) => { if (full) throw new Error("QuotaExceededError"); real.setItem(key, value); },
    };
    const spy = vi.spyOn(window, "localStorage", "get").mockReturnValue(quota as unknown as Storage);
    try {
      await edit(line("line_b"), "3");
    } finally {
      spy.mockRestore();
    }
    expect(hook.current.durable).toBe(true);
    expect(JSON.parse(localStorage.getItem(`stock.countOutbox:${sessionId}:me`)!).entries.map((entry: { text: string }) => entry.text)).toEqual(["5", "3"]);
  });

  it("orders a new number after every number the phone keeps for the round", async () => {
    // Kept by a sheet that held the round before, under a later order.
    saveOutbox(sessionId, null, [{ lineId: lineId("line_b"), text: "2", base: 0, key: "count-later", seq: 9 }]);
    online = false;
    fakeServer();
    await mount();
    await edit(line("line_c"), "1");
    expect(stored().find((entry) => entry.lineId === "line_c")!.seq).toBe(10);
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

  it("drops sheet leases a closed tab left behind, after a day", async () => {
    const lease = (hours: number) => JSON.stringify({ id: "gone-tab", at: Date.now() - hours * 3_600_000 });
    localStorage.setItem("stock.countSheet:session_old:me:lease", lease(25));
    localStorage.setItem("stock.countSheet:session_recent:me:lease", lease(1));
    vi.resetModules();
    const fresh = await import("@/components/stock/count-outbox");
    fresh.loadOutbox("session_recent" as Id<"stockCountSessions">, null);
    expect(localStorage.getItem("stock.countSheet:session_old:me:lease")).toBeNull();
    expect(localStorage.getItem("stock.countSheet:session_recent:me:lease")).not.toBeNull();
  });

  it("drops a sheet lease it can't read, and goes on pruning the rest", async () => {
    localStorage.setItem("stock.countSheet:session_broken:me:lease", "{not json");
    localStorage.setItem("stock.countSheet:session_old:me:lease", JSON.stringify({ id: "gone-tab", at: Date.now() - 25 * 3_600_000 }));
    localStorage.setItem("stock.countOutbox:session_old:me", JSON.stringify({ at: Date.now() - 31 * 86_400_000, entries: [] }));
    vi.resetModules();
    const fresh = await import("@/components/stock/count-outbox");
    fresh.loadOutbox("session_recent" as Id<"stockCountSessions">, null);
    expect(localStorage.length).toBe(0);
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

  it("sends a later batch as the number shown once the connection drops while the first batch is out", async () => {
    const server = fakeServer();
    await mount();
    for (let index = 0; index < 51; index += 1) await match(line(`line_${index}`), 3);
    server.mode = "hold";
    await wait();
    expect(current.calls).toHaveLength(1);
    await goOffline();
    server.mode = "answer";
    await server.release();
    expect(entriesOf(1)).toEqual([{ lineId: "line_50", quantity: 3, mode: "replace", clientKey: expect.any(String), expectedRevision: 0 }]);
  });

  it("turns a match back from the phone that never went out into the number shown, when it opens offline", async () => {
    saveOutbox(sessionId, null, [{ lineId: lineId("line_a"), text: "7", base: 0, key: "count-kept-1", seq: 1, matchSystem: true }]);
    fakeServer();
    online = false;
    await mount();
    await goOnline();
    expect(entriesOf(0)).toEqual([{ lineId: "line_a", quantity: 7, mode: "replace", clientKey: "count-kept-1", expectedRevision: 0 }]);
  });

  it("sends a match back from the phone as it was when it opens online, so its key never goes out with other details", async () => {
    saveOutbox(sessionId, null, [{ lineId: lineId("line_a"), text: "7", base: 0, key: "count-kept-1", seq: 1, matchSystem: true }]);
    const server = fakeServer();
    await mount();
    expect(entriesOf(0)).toEqual([expect.objectContaining({ clientKey: "count-kept-1", quantity: 7, matchSystem: true })]);
    expect(server.applied).toEqual([expect.objectContaining({ quantity: 9, matchSystem: true })]);
  });

  it("lands a match once when the sheet closes as it goes out and the next sheet sends it again", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "hold";
    await match(line("line_a"), 7);
    // Closing sends it at once; the next sheet sends the same key with the same details.
    await leave();
    await reopen();
    expect(current.calls.map((call) => call.map((entry) => [entry.clientKey, entry.matchSystem]))).toEqual([
      [[entriesOf(0)[0].clientKey, true]], [[entriesOf(0)[0].clientKey, true]],
    ]);
    await server.release();
    await server.release();
    expect(server.applied).toHaveLength(1);
    expect(hook.current.status).toMatchObject({ failed: 0, pending: 0, unsaved: 0 });
    expect(stored()).toEqual([]);
  });

  it("keeps a match that went out as a match when the phone reopens offline, so its resend gets the stored result", async () => {
    const server = fakeServer();
    await mount();
    server.mode = "lose";
    await match(line("line_a"), 7);
    await wait();
    server.mode = "answer";
    await goOffline();
    await reload();
    await goOnline();
    expect(current.calls.map((call) => call.map((entry) => [entry.clientKey, entry.matchSystem]))).toEqual([
      [[entriesOf(0)[0].clientKey, true]], [[entriesOf(0)[0].clientKey, true]],
    ]);
    expect(server.applied).toHaveLength(1);
    expect(hook.current.status).toMatchObject({ failed: 0, pending: 0, unsaved: 0 });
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
