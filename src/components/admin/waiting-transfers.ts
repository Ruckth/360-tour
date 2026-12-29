import { api } from "convex/_generated/api";
import { DAY_MS } from "convex/shared/time";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useAdminNav } from "./staff-access";
import { useWaitingChatsBadge, type WaitingBadge } from "./waiting-chats";

/** Sent guest transfers nobody answered; undefined while loading, when it fails, or without the till. */
export function useWaitingTransfers(enabled: boolean) {
  return useQueryStatus(api.bookings.transferChecks.waiting, enabled ? {} : "skip").data;
}

/** The counts the navigation shows, by the page they belong to. */
export function useWaitingBadges(): Record<string, WaitingBadge | null> {
  const chats = useWaitingChatsBadge();
  const transfers = useWaitingTransfers(useAdminNav().some((item) => item.href === "/admin/transfers"));
  const text = transfers?.count ? `${transfers.count}${transfers.more ? "+" : ""}` : null;
  return { "/admin/chats": chats, "/admin/transfers": text ? { text, label: `${text} ${transfers!.count === 1 ? "transfer" : "transfers"} to check` } : null };
}

/** A guest who waits longer than this is late in anyone's eyes. */
export const waitsLong = (since: number, now: number) => now - since >= DAY_MS;

/** "waiting 5 minutes", "waiting 3 hours", "waiting 2 days". */
export function waitedWords(since: number, now: number) {
  const minutes = Math.max(1, Math.floor((now - since) / 60_000)), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  const [n, one] = days ? [days, "day"] : hours ? [hours, "hour"] : [minutes, "minute"];
  return `waiting ${n} ${n === 1 ? one : `${one}s`}`;
}
