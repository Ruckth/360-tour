import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useCallback, useEffect, useRef, useState } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useConnected } from "@/components/checkout/pay-desk-backend";
import { COUNT_SAVE_BATCH, COUNT_SAVE_DELAY, parseCount, type CountEntryProblem } from "./count-display";
import { asShown, loadOutbox, restoreOutbox, saveOutbox, type OutboxEntry } from "./count-outbox";
import { createOperationKey } from "./stock-format";

type LineId = Id<"stockCountLines">;
type LineRef = { _id: LineId; revision: number; countedQty?: number };

/**
 * typing: empty, so nothing to save · queued: waits for the pause · saving: sent · failed: the send
 * failed, kept for Retry · invalid: not a whole number in range · conflict: someone else saved first ·
 * refused: the server takes no count on this line now (`refusal` says why).
 */
export type CountDraftState = "typing" | "queued" | "saving" | "failed" | "invalid" | "conflict" | "refused";
export type CountDraft = {
  text: string; base: number; key: string; state: CountDraftState; problem?: CountEntryProblem;
  /** The order it was typed in; the outbox sends in this order. */
  seq: number;
  /** It went out at least once: the server may hold its key, so its details never change. */
  sent?: boolean;
  /** "Matches the system": the server saves the line's balance at the moment the save lands (see `asShown`). */
  matchSystem?: boolean;
  refusal?: CountRefusal;
};
/** A refusal in the shape `countError` reads. */
type CountRefusal = { data: { code: string; message: string } };
export type CountConflict = {
  lineId: LineId; mine: number; revision: number;
  theirs: { countedQty: number | null; byLabel: string | null; at: number | null };
  /** Why the last choice on this card was refused, shown inside the card. */
  failure?: unknown;
};
type Saved = { countedQty: number; revision: number };
type Store = {
  drafts: Map<LineId, CountDraft>; saved: Map<LineId, Saved>; conflicts: Map<LineId, CountConflict>;
  /** The save on its way for each line: at most one. */
  flight: Map<LineId, OutboxEntry>;
  /** An older number to send again before the line's draft: it went out, so it may be on the server. */
  due: Map<LineId, OutboxEntry>;
  /** The last order number given out. */
  seq: number;
};

const emptyStore = (): Store => ({ drafts: new Map(), saved: new Map(), conflicts: new Map(), flight: new Map(), due: new Map(), seq: 0 });
const copy = (store: Store): Store => ({
  drafts: new Map(store.drafts), saved: new Map(store.saved), conflicts: new Map(store.conflicts), flight: new Map(store.flight), due: new Map(store.due), seq: store.seq,
});
/** Counts on this phone the server hasn't answered for. */
const WAITING: ReadonlySet<CountDraftState> = new Set(["queued", "saving", "failed"]);

const entryOf = (lineId: LineId, draft: CountDraft): OutboxEntry => ({
  lineId, text: draft.text, base: draft.base, key: draft.key, seq: draft.seq,
  ...(draft.matchSystem ? { matchSystem: true as const } : {}), ...(draft.sent ? { sent: true as const } : {}),
});

/** What the phone kept for this round: each line's newest number as a draft waiting to send. */
function restored(entries: OutboxEntry[]): Store {
  const store = emptyStore();
  const { drafts, due } = restoreOutbox(entries);
  for (const [lineId, entry] of drafts) {
    const { text, base, key, seq, sent, matchSystem } = entry;
    store.drafts.set(lineId, { text, base, key, seq, state: "queued", ...(sent ? { sent } : {}), ...(matchSystem ? { matchSystem } : {}) });
  }
  store.due = due;
  store.seq = Math.max(0, ...entries.map((entry) => entry.seq));
  return store;
}

/** The outbox: everything on this phone the server hasn't answered for, oldest first. */
function outbox({ drafts, flight, due }: Store): OutboxEntry[] {
  const entries = new Map<string, OutboxEntry>();
  for (const entry of [...flight.values(), ...due.values()]) entries.set(entry.key, entry);
  for (const [lineId, draft] of drafts) {
    if (WAITING.has(draft.state) && !entries.has(draft.key)) entries.set(draft.key, entryOf(lineId, draft));
  }
  return [...entries.values()].sort((a, b) => a.seq - b.seq);
}

const waits = (store: Store) => store.flight.size > 0 || store.due.size > 0 || [...store.drafts.values()].some((draft) => WAITING.has(draft.state));

/**
 * The count sheet's autosave. Each typed number waits about a second after the last change, then
 * saves with its own random client key and the line revision the counter saw. A retry resends the
 * same key, so the server's dedupe makes it harmless; a new number gets a new key. A line someone
 * else saved meanwhile comes back as a conflict (their count, who, when; never a system number), and
 * a line that takes no count now comes back refused, on its own.
 *
 * A line has at most one save on its way. A number typed meanwhile waits for that answer, then goes
 * out on the revision it returned, so a counter never conflicts with their own save.
 *
 * Every count the server hasn't answered for is kept in the phone's outbox (count-outbox.ts) and comes
 * back after a reload. Offline, nothing is sent: counts wait on the phone. Once connected again they go
 * out in the order they were typed, with the keys they were made with, and `onDelivered` hears how many
 * went in. An entry leaves the outbox only when the server answers for its key: saved, conflict or refused.
 *
 * The maps in `store` are what the saves work on; render reads `view`, a copy published after
 * every change. Entries are replaced, never mutated, so a published copy never changes under React.
 */
export function useCountAutosave({ branchId, sessionId, delay = COUNT_SAVE_DELAY, onDelivered }: {
  branchId: Id<"branches">; sessionId: Id<"stockCountSessions">; delay?: number;
  /** How many lines went in once the counts kept on the phone are all answered, after it reconnected or reopened. */
  onDelivered?: (count: number) => void;
}) {
  const saveCounts = useMutation(api.commerce.stockCount.saveCounts);
  const resolveCountConflict = useMutation(api.commerce.stockCount.resolveCountConflict);
  const staff = useStaffAccess().email;
  const online = useConnected();
  const [initial] = useState(() => restored(loadOutbox(sessionId, staff)));
  const store = useRef<Store>(initial);
  const timer = useRef<number | undefined>(undefined);
  const [view, setView] = useState<Store>(() => copy(initial));
  const [inFlight, setInFlight] = useState(0);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  // False while storage refuses the outbox: then what waits lives in this page only.
  const [durable, setDurable] = useState(true);
  // Lines saved since the phone reconnected (or reopened with counts kept), until nothing waits.
  const delivering = useRef<Set<LineId> | null>(null);
  // The latest round, connection and mutations, so `flush` keeps one identity and runs on unmount only.
  const backend = useRef({ branchId, sessionId, staff, online, saveCounts, resolveCountConflict, onDelivered });
  useEffect(() => { backend.current = { branchId, sessionId, staff, online, saveCounts, resolveCountConflict, onDelivered }; });

  const publish = useCallback(() => {
    setView(copy(store.current));
    const { sessionId, staff } = backend.current;
    setDurable(saveOutbox(sessionId, staff, outbox(store.current)));
  }, []);

  const setDraft = (lineId: LineId, patch: Partial<CountDraft>) => {
    const draft = store.current.drafts.get(lineId);
    if (draft) store.current.drafts.set(lineId, { ...draft, ...patch });
  };

  const keep = (lineId: LineId, value: Saved) => {
    const current = store.current.saved.get(lineId);
    if (!current || value.revision >= current.revision) store.current.saved.set(lineId, value);
  };

  /** Once nothing waits on the phone, says how many lines went in since it reconnected. */
  const delivered = useCallback(() => {
    const lines = delivering.current;
    if (!lines || waits(store.current)) return;
    delivering.current = null;
    if (lines.size) backend.current.onDelivered?.(lines.size);
  }, []);

  const flush = useCallback(async function send(includeFailed = false) {
    window.clearTimeout(timer.current);
    // Offline, every count waits on the phone.
    if (!backend.current.online) return;
    const { drafts, conflicts, flight, due } = store.current;
    const ready: OutboxEntry[] = [];
    for (const [lineId, entry] of due) if (!flight.has(lineId)) ready.push(entry);
    for (const [lineId, draft] of drafts) {
      // A line whose save is still on its way, or with an older number to send first, waits for that answer.
      if (flight.has(lineId) || due.has(lineId)) continue;
      if (draft.state === "queued" || (includeFailed && draft.state === "failed")) ready.push(entryOf(lineId, draft));
    }
    if (!ready.length) return;
    const out = ready.sort((a, b) => a.seq - b.seq).map((entry): OutboxEntry => ({ ...entry, sent: true }));
    for (const entry of out) {
      flight.set(entry.lineId, entry);
      due.delete(entry.lineId);
      const draft = drafts.get(entry.lineId);
      if (draft?.key === entry.key) drafts.set(entry.lineId, { ...draft, state: "saving", sent: true });
    }
    setFailure(null);
    publish();
    for (let start = 0; start < out.length; start += COUNT_SAVE_BATCH) {
      const chunk = out.slice(start, start + COUNT_SAVE_BATCH);
      const entries = chunk.map((entry) => ({
        lineId: entry.lineId, quantity: Number(entry.text.trim()), mode: "replace" as const, clientKey: entry.key, expectedRevision: entry.base,
        ...(entry.matchSystem ? { matchSystem: true } : {}),
      }));
      setInFlight((n) => n + 1);
      try {
        const { branchId, sessionId, saveCounts } = backend.current;
        const { results } = await saveCounts({ branchId, sessionId, entries });
        let any = false;
        results.forEach((result, index) => {
          if (flight.get(result.lineId)?.key === result.clientKey) flight.delete(result.lineId);
          const draft = drafts.get(result.lineId);
          const mineNow = draft?.key === result.clientKey;
          // A newer number held back only by this older one goes out now.
          const freed = draft && !mineNow && draft.state === "failed" && !draft.sent ? { state: "queued" as const } : {};
          if (result.kind === "saved") {
            any = true;
            delivering.current?.add(result.lineId);
            keep(result.lineId, { countedQty: result.countedQty, revision: result.revision });
            // Typed again while this was on its way: the next save builds on this one.
            if (mineNow) drafts.delete(result.lineId);
            else if (draft) setDraft(result.lineId, { base: result.revision, ...freed });
            return;
          }
          if (result.kind === "refused") {
            if (mineNow) setDraft(result.lineId, { state: "refused", refusal: { data: { code: result.code, message: result.message } } });
            else if (draft) setDraft(result.lineId, freed);
            return;
          }
          const sent = entries[index]?.quantity ?? 0;
          const typed = draft ? parseCount(draft.text) : null;
          const mine = typed?.kind === "value" ? typed.value : sent;
          // The same number from someone else: nothing to choose.
          if (result.theirs.countedQty === mine) {
            keep(result.lineId, { countedQty: mine, revision: result.revision });
            drafts.delete(result.lineId);
            conflicts.delete(result.lineId);
            return;
          }
          conflicts.set(result.lineId, { lineId: result.lineId, mine, revision: result.revision, theirs: result.theirs });
          if (draft && draft.state !== "invalid" && draft.state !== "typing") setDraft(result.lineId, { state: "conflict" });
        });
        if (any) setSavedAt(Date.now());
      } catch (error) {
        for (const entry of chunk) {
          if (flight.get(entry.lineId)?.key === entry.key) flight.delete(entry.lineId);
          const draft = drafts.get(entry.lineId);
          if (draft?.key === entry.key) {
            setDraft(entry.lineId, { state: "failed" });
            continue;
          }
          // An older number that may have reached the server goes out again first, with its own key.
          // The newer one waits with it for Retry or the connection, and follows on its answer.
          due.set(entry.lineId, entry);
          if (draft?.state === "queued") setDraft(entry.lineId, { state: "failed" });
        }
        setFailure(error);
      } finally {
        setInFlight((n) => n - 1);
        // Numbers typed while these were on their way go out after the usual pause.
        if (chunk.some((entry) => drafts.get(entry.lineId)?.state === "queued")) {
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => void send(), delay);
        }
        delivered();
        publish();
      }
    }
  }, [delay, delivered, publish]);

  const schedule = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), delay);
  }, [delay, flush]);

  // Counts typed just before leaving, and counts that failed, still go out; their keys make a resend harmless.
  useEffect(() => () => { void flush(true); }, [flush]);

  // Connected again, or opened with counts kept on the phone: send them all, then say how many went in.
  // Losing the connection turns matches that haven't gone out into the numbers shown (see `asShown`).
  const wasOnline = useRef<boolean | null>(null);
  useEffect(() => {
    const before = wasOnline.current;
    wasOnline.current = online;
    if (before === online) return;
    if (online) {
      if (!waits(store.current)) return;
      delivering.current = new Set();
      void flush(true);
      return;
    }
    let changed = false;
    for (const [lineId, draft] of store.current.drafts) {
      const shown = asShown(draft);
      if (shown !== draft) {
        store.current.drafts.set(lineId, shown);
        changed = true;
      }
    }
    if (changed) publish();
  }, [online, flush, publish]);

  /** The count a line shows: this phone's latest save if the server hasn't caught up yet. */
  const countedOf = (line: LineRef) => {
    const mine = view.saved.get(line._id);
    return mine && mine.revision >= line.revision ? mine.countedQty : line.countedQty;
  };

  function put(line: LineRef, text: string, matchSystem = false) {
    const { drafts, saved, conflicts, due } = store.current;
    const current = drafts.get(line._id);
    // A number that went out with no answer yet (failed, or kept from before a reload) may be on the server:
    // it goes out again first, with its own key. One on its way now is answered first anyway.
    if (current?.sent && (current.state === "failed" || current.state === "queued")) due.set(line._id, entryOf(line._id, current));
    const base = current?.base ?? Math.max(line.revision, saved.get(line._id)?.revision ?? -1);
    const parsed = parseCount(text);
    const conflict = conflicts.get(line._id);
    const state: CountDraftState = parsed.kind === "invalid" ? "invalid" : parsed.kind === "empty" ? "typing" : conflict ? "conflict" : "queued";
    drafts.set(line._id, {
      text, base, key: createOperationKey("count"), seq: ++store.current.seq, state,
      ...(parsed.kind === "invalid" ? { problem: parsed.problem } : {}),
      // Offline, a match is kept as the number shown (see `asShown`).
      ...(matchSystem && state === "queued" && online ? { matchSystem } : {}),
    });
    if (conflict && parsed.kind === "value") conflicts.set(line._id, { ...conflict, mine: parsed.value });
    if (state === "queued") schedule();
    publish();
  }

  /** On leaving a box: an empty one shows the saved count again (a count can't be taken back, 0 is a count). */
  function settle(lineId: LineId) {
    if (store.current.drafts.get(lineId)?.state === "typing") {
      store.current.drafts.delete(lineId);
      publish();
    }
  }

  async function resolve(lineId: LineId, choice: "add" | "use" | "keep") {
    const { drafts, conflicts } = store.current;
    const conflict = conflicts.get(lineId);
    if (!conflict) return;
    conflicts.set(lineId, { ...conflict, failure: undefined });
    publish();
    const { branchId, sessionId, resolveCountConflict } = backend.current;
    try {
      const result = await resolveCountConflict({
        branchId, sessionId, lineId, choice,
        quantity: conflict.mine, expectedRevision: conflict.revision, clientKey: createOperationKey("count"),
      });
      if (result.kind === "conflict") {
        conflicts.set(lineId, { ...conflict, revision: result.revision, theirs: result.theirs });
      } else if (result.kind === "refused") {
        conflicts.set(lineId, { ...conflict, failure: { data: { code: result.code, message: result.message } } satisfies CountRefusal });
      } else {
        if (result.countedQty !== null) keep(lineId, { countedQty: result.countedQty, revision: result.revision });
        conflicts.delete(lineId);
        drafts.delete(lineId);
        if (result.kind === "saved") setSavedAt(Date.now());
      }
    } catch (error) {
      conflicts.set(lineId, { ...conflict, failure: error });
    }
    publish();
  }

  const all = [...view.drafts.values()];
  const counted = (state: CountDraftState) => all.filter((draft) => draft.state === state).length;
  return {
    /** Whether saves can reach the server now. */
    online,
    /** Whether the counts waiting here are kept on the phone, so leaving the page doesn't lose them. */
    durable,
    /** Offline, a line whose count waits on this phone to send. */
    waiting: (lineId: LineId) => !online && WAITING.has(view.drafts.get(lineId)?.state ?? "typing"),
    draftOf: (lineId: LineId) => view.drafts.get(lineId),
    conflictOf: (lineId: LineId) => view.conflicts.get(lineId),
    conflicts: [...view.conflicts.values()],
    countedOf,
    /** The text a line's box shows: the draft, else the saved count, else empty (not counted). */
    textOf: (line: LineRef) => view.drafts.get(line._id)?.text ?? String(countedOf(line) ?? ""),
    /** Whether a line has a count on this phone or the server: saved, or on its way. */
    hasCount: (line: LineRef) => {
      const state = view.drafts.get(line._id)?.state;
      return countedOf(line) !== undefined || state === "queued" || state === "saving";
    },
    edit: (line: LineRef, text: string) => put(line, text),
    /** "Matches the system" for a line of an open count: shows `shown`, saves the balance when it lands. */
    match: (line: LineRef, shown: number) => put(line, String(shown), true),
    settle,
    resolve,
    flush: () => flush(),
    retry: () => flush(true),
    status: {
      saving: inFlight > 0 || counted("queued") > 0 || counted("saving") > 0,
      savedAt,
      failed: counted("failed"),
      invalid: counted("invalid"),
      /** Counts on this phone the server doesn't have yet. */
      unsaved: counted("queued") + counted("saving") + counted("failed") + counted("conflict"),
      /** Counts the server took no count for (the line or the round stopped taking counts). */
      refused: counted("refused"),
      /** Counts kept on this phone, waiting to send. */
      pending: all.filter((draft) => WAITING.has(draft.state)).length,
      failure,
    },
  };
}

export type CountAutosave = ReturnType<typeof useCountAutosave>;
