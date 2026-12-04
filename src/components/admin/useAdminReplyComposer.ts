"use client";

import { useAuth } from "@/platform/auth";
import type { Id } from "convex/_generated/dataModel";
import { useRef, useState } from "react";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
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

export type AdminReplyComposer = {
  draft: string;
  prepareDiscard: () => Promise<(() => void) | null>;
  confirmLeave: () => Promise<boolean>;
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

/** Staff reply composer, kept per conversation so a slow reply in one chat never blocks or clears another. */
export function useAdminReplyComposer(sessionId: SessionId | null, replyToMessageId?: Id<'messages'>): AdminReplyComposer {
  const { getToken } = useAuth();
  const [entries, setEntries] = useState<Partial<Record<SessionId, ReplyEntry>>>({});
  const entriesRef = useRef(entries);
  // State lags a render behind; this guards a double submit before React commits `pending`.
  const pendingSessions = useRef(new Set<SessionId>());
  const entry = sessionId ? entries[sessionId] : undefined;
  const { confirmDiscard } = useUnsavedGuard(Object.values(entries).some(value => Boolean(value?.draft.trim())));
  async function prepareDiscard() {
    const draft = sessionId ? entriesRef.current[sessionId]?.draft : undefined;
    if (draft?.trim() && !(await confirmDiscard())) return null;
    return () => {
      if (!sessionId || draft === undefined || entriesRef.current[sessionId]?.draft !== draft) return;
      update(sessionId, current => ({ ...current, draft: "" }));
    };
  }

  async function confirmLeave() {
    const discard = await prepareDiscard();
    if (!discard) return false;
    discard();
    return true;
  }

  function update(id: SessionId, patch: (current: ReplyEntry) => ReplyEntry) {
    const current = entriesRef.current;
    const next = { ...current, [id]: patch(current[id] ?? { draft: "" }) };
    entriesRef.current = next;
    setEntries(next);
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
    confirmLeave,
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
