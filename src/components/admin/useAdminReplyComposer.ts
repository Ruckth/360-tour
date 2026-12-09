"use client";

import { useAuth } from "@/platform/auth";
import type { Id } from "convex/_generated/dataModel";
import { useSyncExternalStore } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { DISCARD_CHANGES } from "@/hooks/use-unsaved-guard";
import { sourceLabel } from "@/components/admin/labels";
import { errorText } from "@/lib/staff-bookings";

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
// One store per staff member for the whole tab, changed one conversation at a time: a reply that
// finishes after Chats unmounted touches only its own chat. It also keeps the drafts when storage is
// blocked or full, so they still outlive Chats until the tab reloads.
const stores = new Map<string, Entries>();
const storeListeners = new Set<() => void>();
// Sends in flight, per staff member and chat, across remounts of the composer.
const sending = new Set<string>();

function subscribeDrafts(listener: () => void) {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function loadDrafts(userId: string): Entries {
  const entries: Entries = {};
  if (!userId) return entries;
  try {
    const saved: unknown = JSON.parse(window.sessionStorage.getItem(DRAFTS_KEY + userId) ?? "{}");
    if (!saved || typeof saved !== "object") return entries;
    for (const [id, value] of Object.entries(saved as Record<string, { draft?: unknown; replyToMessageId?: unknown; requestId?: unknown } | null>)) {
      if (typeof value?.draft !== "string" || !value.draft.trim()) continue;
      entries[id as SessionId] = {
        draft: value.draft,
        ...(typeof value.replyToMessageId === "string" ? { replyToMessageId: value.replyToMessageId as Id<"messages"> } : {}),
        ...(typeof value.requestId === "string" ? { requestId: value.requestId } : {}),
      };
    }
  } catch {
    // Blocked storage or a damaged value: start empty.
  }
  return entries;
}

/** This staff member's drafts; "" (signed out) is kept in memory only. */
function draftsOf(userId: string): Entries {
  let entries = stores.get(userId);
  if (!entries) {
    entries = loadDrafts(userId);
    stores.set(userId, entries);
  }
  return entries;
}

function saveDrafts(userId: string, entries: Entries) {
  if (!userId) return;
  const key = DRAFTS_KEY + userId;
  const drafts = Object.fromEntries(Object.entries(entries).flatMap(([id, entry]) => entry?.draft.trim()
    ? [[id, { draft: entry.draft, replyToMessageId: entry.replyToMessageId, requestId: entry.requestId }]]
    : []));
  const text = Object.keys(drafts).length ? JSON.stringify(drafts) : null;
  try {
    if (text) window.sessionStorage.setItem(key, text);
    else window.sessionStorage.removeItem(key);
  } catch {
    // Blocked or full: the store above keeps the drafts. The stored copy must not bring back a reply
    // that was sent or cleared since, so drop it, or empty it if removing fails.
    try {
      if (text) window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, "{}");
    } catch {
      // Storage is unusable; a reload restores nothing from it.
    }
  }
}

/** Changes one conversation's entry, read from the store as it is now (never from a component's copy). */
function updateDraft(userId: string, id: SessionId, patch: (current: ReplyEntry) => ReplyEntry) {
  const current = draftsOf(userId);
  const entries = { ...current, [id]: patch(current[id] ?? { draft: "" }) };
  stores.set(userId, entries);
  saveDrafts(userId, entries);
  for (const listener of storeListeners) listener();
}

const NO_DRAFTS: Entries = {};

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
  const owner = userId ?? "";
  const confirm = useConfirm();
  const entries = useSyncExternalStore(subscribeDrafts, () => draftsOf(owner), () => NO_DRAFTS);
  const entry = sessionId ? entries[sessionId] : undefined;
  /** Asks before an action replaces or settles this chat's draft (not before navigation: drafts are kept). */
  async function prepareDiscard() {
    const draft = sessionId ? draftsOf(owner)[sessionId]?.draft : undefined;
    if (draft?.trim() && !(await confirm(DISCARD_CHANGES))) return null;
    return () => {
      if (!sessionId || draft === undefined || draftsOf(owner)[sessionId]?.draft !== draft) return;
      update(sessionId, current => ({ ...current, draft: "" }));
    };
  }

  function update(id: SessionId, patch: (current: ReplyEntry) => ReplyEntry) {
    updateDraft(owner, id, patch);
  }

  async function send(onSent?: (sessionId: SessionId) => void) {
    const id = sessionId;
    // The store as it is now: a double submit can come before React renders `pending`.
    const saved = id ? draftsOf(owner)[id] : undefined;
    const content = saved?.draft.trim() ?? "";
    const sendKey = `${owner}\n${id}`;
    if (!id || !content || sending.has(sendKey)) return;
    if (saved?.replyToMessageId !== replyToMessageId) {
      update(id, (current) => ({
        ...current,
        error: "A new guest message arrived. Read it and edit your draft before sending.",
        status: undefined,
      }));
      return;
    }
    const targetMessageId = saved?.replyToMessageId;
    const requestId = saved?.requestId ?? crypto.randomUUID();
    sending.add(sendKey);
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
        error: errorText(error, "Unable to send reply"),
      }));
    } finally {
      sending.delete(sendKey);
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
