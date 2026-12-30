import { useHeldAuth } from "@/lib/react/held-session";
import type { Id } from "convex/_generated/dataModel";
import { useSyncExternalStore } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { DISCARD_CHANGES } from "@/hooks/use-unsaved-guard";
import { sourceLabel } from "@/components/admin/labels";
import { errorText } from "@/shared/format/errors";

type SessionId = Id<"conversations">;
/** A reply on its way: it left the box, and is shown as "Sending…" until the transcript has it. */
export type SendingReply = {
  content: string;
  requestId: string;
  replyToMessageId?: Id<"messages">;
  /** The newest message on screen when it was sent; its own copy in the transcript comes after this one. */
  after?: Id<"messages">;
};
type ReplyEntry = {
  draft: string;
  replyToMessageId?: Id<"messages">;
  requestId?: string;
  /** The newest transcript message's time when this draft was started. */
  seenAt?: number;
  sending?: SendingReply;
  error?: string;
  status?: string;
};
type Entries = Partial<Record<SessionId, ReplyEntry>>;
/** What the open transcript shows, to tell staff about a reply that came in while they were writing. */
type Thread = { newestAt?: number; colleagueReply?: { at: number; name: string } };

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
    for (const [id, value] of Object.entries(saved as Record<string, { draft?: unknown; replyToMessageId?: unknown; requestId?: unknown; seenAt?: unknown } | null>)) {
      if (typeof value?.draft !== "string" || !value.draft.trim()) continue;
      entries[id as SessionId] = {
        draft: value.draft,
        ...(typeof value.replyToMessageId === "string" ? { replyToMessageId: value.replyToMessageId as Id<"messages"> } : {}),
        ...(typeof value.requestId === "string" ? { requestId: value.requestId } : {}),
        ...(typeof value.seenAt === "number" ? { seenAt: value.seenAt } : {}),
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

/**
 * A reply that was not sent, back in the box: with its request id, so sending it unchanged cannot send it
 * twice. If staff typed on meanwhile, it goes above that text, as a new reply to the newer guest message.
 */
function takeBack({ sending: reply, ...entry }: ReplyEntry): ReplyEntry {
  if (!reply) return entry;
  if (entry.draft.trim()) return { ...entry, draft: `${reply.content}\n${entry.draft}`, requestId: undefined };
  return { ...entry, draft: reply.content, replyToMessageId: reply.replyToMessageId, requestId: reply.requestId };
}

function saveDrafts(userId: string, entries: Entries) {
  if (!userId) return;
  const key = DRAFTS_KEY + userId;
  // A reload while a reply is on its way brings it back to the box, unconfirmed, under the same request id.
  const drafts = Object.fromEntries(Object.entries(entries).flatMap(([id, current]) => {
    const entry = current && takeBack(current);
    return entry?.draft.trim() ? [[id, { draft: entry.draft, replyToMessageId: entry.replyToMessageId, requestId: entry.requestId, seenAt: entry.seenAt }]] : [];
  }));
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
  /** The reply on its way, for the transcript to show at once. */
  sending: SendingReply | null;
  error: string | null;
  status: string | null;
  setDraft: (value: string) => void;
  /**
   * Sends the current draft for this session and empties the box, so staff can type the next reply; one
   * reply per chat goes out at a time, as on the server. A reply that is not sent returns to the box.
   * `onSent` runs only after a successful reply; capture any navigation guard in it at call time, because
   * the inbox may have moved on while the reply was in flight. `after`: the newest message on screen.
   */
  send: (onSent?: (sessionId: SessionId) => void, after?: Id<"messages">) => Promise<void>;
};

/**
 * Staff reply composer, kept per conversation so a slow reply in one chat never blocks or clears
 * another. Drafts are saved for the browser tab (see `DRAFTS_KEY`) instead of guarding navigation.
 */
export function useAdminReplyComposer(sessionId: SessionId | null, replyToMessageId?: Id<'messages'>, thread?: Thread): AdminReplyComposer {
  const { getToken, userId } = useHeldAuth();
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

  async function send(onSent?: (sessionId: SessionId) => void, after?: Id<"messages">) {
    const id = sessionId;
    // The store as it is now: a double submit can come before React renders `sending`.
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
    let seenAt = saved?.seenAt;
    sending.add(sendKey);
    // A question, asked once: Send stays available whatever the colleague wrote.
    const news = thread?.colleagueReply;
    if (news && seenAt !== undefined && news.at > seenAt) {
      seenAt = news.at;
      update(id, (current) => ({ ...current, seenAt }));
      if (!(await confirm({
        title: `${news.name} replied while you were writing`,
        description: "Read their reply above. Send yours as well?",
        confirmLabel: "Send reply",
        cancelLabel: "Keep editing",
      }))) {
        sending.delete(sendKey);
        return;
      }
    }
    update(id, () => ({ draft: "", seenAt, sending: { content, requestId, replyToMessageId: targetMessageId, after } }));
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
      // Convex tells the transcript before this answer arrives, so the message is already there.
      update(id, (current) => ({
        ...current,
        sending: undefined,
        status:
          result?.channel === "web"
            ? "Reply sent"
            : typeof result?.parts === "number" && result.parts > 1
              ? `Reply accepted by ${sourceLabel(result.channel)} in ${result.parts} parts. Delivery is not confirmed.`
              : `Reply accepted by ${sourceLabel(result?.channel)}. Delivery is not confirmed.`,
      }));
      sent = true;
    } catch (error) {
      update(id, (current) => ({ ...takeBack(current), error: errorText(error, "Unable to send reply") }));
    } finally {
      sending.delete(sendKey);
    }
    // Outside the try: a navigation problem is not a failed reply.
    if (sent) onSent?.(id);
  }

  return {
    draft: entry?.draft ?? "",
    hasDraft: (id) => Boolean(entries[id]?.draft.trim()),
    prepareDiscard,
    pending: Boolean(entry?.sending),
    sending: entry?.sending ?? null,
    error: entry?.error ?? null,
    status: entry?.status ?? null,
    setDraft: (value) => {
      if (sessionId) update(sessionId, (current) => ({
        ...current,
        draft: value,
        replyToMessageId,
        seenAt: current.draft.trim() ? current.seenAt : thread?.newestAt,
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
