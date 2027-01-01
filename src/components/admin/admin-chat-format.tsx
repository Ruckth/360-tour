import { Globe2, Mail, MessageCircle, MessageSquareText } from "lucide-react";
import { staffDateTime } from "@/shared/format/dates";
import { ContactAppBrandIcon } from "@/components/chat/ContactAppBrandIcon";
import { adminChatVisitorLabel } from "@/components/admin/admin-chat-labels";
import type { AdminMessage, AdminSession, ChannelReplyWindow, SessionChannelFilter } from "@/components/admin/admin-chat-types";
import { cn } from "@/lib/utils";

export function visitorLabel(session?: AdminSession | null) {
  return adminChatVisitorLabel(session);
}

/** The newest staff reply in a transcript (oldest first) that someone else sent. */
export function latestColleagueReply(messages: readonly Pick<AdminMessage, "role" | "source" | "staff" | "timestamp">[]) {
  const reply = messages.findLast((message) => message.role !== "user" && message.source !== undefined && !message.staff?.mine);
  return reply && { at: reply.timestamp, name: reply.staff?.name ?? "Staff" };
}

/** The channel takes no reply any more until the guest writes again. */
export const replyWindowOver = (window: ChannelReplyWindow | undefined, now: number) =>
  window?.applies === true && (typeof window.closesAt !== "number" || now > window.closesAt);

export function relativeTime(timestamp?: number, now = Date.now()) {
  if (!timestamp) return "Unknown";
  const seconds = Math.max(1, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatDateTime(timestamp?: number) {
  if (!timestamp) return "Unknown";
  return staffDateTime(timestamp);
}

/** One line of plain text from a message that may carry Markdown, for list previews. */
export function plainText(value: string) {
  return value
    .replace(/[*_`~]+/g, "")
    .replace(/^\s*(?:#{1,6}|[-+]|\d+\.)\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function truncate(value?: string, max = 96) {
  if (!value) return "";
  return value.length > max ? `${value.slice(0, max - 1)}...` : value;
}

export function ChannelIcon({
  channel,
  className,
}: {
  channel: AdminSession["channel"] | Exclude<SessionChannelFilter, "all">;
  className?: string;
}) {
  if (channel === "line" || channel === "facebook" || channel === "whatsapp" || channel === "instagram") {
    return <ContactAppBrandIcon app={channel} className={className} />;
  }
  if (channel === "web") return <Globe2 className={cn("h-4 w-4", className)} aria-hidden="true" />;
  if (channel === "email") return <Mail className={cn("h-4 w-4", className)} aria-hidden="true" />;
  if (channel === "sms") return <MessageSquareText className={cn("h-4 w-4", className)} aria-hidden="true" />;
  return <MessageCircle className={cn("h-4 w-4", className)} aria-hidden="true" />;
}
