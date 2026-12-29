import { v, type Infer } from 'convex/values';
import { STATIC_SUGGESTION_KEYS } from '../shared/chatSuggestions';
import { messageAbout } from '../shared/notifications/types';

const guestMessageFields = {
		sessionId: v.id('conversations'),
		role: v.union(v.literal('user'), v.literal('assistant')),
		replyToMessageId: v.optional(v.id('messages')),
		content: v.string(),
		action: v.optional(v.union(v.literal('booking'), v.literal('tour'), v.literal('none'))),
		/** Pay buttons under a website reply, from the booking tool's own result (shared/replyCards payCardFor). */
		payCard: v.optional(v.array(v.object({ title: v.string(), lines: v.array(v.string()), label: v.string(), url: v.string() }))),
		timestamp: v.number()
	};

/** `staff_native`: a staff reply written in a Meta app (Business Suite, Page Inbox, Instagram, WhatsApp Business), seen as an echo. */
export const messagesFields = { ...guestMessageFields, source: v.optional(v.union(v.literal('admin'), v.literal('staff_native'))),
  /** A guest sticker with no text (👍), or a STOP on WhatsApp: kept in the transcript, never treated as a question. */
  ack: v.optional(v.literal(true)),
  /** Which booking message of ours a guest's WhatsApp line came after (notifications). For staff and the AI, never for the guest's own chat. */
  about: v.optional(messageAbout) };

/** Inbound media described for staff; the media itself is not downloaded here. */
export const messageAttachmentValidator = v.object({
  type: v.union(v.literal('image'), v.literal('audio'), v.literal('video'), v.literal('file'), v.literal('sticker'), v.literal('location'),
    v.literal('contact'), v.literal('link'), v.literal('post'), v.literal('reel'), v.literal('story'), v.literal('story_mention'),
    v.literal('story_reply'), v.literal('template')),
  url: v.optional(v.string()), mediaId: v.optional(v.string()), mimeType: v.optional(v.string()), title: v.optional(v.string()),
});
export type MessageAttachment = Infer<typeof messageAttachmentValidator>;
/** Inbound kinds beyond guest turns: `echo` (a reply sent from the business side) and WhatsApp `user_id_change`. */
export const suggestionKeyValidator = v.union(...STATIC_SUGGESTION_KEYS.map(key => v.literal(key)));
export const channelEventTypeValidator = v.union(
  v.literal('message'), v.literal('follow'), v.literal('postback'), v.literal('unsupported'), v.literal('echo'), v.literal('user_id_change'),
);

/** Staff-only: an approved business fact exactly as the concierge received it for one turn. */
export const factEvidenceValidator = v.object({
  factId: v.string(), title: v.string(), scope: v.union(v.literal('property'), v.literal('global')),
  propertySlug: v.optional(v.string()), revision: v.number(), source: v.string(),
});
/** Staff-only AI draft for a needs_staff turn. Never sent automatically; staff edit, use or discard it. */
export const staffDraftValidator = v.object({
  text: v.string(), kind: v.union(v.literal('proposal'), v.literal('checking')),
  resolution: v.optional(v.union(v.literal('used'), v.literal('discarded'))), resolvedAt: v.optional(v.number()),
});

export const channelEventsFields = {
    evidenceReview: v.optional(v.boolean()),
    /** Staff-only provenance (B5) and draft (B6); never part of the guest transcript or projections. */
    responseEvidence: v.optional(v.array(factEvidenceValidator)),
    staffDraft: v.optional(staffDraftValidator),
    /** B7: set when staff took over after generation and before any provider request. */
    withheldAt: v.optional(v.number()),
    /** Provider requests authorized in this dispatch; 0 is set at begin, so a refusal at 0 proves nothing was sent. */
    providerRequests: v.optional(v.number()),
    /** Outbound provider message IDs (`message_id` / `wamid`) returned on accepted delivery. */
    providerMessageIds: v.optional(v.array(v.string())),
    /** Reserved before a best-effort holding reply so a retry never sends it twice. */
    holdingReplyReservedAt: v.optional(v.number()),
    /** P1-4: earlier text lines of a burst this turn answers together (they are `coalesced`). */
    coalescedCount: v.optional(v.number()),
    /** P2-6: set on the line that took a turn over mid-generation; a turn hands over at most once. */
    lateRegeneratedAt: v.optional(v.number()),
    /** P2-6: the guest owed a yes when this attempt was claimed, so it never hands over to late lines. */
    awaitingYesAtClaim: v.optional(v.literal(true)),
    /** The question chip the guest tapped on the website; typed words never set it. */
    suggestion: v.optional(suggestionKeyValidator),
    /** ./earlyDraft: the reply worked on while this line waited. `lines` earlier ones are answered too; `json` is its ConciergeThought. */
    draft: v.optional(v.object({ startedAt: v.number(), lines: v.number(), state: v.union(v.literal('thinking'), v.literal('ready'), v.literal('dropped')), json: v.optional(v.string()) })),
		channel: v.union(v.literal('web'), v.literal('line'), v.literal('facebook'), v.literal('instagram'), v.literal('whatsapp')),
		eventKey: v.string(),
    recipient: v.optional(v.string()), recipientPhone: v.optional(v.string()), accountId: v.optional(v.string()), profileName: v.optional(v.string()),
    admittedAt: v.optional(v.number()), replyToken: v.optional(v.string()), arrivedAt: v.optional(v.number()),
    claimToken: v.optional(v.string()), leaseExpiresAt: v.optional(v.number()), attempts: v.optional(v.number()), nextAttemptAt: v.optional(v.number()),
    dispatchState: v.optional(v.union(v.literal('prepared'), v.literal('sending'), v.literal('sent'), v.literal('rejected'), v.literal('uncertain'), v.literal('withheld'))),
    responseText: v.optional(v.string()), responseModel: v.optional(v.string()), responseCardJson: v.optional(v.string()),
    responseOutcome: v.optional(v.union(v.literal('answered'), v.literal('awaiting_guest'), v.literal('needs_staff'))),
    locale: v.optional(v.string()), propertySlug: v.optional(v.string()), actionHint: v.optional(v.union(v.literal('booking'), v.literal('tour'), v.literal('none'))),
    /** Verified guest who explicitly selected self-attendance for this web message. */
    serviceAttendee: v.optional(v.object({ accountId: v.id('guestAccounts'), customerId: v.id('customers'), email: v.string() })),
    toolResults: v.optional(v.array(v.object({ key: v.string(), name: v.string(), resultJson: v.string(), pending: v.optional(v.boolean()) }))),
		sessionId: v.optional(v.id('conversations')),
		lineUserId: v.optional(v.string()),
  facebookUserId: v.optional(v.string()), pageId: v.optional(v.string()),
  instagramUserId: v.optional(v.string()), instagramAccountId: v.optional(v.string()),
  whatsappUserId: v.optional(v.string()), phoneNumberId: v.optional(v.string()),
  facebookReplyStatus: v.optional(v.number()), instagramReplyStatus: v.optional(v.number()), whatsappReplyStatus: v.optional(v.number()),
		sourceType: v.optional(v.string()),
		eventType: channelEventTypeValidator,
		messageText: v.optional(v.string()),
    attachments: v.optional(v.array(messageAttachmentValidator)),
    /** Echo only: the Meta app that sent it. */
    appId: v.optional(v.string()),
    /** Messenger `standby`: another app owns the thread, so the message is logged without an AI turn. */
    standby: v.optional(v.boolean()),
    /** WhatsApp `user_changed_user_id`: the BSUID the guest had before `recipient`. */
    previousRecipient: v.optional(v.string()),
		postbackData: v.optional(v.string()),
		status: v.union(
			v.literal('received'),
			v.literal('processing'),
			v.literal('replied'),
			v.literal('ignored'),
			v.literal('failed'),
      v.literal('reconciliation'),
      /** P1-4: a text line folded into a newer line's turn, which answers both. */
      v.literal('coalesced')
		),
		replyMode: v.optional(
			v.union(
				v.literal('ai'),
				v.literal('unknown_fallback'),
				v.literal('postback'),
				v.literal('follow'),
				v.literal('ignored'),
				v.literal('failed')
			)
		),
		lineReplyStatus: v.optional(v.number()),
		userMessageId: v.optional(v.id('messages')),
		assistantMessageId: v.optional(v.id('messages')),
		error: v.optional(v.string()),
		eventTimestamp: v.optional(v.number()),
		processingStartedAt: v.number(),
        /** A provider send may have succeeded; automatic webhook replay is unsafe. */
        deliveryStartedAt: v.optional(v.number()),
		processedAt: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number()
	};

// Published no-login response contracts. Fields are selected by each owning endpoint.
export const chatCreateSessionResult = v.object({
"sessionId": v.id("conversations"),
"guestToken": v.string(),
});

export const chatTouchSessionResult = v.null();

export const chatCloseSessionResult = v.null();

export const chatCreateBrowserHandoffResult = v.string();

export const chatClaimBrowserHandoffResult = v.union(v.null(), v.object({
"sessionId": v.id("conversations"),
"guestToken": v.string(),
}));

export const chatIdentifyVisitorResult = v.null();

export const chatGetSessionResult = v.object({
"_id": v.id("conversations"),
"_creationTime": v.number(),
"propertySlug": v.optional(v.string()),
"channel": v.union(v.literal("web"), v.literal("whatsapp"), v.literal("line"), v.literal("instagram"), v.literal("facebook")),
"messageCount": v.optional(v.number()),
"latestMessageAt": v.optional(v.number()),
"createdAt": v.number(),
"aiPaused": v.boolean(),
"pendingReplyMessageId": v.optional(v.id("messages")),
"pendingServiceConfirmation": v.boolean(),
"whatsappUpdates": v.boolean(),
"handoffAccepted": v.boolean(),
"staffReplyHours": v.number(),
});

export const messageDocument = v.object({ ...messagesFields, _id: v.id('messages'), _creationTime: v.number() });
export const channelEventDocument = v.object({ ...channelEventsFields, _id: v.id('channelEvents'), _creationTime: v.number() });
const { channel, eventType, status, dispatchState, replyMode, messageText, postbackData, error, lineReplyStatus, facebookReplyStatus,
  instagramReplyStatus, whatsappReplyStatus, accountId, pageId, instagramAccountId, phoneNumberId, createdAt, updatedAt, processedAt } = channelEventsFields;
/**
 * P2-4: the conversation's copy of its newest channel event. Only what the chat list shows and server routing reads
 * (account ids); texts are clipped. Rows written before P2-4 hold the whole event and are replaced on the next refresh.
 */
export const deliverySummaryDocument = v.object({ _id: v.id('channelEvents'), channel, eventType, status, dispatchState, replyMode, messageText,
  postbackData, error, lineReplyStatus, facebookReplyStatus, instagramReplyStatus, whatsappReplyStatus, accountId, pageId, instagramAccountId,
  phoneNumberId, createdAt, updatedAt, processedAt });
export const chatGetMessagesResult = v.array(v.object({ ...guestMessageFields, _id: v.id('messages'), _creationTime: v.number() }));

export const chatSuggestionsNextForSessionResult = v.array(v.object({
"source": v.literal("static"),
"suggestionId": v.union(v.literal("guests"), v.literal("cancellation"), v.literal("direct"), v.literal("tour"), v.literal("availability"), v.literal("totalPrice"), v.literal("contact"), v.literal("couple"), v.literal("family"), v.literal("airport"), v.literal("amenitiesIncluded"), v.literal("location"), v.literal("spa"), v.literal("times"), v.literal("directions")),
}));

export const chatSuggestionsMarkShownResult = v.object({
"updated": v.number(),
});

export const chatSuggestionsMarkClickedResult = v.object({
"clicked": v.boolean(),
});

export const leadsSaveResult = v.id("leads");
