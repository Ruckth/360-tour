import { AnswerEvidenceReview } from "./ChatQualityPanel";
import { CHAT_TOOL } from "./chat-tool";
import { ClosedWindowReply } from "./ClosedWindowReply";
import { SmsComposerBar, useSmsComposerGuard } from "./SmsComposerBar";
import { InsertedNote, InsertFlash, ReplyInsertMenu, useReplyInsert } from "./share/ReplyInsertMenu";
import { adminReplyCounterText, MAX_ADMIN_REPLY_LENGTH } from "convex/shared/adminReply";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { buildContactEmailDraftHref } from "@/lib/contact-links";
import Link from "@/platform/link";
import { Disclosure } from "@/components/ui/disclosure";
import type { Id } from "convex/_generated/dataModel";
import {
  ArrowLeft,
  BookmarkPlus,
  Bot,
  CalendarPlus,
  Clock3,
  Copy,
  Hand,
  Info,
  Mail,
  MessageCircle,
  Phone,
  Send,
} from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ChatInput } from "@/components/ui/chat/chat-input";
import { ChatBubble, ChatBubbleMessage, ChatBubbleTimestamp } from "@/components/ui/chat/chat-bubble";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { StatusBadge } from "@/components/admin/StatusBadge";
import {
  ChannelIcon,
  formatDateTime,
  latestColleagueReply,
  relativeTime,
  truncate,
  visitorLabel,
} from "@/components/admin/admin-chat-format";
import type {
  AdminFacebookEvent,
  AdminInstagramEvent,
  AdminLineEvent,
  AdminMessage,
  AdminSession,
  AdminWhatsAppEvent,
  ChannelReplyWindow,
  SessionDetailResult,
  LineReplyMode,
  LineWebhookStatus,
} from "@/components/admin/admin-chat-types";
import { sourceLabel } from "@/components/admin/labels";
import { TONES, type Tone } from "@/components/admin/status-tones";
import { ChatCustomer } from "@/components/admin/customers/ChatCustomer";
import { useStaffAccess } from "@/components/admin/staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import type { SendingReply } from "@/components/admin/useAdminReplyComposer";
import { formatDateRange, staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";

export function chronologicalTranscriptMessages<T>(newestFirst: readonly T[]): T[] {
  return [...newestFirst].reverse();
}

/** Which booking message of ours a guest's line came after, so staff know what they answer. */
function afterOurMessage({ message, at, asked, booking }: NonNullable<AdminMessage["about"]>) {
  const about = booking && [booking.name, "checkIn" in booking ? formatDateRange(booking.checkIn, booking.checkOut) : staffDateTime(booking.start)].filter(Boolean).join(", ");
  return `After our message “${MESSAGE_NAMES[message]}” (${staffDateTime(at)})${about ? ` for ${about}` : ""}.${asked ? " We asked for their flight." : ""}`;
}

/** Whether the transcript already shows this reply: a staff message with its text, newer than what was on screen at Send. */
export function replyArrived(reply: SendingReply, messages: readonly Pick<AdminMessage, "_id" | "role" | "source" | "content">[]) {
  const seen = messages.findIndex((message) => message._id === reply.after);
  return messages.slice(seen + 1).some((message) => message.role !== "user" && message.source !== undefined && message.content === reply.content);
}

/** Contact details behind info; app handles can also identify the guest in the header. */
function ContactLine({ session, allowEmailLink }: { session: AdminSession; allowEmailLink: boolean }) {
  const handle = session.channel === "web" ? session.visitorContactHandle : undefined;
  const phone = session.visitorPhone;
  const email = session.visitorEmail;
  if (!handle && !phone && !email) return null;
  const item = "inline-flex min-w-0 max-w-full items-center gap-1 rounded hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <address aria-label="Contact" className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs not-italic text-muted-foreground">
      {handle ? (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1">
          {session.visitorContactApp ? <ChannelIcon channel={session.visitorContactApp} className="size-3 shrink-0" /> : null}
          <span className="sr-only">{session.visitorContactApp ? sourceLabel(session.visitorContactApp) : "Contact"}:</span>
          <span className="truncate">{handle}</span>
        </span>
      ) : null}
      {phone ? (
        <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className={item}>
          <Phone className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{phone}</span>
        </a>
      ) : null}
      {email && allowEmailLink ? (
        <a href={`mailto:${email}`} className={item}>
          <Mail className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{email}</span>
        </a>
      ) : email ? <span className="inline-flex min-w-0 items-center gap-1"><Mail className="size-3 shrink-0" aria-hidden="true" /><span className="truncate">{email}</span></span> : null}
    </address>
  );
}

function TechnicalRecipient({session}: {session: AdminSession}) {
  const [status, setStatus] = useState("");
  const recipient = session.channelRecipientId || (session.channel !== "web" ? session.visitorContactHandle : undefined);
  if (!recipient) return null;
  const label = sourceLabel(session.channel) + " recipient ID";
  return <DetailRow label={label}><code className="break-all">{recipient}</code>
    <Button type="button" size="sm" variant="ghost" aria-label={"Copy " + label} onClick={async () => {
      try { await navigator.clipboard.writeText(recipient); setStatus("Copied"); }
      catch { setStatus("Select the ID to copy it."); }
    }}><Copy className="size-3.5" aria-hidden="true" />Copy</Button><span role="status">{status}</span></DetailRow>;
}

type DeliveryEvent = AdminLineEvent | AdminFacebookEvent | AdminWhatsAppEvent | AdminInstagramEvent;

const DELIVERY_STATUS: Record<LineWebhookStatus, { label: string; tone: Tone }> = {
  received: { label: "received", tone: "neutral" },
  processing: { label: "processing", tone: "info" },
  replied: { label: "replied", tone: "success" },
  ignored: { label: "ignored", tone: "muted" },
  reconciliation: { label: "needs delivery review", tone: "danger" },
  failed: { label: "failed", tone: "danger" },
  coalesced: { label: "merged into the next message's turn", tone: "muted" },
};

/** How the automatic reply was chosen, in words (raw enum values stay out of the UI). */
const REPLY_MODE_LABELS: Partial<Record<LineReplyMode, string>> = {
  ai: "AI",
  unknown_fallback: "fallback reply",
  postback: "button tap",
  follow: "welcome message",
};

function replyStatusCode(event: DeliveryEvent) {
  if ("lineReplyStatus" in event) return event.lineReplyStatus;
  if ("facebookReplyStatus" in event) return event.facebookReplyStatus;
  if ("whatsappReplyStatus" in event) return event.whatsappReplyStatus;
  if ("instagramReplyStatus" in event) return event.instagramReplyStatus;
  return undefined;
}

/** Label and tone for a channel's latest webhook event, e.g. "LINE replied · AI". */
function deliveryMeta(channel: AdminSession["channel"], event: DeliveryEvent) {
  const status = DELIVERY_STATUS[event.status];
  const code = event.status === "failed" ? replyStatusCode(event) : undefined;
  const mode = event.status === "replied" && event.replyMode ? REPLY_MODE_LABELS[event.replyMode] : undefined;
  return {
    label: `${sourceLabel(channel)} ${status.label}${code ? ` ${code}` : ""}${mode ? ` · ${mode}` : ""}`,
    tone: status.tone,
  };
}

/** How long a colleague's reply stays noted by the reply box. */
const COLLEAGUE_NOTE_MS = 15 * 60_000;

/** Who wrote a transcript message. Guests sit on the left; the AI and staff reply from the right. */
function messageAuthor(message: AdminMessage) {
  if (message.role === "user") return "guest" as const;
  return message.source ? ("staff" as const) : ("ai" as const);
}

const BUBBLE_SURFACE = {
  guest: "bg-muted text-foreground",
  ai: cn("border text-foreground", TONES.accent.bg, TONES.accent.border),
  staff: "bg-primary text-primary-foreground",
} as const;

const WINDOW_WARNING_MS = 3 * 60 * 60 * 1000;

function durationLabel(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="font-semibold text-foreground/80">{label}</dt>
      <dd className="mb-1 break-all sm:mb-0">{children}</dd>
    </>
  );
}

/** Lifecycle, automation and follow-up are independent facts. */
function conversationStatus(session: AdminSession): { label: string; tone: Tone; reason?: string } {
  if (session.adminStatus === "archived") return { label: "Archived", tone: "muted" };
  if (session.adminStatus === "resolved") return {
    label: "Done",
    tone: "success",
    reason: session.inboxReason === "awaiting_guest" ? "Waiting for guest"
      : session.resolutionSource === "ai" ? "AI answered"
      : session.resolutionSource === "staff" ? "Staff answered"
      : session.inboxReason === "no_reply_needed" ? "No reply needed" : "Marked done",
  };
  const reasons: Partial<Record<NonNullable<AdminSession["inboxReason"]>, string>> = {
    handoff: "Staff help needed",
    send_failed: "Reply failed",
    sending: "Sending reply…",
    answering: "AI answering…",
    review_required: "Staff review needed",
  };
  return {
    label: session.needsReply ? "Needs you" : "In progress",
    tone: session.needsReply ? "warning" : "info",
    reason: session.inboxReason ? reasons[session.inboxReason] : undefined,
  };
}

export function AdminSessionDetail({
  canLoadOlderMessages,
  compact = false,
  facebookEvents,
  instagramEvents,
  lineEvents,
  whatsappEvents,
  loadOlderMessages,
  loadingTranscript,
  loadingOlderMessages,
  messages,
  now,
  selectedSession,
  replyDraft,
  onReplyDraftChange,
  onSendReply,
  replyPending,
  sendingReply,
  replyError,
  replyStatus,
  replyWindow,
  linkedStay,
  handoff,
  onAddBusinessFact,
  actions,
  replyAction,
  onBook,
  onFreeTimes,
  actionError,
  followUp,
  composerNotice,
  aiAssist,
  latestAnsweredMessageId,
  messageFooter,
  onBack,
  emptyList,
}: {
  canLoadOlderMessages: boolean;
  compact?: boolean;
  facebookEvents?: AdminFacebookEvent[];
  instagramEvents?: AdminInstagramEvent[];
  lineEvents?: AdminLineEvent[];
  whatsappEvents?: AdminWhatsAppEvent[];
  loadOlderMessages: () => void;
  loadingTranscript: boolean;
  loadingOlderMessages: boolean;
  messages: AdminMessage[];
  now: number;
  selectedSession: AdminSession | null;
  replyDraft: string;
  onReplyDraftChange: (value: string) => void;
  onSendReply: () => Promise<void>;
  /** A reply is on its way: Send waits for it, typing the next one does not. */
  replyPending: boolean;
  /** That reply, shown under the transcript as "Sending…" until the transcript has it. */
  sendingReply?: SendingReply | null;
  replyError: string | null;
  replyStatus: string | null;
  replyWindow?: ChannelReplyWindow;
  handoff?: ReactNode;
  linkedStay?: SessionDetailResult["linkedStay"];
  onAddBusinessFact?: (message: AdminMessage) => void;
  /** Occasional-action menu, rendered on the guest-name row. */
  actions?: ReactNode;
  /** Status action: on the metadata row on phones, beside the menu on wider screens. */
  replyAction?: ReactNode;
  /** Set for staff who may book a stay. */
  onBook?: () => void;
  /** Set for staff who may book a massage. */
  onFreeTimes?: () => void;
  actionError?: ReactNode;
  /** Set when the list beside this pane is empty: the pane says so instead of "choose one". */
  emptyList?: boolean;
  /** Existing task and its direct actions, owned by the same controller as the menu. */
  followUp?: ReactNode;
  composerNotice?: ReactNode;
  /** Staff-only AI draft, withheld reply and uncertain-send notices for the current guest turn. */
  aiAssist?: (canUseDraft: boolean) => ReactNode;
  latestAnsweredMessageId?: Id<"messages">;
  /** Staff-only provenance under each transcript message (accepted automatic replies only). */
  messageFooter?: (message: AdminMessage) => ReactNode;
  onBack?: () => void;
}) {
  const transcriptScrollRef = useRef<HTMLDivElement>(null);
  const previousSessionIdRef = useRef<Id<"conversations"> | null>(null);
  const previousMessageCountRef = useRef(0);
  const previousLatestMessageIdRef = useRef<Id<"messages"> | null>(null);
  const pendingOlderScrollRef = useRef<{ height: number; top: number } | null>(null);
  const nearBottomRef = useRef(true);
  const lastLoadRequestCountRef = useRef<number | null>(null);
  const outgoing = sendingReply && !replyArrived(sendingReply, messages) ? sendingReply : null;
  const smsGuard = useSmsComposerGuard(selectedSession, replyDraft);
  const replyInputRef = useRef<HTMLTextAreaElement>(null);
  const myEmail = useStaffAccess().email;
  const replyInsert = useReplyInsert({ inputRef: replyInputRef, draft: replyDraft, onDraftChange: onReplyDraftChange, max: MAX_ADMIN_REPLY_LENGTH });

  const requestOlderMessages = useCallback(() => {
    const node = transcriptScrollRef.current;
    if (
      !node ||
      !canLoadOlderMessages ||
      loadingOlderMessages ||
      loadingTranscript ||
      lastLoadRequestCountRef.current === messages.length
    ) {
      return;
    }
    pendingOlderScrollRef.current = {
      height: node.scrollHeight,
      top: node.scrollTop,
    };
    lastLoadRequestCountRef.current = messages.length;
    loadOlderMessages();
  }, [canLoadOlderMessages, loadOlderMessages, loadingOlderMessages, loadingTranscript, messages.length]);

  const handleTranscriptScroll = useCallback(() => {
    const node = transcriptScrollRef.current;
    if (!node) return;
    if (node.scrollHeight - node.scrollTop - node.clientHeight < 120) {
      nearBottomRef.current = true;
    } else {
      nearBottomRef.current = false;
    }
    if (node.scrollTop <= 96) requestOlderMessages();
  }, [requestOlderMessages]);

  useLayoutEffect(() => {
    const node = transcriptScrollRef.current;
    if (!node) {
      previousSessionIdRef.current = null;
      previousMessageCountRef.current = 0;
      previousLatestMessageIdRef.current = null;
      pendingOlderScrollRef.current = null;
      lastLoadRequestCountRef.current = null;
      nearBottomRef.current = true;
      return;
    }
    const sessionId = selectedSession?._id ?? null;
    const latestMessageId = messages[messages.length - 1]?._id ?? null;
    const sessionChanged = previousSessionIdRef.current !== sessionId;
    const messagesChanged =
      previousMessageCountRef.current !== messages.length || previousLatestMessageIdRef.current !== latestMessageId;

    if (sessionChanged) {
      pendingOlderScrollRef.current = null;
      lastLoadRequestCountRef.current = null;
      node.scrollTop = node.scrollHeight;
      nearBottomRef.current = true;
    } else if (pendingOlderScrollRef.current && messagesChanged) {
      const previous = pendingOlderScrollRef.current;
      node.scrollTop = node.scrollHeight - previous.height + previous.top;
      pendingOlderScrollRef.current = null;
    } else if (messagesChanged && nearBottomRef.current) {
      // The first page may arrive after the conversation panel mounts.
      node.scrollTop = node.scrollHeight;
    }
    previousSessionIdRef.current = sessionId;
    previousMessageCountRef.current = messages.length;
    previousLatestMessageIdRef.current = latestMessageId;
  }, [messages, selectedSession?._id]);

  // Staff's own reply always comes into view, wherever they were reading.
  const outgoingId = outgoing?.requestId;
  useLayoutEffect(() => {
    const node = transcriptScrollRef.current;
    if (!outgoingId || !node) return;
    node.scrollTop = node.scrollHeight;
    nearBottomRef.current = true;
  }, [outgoingId]);

  if (!selectedSession) {
    return (
      <div className="grid h-full min-h-0 place-items-center p-6 text-center">
        <div className="max-w-xs">
          <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <MessageCircle className="size-5" aria-hidden="true" />
          </span>
          <h2 className="text-base font-semibold">{emptyList ? "No chat to open" : "No chat open"}</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {emptyList
              ? "Change the search or filters in the list to see chats."
              : "Choose a chat from the list to read it and reply."}
          </p>
        </div>
      </div>
    );
  }

  const session = selectedSession;
  const guestName = visitorLabel(session);
  const assignee = session.assignedAdminEmail && (session.assignedAdminEmail === myEmail ? "you" : session.assignedStaffName || session.assignedAdminEmail);
  const colleague = latestColleagueReply(messages);
  const answering = [
    assignee ? `Assigned to ${assignee}` : null,
    colleague && now - colleague.at < COLLEAGUE_NOTE_MS ? `${colleague.name} replied ${relativeTime(colleague.at, now)}` : null,
  ].filter(Boolean).join(" · ");
  const windowClosesAt = replyWindow?.applies ? replyWindow.closesAt : undefined;
  const replyWindowClosed =
    replyWindow?.applies === true && (typeof windowClosesAt !== "number" || now > windowClosesAt);
  const replyWindowClosingSoon =
    !replyWindowClosed && typeof windowClosesAt === "number" && windowClosesAt - now < WINDOW_WARNING_MS;

  const latestEvent: DeliveryEvent | null | undefined =
    session.channel === "line"
      ? (lineEvents?.[0] ?? session.latestLineEvent)
      : session.channel === "facebook"
        ? (facebookEvents?.[0] ?? session.latestFacebookEvent)
        : session.channel === "whatsapp"
          ? (whatsappEvents?.[0] ?? session.latestWhatsAppEvent)
          : session.channel === "instagram"
            ? (instagramEvents?.[0] ?? session.latestInstagramEvent)
            : null;
  const propertyLabel = session.propertyName ?? session.propertySlug ?? "General site";
  const delivery = latestEvent ? { event: latestEvent, ...deliveryMeta(session.channel, latestEvent) } : null;
  const deliveryText = delivery
    ? (delivery.event.messageText ??
      ("postbackData" in delivery.event ? delivery.event.postbackData : undefined) ??
      delivery.event.eventType)
    : "";
  const replyInputId = compact ? "admin-reply-mobile" : "admin-reply-desktop";
  const emailDraftHref = buildContactEmailDraftHref(session.emailFollowUpAddress);
  const replyHintId = `${replyInputId}-hint`;
  const status = conversationStatus(session);
  const latestGuestMessageId = session.latestGuestMessageId ?? messages.filter(message => messageAuthor(message) === "guest").at(-1)?._id;
  // An AI escalation stays flagged (inboxHandoff) even after the guest writes again and the reason becomes staff_reply.
  const escalatedGuestId = session.needsReply && (session.inboxHandoff || session.inboxReason === "handoff") ? latestGuestMessageId : undefined;
  const automationLabel = session.channel === "email" || session.channel === "sms" ? "Staff replies" : session.aiOff ? "Staff only" : session.aiPaused ? "AI paused" : "AI on";

  // What can be done with the chat stands flat under the reply box, so the words of the guest and the answer come first.
  const tools = (insert?: ReactNode) => insert || onBook || onFreeTimes || replyAction || handoff ? (
    <div role="group" aria-label="Chat tools" className="-mx-2 mt-1 flex flex-wrap gap-1">
      {insert}
      {onBook ? <Button type="button" variant="ghost" size="sm" className={CHAT_TOOL} aria-label="Book a stay" onClick={onBook}><CalendarPlus className="size-4" aria-hidden="true" />Book</Button> : null}
      {onFreeTimes ? <Button type="button" variant="ghost" size="sm" className={CHAT_TOOL} aria-label="Send free times" onClick={onFreeTimes}><Clock3 className="size-4" aria-hidden="true" />Free times</Button> : null}
      {replyAction}
      {handoff}
    </div>
  ) : null;

  return (
    <Sheet>
      {/* The messages keep room for themselves: with very large text the whole chat scrolls instead of squeezing them out. */}
      <div className="grid h-full min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(8rem,1fr)_auto] overflow-y-auto overscroll-contain">
        <div className="border-b border-border/60">
          <div data-testid="chat-header" className="grid gap-2 p-3 sm:px-6 sm:py-4">
            <div data-testid="chat-header-name" className="flex min-w-0 items-center gap-1 sm:gap-3">
              {compact && onBack ? <Button type="button" size="icon" variant="ghost" className="size-9 shrink-0 -ml-1" aria-label="Back to chats" onClick={onBack}><ArrowLeft className="size-4" aria-hidden="true" /></Button> : null}
              <div className="min-w-0 flex-1"><h2 className="truncate text-base font-semibold text-foreground">{guestName}</h2></div>
              <div className="ml-auto flex shrink-0 items-center gap-0 sm:gap-1">
                <SheetTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-9 text-muted-foreground" aria-label="Chat details"><Info className="size-4" aria-hidden="true" /></Button></SheetTrigger>
                {actions}
              </div>
            </div>
            <div data-testid="chat-header-meta" className="flex min-w-0 flex-wrap items-center gap-2 sm:hidden">
              <div className="flex min-w-32 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
                <StatusBadge tone={status.tone} label={status.label} className="shrink-0 text-xs" />
                <span className="shrink-0 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{automationLabel}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{sourceLabel(session.channel)}</span>
              </div>
            </div>
            <div className="hidden min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground sm:flex">
              <ChannelIcon channel={session.channel} className="size-3 shrink-0" />
              <span className="sr-only sm:not-sr-only sm:shrink-0">{sourceLabel(session.channel)}</span>
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span className="min-w-0 truncate">{propertyLabel}</span>
              <StatusBadge tone={status.tone} label={status.label} className="ml-1 text-xs" />
              {status.reason ? <span className="shrink-0 text-xs">{status.reason}</span> : null}
              <span className="shrink-0 rounded-full bg-muted px-2 py-1 text-xs">{automationLabel}</span>
            </div>
          </div>
          {actionError}
          {followUp ?? (session.staffTask ? <div className="border-t border-border/40 bg-muted/40 px-4 py-2 text-xs sm:px-6"><span className="font-medium">Follow-up:</span> {session.staffTask}</div> : null)}
          {session.inboxSendError ? <p role="alert" className="border-t border-border/40 px-4 py-2 text-xs text-destructive sm:px-6">{session.inboxSendError}</p> : null}
        </div>

        <div
          ref={transcriptScrollRef}
          onScroll={handleTranscriptScroll}
          aria-busy={loadingTranscript}
          className="min-h-0 overflow-y-auto bg-background/30 px-4 py-5 sm:px-6"
        >
          {loadingTranscript ? (
            <div role="status" className="space-y-4">
              <span className="sr-only">Loading transcript</span>
              <Skeleton className="h-12 w-2/3" />
              <Skeleton className="ml-auto h-16 w-3/5" />
              <Skeleton className="h-10 w-1/2" />
            </div>
          ) : null}
          <div className="space-y-3">
            {loadingOlderMessages ? (
              <div className="flex items-center justify-center gap-2 py-2 text-xs text-muted-foreground">
                <Spinner label="Loading older messages" className="h-3.5 w-3.5" />
                Loading older messages
              </div>
            ) : null}
            {canLoadOlderMessages && !loadingOlderMessages && !loadingTranscript ? (
              <button
                type="button"
                className="block min-h-11 w-full rounded py-2 text-center text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={requestOlderMessages}
              >
                Load older messages
              </button>
            ) : null}
            {messages.map((message, index) => {
              const author = messageAuthor(message);
              const fromGuest = author === "guest";
              const variant = fromGuest ? "received" : "sent";
              const previous = messages[index - 1];
              const sameSender = Boolean(previous) && messageAuthor(previous) === author && previous.staff?.name === message.staff?.name;
              return (
                <ChatBubble
                  key={message._id}
                  data-author={author}
                  className={cn("group", compact ? "max-w-[92%]" : "max-w-[78%]")}
                  variant={variant}
                >
                  <div className={cn("min-w-0", !fromGuest && "text-right")}>
                    <span className={cn("mb-1 block truncate text-xs font-medium text-muted-foreground", sameSender && "sr-only")}>
                      {author === "ai" ? "AI" : author === "staff" ? message.staff?.name ?? "Staff" : guestName}
                    </span>
                    <ChatBubbleMessage
                      // What the guest and replies said is content, not explanation (sentence budget).
                      data-sentence-budget="ignore"
                      className={cn("whitespace-pre-wrap text-left", BUBBLE_SURFACE[author])}
                      variant={variant}
                    >
                      {message.content}
                    </ChatBubbleMessage>
                    <ChatBubbleTimestamp
                      className={fromGuest ? "text-left" : undefined}
                      dateTime={new Date(message.timestamp).toISOString()}
                    >
                      {formatDateTime(message.timestamp)}
                    </ChatBubbleTimestamp>
                    {message.about ? <p className="mt-1 text-xs text-muted-foreground">{afterOurMessage(message.about)}</p> : null}
                    {author === "ai" ? messageFooter?.(message) : null}
                    {fromGuest && message._id === escalatedGuestId && onAddBusinessFact ? (
                      <button
                        type="button"
                        onClick={() => onAddBusinessFact(message)}
                        className={cn("mt-1 inline-flex items-center gap-1 rounded text-xs font-medium text-muted-foreground opacity-0 underline-offset-2 hover:text-foreground hover:underline focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:min-h-11 pointer-coarse:opacity-100")}
                      >
                        <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                        Save answer for AI
                      </button>
                    ) : null}
                  </div>
                </ChatBubble>
              );
            })}
            {outgoing ? (
              <ChatBubble data-author="staff" data-testid="sending-reply" className={compact ? "max-w-[92%]" : "max-w-[78%]"} variant="sent">
                <div className="min-w-0 text-right">
                  <ChatBubbleMessage data-sentence-budget="ignore" className={cn("whitespace-pre-wrap text-left opacity-60", BUBBLE_SURFACE.staff)} variant="sent">
                    {outgoing.content}
                  </ChatBubbleMessage>
                  <span className="mt-1 block text-xs text-muted-foreground">Sending…</span>
                </div>
              </ChatBubble>
            ) : null}
            {!loadingTranscript && messages.length === 0 && !outgoing ? (
              <div className="p-5 text-center text-sm text-muted-foreground">
                {delivery
                  ? `No transcript message is stored yet. Latest ${sourceLabel(session.channel)} event: ${delivery.label}.`
                  : "This visitor opened chat but has not sent a message yet."}
              </div>
            ) : null}
          </div>
        </div>
        {replyWindowClosed ? (
          <div className="border-t border-border/60 bg-card p-3 sm:p-5">
            {aiAssist?.(false)}
            <div
              className={cn("flex items-start gap-3 rounded-lg border p-4", TONES.warning.bg, TONES.warning.border)}
            >
              <Clock3 aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", TONES.warning.text)} />
              <div className="min-w-0 flex-1">
                <div role="status">
                  <p className="text-sm font-semibold">{sourceLabel(session.channel)} reply window has ended</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {sourceLabel(session.channel)} allows free-text replies for 24 hours after the guest’s last message. Check the available follow-up options below.
                  </p>
                  {replyWindow?.applies && replyWindow.lastGuestMessageAt ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Last guest message {relativeTime(replyWindow.lastGuestMessageAt, now)}.
                    </p>
                  ) : null}
                </div>
                {latestGuestMessageId && <ClosedWindowReply key={latestGuestMessageId} sessionId={session._id} replyToMessageId={latestGuestMessageId} instagram={session.channel === "instagram"} />}
                {emailDraftHref ? <a className="mt-2 inline-block text-sm underline" href={emailDraftHref}>Open email draft</a> : null}
              </div>
            </div>
            {replyError ? <p role="alert" className="mt-2 text-xs text-destructive">{replyError}</p> : null}
            {replyStatus ? <p role="status" className="mt-2 text-xs text-muted-foreground">{replyStatus}</p> : null}
            {tools()}
          </div>
        ) : (
          <form
            className="border-t border-border/60 bg-card p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (smsGuard.sendBlocked) return;
              void onSendReply();
            }}
          >
            {answering ? <p data-testid="who-is-answering" className="mb-2 text-xs font-medium text-muted-foreground">{answering}</p> : null}
            {aiAssist?.(true)}
            {session.channel === "sms" ? (
              <SmsComposerBar session={session} draft={replyDraft} onDraftChange={onReplyDraftChange} config={smsGuard.config} />
            ) : null}
            <label className="sr-only" htmlFor={replyInputId}>
              Reply via {sourceLabel(session.channel)}
            </label>
            {/* One row; with very large text the reply box takes its own line rather than squeeze. */}
            <div className="flex flex-wrap items-end gap-2">
              {/* The reply box, with a gold edge that fades once after Insert adds something. */}
              <div className="relative flex min-w-0 flex-[1_1_8rem]">
                <ChatInput
                  ref={replyInputRef}
                  id={replyInputId}
                  aria-label="Type an admin reply"
                  aria-describedby={replyHintId}
                  // A 3:1 field edge and a solid focus ring, 44px tall at every size.
                  className="min-h-11 border-input py-2 leading-6 focus-visible:ring-ring max-md:rounded-xl md:min-h-11"
                  value={replyDraft}
                  onChange={(event) => onReplyDraftChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    } else if (event.key === "Escape") {
                      event.currentTarget.blur();
                    }
                  }}
                  maxLength={MAX_ADMIN_REPLY_LENGTH}
                  disabled={loadingTranscript || !replyWindow}
                  placeholder={`Reply on ${sourceLabel(session.channel)}…`}
                />
                <InsertFlash flash={replyInsert.flash} className="max-md:rounded-xl md:rounded-lg" />
              </div>
              <Button
                type="submit"
                className="min-h-11 max-md:rounded-xl disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
                disabled={replyPending || loadingTranscript || !replyWindow || !replyDraft.trim() || smsGuard.sendBlocked}
                aria-describedby={replyHintId}
              >
                {replyPending ? (
                  <Spinner label="Sending reply" className="text-current" />
                ) : (
                  <Send aria-hidden="true" className="h-4 w-4" />
                )}
                Send
              </Button>
            </div>
            {tools(
              <ReplyInsertMenu
                sessionId={session._id}
                channel={session.channel}
                disabled={loadingTranscript || !replyWindow}
                finalFocus={replyInputRef}
                onInsert={replyInsert.insert}
                className={CHAT_TOOL}
              />,
            )}
            <InsertedNote note={replyInsert.note} />
            <div id={replyHintId}>
              {session.channel === "email" && (
                <p className="mt-2 text-xs text-muted-foreground">
                  To add a clickable action, put its label and link on one line, for example “Villa tour: https://resort.example/tour”.
                </p>
              )}
              <span role="status" className="block text-xs text-muted-foreground">
                {(() => {
                  const counter = adminReplyCounterText(session.channel, replyDraft);
                  return counter ? <span className="mt-2 block">{counter}</span> : null;
                })()}
              </span>
              {composerNotice}
              {replyWindowClosingSoon && typeof windowClosesAt === "number" ? (
                <p role="status" className={cn("mt-2 text-xs font-medium", TONES.warning.text)}>
                  The {sourceLabel(session.channel)} reply window closes in {durationLabel(windowClosesAt - now)}.
                </p>
              ) : null}
            </div>
            {replyError ? (
              <p role="alert" className="mt-2 text-xs text-destructive">
                {replyError}
              </p>
            ) : null}
            {replyStatus ? (
              <p role="status" className="mt-2 text-xs text-muted-foreground">
                {replyStatus}
              </p>
            ) : null}
          </form>
        )}
      </div>
      <SheetContent className="w-[26rem] overflow-y-auto sm:max-w-[calc(100vw-2rem)]">
        <SheetHeader>
          <SheetTitle>Chat details</SheetTitle>
          <SheetDescription>
            {guestName} · {sourceLabel(session.channel)}
          </SheetDescription>
        </SheetHeader>
        <div className="grid gap-3">
          {latestAnsweredMessageId && <InlineErrorBoundary key={latestAnsweredMessageId} message="Couldn’t load what the answer used."><AnswerEvidenceReview messageId={latestAnsweredMessageId} /></InlineErrorBoundary>}
          <ContactLine session={session} allowEmailLink={!replyWindowClosed || !!emailDraftHref} />
          <InlineErrorBoundary resetKey={session._id} message="Couldn’t load the customer."><ChatCustomer conversationId={session._id} /></InlineErrorBoundary>
          {linkedStay ? (
            <Link className="block text-sm underline" href={`/admin/hotel?booking=${encodeURIComponent(linkedStay.bookingId)}`}>
              Linked stay · {linkedStay.propertyName} · {linkedStay.checkIn} to {linkedStay.checkOut}
            </Link>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusBadge tone={status.tone} label={status.label} />
            {status.reason ? <span>{status.reason}</span> : null}
            <span className="inline-flex items-center gap-1.5">{session.aiPaused ? <Hand aria-hidden className="size-3.5" /> : <Bot aria-hidden className="size-3.5" />}{automationLabel}</span>
          </div>
          {session.aiPaused && session.keepWithStaff ? <p className="text-xs text-muted-foreground">Staff handles the next question.</p> : null}
        </div>
        <div className="mt-2 border-t border-border pt-5">
          <dl className="mt-3 grid gap-x-4 gap-y-1.5 text-muted-foreground sm:grid-cols-[max-content_minmax(0,1fr)]">
            <DetailRow label="Assigned staff">{session.assignedStaffName || session.assignedAdminEmail || "Unassigned"}</DetailRow>
            {session.channel === "sms" && session.staffChannelAddress ? <DetailRow label="SMS sender">{session.staffChannelAddress}</DetailRow> : null}
            {session.channel === "sms" ? (
              <DetailRow label="SMS consent">
                {session.smsConsent
                  ? `${session.smsConsent.status === "opted_in" ? "Opted in" : "Opted out"} (${session.smsConsent.phoneE164})`
                  : "Not recorded"}
              </DetailRow>
            ) : null}
            {session.propertyName || session.propertySlug ? <DetailRow label="Villa">{propertyLabel}</DetailRow> : null}
            <DetailRow label="Started">{formatDateTime(session.createdAt)}</DetailRow>
            <DetailRow label="Presence">
              {session.isActive ? "Online" : "Offline"} · last seen {relativeTime(session.lastSeenAt ?? session.createdAt, now)}
            </DetailRow>
            {session.currentPath ? <DetailRow label="Page">{session.currentPath}</DetailRow> : null}
          </dl>
        </div>
        {/* Support and debugging only: closed by default. */}
        <Disclosure label="More" hint="technical" className="mt-4 border-t border-border pt-2 text-xs">
          <dl className="grid gap-x-4 gap-y-1.5 text-muted-foreground sm:grid-cols-[max-content_minmax(0,1fr)]">
            <TechnicalRecipient key={session._id} session={session} />
            <DetailRow label="Visitor ID">{session.visitorId ?? "None"}</DetailRow>
            <DetailRow label="Session ID">{session._id}</DetailRow>
            {delivery ? (
              <DetailRow label="Delivery">
                <span className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone={delivery.tone} label={delivery.label} />
                  {formatDateTime(delivery.event.updatedAt)}
                </span>
                <span className="mt-1 block">{truncate(deliveryText, 120)}</span>
                {delivery.event.error ? (
                  <span className="mt-1 block leading-5 text-destructive">{truncate(delivery.event.error, 260)}</span>
                ) : null}
              </DetailRow>
            ) : null}
            {session.channel === "web" ? (
              <>
                <DetailRow label="Timezone">{session.timeZone ?? "Unknown"}</DetailRow>
                <DetailRow label="Language">{session.browserLanguage ?? "Unknown"}</DetailRow>
                <DetailRow label="Viewport">{session.viewportSize ?? "Unknown"}</DetailRow>
                <DetailRow label="Screen">{session.screenSize ?? "Unknown"}</DetailRow>
                <DetailRow label="Platform">{session.platform ?? "Unknown"}</DetailRow>
                <DetailRow label="Referrer">{session.referrer ?? "None"}</DetailRow>
                <DetailRow label="User agent">{truncate(session.userAgent, 160) || "None"}</DetailRow>
              </>
            ) : null}
          </dl>
        </Disclosure>
      </SheetContent>
    </Sheet>
  );
}
