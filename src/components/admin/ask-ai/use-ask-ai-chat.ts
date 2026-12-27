import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { AssistantNotice, HowToShown } from "convex/shared/staffAssistant";
import { useCallback, useMemo } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { AskAiChange } from "./ask-ai-types";
import { toAskAiChange } from "./use-ask-ai";

/*
 * The Ask AI chat's link to Convex (convex/concierge/staffAssistant.ts), next to use-ask-ai.ts for the cards. The AI
 * turn runs on the server and can only prepare cards; this file sends messages and reads threads back.
 */

// Spelled out in full so the endpoint-reference guard (tests/unit/architecture-guards.test.ts) sees each one is called.
const status = api.concierge.staffAssistant.status;
const threadList = api.concierge.staffAssistant.threads;
const threadView = api.concierge.staffAssistant.thread;
const wordsShown = api.concierge.liveWords.shown;
const send = api.concierge.staffAssistant.send;
const newThread = api.concierge.staffAssistant.newThread;
const prepare = api.concierge.staffTasks.changes.prepare;
const prepareUndo = api.concierge.staffTasks.changes.prepareUndo;

export type ChatMessage = {
  id: string;
  role: "staff" | "assistant";
  text: string;
  /** An assistant message the server words by key: Commerce.assistant.chat.notices.<notice>. */
  notice: AssistantNotice | null;
  /** Quick replies the AI offered with a question. */
  choices: readonly string[] | null;
  /** The card this reply is about. */
  changeId: string | null;
  /** The guide or page to show with this answer. */
  howTo: HowToShown | null;
  createdAt: number;
};

export type ChatThread = {
  id: string;
  title: string;
  /**
   * When the AI started answering; null when it is not. The server clears it when the turn answers, or closes the turn
   * after TURN_STALE_MS if it never does, so the browser shows "replying" exactly while this is set (no device clock).
   */
  pendingSince: number | null;
  messages: readonly ChatMessage[];
  changes: readonly AskAiChange[];
};

export type ChatThreadSummary = { id: string; title: string; updatedAt: number; pendingSince: number | null };

/** Whether the chat box is on (ASK_AI_ENABLED); undefined while it loads. The Tasks menu works either way. */
export function useAskAiChatEnabled(): boolean | undefined {
  return useQuery(status, {})?.chatEnabled;
}

const THREADS_PAGE = 30;

/** This person's threads, most recently active first, a page at a time; `threads` is undefined while the first page loads. */
export function useAskAiThreads(enabled: boolean) {
  const { results, status, loadMore } = usePaginatedQuery(threadList, enabled ? {} : "skip", { initialNumItems: THREADS_PAGE });
  const threads = useMemo<ChatThreadSummary[] | undefined>(
    () => (status === "LoadingFirstPage" ? undefined : results.map((row) => ({ id: row._id, title: row.title, updatedAt: row.updatedAt, pendingSince: row.pendingSince }))),
    [results, status],
  );
  return {
    threads,
    canLoadMore: status === "CanLoadMore",
    loadingMore: status === "LoadingMore",
    loadMore: useCallback(() => loadMore(THREADS_PAGE), [loadMore]),
  };
}

/**
 * One thread: undefined while it loads, null when there is none (or it is not this person's). `now` re-checks which of
 * its cards can still be undone as time passes.
 */
export function useAskAiThread(threadId: string | null, now: number): ChatThread | null | undefined {
  const isOwner = useStaffAccess().role === "owner";
  const view = useQuery(threadView, threadId ? { threadId: threadId as Id<"staffAssistantThreads"> } : "skip");
  return useMemo(() => {
    if (threadId === null) return null;
    if (!view) return view;
    return {
      id: view._id,
      title: view.title,
      pendingSince: view.pendingSince,
      messages: view.messages.map((message) => ({
        id: message._id, role: message.role, text: message.text, notice: message.notice,
        choices: message.choices, changeId: message.changeId, howTo: message.howTo, createdAt: message.createdAt,
      })),
      changes: view.changes.map((change) => toAskAiChange(change, { isOwner }, now)),
    };
  }, [threadId, view, isOwner, now]);
}

/** The words of the answer being written in this thread; empty before the first. */
export function useAskAiWords(threadId: string): string {
  return useQuery(wordsShown, { threadId: threadId as Id<"staffAssistantThreads"> }) ?? "";
}

export type AskAiChatActions = {
  /** Sends a message; without a thread it starts one. Resolves with the thread it went to. */
  send: (threadId: string | null, text: string) => Promise<string>;
  /** A thread for a Tasks-menu card while no chat is open (the newest one, while it is still empty). */
  newThread: () => Promise<string>;
  /** A Tasks-menu card in a thread. With `editedFrom` the server puts it in that card's thread instead. */
  prepareIn: (threadId: string | null, kind: string, args: unknown, editedFrom?: string) => Promise<string>;
  /** An undo card in a thread; without one the server uses the original change's thread when it is this person's. */
  prepareUndoIn: (threadId: string | null, changeId: string) => Promise<string>;
};

const threadIdOf = (id: string) => id as Id<"staffAssistantThreads">;
const changeIdOf = (id: string) => id as Id<"staffTaskChanges">;

export function useAskAiChatActions(): AskAiChatActions {
  const doSend = useMutation(send);
  const doNewThread = useMutation(newThread);
  const doPrepare = useMutation(prepare);
  const doUndo = useMutation(prepareUndo);
  return useMemo(() => ({
    send: async (threadId, text) => (await doSend({ text, ...(threadId ? { threadId: threadIdOf(threadId) } : {}) })).threadId,
    newThread: async () => await doNewThread({}),
    prepareIn: async (threadId, kind, args, editedFrom) => {
      // The server checks the task and its details; the cast only names the shape the form built.
      const request = { kind, args } as Parameters<typeof doPrepare>[0]["request"];
      const made = await doPrepare({
        request,
        ...(editedFrom ? { editOf: changeIdOf(editedFrom) } : threadId ? { threadId: threadIdOf(threadId) } : {}),
      });
      return made.changeId;
    },
    prepareUndoIn: async (threadId, changeId) =>
      (await doUndo({ changeId: changeIdOf(changeId), ...(threadId ? { threadId: threadIdOf(threadId) } : {}) })).changeId,
  }), [doSend, doNewThread, doPrepare, doUndo]);
}
