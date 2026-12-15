import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useCallback, useEffect, useRef, useState } from "react";
import { COUNT_SAVE_BATCH, COUNT_SAVE_DELAY, parseCount, type CountEntryProblem } from "./count-display";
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
  /** "Matches the system": the server saves the line's balance at the moment the save lands. */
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
type Store = { drafts: Map<LineId, CountDraft>; saved: Map<LineId, Saved>; conflicts: Map<LineId, CountConflict>; sending: Set<LineId> };

const emptyStore = (): Store => ({ drafts: new Map(), saved: new Map(), conflicts: new Map(), sending: new Set() });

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
 * The maps in `store` are what the saves work on; render reads `view`, a copy published after
 * every change. Entries are replaced, never mutated, so a published copy never changes under React.
 */
export function useCountAutosave({ branchId, sessionId, delay = COUNT_SAVE_DELAY }: {
  branchId: Id<"branches">; sessionId: Id<"stockCountSessions">; delay?: number;
}) {
  const saveCounts = useMutation(api.commerce.stockCount.saveCounts);
  const resolveCountConflict = useMutation(api.commerce.stockCount.resolveCountConflict);
  const store = useRef<Store>(emptyStore());
  const timer = useRef<number | undefined>(undefined);
  const [view, setView] = useState<Store>(emptyStore);
  const [inFlight, setInFlight] = useState(0);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  // The latest round and mutations, so `flush` keeps one identity and runs on unmount only.
  const backend = useRef({ branchId, sessionId, saveCounts, resolveCountConflict });
  useEffect(() => { backend.current = { branchId, sessionId, saveCounts, resolveCountConflict }; });

  const publish = useCallback(() => {
    const { drafts, saved, conflicts, sending } = store.current;
    setView({ drafts: new Map(drafts), saved: new Map(saved), conflicts: new Map(conflicts), sending: new Set(sending) });
  }, []);

  const setDraft = (lineId: LineId, patch: Partial<CountDraft>) => {
    const draft = store.current.drafts.get(lineId);
    if (draft) store.current.drafts.set(lineId, { ...draft, ...patch });
  };

  const keep = (lineId: LineId, value: Saved) => {
    const current = store.current.saved.get(lineId);
    if (!current || value.revision >= current.revision) store.current.saved.set(lineId, value);
  };

  const flush = useCallback(async function send(includeFailed = false) {
    window.clearTimeout(timer.current);
    const { drafts, conflicts, sending } = store.current;
    // A line whose save is still on its way waits for that answer.
    const ready = [...drafts].filter(([lineId, draft]) =>
      !sending.has(lineId) && (draft.state === "queued" || (includeFailed && draft.state === "failed")));
    if (!ready.length) return;
    for (const [lineId, draft] of ready) {
      drafts.set(lineId, { ...draft, state: "saving" });
      sending.add(lineId);
    }
    setFailure(null);
    publish();
    for (let start = 0; start < ready.length; start += COUNT_SAVE_BATCH) {
      const entries = ready.slice(start, start + COUNT_SAVE_BATCH).map(([lineId, draft]) => ({
        lineId, quantity: Number(draft.text.trim()), mode: "replace" as const, clientKey: draft.key, expectedRevision: draft.base,
        ...(draft.matchSystem ? { matchSystem: true } : {}),
      }));
      setInFlight((n) => n + 1);
      try {
        const { branchId, sessionId, saveCounts } = backend.current;
        const { results } = await saveCounts({ branchId, sessionId, entries });
        let any = false;
        results.forEach((result, index) => {
          const draft = drafts.get(result.lineId);
          const mineNow = draft?.key === result.clientKey;
          if (result.kind === "saved") {
            any = true;
            keep(result.lineId, { countedQty: result.countedQty, revision: result.revision });
            // Typed again while this was on its way: the next save builds on this one.
            if (mineNow) drafts.delete(result.lineId);
            else if (draft) setDraft(result.lineId, { base: result.revision });
            return;
          }
          if (result.kind === "refused") {
            if (mineNow) setDraft(result.lineId, { state: "refused", refusal: { data: { code: result.code, message: result.message } } });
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
        for (const entry of entries) {
          if (drafts.get(entry.lineId)?.key === entry.clientKey) setDraft(entry.lineId, { state: "failed" });
        }
        setFailure(error);
      } finally {
        for (const entry of entries) sending.delete(entry.lineId);
        setInFlight((n) => n - 1);
        // Numbers typed while these were on their way go out after the usual pause.
        if (entries.some((entry) => drafts.get(entry.lineId)?.state === "queued")) {
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => void send(), delay);
        }
        publish();
      }
    }
  }, [delay, publish]);

  const schedule = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), delay);
  }, [delay, flush]);

  // Counts typed just before leaving, and counts that failed, still go out; their keys make a resend harmless.
  useEffect(() => () => { void flush(true); }, [flush]);

  /** The count a line shows: this phone's latest save if the server hasn't caught up yet. */
  const countedOf = (line: LineRef) => {
    const mine = view.saved.get(line._id);
    return mine && mine.revision >= line.revision ? mine.countedQty : line.countedQty;
  };

  function put(line: LineRef, text: string, matchSystem = false) {
    const { drafts, saved, conflicts } = store.current;
    const current = drafts.get(line._id);
    const base = current?.base ?? Math.max(line.revision, saved.get(line._id)?.revision ?? -1);
    const parsed = parseCount(text);
    const conflict = conflicts.get(line._id);
    const state: CountDraftState = parsed.kind === "invalid" ? "invalid" : parsed.kind === "empty" ? "typing" : conflict ? "conflict" : "queued";
    drafts.set(line._id, {
      text, base, key: createOperationKey("count"), state,
      ...(parsed.kind === "invalid" ? { problem: parsed.problem } : {}),
      ...(matchSystem && state === "queued" ? { matchSystem } : {}),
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
      failure,
    },
  };
}

export type CountAutosave = ReturnType<typeof useCountAutosave>;
