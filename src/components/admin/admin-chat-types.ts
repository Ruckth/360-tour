import type { InboxReason } from "convex/shared/inboxTypes";
import type { MessageAbout } from "convex/shared/notifications/types";
import type { Id } from "convex/_generated/dataModel";

export type AdminSessionStatus = "open" | "resolved" | "archived";

export type SessionChannelFilter = "all" | "web" | "line" | "facebook" | "whatsapp" | "instagram" | "email" | "sms";

export type AdminMessage = {
  _id: Id<"messages">;
  role: "user" | "assistant";
  source?: "admin" | "staff_native";
  content: string;
  timestamp: number;
  /** Who sent a desk reply. A reply from the channel's own app has no name. */
  staff?: { name: string; mine: boolean };
  /** The booking message of ours a guest's WhatsApp line came after. */
  about?: Pick<MessageAbout, "message" | "at" | "asked"> & {
    booking: { name: string | null; checkIn: string; checkOut: string } | { name: string; start: number } | null;
  };
};

export type LineWebhookStatus = "received" | "processing" | "replied" | "ignored" | "failed" | "reconciliation" | "coalesced";
export type LineReplyMode =
  | "ai"
  | "unknown_fallback"
  | "postback"
  | "follow"
  | "ignored"
  | "failed";

export type AdminLineEvent = {
  _id: Id<"channelEvents">;
  eventType: "message" | "follow" | "postback" | "unsupported";
  messageText?: string;
  postbackData?: string;
  status: LineWebhookStatus;
  replyMode?: LineReplyMode;
  lineReplyStatus?: number;
  error?: string;
  createdAt: number;
  updatedAt: number;
  processedAt?: number;
};

export type AdminFacebookEvent = {
  _id: Id<"channelEvents">;
  eventType: "message" | "postback" | "unsupported";
  messageText?: string;
  postbackData?: string;
  status: LineWebhookStatus;
  replyMode?: Exclude<LineReplyMode, "follow">;
  facebookReplyStatus?: number;
  error?: string;
  createdAt: number;
  updatedAt: number;
  processedAt?: number;
};

export type AdminWhatsAppEvent = {
  _id: Id<"channelEvents">;
  eventType: "message" | "unsupported";
  messageText?: string;
  status: LineWebhookStatus;
  replyMode?: Exclude<LineReplyMode, "follow" | "postback">;
  whatsappReplyStatus?: number;
  error?: string;
  createdAt: number;
  updatedAt: number;
  processedAt?: number;
};

export type AdminInstagramEvent = {
  _id: Id<"channelEvents">;
  eventType: "message" | "postback" | "unsupported";
  messageText?: string;
  postbackData?: string;
  status: LineWebhookStatus;
  replyMode?: Exclude<LineReplyMode, "follow">;
  instagramReplyStatus?: number;
  error?: string;
  createdAt: number;
  updatedAt: number;
  processedAt?: number;
};

export type AdminSession = {
  _id: Id<"conversations">;
  /** A search result: the contact or message line it was found by. */
  match?: string;
  visitorId?: string;
  channelRecipientId?: string;
  visitorName?: string;
  visitorEmail?: string;
  emailFollowUpAddress?: string;
  visitorPhone?: string;
  visitorContactApp?: "whatsapp" | "line" | "facebook" | "instagram";
  visitorContactHandle?: string;
  propertySlug?: string;
  propertyName?: string;
  currentPath?: string;
  referrer?: string;
  userAgent?: string;
  timeZone?: string;
  browserLanguage?: string;
  screenSize?: string;
  viewportSize?: string;
  platform?: string;
  channel: "web" | "whatsapp" | "line" | "facebook" | "instagram" | "email" | "sms";
  staffChannelAddress?: string;
  smsConsent?: {
    phoneE164: string;
    accountAddress: string;
    status: "opted_in" | "opted_out";
    at: number;
    source: string;
    recordedBy?: string;
    wordingVersion?: string;
  };
  createdAt: number;
  lastSeenAt?: number;
  lastOpenedAt?: number;
  lastClosedAt?: number;
  messageCount?: number;
  latestMessageAt?: number;
  adminSortAt?: number;
  isActive: boolean;
  adminStatus?: AdminSessionStatus;
  resolvedAt?: number;
  archivedAt?: number;
  aiPaused?: boolean;
  /** The AI is off for this chat app (Settings, Channels). */
  aiOff?: boolean;
  assignedAdminEmail?: string;
  assignedStaffName?: string;
  latestGuestMessageId?: Id<'messages'>;
  inboxState?: 'needs_staff' | 'processing' | 'done';
  inboxReason?: InboxReason;
  inboxSendError?: string;
  inboxHandoff?: boolean;
  staffTask?: string;
  staffTaskDueAt?: number;
  staffTaskRevision?: number;
  keepWithStaff?: boolean;
  resolutionSource?: 'ai' | 'staff' | 'manual';
  latestMessage?: AdminMessage;
  needsReply?: boolean;
  latestLineEvent?: AdminLineEvent | null;
  latestFacebookEvent?: AdminFacebookEvent | null;
  latestWhatsAppEvent?: AdminWhatsAppEvent | null;
  latestInstagramEvent?: AdminInstagramEvent | null;
};

export type SessionListResult = {
  /** A search cut at its read limits: there may be more matches than these. */
  limited?: boolean;
  /** Chats older than the newest ones were only searched by their words and numbers. */
  older?: boolean;
  sessions: AdminSession[];
  continueCursor: string | null;
  nextCursor?: string | null;
  isDone: boolean;
};

/** 24-hour free-text window on WhatsApp, Messenger and Instagram. */
export type ChannelReplyWindow =
  | { applies: false }
  | { applies: true; lastGuestMessageAt?: number; closesAt?: number };

export type SessionDetailResult = {
  session: AdminSession;
  replyWindow: ChannelReplyWindow;
  linkedStay?: { bookingId: Id<"bookings">; propertyName: string; checkIn: string; checkOut: string } | null;
  lineEvents?: AdminLineEvent[];
  facebookEvents?: AdminFacebookEvent[];
  whatsappEvents?: AdminWhatsAppEvent[];
  instagramEvents?: AdminInstagramEvent[];
};

export type TranscriptPaginationResult = {
  results: AdminMessage[];
  status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";
  isLoading: boolean;
  loadMore: (numItems: number) => void;
};
