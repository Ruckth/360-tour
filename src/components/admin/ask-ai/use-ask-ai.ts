import { usePaginatedQuery, useMutation, useQuery } from "convex/react";
import { makeFunctionReference, type PaginationOptions, type PaginationResult } from "convex/server";
import { useCallback, useMemo } from "react";
import type { AskAiChange, AskAiTask } from "./ask-ai-types";

/*
 * The one place this page talks to Convex. Everything else in this folder takes plain props, so wiring to the
 * backend (convex/concierge/staffTasks/changes.ts) touches only this file.
 */

const recent = makeFunctionReference<"query", { paginationOpts: PaginationOptions }, PaginationResult<AskAiChange>>("concierge/staffTasks/changes:recent");
const tasks = makeFunctionReference<"query", Record<string, never>, AskAiTask[]>("concierge/staffTasks/changes:tasks");
const prepare = makeFunctionReference<"mutation", { kind: string; args: unknown; editedFrom?: string }, string>("concierge/staffTasks/changes:prepare");
const confirm = makeFunctionReference<"mutation", { changeId: string; typed?: string }, null>("concierge/staffTasks/changes:confirm");
const cancel = makeFunctionReference<"mutation", { changeId: string; reason?: string }, null>("concierge/staffTasks/changes:cancel");
const prepareUndo = makeFunctionReference<"mutation", { changeId: string }, string>("concierge/staffTasks/changes:prepareUndo");

/** This person's changes from the last 30 days, newest first; undefined while the first page loads. */
export function useAskAiChanges() {
  const page = usePaginatedQuery(recent, {}, { initialNumItems: 30 });
  return {
    changes: page.status === "LoadingFirstPage" ? undefined : page.results,
    canLoadMore: page.status === "CanLoadMore",
    loadingMore: page.status === "LoadingMore",
    loadMore: useCallback(() => page.loadMore(30), [page]),
  };
}

/** The tasks this person may use, from the server (never decided by the browser). */
export function useAskAiTasks(): AskAiTask[] | undefined {
  return useQuery(tasks, {});
}

export type AskAiActions = {
  /** A new card from a Tasks-menu form. `editedFrom` replaces that pending card. Resolves with the new card's id. */
  prepare: (kind: string, args: unknown, editedFrom?: string) => Promise<string>;
  confirm: (changeId: string, typed: string) => Promise<void>;
  cancel: (changeId: string, reason: string) => Promise<void>;
  /** A card that undoes a confirmed change. Resolves with the undo card's id. */
  prepareUndo: (changeId: string) => Promise<string>;
};

export function useAskAiActions(): AskAiActions {
  const doPrepare = useMutation(prepare);
  const doConfirm = useMutation(confirm);
  const doCancel = useMutation(cancel);
  const doUndo = useMutation(prepareUndo);
  return useMemo(() => ({
    prepare: (kind, args, editedFrom) => doPrepare({ kind, args, ...(editedFrom ? { editedFrom } : {}) }),
    confirm: async (changeId, typed) => { await doConfirm({ changeId, ...(typed ? { typed } : {}) }); },
    cancel: async (changeId, reason) => { await doCancel({ changeId, ...(reason ? { reason } : {}) }); },
    prepareUndo: (changeId) => doUndo({ changeId }),
  }), [doPrepare, doConfirm, doCancel, doUndo]);
}
