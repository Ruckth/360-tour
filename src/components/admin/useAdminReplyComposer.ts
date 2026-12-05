"use client";

import { useAuth } from "@/platform/auth";
import type { Id } from "convex/_generated/dataModel";
import { useLayoutEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { DISCARD_CHANGES } from "@/hooks/use-unsaved-guard";
import { sourceLabel } from "@/components/admin/labels";

type SessionId = Id<"conversations">;
type ReplyEntry = {
  draft: string;
  replyToMessageId?: Id<"messages">;
  requestId?: string;
  pending?: boolean;
  error?: string;
  status?: string;
};
type Entries = Partial<Record<SessionId, ReplyEntry>>;

// Unsent replies are kept for this browser tab, so switching chats, leaving Chats or reloading never
// asks and coming back restores the text. Each staff member has their own key, so a shared desk
// computer never shows one person's draft to the next.
const DRAFTS_KEY = "admin-reply-drafts:v1:";

function readDrafts(userId: string | null | undefined): Entries {
  if (!userId) return {};
  try {
    const saved: unknown = JSON.parse(window.sessionStorage.getItem(DRAFTS_KEY + userId) ?? "{}");
    const entries: Entries = {};
    if (!saved || typeof saved !== "object") return entries;
    for (const [id, value] of Object.entries(saved as Record<string, { draft?: unknown; replyToMessageId?: unknown; requestId?: unknown } | null>)) {
      if (typeof value?.draft !== "string" || !value.draft.trim()) continue;
      entries[id as SessionId] = {
        draft: value.draft,
        ...(typeof value.replyToMessageId === "string" ? { replyToMessageId: value.replyToMessageId as Id<"messages"> } : {}),
        ...(typeof value.requestId === "string" ? { requestId: value.requestId } : {}),
      };
    }
    return entries;
  } catch {
    return {};
  }
}

function saveDrafts(userId: string | null | undefined, entries: Entries) {
  if (!userId) return;
  const drafts = Object.fromEntries(Object.entries(entries).flatMap(([id, entry]) => entry?.draft.trim()
    ? [[id, { draft: entry.draft, replyToMessageId: entry.replyToMessageId, requestId: entry.requestId }]]
    : []));
  try {
    if (Object.keys(drafts).length) window.sessionStorage.setItem(DRAFTS_KEY + userId, JSON.stringify(drafts));
    else window.sessionStorage.removeItem(DRAFTS_KEY + userId);
  } catch {
    // Blocked or full storage: the drafts stay in memory while Chats is open.
  }
}

export type AdminReplyComposer = {
  draft: string;
  /** Whether this conversation has an unsent reply saved, for the queue's Draft marker. */
  hasDraft: (sessionId: SessionId) => boolean;
  prepareDiscard: () => Promise<(() => void) | null>;
  pending: boolean;
  error: string | null;
  status: string | null;
  setDraft: (value: string) => void;
  /**
   * Sends the current draft for this session. `onSent` runs only after a successful reply; capture any
   * navigation guard in it at call time, because the inbox may have moved on while the reply was in flight.
   */
  send: (onSent?: (sessionId: SessionId) => void) => Promise<void>;
};

/**
 * Staff reply composer, kept per conversation so a slow reply in one chat never blocks or clears
 * another. Drafts are saved for the browser tab (see `DRAFTS_KEY`) instead of guarding navigation.
 */
export function useAdminReplyComposer(sessionId: SessionId | null, replyToMessageId?: Id<'messages'>): AdminReplyComposer {
  const { getToken, userId } = useAuth();
  const confirm = useConfirm();
  const [store, setStore] = useState(() => ({ userId, entries: readDrafts(userId) }));
  // Another staff member signed in on this tab: show only their own drafts.
  if (store.userId !== userId) setStore({ userId, entries: readDrafts(userId) });
  // Async sends and rapid edits read the latest entries before React commits them.
  const storeRef = useRef(store);
  useLayoutEffect(() => {
    storeRef.current = store;
  }, [store]);
  const entries = store.entries;
  // State lags a render behind; this guards a double submit before React commits `pending`.
  const pendingSessions = useRef(new Set<SessionId>());
  const entry = sessionId ? entries[sessionId] : undefined;
  /** Asks before an action replaces or settles this chat's draft (not before navigation: drafts are kept). */
  async function prepareDiscard() {
    const draft = sessionId ? storeRef.current.entries[sessionId]?.draft : undefined;
    if (draft?.trim() && !(await confirm(DISCARD_CHANGES))) return null;
    return () => {
      if (!sessionId || draft === undefined || storeRef.current.entries[sessionId]?.draft !== draft) return;
      update(sessionId, current => ({ ...current, draft: "" }));
    };
  }

  function update(id: SessionId, patch: (current: ReplyEntry) => ReplyEntry) {
    const current = storeRef.current;
    const next = { userId: current.userId, entries: { ...current.entries, [id]: patch(current.entries[id] ?? { draft: "" }) } };
    storeRef.current = next;
    setStore(next);
    saveDrafts(next.userId, next.entries);
  }

  async function send(onSent?: (sessionId: SessionId) => void) {
    const id = sessionId;
    const content = entry?.draft.trim() ?? "";
    if (!id || !content || pendingSessions.current.has(id)) return;
    if (entry?.replyToMessageId !== replyToMessageId) {
      update(id, (current) => ({
        ...current,
        error: "A new guest message arrived. Read it and edit your draft before sending.",
        status: undefined,
      }));
      return;
    }
    const targetMessageId = entry?.replyToMessageId;
    const requestId = entry?.requestId ?? crypto.randomUUID();
    pendingSessions.current.add(id);
    update(id, (current) => ({ ...current, requestId, pending: true, error: undefined, status: undefined }));
    let sent = false;
    try {
      const token = await getToken({ template: "convex" });
      if (!token) throw new Error("Admin sign-in has expired. Sign in again.");
      const response = await fetch("/api/admin/chat/reply", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sessionId: id,
          requestId,
          content,
          ...(targetMessageId ? { replyToMessageId: targetMessageId } : {}),
        }),
      });
      const result = (await response.json().catch(() => null)) as {
        error?: string;
        channel?: string;
        parts?: number;
      } | null;
      if (!response.ok) {
        throw new Error(
          result?.error ||
            (response.status >= 500
              ? "Reply delivery could not be confirmed. Check the channel before resending."
              : "Unable to send reply"),
        );
      }
      update(id, (current) => ({
        ...current,
        // Keep anything typed while the reply was in flight.
        draft: current.draft.trim() === content && current.replyToMessageId === targetMessageId
          ? "" : current.draft,
        requestId: current.requestId === requestId ? undefined : current.requestId,
        status:
          result?.channel === "web"
            ? "Reply sent"
            : typeof result?.parts === "number" && result.parts > 1
              ? `Reply accepted by ${sourceLabel(result.channel)} in ${result.parts} parts. Delivery is not confirmed.`
              : `Reply accepted by ${sourceLabel(result?.channel)}. Delivery is not confirmed.`,
      }));
      sent = true;
    } catch (error) {
      update(id, (current) => ({
        ...current,
        error: error instanceof Error ? error.message : "Unable to send reply",
      }));
    } finally {
      pendingSessions.current.delete(id);
      update(id, (current) => ({ ...current, pending: false }));
    }
    // Outside the try: a navigation problem is not a failed reply.
    if (sent) onSent?.(id);
  }

  return {
    draft: entry?.draft ?? "",
    hasDraft: (id) => Boolean(entries[id]?.draft.trim()),
    prepareDiscard,
    pending: entry?.pending ?? false,
    error: entry?.error ?? null,
    status: entry?.status ?? null,
    setDraft: (value) => {
      if (sessionId) update(sessionId, (current) => ({
        ...current,
        draft: value,
        replyToMessageId,
        requestId:
          value.trim() === current.draft.trim() && replyToMessageId === current.replyToMessageId
            ? current.requestId
            : undefined,
        error: undefined,
        status: undefined,
      }));
    },
    send,
  };
}
