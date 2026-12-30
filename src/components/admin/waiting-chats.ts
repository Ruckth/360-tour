import { api } from "convex/_generated/api";
import { useAdminNav } from "./staff-access";
import { useQueryStatus } from "@/shared/convex/use-query-status";

export type WaitingBadge = { text: string; label: string };

/** "3" / "99+" and a spoken "3 chats need you"; null while loading, unavailable, or at zero. */
export function waitingBadge(waiting: number | null | undefined): WaitingBadge | null {
  if (typeof waiting !== "number" || waiting <= 0) return null;
  const text = waiting > 99 ? "99+" : String(waiting);
  return { text, label: `${text} ${waiting === 1 ? "chat needs" : "chats need"} you` };
}

/**
 * Preserve the common Convex subscription while isolating a failed count from its host view. `again` asks a
 * failed count anew: the menu's badge keeps the common subscription, so asking the same way returns its error.
 */
export function useSafeQueueCounts(enabled = true, again = 0) {
  const queue = useQueryStatus(api.messaging.adminChat.queueCounts, enabled ? (again ? { again } : {}) : "skip");
  return queue.status === "error" ? null : queue.data;
}

/** Subscribe only when the staff member can open Chats. */
export function useWaitingChatsBadge(): WaitingBadge | null {
  const canOpenChats = useAdminNav().some((item) => item.href === "/admin/chats");
  return waitingBadge(useSafeQueueCounts(canOpenChats)?.waiting);
}
