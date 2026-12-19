import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { CardValue } from "convex/shared/staffTasks";
import { useCallback, useMemo } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { AskAiChange, AskAiTask, UndoPolicy } from "./ask-ai-types";

/*
 * The one place this page talks to Convex (convex/concierge/staffTasks/changes.ts and catalog.ts). Everything else in this
 * folder takes plain props. The server builds the cards; this file only renames its fields onto the page's view-model.
 */

// Spelled out in full so the endpoint-reference guard (tests/unit/architecture-guards.test.ts) sees each one is called.
const recent = api.concierge.staffTasks.changes.recent;
const get = api.concierge.staffTasks.changes.get;
const prepare = api.concierge.staffTasks.changes.prepare;
const confirm = api.concierge.staffTasks.changes.confirm;
const cancel = api.concierge.staffTasks.changes.cancel;
const prepareUndo = api.concierge.staffTasks.changes.prepareUndo;
const taskList = api.concierge.staffTasks.catalog.list;

type ChangeView = NonNullable<FunctionReturnType<typeof get>>;

/** The text a person types to confirm a high-impact card: the value of the row the card names. */
function typedText(value: CardValue | undefined): string | null {
  switch (value?.type) {
    case "text": return value.text;
    case "sku": return value.sku;
    case "method": return value.method;
    case "date": return value.date;
    case "count": return String(value.count);
    default: return null;
  }
}

function undoPolicy(undo: ChangeView["card"]["undo"]): UndoPolicy {
  switch (undo.type) {
    case "undoable": return { kind: "reverse" };
    case "until": return { kind: "until", until: undo.at };
    case "irreversible": return { kind: "none" };
  }
}

/** One change as the server shows it to this person, as the page's view-model. Nothing here decides anything. */
export function toAskAiChange(view: ChangeView): AskAiChange {
  const { card } = view;
  const typedRow = card.typedLabel === undefined ? undefined : card.rows.find((row) => row.label === card.typedLabel);
  const expected = typedText(typedRow?.value);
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
    requesterName: view.requesterEmail,
    mine: view.mine,
    source: view.source,
    undoOf: view.undoOf ?? null,
    undoneBy: view.undoneBy ?? null,
    undo: undoPolicy(card.undo),
    undoable: view.undo.ok,
    undoRefusal: view.undo.ok ? null : { reasonKey: view.undo.reason },
    cancelReason: view.cancelReason ?? null,
    refusal: view.refusal ? { reasonKey: view.refusal } : null,
    typed: card.typedLabel !== undefined && expected !== null ? { fieldKey: card.typedLabel, expected } : null,
    // The server keeps the request on the change but does not send it to the browser; a task's form supplies it.
    args: null,
  };
}

/** This person's changes from the last 30 days, newest first; undefined while the first page loads. */
export function useAskAiChanges() {
  const page = usePaginatedQuery(recent, {}, { initialNumItems: 30 });
  const { results, status, loadMore } = page;
  const changes = useMemo(() => (status === "LoadingFirstPage" ? undefined : results.map(toAskAiChange)), [results, status]);
  return {
    changes,
    canLoadMore: status === "CanLoadMore",
    loadingMore: status === "LoadingMore",
    loadMore: useCallback(() => loadMore(30), [loadMore]),
  };
}

/** One change by id (any owner may open any change): undefined while it loads, null when there is none. */
export function useAskAiChange(id: string | null): AskAiChange | null | undefined {
  const view = useQuery(get, id ? { changeId: id as Id<"staffTaskChanges"> } : "skip");
  return useMemo(() => (id === null ? null : view === undefined ? undefined : view && toAskAiChange(view)), [id, view]);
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
