import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { undoEligibility } from "convex/shared/staffTasks";
import { useCallback, useMemo } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { AskAiChange, AskAiTask, UndoPolicy } from "./ask-ai-types";

/*
 * The one place this page talks to Convex (convex/concierge/staffTasks/changes.ts and catalog.ts). Everything else in this
 * folder takes plain props. The server builds the cards; this file only renames its fields onto the page's view-model.
 */

// Spelled out in full so the endpoint-reference guard (tests/unit/architecture-guards.test.ts) sees each one is called.
const recent = api.concierge.staffTasks.changes.recent;
const openPastWindow = api.concierge.staffTasks.changes.openPastWindow;
const get = api.concierge.staffTasks.changes.get;
const prepare = api.concierge.staffTasks.changes.prepare;
const confirm = api.concierge.staffTasks.changes.confirm;
const cancel = api.concierge.staffTasks.changes.cancel;
const prepareUndo = api.concierge.staffTasks.changes.prepareUndo;
const taskList = api.concierge.staffTasks.catalog.list;

type ChangeView = NonNullable<FunctionReturnType<typeof get>>;

function undoPolicy(undo: ChangeView["card"]["undo"]): UndoPolicy {
  switch (undo.type) {
    case "undoable": return { kind: "reverse" };
    case "until": return { kind: "until", until: undo.at };
    case "irreversible": return { kind: "none" };
  }
}

/**
 * One change as the server shows it to this person, as the page's view-model. Whether Undo is open is the shared
 * `undoEligibility` rule run here on the server's fields and the browser's clock (the server enforces it again).
 */
export function toAskAiChange(view: ChangeView, viewer: { isOwner: boolean }, now: number): AskAiChange {
  const { card } = view;
  const eligibility = undoEligibility({
    status: view.status,
    expiresAt: view.expiresAt,
    claimedAt: view.claimedAt,
    progress: view.progress,
    undoneBy: view.undoneBy,
    resolvedAt: view.resolvedAt,
    undo: view.undo,
  }, { mine: view.mine, isOwner: viewer.isOwner }, now);
  return {
    id: view._id,
    kind: view.kind,
    op: view.op,
    impact: card.typedLabel === undefined ? "normal" : "high",
    status: view.status,
    rows: card.rows,
    result: view.result?.rows ?? null,
    progress: view.progress?.rows ?? null,
    createdAt: view.createdAt,
    expiresAt: view.expiresAt,
    claimedAt: view.claimedAt ?? null,
    progressAt: view.progress?.updatedAt ?? null,
    resolvedAt: view.resolvedAt ?? null,
    requesterName: view.requesterName,
    mine: view.mine,
    source: view.source,
    undoOf: view.undoOf ?? null,
    undoneBy: view.undoneBy ?? null,
    undoChain: view.undoChain,
    undo: undoPolicy(card.undo),
    undoable: eligibility.ok,
    undoRefusal: eligibility.ok ? null : { reasonKey: eligibility.reason },
    cancelReason: view.cancelReason ?? null,
    refusal: view.refusal ? { reasonKey: view.refusal } : null,
    typed: view.typed ? { fieldKey: view.typed.labelKey, expected: view.typed.expected, ...(view.typed.hideHint ? { hideHint: true } : {}) } : null,
    args: view.args,
    threadId: view.threadId ?? null,
  };
}

/**
 * The 30-day list with the changes whose undo stays open past it, each once (by id: a change can be in both while it is
 * newer than 30 days), newest first. Exported for its unit test.
 */
export function mergeOpenUndos<View extends { _id: string; createdAt: number }>(listed: readonly View[], open: readonly View[]): View[] {
  const ids = new Set(listed.map((view) => view._id));
  const extra = open.filter((view) => !ids.has(view._id));
  return extra.length ? [...listed, ...extra].sort((a, b) => b.createdAt - a.createdAt) : [...listed];
}

/**
 * Every owner's changes from the last 30 days, newest first, merged with those whose undo is still open past it;
 * undefined while the first page loads. The query's
 * arguments never change, so "Show more" continues the same list (the server carries its cutoff in the cursor).
 * `now` re-checks which changes can still be undone as time passes.
 */
export function useAskAiChanges(now: number) {
  const isOwner = useStaffAccess().role === "owner";
  const page = usePaginatedQuery(recent, {}, { initialNumItems: 30 });
  // Older than 30 days but still undoable (a cost method change waiting to start): after the list, so it stays in reach.
  const older = useQuery(openPastWindow, {});
  const { results, status, loadMore } = page;
  const changes = useMemo(() => {
    if (status === "LoadingFirstPage") return undefined;
    return mergeOpenUndos(results, older ?? []).map((view) => toAskAiChange(view, { isOwner }, now));
  }, [results, older, status, isOwner, now]);
  return {
    changes,
    canLoadMore: status === "CanLoadMore",
    loadingMore: status === "LoadingMore",
    loadMore: useCallback(() => loadMore(30), [loadMore]),
  };
}

/** One change by id (any owner may open any change): undefined while it loads, null when there is none. */
export function useAskAiChange(id: string | null, now: number): AskAiChange | null | undefined {
  const isOwner = useStaffAccess().role === "owner";
  const view = useQuery(get, id ? { changeId: id as Id<"staffTaskChanges"> } : "skip");
  return useMemo(() => (id === null ? null : view === undefined ? undefined : view && toAskAiChange(view, { isOwner }, now)), [id, view, isOwner, now]);
}

/** The tasks this person may use, from the server (never decided by the browser). */
export function useAskAiTasks(): AskAiTask[] | undefined {
  return useQuery(taskList, {});
}

export type AskAiActions = {
  /** A new card from a Tasks-menu form. `editedFrom` replaces that pending card. Resolves with the new card's id. */
  prepare: (kind: string, args: unknown, editedFrom?: string) => Promise<string>;
  confirm: (changeId: string, typed: string) => Promise<void>;
  cancel: (changeId: string, reason: string) => Promise<void>;
  /** A card that undoes a confirmed change. Resolves with the undo card's id. */
  prepareUndo: (changeId: string) => Promise<string>;
};

const asId = (id: string) => id as Id<"staffTaskChanges">;

export function useAskAiActions(): AskAiActions {
  const doPrepare = useMutation(prepare);
  const doConfirm = useMutation(confirm);
  const doCancel = useMutation(cancel);
  const doUndo = useMutation(prepareUndo);
  return useMemo(() => ({
    prepare: async (kind, args, editedFrom) => {
      // The server checks the task and its details; the cast only names the shape the form built.
      const request = { kind, args } as Parameters<typeof doPrepare>[0]["request"];
      const made = await doPrepare({ request, ...(editedFrom ? { editOf: asId(editedFrom) } : {}) });
      return made.changeId;
    },
    // A refusal that ends the card (stale, expired) comes back as its stored status and reaches the card through the
    // list; one the person can fix (a wrong typed value) throws and leaves the card as it was.
    confirm: async (changeId, typed) => { await doConfirm({ changeId: asId(changeId), ...(typed ? { typed } : {}) }); },
    cancel: async (changeId, reason) => { await doCancel({ changeId: asId(changeId), ...(reason ? { reason } : {}) }); },
    prepareUndo: async (changeId) => (await doUndo({ changeId: asId(changeId) })).changeId,
  }), [doPrepare, doConfirm, doCancel, doUndo]);
}
