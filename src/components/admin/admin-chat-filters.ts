import { resortDateTime } from "convex/shared/time";
import { sourceLabel } from "@/components/admin/labels";
import { statusMeta } from "@/components/admin/status-tones";
import { formatDateTime } from "@/components/admin/admin-chat-format";
import type { AdminSessionStatus, SessionChannelFilter } from "@/components/admin/admin-chat-types";

export type SessionStatus = "needs_reply" | "in_progress" | "active" | "all" | "inactive";
export type EmptyChatFilter = "non_empty" | "empty";

export const statusTabs = [
  { value: "active", label: "Live" },
  { value: "all", label: "All" },
  { value: "inactive", label: "Inactive" },
] satisfies { value: SessionStatus; label: string }[];
export const statusOptions: SessionStatus[] = ["needs_reply", "in_progress", "active", "all", "inactive"];
export type InboxStateFilter = AdminSessionStatus | "done";
export type InboxQueue = "waiting" | "open" | "done";
export const queueTabs = [
  { value: "waiting", label: "Needs you" },
  { value: "open", label: "In progress" },
  { value: "done", label: "Done" },
] satisfies { value: InboxQueue; label: string }[];
export function queueParams(queue: InboxQueue): { view: SessionStatus; state: InboxStateFilter } {
  return { view: queue === "waiting" ? "needs_reply" : queue === "open" ? "in_progress" : "all", state: queue === "done" ? "done" : "open" };
}
export const adminStatusOptions: InboxStateFilter[] = ["open", "done", "resolved", "archived"];
export const adminStatusTabs = adminStatusOptions.map((value) => ({
  value,
  label: value === "done" ? "All done" : statusMeta("chatSession", value).label,
}));
export const emptyFilterOptions = ["non_empty", "empty"] satisfies EmptyChatFilter[];
export const channelFilterOptions = [
  "all",
  "web",
  "line",
  "facebook",
  "whatsapp",
  "instagram",
  "email",
  "sms",
] satisfies SessionChannelFilter[];
export const assignmentTabs = [
  { value: "all", label: "Anyone" },
  { value: "mine", label: "Mine" },
  { value: "unassigned", label: "Unassigned" },
] as const;
export type AssignmentFilter = typeof assignmentTabs[number]["value"];
export const assignmentOptions = assignmentTabs.map(({ value }) => value);
/** Chats asked at a time. */
export const CHATS_PAGE = 10;
// URL param defaults; a param equal to its default is left out of the URL.
export const FILTER_DEFAULTS = {
  view: "needs_reply",
  state: "open",
  empty: "non_empty",
  channel: "all",
  assignment: "all",
  q: "",
  from: "",
  to: "",
} as const;
export type FilterParam = keyof typeof FILTER_DEFAULTS;

export function readOption<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}
export function dateTimeInputToMillis(value: string, boundary: "start" | "end" = "start") {
  if (!value) return undefined;
  // What is typed is resort time, as every time on this page is shown, whatever the device's zone.
  const [date, time = "00:00"] = value.split("T");
  const timestamp = resortDateTime(date, time.slice(0, 5));
  if (!Number.isFinite(timestamp)) return undefined;
  return boundary === "end" ? timestamp + 59_999 : timestamp;
}

export function dateTimeBadgeLabel(value: string) {
  const timestamp = dateTimeInputToMillis(value);
  return typeof timestamp === "number" ? formatDateTime(timestamp) : value;
}

export function emptyFilterLabel(value: EmptyChatFilter) {
  if (value === "empty") return "Without messages";
  return "Not empty";
}

export function channelFilterLabel(channel: SessionChannelFilter) {
  return channel === "all" ? "All" : sourceLabel(channel);
}
