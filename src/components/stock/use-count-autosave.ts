import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useCallback, useEffect, useRef, useState } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useConnected } from "@/components/checkout/pay-desk-backend";
import { COUNT_SAVE_BATCH, COUNT_SAVE_DELAY, parseCount, type CountEntryProblem } from "./count-display";
import {
  answerOutbox, asShown, holdsOutbox, loadOutbox, releaseOutbox, restoreOutbox, saveOutbox, sheetLockName, watchOutbox,
  type ConflictAttempt, type OutboxEntry,
} from "./count-outbox";
import { claimSheet } from "./count-sheet-lock";
import { endScanRun, scanSettled } from "./scan/scan-run";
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
  /** Takes the line back to not counted: a barcode's digits were saved into an empty box (see `mark`). */
  clear?: boolean;
  refusal?: CountRefusal;
  /** Refused, though it went out before and may have landed (the server checks access before it dedupes a key). */
  unsure?: boolean;
};
/** A refusal in the shape `countError` reads. */
type CountRefusal = { data: { code: string; message: string } };
export type CountConflict = {
  lineId: LineId; mine: number; revision: number;
  theirs: { countedQty: number | null; byLabel: string | null; at: number | null };
  /** The save it answered: the card is kept on the phone under its key until the counter chooses. */
  key: string; seq: number;
  /** Back from the phone: who counted isn't kept there, so the card names no one. */
  restored?: boolean;
  /** Why the last choice on this card was refused, shown inside the card. */
  failure?: unknown;
  /**
   * The choice sent last with no answer heard (lost, or the page went away): tapped again, it resends the same key,
   * so the server's dedupe returns what it saved and an addition never counts twice.
   */
  attempt?: ConflictAttempt;
};
/** `countedQty` undefined: the count was taken back. */
type Saved = { countedQty: number | undefined; revision: number };
type Store = {
  drafts: Map<LineId, CountDraft>; saved: Map<LineId, Saved>; conflicts: Map<LineId, CountConflict>;
  /** The save on its way for each line: at most one. */
  flight: Map<LineId, OutboxEntry>;
  /** An older number to send again before the line's draft: it went out, so it may be on the server. */
  due: Map<LineId, OutboxEntry>;
  /**
   * The last order number given out: restoring starts from the highest the phone kept, and only the sheet holding
   * the round writes the phone's set, so the next number comes after every one kept.
   */
  seq: number;
  /** Lines whose older save was let go because the server holds its key with other details (see `flush`). */
  dropped: Set<LineId>;
  /** The newest number of each line that has gone out, by its order number. */
  out: Map<LineId, number>;
};

const emptyStore = (): Store => ({ drafts: new Map(), saved: new Map(), conflicts: new Map(), flight: new Map(), due: new Map(), seq: 0, dropped: new Set(), out: new Map() });
const copy = (store: Store): Store => ({
  drafts: new Map(store.drafts), saved: new Map(store.saved), conflicts: new Map(store.conflicts), flight: new Map(store.flight), due: new Map(store.due),
  seq: store.seq, dropped: new Set(store.dropped), out: new Map(store.out),
});
/** Counts sent while reconnecting or reopening: the keys kept on the phone then, and the lines they saved. */
type Delivery = { keys: Set<string>; lines: Set<LineId>; back: boolean };
/** Counts on this phone the server hasn't answered for. */
const WAITING: ReadonlySet<CountDraftState> = new Set(["queued", "saving", "failed"]);
/** Batch errors no resend fixes: the round, the counter or their access. The counts weren't taken. */
const NEVER_TAKEN: ReadonlySet<string> = new Set(["COUNT_NOT_COUNTER", "STOCK_FORBIDDEN", "COUNT_NOT_COUNTING", "COUNT_NOT_FOUND"]);
/** A line's refusal of one conflict choice that another choice gets past (Add mine past the cap): the card stays. */
const CHOICE_REFUSALS: ReadonlySet<string> = new Set(["COUNT_TOO_LARGE"]);
/** A conflict answered by a save of the counter's own: the server names who saved by their email. */
const ownSave = (label: string | null, staff: string | null) => !!label && !!staff && label.toLowerCase() === staff.toLowerCase();
const errorData = (error: unknown) => (error as { data?: { code?: unknown; message?: unknown } } | null)?.data;
const codeOf = (error: unknown) => (typeof errorData(error)?.code === "string" ? errorData(error)!.code as string : null);

const setDraft = (store: Store, lineId: LineId, patch: Partial<CountDraft>) => {
  const draft = store.drafts.get(lineId);
  if (draft) store.drafts.set(lineId, { ...draft, ...patch });
};

const keep = (store: Store, lineId: LineId, value: Saved) => {
  const current = store.saved.get(lineId);
  if (!current || value.revision >= current.revision) store.saved.set(lineId, value);
};

/** A save no longer on its way or due again. A newer number held back only by it goes out now. Its draft, if still the line's. */
function letGo(store: Store, entry: Pick<OutboxEntry, "lineId" | "key">) {
  const { drafts, flight, due } = store;
  if (flight.get(entry.lineId)?.key === entry.key) flight.delete(entry.lineId);
  if (due.get(entry.lineId)?.key === entry.key) due.delete(entry.lineId);
  const draft = drafts.get(entry.lineId);
  if (draft && draft.key !== entry.key && draft.state === "failed" && !draft.sent) setDraft(store, entry.lineId, { state: "queued" });
  return draft?.key === entry.key ? draft : undefined;
}

/**
 * A count the server didn't take: it stays in view, with why, until the counter has seen it. `unsure`: it went
 * out before, so it may have landed all the same.
 */
function refuse(store: Store, entry: OutboxEntry, refusal: CountRefusal, unsure = false) {
  const own = letGo(store, entry);
  const doubt = unsure ? { unsure } : {};
  if (own) setDraft(store, entry.lineId, { state: "refused", refusal, ...doubt });
  // An older number sent again with its box since cleared: the counter still sees it wasn't taken.
  else if (!store.drafts.has(entry.lineId)) {
    store.drafts.set(entry.lineId, { text: entry.text, base: entry.base, key: entry.key, seq: entry.seq, sent: true, state: "refused", refusal, ...doubt });
  }
}

const entryOf = (lineId: LineId, draft: CountDraft): OutboxEntry => ({
  lineId, text: draft.text, base: draft.base, key: draft.key, seq: draft.seq,
  ...(draft.matchSystem ? { matchSystem: true as const } : {}), ...(draft.clear ? { clear: true as const } : {}), ...(draft.sent ? { sent: true as const } : {}),
});

/** A kept entry as the sheet holds it: a draft waiting to send (after `due`, an older save to send first), or an answer to see. */
function adopt(store: Store, entry: OutboxEntry, due: OutboxEntry | undefined) {
  const { lineId, text, base, key, seq, sent, matchSystem, clear, answer } = entry;
  store.drafts.set(lineId, {
    text, base, key, seq, state: answer?.kind === "conflict" ? "conflict" : answer ? "refused" : "queued",
    ...(sent ? { sent } : {}), ...(matchSystem ? { matchSystem } : {}), ...(clear ? { clear } : {}),
    ...(answer?.kind === "refused" ? { refusal: { data: { code: answer.code, message: answer.message } }, ...(answer.unsure ? { unsure: true } : {}) } : {}),
  });
  if (answer?.kind === "conflict") {
    // Who counted isn't kept on the phone (a set kept before that was still carries a name): the card names no one.
    const theirs = { ...answer.theirs, byLabel: null };
    const attempt = answer.attempt ? { attempt: answer.attempt } : {};
    store.conflicts.set(lineId, { lineId, mine: Number(text), revision: answer.revision, theirs, key, seq, restored: true, ...attempt });
  }
  if (due) store.due.set(lineId, due);
  store.seq = Math.max(store.seq, seq, due?.seq ?? 0);
}

/** What the phone kept for this round: each line's newest number as a draft waiting to send, or the answer still to see. */
function restored(entries: OutboxEntry[], online: boolean): Store {
  const store = emptyStore();
  const { drafts, due } = restoreOutbox(entries, online);
  for (const [lineId, entry] of drafts) adopt(store, entry, due.get(lineId));
  return store;
}

/** A conflict card as the phone keeps it. Who counted stays off the phone: the card back from it names no one. */
const conflictEntry = ({ lineId, mine, revision, theirs, key, seq, attempt }: CountConflict): OutboxEntry => ({
  lineId, text: String(mine), base: revision, key, seq, sent: true,
  answer: { kind: "conflict", revision, theirs: { ...theirs, byLabel: null }, ...(attempt ? { attempt } : {}) },
});

/**
 * The outbox: everything on this phone the server hasn't answered for, and the answers the counter
 * hasn't settled or seen (a conflict card, a count not taken), oldest first.
 */
function outbox({ drafts, flight, due, conflicts }: Store): OutboxEntry[] {
  const entries = new Map<string, OutboxEntry>();
  for (const entry of [...flight.values(), ...due.values()]) entries.set(entry.key, entry);
  for (const [lineId, draft] of drafts) {
    if (entries.has(draft.key)) continue;
    if (WAITING.has(draft.state)) entries.set(draft.key, entryOf(lineId, draft));
    else if (draft.state === "refused" && draft.refusal) {
      entries.set(draft.key, { ...entryOf(lineId, draft), answer: { kind: "refused", ...draft.refusal.data, ...(draft.unsure ? { unsure: true as const } : {}) } });
    }
  }
  for (const conflict of conflicts.values()) entries.set(conflict.key, conflictEntry(conflict));
  return [...entries.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * Each line with a count on this phone the server hasn't answered for: its draft's state, else saving (a
 * save on its way) or failed (an older save to send again, its box since cleared).
 */
function waitingLines({ drafts, flight, due }: Store) {
  const lines = new Map<LineId, CountDraftState>();
  for (const lineId of due.keys()) lines.set(lineId, "failed");
  for (const lineId of flight.keys()) lines.set(lineId, "saving");
  for (const [lineId, draft] of drafts) if (WAITING.has(draft.state)) lines.set(lineId, draft.state);
  return lines;
}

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
 * went in. An entry leaves the outbox once the server saves its key. A conflict or refusal stays, even
 * one that came back after the sheet closed, until the counter settles the card or has seen it.
 * One sheet per round and staff member on the phone keeps and sends counts: the one holding the lock
 * (count-sheet-lock.ts). It reads the outbox once it holds it and claims it with a token of its own; another
 * tab says the count is open there, and can take it over. A tab that lost the lock may hear it late (a tab in
 * the background): it finds the token gone before it writes or sends, and stops then. A sheet that closes with
 * saves on their way lets go at once: the next one sends the same keys again with the same details, and the
 * server's dedupe answers each once. The closed sheet still records the answers it hears, writing only the keys
 * it holds, so it never wipes another's.
 *
 * The maps in `store` are what the saves work on; render reads `view`, a copy published after
 * every change. Entries are replaced, never mutated, so a published copy never changes under React.
 */
export function useCountAutosave({ branchId, sessionId, delay = COUNT_SAVE_DELAY, onDelivered }: {
  branchId: Id<"branches">; sessionId: Id<"stockCountSessions">; delay?: number;
  /**
   * How many lines went in once the counts kept on the phone are all answered, after it reconnected or
   * reopened. `back`: the phone was offline meanwhile.
   */
  onDelivered?: (count: number, back: boolean) => void;
}) {
  const saveCounts = useMutation(api.commerce.stockCount.saveCounts);
  const resolveCountConflict = useMutation(api.commerce.stockCount.resolveCountConflict);
  const staff = useStaffAccess().email;
  const online = useConnected();
  const store = useRef<Store>(emptyStore());
  const timer = useRef<number | undefined>(undefined);
  const [view, setView] = useState<Store>(emptyStore);
  // Until the lock answers, `pending`; `elsewhere`: another tab or sheet has this count open.
  const [lock, setLock] = useState<"pending" | "owner" | "elsewhere">("pending");
  // This hold's claim on the outbox (`saveOutbox`), made each time the lock is granted; empty while this sheet
  // doesn't hold it. A send from an earlier hold only records its answers.
  const token = useRef("");
  const [steal, setSteal] = useState(0);
  const [inFlight, setInFlight] = useState(0);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  // False while storage refuses the outbox: then what waits lives in this page only.
  const [durable, setDurable] = useState(true);
  // The counts kept when the phone reconnected (or reopened with counts kept), until they are all answered.
  const delivering = useRef<Delivery | null>(null);
  // The latest round, connection and mutations, so `flush` keeps one identity and runs on unmount only.
  const backend = useRef({ branchId, sessionId, staff, online, saveCounts, resolveCountConflict, onDelivered });
  useEffect(() => { backend.current = { branchId, sessionId, staff, online, saveCounts, resolveCountConflict, onDelivered }; });

  // Another sheet holds the round now: this one keeps and sends nothing, and says the count is open elsewhere.
  const lose = useCallback(() => {
    token.current = "";
    window.clearTimeout(timer.current);
    delivering.current = null;
    store.current = emptyStore();
    setView(emptyStore());
    setLock("elsewhere");
  }, []);

  // Only the sheet holding the round writes the outbox, and only while its claim is still there.
  const publish = useCallback(() => {
    if (!token.current) return;
    const { sessionId, staff } = backend.current;
    const write = saveOutbox(sessionId, staff, outbox(store.current), token.current);
    if (write === "taken") return lose();
    setView(copy(store.current));
    setDurable(write === "kept");
  }, [lose]);

  /** Once every count kept when it reconnected is answered, says how many lines they saved. */
  const delivered = useCallback(() => {
    const delivery = delivering.current;
    if (!delivery || outbox(store.current).some((entry) => !entry.answer && delivery.keys.has(entry.key))) return;
    delivering.current = null;
    if (delivery.lines.size) backend.current.onDelivered?.(delivery.lines.size, delivery.back);
  }, []);

  const flush = useCallback(async function send(includeFailed = false): Promise<void> {
    window.clearTimeout(timer.current);
    // Keys are coming that may be a scan: send what is there once they are judged, so no part of a barcode goes out.
    const scanning = scanSettled();
    if (scanning) return scanning.then(() => send(includeFailed));
    // Offline, every count waits on the phone. A sheet without the lock sends nothing.
    // The hold this send belongs to. Once the lock moves on (taken over, or this sheet closed), its answers
    // still land on the phone, but only for its own keys (`answerOutbox`), and it sends nothing more.
    const at = token.current;
    if (!backend.current.online || !at) return;
    const live = () => token.current === at;
    const box = store.current;
    const { drafts, conflicts, flight, due } = box;
    const ready: OutboxEntry[] = [];
    for (const [lineId, entry] of due) if (!flight.has(lineId)) ready.push(entry);
    for (const [lineId, draft] of drafts) {
      // A line whose save is still on its way, or with an older number to send first, waits for that answer.
      if (flight.has(lineId) || due.has(lineId)) continue;
      if (draft.state === "queued" || (includeFailed && draft.state === "failed")) ready.push(entryOf(lineId, draft));
    }
    if (!ready.length) return;
    ready.sort((a, b) => a.seq - b.seq);
    // Saves that went out before: one may have landed even if this send is refused outright.
    const resent = new Set(ready.filter((entry) => entry.sent).map((entry) => entry.key));
    // Each line's save is taken now, so no other send picks it up. It is marked sent only as its batch goes out:
    // until then the server can't hold its key, and its details may still change after a reload.
    for (const entry of ready) {
      flight.set(entry.lineId, entry);
      due.delete(entry.lineId);
      const draft = drafts.get(entry.lineId);
      if (draft?.key === entry.key) drafts.set(entry.lineId, { ...draft, state: "saving" });
    }
    setFailure(null);
    /** After a batch: the sheet holding the round keeps its whole outbox; an earlier hold, only these answers. */
    const record = (chunk: OutboxEntry[]) => {
      if (live()) {
        delivered();
        publish();
        return;
      }
      const after = new Map(outbox(box).map((entry) => [entry.key, entry]));
      const answers = new Map<string, OutboxEntry | null>();
      for (const { key } of chunk) {
        const entry = after.get(key);
        if (!entry) answers.set(key, null);
        else if (entry.answer) answers.set(key, entry);
      }
      answerOutbox(backend.current.sessionId, backend.current.staff, answers);
    };
    const sendBatch = async (chunk: OutboxEntry[]): Promise<void> => {
      // Nothing goes out once another sheet holds the round, even before this one has heard: its claim is gone.
      if (!live()) return;
      if (!holdsOutbox(backend.current.sessionId, backend.current.staff, token.current)) return lose();
      const entries = chunk.map((entry) => ({
        lineId: entry.lineId, quantity: Number(entry.text.trim()), mode: "replace" as const, clientKey: entry.key, expectedRevision: entry.base,
        ...(entry.matchSystem ? { matchSystem: true } : {}), ...(entry.clear ? { clear: true } : {}),
      }));
      setInFlight((n) => n + 1);
      try {
        const { branchId, sessionId, saveCounts } = backend.current;
        const { results } = await saveCounts({ branchId, sessionId, entries });
        // Applied to the counts as they were before any keys still coming in.
        await scanSettled();
        let any = false;
        results.forEach((result, index) => {
          const sentEntry = chunk.find((entry) => entry.key === result.clientKey);
          // The line's draft if it is this save, else the newer number on the line (if any).
          const own = letGo(box, { lineId: result.lineId, key: result.clientKey });
          const draft = drafts.get(result.lineId);
          if (result.kind === "saved") {
            any = true;
            box.dropped.delete(result.lineId);
            if (live() && delivering.current?.keys.has(result.clientKey)) delivering.current.lines.add(result.lineId);
            keep(box, result.lineId, { countedQty: result.countedQty ?? undefined, revision: result.revision });
            // Typed again while this was on its way: the next save builds on this one.
            if (own) drafts.delete(result.lineId);
            else if (draft) setDraft(box, result.lineId, { base: result.revision });
            return;
          }
          if (result.kind === "refused") {
            if (sentEntry) refuse(box, sentEntry, { data: { code: result.code, message: result.message } });
            return;
          }
          // The counter's own save, held by the server under the key let go below: the newer number builds on it.
          if (box.dropped.delete(result.lineId) && own && ownSave(result.theirs.byLabel, backend.current.staff)) {
            drafts.set(result.lineId, { ...own, base: result.revision, key: createOperationKey("count"), sent: false, state: "queued" });
            return;
          }
          // A count being taken back has no number to choose: theirs stands.
          if (sentEntry?.clear ? !draft || draft.clear : draft?.clear) {
            keep(box, result.lineId, { countedQty: result.theirs.countedQty ?? undefined, revision: result.revision });
            drafts.delete(result.lineId);
            conflicts.delete(result.lineId);
            return;
          }
          const sent = entries[index]?.quantity ?? 0;
          const typed = draft ? parseCount(draft.text) : null;
          const mine = typed?.kind === "value" ? typed.value : sent;
          // The same number from someone else: nothing to choose.
          if (result.theirs.countedQty === mine) {
            keep(box, result.lineId, { countedQty: mine, revision: result.revision });
            drafts.delete(result.lineId);
            conflicts.delete(result.lineId);
            return;
          }
          const prior = conflicts.get(result.lineId);
          conflicts.set(result.lineId, {
            lineId: result.lineId, mine, revision: result.revision, theirs: result.theirs,
            key: prior?.key ?? result.clientKey, seq: prior?.seq ?? sentEntry?.seq ?? ++box.seq,
          });
          if (draft && draft.state !== "invalid" && draft.state !== "typing") setDraft(box, result.lineId, { state: "conflict" });
        });
        if (any && live()) setSavedAt(Date.now());
      } catch (error) {
        await scanSettled();
        const code = codeOf(error);
        // The server holds one of these keys with other details (see `restoreOutbox`), which fails the whole
        // batch. The rest go again one at a time; the key it holds is let go, since the server keeps that save
        // from this counter and the line shows it. One key never blocks the batch, Send, or leaving.
        if (code === "STOCK_KEY_CONFLICT") {
          if (chunk.length > 1) {
            for (const entry of chunk) {
              if (!live()) break;
              await sendBatch([entry]);
            }
          } else {
            // A newer number on the line was typed on the revision before that save; its conflict is the counter's own.
            box.dropped.add(chunk[0].lineId);
            if (letGo(box, chunk[0])) drafts.delete(chunk[0].lineId);
          }
          return;
        }
        // No resend fixes this (the round, the counter or their access): the counts weren't taken, and the
        // counter sees why and dismisses them. One that went out before may have landed (`unsure`).
        if (code && NEVER_TAKEN.has(code)) {
          const message = errorData(error)?.message;
          const refusal = { data: { code, message: typeof message === "string" ? message : "" } };
          for (const entry of chunk) refuse(box, entry, refusal, resent.has(entry.key));
          return;
        }
        for (const entry of chunk) {
          if (flight.get(entry.lineId)?.key === entry.key) flight.delete(entry.lineId);
          const draft = drafts.get(entry.lineId);
          if (draft?.key === entry.key) {
            setDraft(box, entry.lineId, { state: "failed" });
            continue;
          }
          // An older number that may have reached the server goes out again first, with its own key.
          // The newer one waits with it for Retry or the connection, and follows on its answer.
          due.set(entry.lineId, entry);
          if (draft?.state === "queued") setDraft(box, entry.lineId, { state: "failed" });
        }
        if (live()) setFailure(error);
      } finally {
        setInFlight((n) => n - 1);
        // Numbers typed while these were on their way go out after the usual pause.
        if (live() && chunk.some((entry) => drafts.get(entry.lineId)?.state === "queued")) {
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => void send(), delay);
        }
        record(chunk);
      }
    };
    for (let start = 0; start < ready.length; start += COUNT_SAVE_BATCH) {
      // The lock moved on: the sheet holding it now sends the rest, with the same keys.
      if (!live()) break;
      // A match that hasn't gone out goes as the number shown once the phone is offline, as its draft does (`asShown`).
      const chunk = ready.slice(start, start + COUNT_SAVE_BATCH)
        .map((entry): OutboxEntry => ({ ...(backend.current.online ? entry : asShown(entry)), sent: true }));
      for (const entry of chunk) {
        flight.set(entry.lineId, entry);
        const draft = drafts.get(entry.lineId);
        if (draft?.key === entry.key) drafts.set(entry.lineId, { ...draft, sent: true });
        box.out.set(entry.lineId, Math.max(box.out.get(entry.lineId) ?? 0, entry.seq));
      }
      publish();
      await sendBatch(chunk);
    }
  }, [delay, delivered, publish, lose]);

  const schedule = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), delay);
  }, [delay, flush]);

  // Counts typed just before leaving, and counts that failed, still go out; their keys make a resend harmless.
  useEffect(() => () => { endScanRun(); void flush(true); }, [flush]);

  /** Sends the counts the phone keeps, then says how many went in. A delivery already under way goes on. */
  const deliver = useCallback((back: boolean) => {
    const kept = outbox(store.current).filter((entry) => !entry.answer);
    if (!kept.length) return;
    const delivery = delivering.current ?? { keys: new Set<string>(), lines: new Set<LineId>(), back: false };
    for (const entry of kept) delivery.keys.add(entry.key);
    delivery.back ||= back;
    delivering.current = delivery;
    void flush(true);
  }, [flush]);

  // Connected again: send what waited, then say how many went in (lines a delivery saved before another drop
  // still count). Losing the connection turns matches that haven't gone out into the numbers shown (`asShown`).
  const wasOnline = useRef<boolean | null>(null);
  useEffect(() => {
    const before = wasOnline.current;
    wasOnline.current = online;
    if (before === online || !token.current) return;
    if (online) {
      deliver(before === false);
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
  }, [online, deliver, publish]);

  // The lock (count-sheet-lock.ts): only its holder reads the outbox, keeps counts and sends them. Once it
  // holds it, what the phone kept comes back and goes out. A sheet without it holds nothing. Declared after
  // the unmount send above, so that send goes out before the lock is let go; the next holder sends the same
  // keys again, and the server's dedupe answers each once.
  useEffect(() => {
    const release = claimSheet(sheetLockName(sessionId, staff), steal > 0, {
      granted: () => {
        token.current = createOperationKey("sheet");
        store.current = restored(loadOutbox(sessionId, staff), backend.current.online);
        // The claim: a tab that lost the lock and hasn't heard yet writes and sends nothing from now on.
        setDurable(saveOutbox(sessionId, staff, outbox(store.current), token.current, true) === "kept");
        setView(copy(store.current));
        setFailure(null);
        setLock("owner");
        if (backend.current.online) deliver(false);
      },
      elsewhere: lose,
    });
    return () => {
      const held = token.current;
      token.current = "";
      window.clearTimeout(timer.current);
      delivering.current = null;
      if (held) releaseOutbox(sessionId, staff, held);
      release();
    };
  }, [sessionId, staff, steal, deliver, lose]);

  // Another tab changed the outbox. Claimed by another sheet: this one has lost the round, whether or not the
  // lock has said so yet. Changed or removed under this sheet's claim: it keeps its own counts there again.
  useEffect(() => watchOutbox(sessionId, staff, (holder) => {
    if (!token.current) return;
    if (holder === token.current) publish();
    else if (holder === null) {
      setDurable(saveOutbox(sessionId, staff, outbox(store.current), token.current, true) === "kept");
    } else lose();
  }), [sessionId, staff, publish, lose]);

  /** The count a line shows: this phone's latest save if the server hasn't caught up yet. */
  const countedOf = (line: LineRef) => {
    const mine = view.saved.get(line._id);
    return mine && mine.revision >= line.revision ? mine.countedQty : line.countedQty;
  };

  function put(line: LineRef, text: string, matchSystem = false, clear = false) {
    if (!token.current) return;
    const { drafts, saved, conflicts, due } = store.current;
    const current = drafts.get(line._id);
    // A number that went out with no answer yet (failed, or kept from before a reload) may be on the server:
    // it goes out again first, with its own key. One on its way now is answered first anyway.
    if (current?.sent && (current.state === "failed" || current.state === "queued")) due.set(line._id, entryOf(line._id, current));
    const base = current?.base ?? Math.max(line.revision, saved.get(line._id)?.revision ?? -1);
    const parsed = parseCount(text);
    const conflict = conflicts.get(line._id);
    const state: CountDraftState = clear ? "queued" : parsed.kind === "invalid" ? "invalid" : parsed.kind === "empty" ? "typing" : conflict ? "conflict" : "queued";
    drafts.set(line._id, {
      text, base, key: createOperationKey("count"), seq: ++store.current.seq, state,
      ...(parsed.kind === "invalid" ? { problem: parsed.problem } : {}),
      // Offline, a match is kept as the number shown (see `asShown`).
      ...(matchSystem && state === "queued" && online ? { matchSystem } : {}), ...(clear ? { clear } : {}),
    });
    // A choice sent for the old number is a different save: the next tap makes a new key.
    if (conflict && parsed.kind === "value" && parsed.value !== conflict.mine) conflicts.set(line._id, { ...conflict, mine: parsed.value, attempt: undefined });
    if (state === "queued") schedule();
    publish();
  }

  /** On leaving a box: an empty one shows the saved count again (a count can't be taken back, 0 is a count). */
  function settle(lineId: LineId) {
    if (token.current && store.current.drafts.get(lineId)?.state === "typing") {
      store.current.drafts.delete(lineId);
      publish();
    }
  }

  /**
   * Call before keys that may turn out to be a scan land in a line's box. Returns how to put that line's count back as
   * it was, so a barcode is never kept or sent as a quantity (the pause before a save outlasts a scan's keys). A
   * scanner that stops for longer can have had digits saved by then: the number from before is saved again, or the
   * count taken back. `counted`: the line's saved count before the keys.
   */
  function mark(lineId: LineId, counted: number | undefined) {
    const at = token.current;
    const { drafts, due, conflicts, seq } = store.current;
    const draft = drafts.get(lineId);
    const waiting = due.get(lineId);
    const card = conflicts.get(lineId);
    return () => {
      // Another sheet holds the round now, or nothing typed was kept at all.
      if (!at || token.current !== at) return;
      const box = store.current;
      if ((box.out.get(lineId) ?? 0) > seq) return takeBack(lineId, draft, counted, Boolean(card));
      const resend = box.due.get(lineId);
      if (!draft) {
        box.drafts.delete(lineId);
      } else if (draft.state !== "saving" || box.flight.has(lineId)) {
        box.drafts.set(lineId, draft);
      } else if (resend?.key === draft.key) {
        // Its send failed while the keys came in: it is this line's count again, to retry.
        box.drafts.set(lineId, { ...draft, sent: true, state: "failed" });
      } else {
        box.drafts.delete(lineId);
      }
      if (waiting) box.due.set(lineId, waiting);
      else if (resend && resend.key === draft?.key) box.due.delete(lineId);
      const now = box.conflicts.get(lineId);
      if (card && now) box.conflicts.set(lineId, { ...now, mine: card.mine, attempt: card.attempt });
      if (box.drafts.get(lineId)?.state === "queued") schedule();
      publish();
    };
  }

  /** A number made of a barcode's digits went out: the line gets back what it held. */
  function takeBack(lineId: LineId, before: CountDraft | undefined, counted: number | undefined, carded: boolean) {
    const box = store.current;
    // Someone else counted the line meanwhile: theirs stands.
    if (!carded && box.conflicts.delete(lineId)) {
      box.drafts.delete(lineId);
      return publish();
    }
    const line = { _id: lineId, revision: 0 };
    if (before && WAITING.has(before.state)) put(line, before.text, before.matchSystem, before.clear);
    else if (counted !== undefined) put(line, String(counted));
    else put(line, "", false, true);
  }

  /** The counter has seen the counts the round didn't take: they leave the screen and the phone. */
  function dismissRefused() {
    if (!token.current) return;
    let changed = false;
    for (const [lineId, draft] of store.current.drafts) {
      if (draft.state !== "refused") continue;
      store.current.drafts.delete(lineId);
      changed = true;
    }
    if (changed) publish();
  }

  async function resolve(lineId: LineId, choice: "add" | "use" | "keep") {
    const box = store.current;
    const { drafts, conflicts } = box;
    const conflict = conflicts.get(lineId);
    const at = token.current;
    if (!conflict || !at) return;
    // Nothing goes out once another sheet holds the round, even before this one has heard (as each batch).
    if (!holdsOutbox(backend.current.sessionId, backend.current.staff, at)) return lose();
    // The same choice tapped again goes out under the key it went out with, kept on the phone before it is sent.
    const again = conflict.attempt?.choice === choice;
    const attempt = again ? conflict.attempt! : { choice, key: createOperationKey("count") };
    conflicts.set(lineId, { ...conflict, failure: undefined, attempt });
    publish();
    const { branchId, sessionId, staff, resolveCountConflict } = backend.current;
    // The line or the round takes no count now: the card goes, and the count shows as not taken until the counter
    // has seen it (OK). Keep theirs needs nothing taken, so it just ends. `unsure`: it went out before, and may have landed.
    const notTaken = (refusal: CountRefusal, unsure = false) => {
      conflicts.delete(lineId);
      if (choice === "keep") drafts.delete(lineId);
      else drafts.set(lineId, { text: String(conflict.mine), base: conflict.revision, key: conflict.key, seq: conflict.seq, sent: true, state: "refused", refusal, ...(unsure ? { unsure } : {}) });
    };
    try {
      const result = await resolveCountConflict({
        branchId, sessionId, lineId, choice, quantity: conflict.mine, expectedRevision: conflict.revision, clientKey: attempt.key,
      });
      // Answered: the key is spent, and the next choice gets a new one.
      if (result.kind === "conflict") {
        conflicts.set(lineId, { ...conflict, revision: result.revision, theirs: result.theirs, attempt: undefined });
      } else if (result.kind === "refused") {
        const refusal = { data: { code: result.code, message: result.message } } satisfies CountRefusal;
        if (CHOICE_REFUSALS.has(result.code)) conflicts.set(lineId, { ...conflict, failure: refusal, attempt: undefined });
        else notTaken(refusal);
      } else {
        if (result.countedQty !== null) keep(store.current, lineId, { countedQty: result.countedQty, revision: result.revision });
        conflicts.delete(lineId);
        drafts.delete(lineId);
        if (result.kind === "saved") setSavedAt(Date.now());
      }
    } catch (error) {
      const code = codeOf(error);
      const message = errorData(error)?.message;
      // Refused before the server looks the key up: a choice that went out before may have landed all the same.
      if (code && NEVER_TAKEN.has(code)) notTaken({ data: { code, message: typeof message === "string" ? message : "" } }, again && choice !== "keep");
      else conflicts.set(lineId, { ...conflict, failure: error, attempt });
    }
    if (token.current === at) {
      publish();
      return;
    }
    // The round moved to another sheet meanwhile: the phone still learns how this card ended.
    answerOutbox(sessionId, staff, new Map([[conflict.key, outbox(box).find((entry) => entry.key === conflict.key) ?? null]]));
  }

  const all = [...view.drafts.values()];
  const lines = waitingLines(view);
  const waitingIn = (state: CountDraftState) => [...lines.values()].filter((value) => value === state).length;
  return {
    /** Whether saves can reach the server now. */
    online,
    /** Whether this sheet holds the round on this phone: `elsewhere`, another tab or sheet has it open. */
    lock,
    /** Takes the round over from the tab or sheet holding it. */
    takeOver: () => setSteal((n) => n + 1),
    /** Whether the counts waiting here are kept on the phone, so leaving the page doesn't lose them. */
    durable,
    /** Offline, a line whose count waits on this phone to send. */
    waiting: (lineId: LineId) => !online && lines.has(lineId),
    draftOf: (lineId: LineId) => view.drafts.get(lineId),
    conflicts: [...view.conflicts.values()],
    countedOf,
    /** The text a line's box shows: the draft, else the saved count, else empty (not counted). */
    textOf: (line: LineRef) => view.drafts.get(line._id)?.text ?? String(countedOf(line) ?? ""),
    /** Whether a line has a count on this phone or the server: saved, or on its way. */
    hasCount: (line: LineRef) => {
      const draft = view.drafts.get(line._id);
      if (draft?.clear) return false;
      return countedOf(line) !== undefined || draft?.state === "queued" || draft?.state === "saving";
    },
    edit: (line: LineRef, text: string) => put(line, text),
    /** "Matches the system" for a line of an open count: shows `shown`, saves the balance when it lands. */
    match: (line: LineRef, shown: number) => put(line, String(shown), true),
    settle,
    mark,
    resolve,
    dismissRefused,
    flush: () => flush(),
    retry: () => flush(true),
    status: {
      saving: inFlight > 0 || waitingIn("queued") > 0 || waitingIn("saving") > 0,
      savedAt,
      failed: waitingIn("failed"),
      invalid: all.filter((draft) => draft.state === "invalid").length,
      /** Counts on this phone the server doesn't have yet: waiting to send, or a conflict to settle. */
      unsaved: lines.size + [...view.conflicts.keys()].filter((lineId) => !lines.has(lineId)).length,
      /** Counts the server took no count for (the line or the round stopped taking counts). */
      refused: all.filter((draft) => draft.state === "refused").length,
      /** Of those, counts that went out before and may have landed all the same. */
      unsure: all.filter((draft) => draft.state === "refused" && draft.unsure).length,
      /** Counts kept on this phone, waiting to send. */
      pending: lines.size,
      failure,
    },
  };
}

export type CountAutosave = ReturnType<typeof useCountAutosave>;
