import { intakeAnswersValidator } from '../shared/intakeRules';
import { rangedPriceValidator } from '../shared/rangedPrice';
import { serviceRangeOfferValidator } from '../shared/serviceRange';
import { messagesFields, channelEventsFields, messageDocument, channelEventDocument, deliverySummaryDocument } from './validators';
import { chatCouponValidator } from '../shared/chatCouponTypes';
import { defineTable } from 'convex/server';
import { whatsappUpdates } from '../shared/notifications/types';
import { inboxReasonValidator } from '../shared/inboxTypes';
import { v } from 'convex/values';
import { marketingCaptureValidator } from '../shared/marketingAttribution';
import { conversationSmsConsentValidator, smsConsentStatusValidator } from '../shared/sms';

// Owned by messaging; assembled only by convex/schema.ts.
const serviceQuoteValidator = v.object({
	intakeProposalId: v.optional(v.string()),
	intakeRevision: v.optional(v.string()),
	intakeAnswers: v.optional(intakeAnswersValidator),
	serviceSlug: v.string(),
	serviceName: v.string(),
	durationMin: v.optional(v.number()),
	staffId: v.optional(v.id('staff')),
	start: v.number(),
	guestName: v.string(),
	guestPhone: v.string(),
	price: v.number(),
	rangedPrice: v.optional(rangedPriceValidator),
	rangeOffer: v.optional(serviceRangeOfferValidator),
	currency: v.string(),
	createdAt: v.number(),
	appointmentId: v.optional(v.id('appointments'))
});

export const messagingTables = {

	leads: defineTable({
		propertyId: v.optional(v.id('properties')),
		email: v.string(),
		source: v.union(
			v.literal('tour_completion'),
			v.literal('chat'),
			v.literal('booking_abandonment')
		),
		createdAt: v.number()
	})
		.index('by_email', ['email'])
		.index('by_email_and_source_and_propertyId', ['email', 'source', 'propertyId'])
		.index('by_property', ['propertyId'])
		.index('by_source', ['source']),


	rateLimits: defineTable({
		key: v.string(),
		count: v.number(),
		expiresAt: v.number(),
		// Staff alerts keep at most 30 timestamps for a rolling one-hour cap.
		timestamps: v.optional(v.array(v.number()))
	}).index('by_key', ['key']).index('by_expiresAt', ['expiresAt']),


	// Phase 3: AI Chat
	conversations: defineTable({
        lastActivityAt: v.optional(v.number()),
        lastMessagePreview: v.optional(v.union(v.null(), messageDocument)),
        // Legacy rows hold the whole event (channelEventDocument) until their next refresh.
        lastDeliveryStatus: v.optional(v.union(v.null(), deliverySummaryDocument, channelEventDocument)),
		guestTokenHash: v.optional(v.string()),
		propertyId: v.optional(v.id('properties')),
		propertySlug: v.optional(v.string()),
		channel: v.union(
			v.literal('web'),
			v.literal('whatsapp'),
			v.literal('line'),
			v.literal('facebook'),
			v.literal('instagram'),
			// Staff-owned channels: never dispatched by the AI worker (see staffInbox.ts).
			v.literal('email'),
			v.literal('sms')
		),
		/** Email/SMS: the resort address or sender number the guest wrote to. Threads never cross addresses. */
		staffChannelAddress: v.optional(v.string()),
		/** Email only. `replyToken` is the plus-address capability placed in Reply-To. */
		emailThread: v.optional(v.object({ subject: v.string(), replyToken: v.string(), senderVerified: v.boolean() })),
		/** SMS only. Recorded per-resort consent snapshot bound to the exact E.164 destination and resort sender. */
		smsConsent: v.optional(conversationSmsConsentValidator),
		visitorId: v.optional(v.string()),
		channelRecipientId: v.optional(v.string()),
		channelAccountId: v.optional(v.string()),
		visitorName: v.optional(v.string()),
		/** Instagram/social handle metadata only; never used as an outbound delivery recipient. */
		visitorUsername: v.optional(v.string()),
		/** Last timestamp a channel profile lookup was attempted (including failures) to avoid repeated per-turn fetches. */
		profileCheckedAt: v.optional(v.number()),
		visitorEmail: v.optional(v.string()),
		/** A guest explicitly allowed email follow-up for this conversation and address. */
		emailFollowUpConsent: v.optional(v.object({ email: v.string(), grantedAt: v.number() })),
		visitorPhone: v.optional(v.string()),
		visitorContactApp: v.optional(
			v.union(
				v.literal('whatsapp'),
				v.literal('line'),
				v.literal('facebook'),
				v.literal('instagram')
			)
		),
		visitorContactHandle: v.optional(v.string()),
		currentPath: v.optional(v.string()),
		referrer: v.optional(v.string()),
		/** Release 3a: web chat only. The untrusted capture sent at createSession; resolved when the chat books. */
		marketingCapture: v.optional(marketingCaptureValidator),
		userAgent: v.optional(v.string()),
		timeZone: v.optional(v.string()),
		browserLanguage: v.optional(v.string()),
		screenSize: v.optional(v.string()),
		viewportSize: v.optional(v.string()),
		platform: v.optional(v.string()),
		lastSeenAt: v.optional(v.number()),
		lastStaffAlertAt: v.optional(v.number()),
		lastOpenedAt: v.optional(v.number()),
		lastClosedAt: v.optional(v.number()),
		messageCount: v.optional(v.number()),
		latestMessageAt: v.optional(v.number()),
		adminSortAt: v.optional(v.number()),
		adminSearchText: v.optional(v.string()),
		/** The number's digits and last four, so number search reads an index (adminChatMetadata chatPhoneFields). */
		visitorPhoneDigits: v.optional(v.string()),
		visitorPhoneLast4: v.optional(v.string()),
		// Guest message an admin marked as settled; clears the unanswered warning.
		settledGuestMessageId: v.optional(v.id('messages')),

		latestGuestMessageId: v.optional(v.id('messages')),
		answeredGuestMessageId: v.optional(v.id('messages')),
		inboxState: v.optional(v.union(v.literal('needs_staff'), v.literal('processing'), v.literal('done'))),
		inboxReason: v.optional(inboxReasonValidator),
		inboxHandoff: v.optional(v.boolean()),
		/** A guest message only staff can act on (media without text). AI answers keep the chat with staff until they reply. */
		staffAttentionMessageId: v.optional(v.id('messages')),
		// Guest message whose callback request staff accepted; the guest acknowledgement is shown only for this turn.
		handoffAcceptedMessageId: v.optional(v.id('messages')),
    handoffPromisedHours: v.optional(v.number()),
		staffTask: v.optional(v.string()),
		staffTaskDueAt: v.optional(v.number()),
		staffTaskRevision: v.optional(v.number()),
		keepWithStaff: v.optional(v.boolean()),
		inboxSendRequestId: v.optional(v.string()),
		inboxSendError: v.optional(v.string()),
		// Messenger/Instagram/WhatsApp receipts: the newest time the guest's app received or read our messages.
		guestDeliveredAt: v.optional(v.number()),
		guestReadAt: v.optional(v.number()),
		resolutionSource: v.optional(v.union(v.literal('ai'), v.literal('staff'), v.literal('manual'))),
		resolutionMessageId: v.optional(v.id('messages')),
		// Inbox lifecycle set by admins; undefined = open. A new guest message reopens it.
		adminStatus: v.optional(
			v.union(v.literal('open'), v.literal('resolved'), v.literal('archived'))
		),
		resolvedAt: v.optional(v.number()),
		archivedAt: v.optional(v.number()),
		// Staff took over: no AI/automatic replies on any channel until resumed.
		aiPaused: v.optional(v.boolean()),
		lastHoldingReplyIndex: v.optional(v.number()),
		assignedAdminEmail: v.optional(v.string()),
		// AI booking flow: last time the guest was in a booking conversation,
		// and the quote awaiting their "yes" (bookingId is set once confirmed).
		bookingFlowAt: v.optional(v.number()),
		pendingBookingQuote: v.optional(
			v.object({
				propertySlug: v.string(),
				checkIn: v.string(),
				checkOut: v.string(),
				guests: v.number(),
				guestName: v.string(),
				guestPhone: v.string(),
				nights: v.number(),
				total: v.number(),
				subtotal: v.optional(v.number()),
				discountAmount: v.optional(v.number()),
				coupon: v.optional(chatCouponValidator),
				currency: v.string(),
				createdAt: v.number(),
				confirmSecret: v.optional(v.string()),
				proposalId: v.optional(v.string()),
				expiresAt: v.optional(v.number()),
				bookingId: v.optional(v.id('bookings')),
				/** W11: the guest policy revision this summary was prepared under; confirming under another asks again. */
				policyRevision: v.optional(v.number())
			})
		),
		confirmedServiceContact: v.optional(v.object({ guestName: v.string(), guestPhone: v.string(), createdAt: v.number() })),
		/** Legacy single service quote: still read (as a one-item list) until it expires; no longer written. */
		pendingServiceQuote: v.optional(serviceQuoteValidator),
		/** The guest ticked "booking updates on WhatsApp" under the waiting services; goes onto the appointments they confirm. */
		serviceWhatsapp: v.optional(whatsappUpdates),
		/** Services waiting for one guest yes. `reviewRequired`: the list must be shown again before it can be confirmed. */
		pendingServiceQuotes: v.optional(v.object({ items: v.array(serviceQuoteValidator), reviewRequired: v.optional(v.boolean()) })),
		pendingServiceCancellation: v.optional(v.object({
			appointmentId: v.id('appointments'),
			expectedRevision: v.optional(v.number()),
			createdAt: v.number()
		})),
		// Cancellation the guest was asked to confirm; executed on a later turn.
		pendingCancellation: v.optional(
			v.object({
				bookingId: v.id('bookings'),
				createdAt: v.number()
			})
		),
		/**
		 * Customers Phase 4a: the customer this chat is with, linked by staff only (a WhatsApp number that
		 * is exactly one customer's phone is offered as a one-tap suggestion). Audited (`conversationCustomer`).
		 */
		customerId: v.optional(v.id('customers')),
		customerLink: v.optional(v.object({ source: v.literal('staff'), at: v.number(), by: v.string() })),
		createdAt: v.number()
	})
		.index('by_customerId_and_createdAt', ['customerId', 'createdAt'])
		.index('by_property', ['propertyId'])
		.index('by_visitor', ['visitorId'])
		.index('by_channel_and_channelAccountId_and_channelRecipientId', ['channel', 'channelAccountId', 'channelRecipientId'])
		.index('by_adminSortAt', ['adminSortAt'])
		.index('by_visitorPhoneDigits', ['visitorPhoneDigits'])
		.index('by_visitorPhoneLast4', ['visitorPhoneLast4'])
        .index('by_inboxState_and_adminStatus_and_latestMessageAt', ['inboxState', 'adminStatus', 'latestMessageAt'])
        .index('by_inboxState_and_lastActivityAt', ['inboxState', 'lastActivityAt'])
		.index('by_latestMessageAt', ['latestMessageAt'])
		// Filtered admin inbox: resolved/archived chats and one channel's chats are sparse in by_latestMessageAt.
		.index('by_adminStatus_and_latestMessageAt', ['adminStatus', 'latestMessageAt'])
		.index('by_channel_and_latestMessageAt', ['channel', 'latestMessageAt'])
		.searchIndex('search_adminSearchText', {
			searchField: 'adminSearchText'
		}),


	messages: defineTable(messagesFields)
    .index('by_sessionId_and_role_and_timestamp', ['sessionId', 'role', 'timestamp'])
    .index('by_replyToMessageId', ['replyToMessageId'])
		.index('by_sessionId_and_role', ['sessionId', 'role'])
    .index('by_session', ['sessionId', 'timestamp'])
		.searchIndex('search_content', {
			searchField: 'content',
			filterFields: ['sessionId']
		}),


	adminReplyAttempts: defineTable({
    transportStartedAt: v.optional(v.number()),
    followUpMode: v.optional(v.union(v.literal('manual'), v.literal('utility'))),
    templateKey: v.optional(v.string()),
    /** The channel account the claim validated; the send goes out from this one. */
    accountId: v.optional(v.string()),
		requestId: v.string(),
		sessionId: v.id('conversations'),
		adminEmail: v.string(),
		replyToMessageId: v.optional(v.id('messages')),
		content: v.string(),
		status: v.union(v.literal('pending'), v.literal('sent'), v.literal('failed')),
		createdAt: v.number(),
		completedAt: v.optional(v.number()),
		error: v.optional(v.string())
	})
		.index('by_requestId', ['requestId'])
		.index('by_sessionId', ['sessionId']),


	/**
	 * When a guest with an open web chat was last seen, kept apart from `conversations` so a heartbeat doesn't re-run
	 * every chat list and badge. The later of this and the chat's own `lastSeenAt` counts (chatPresence.ts seenAt).
	 */
	chatPresence: defineTable({
		sessionId: v.id('conversations'),
		lastSeenAt: v.number()
	}).index('by_sessionId', ['sessionId']).index('by_lastSeenAt', ['lastSeenAt']),


	chatBrowserHandoffs: defineTable({
		token: v.string(),
		sessionId: v.id('conversations'),
		expiresAt: v.number(),
		claimedAt: v.optional(v.number()),
		createdAt: v.number()
	})
		.index('by_token', ['token'])
		.index('by_sessionId', ['sessionId']),


	channelEvents: defineTable(channelEventsFields)
    .index('by_eventType_and_createdAt', ['eventType', 'createdAt'])
    .index('by_assistantMessageId', ['assistantMessageId'])
    .index('by_userMessageId', ['userMessageId'])
		.index('by_sessionId_and_status_and_createdAt', ['sessionId', 'status', 'createdAt'])
    .index('by_status_and_leaseExpiresAt', ['status', 'leaseExpiresAt'])
    .index('by_status_and_nextAttemptAt', ['status', 'nextAttemptAt'])
    .index('by_channel_and_eventKey', ['channel', 'eventKey'])
 .index('by_channel_and_createdAt', ['channel', 'createdAt'])
		.index('by_channel_and_sessionId', ['channel', 'sessionId'])
		.index('by_channel_and_status_and_createdAt', ['channel', 'status', 'createdAt']),

	/** One row per message id Meta returned for our send; WhatsApp statuses only move it forward. */
	providerMessages: defineTable({
		channel: v.union(v.literal('facebook'), v.literal('instagram'), v.literal('whatsapp')),
		providerMessageId: v.string(),
		sessionId: v.id('conversations'),
		channelEventId: v.optional(v.id('channelEvents')),
		// Set only for the transcript reply (AI or staff), and the guest message it answered.
		messageId: v.optional(v.id('messages')),
		replyToMessageId: v.optional(v.id('messages')),
		status: v.union(v.literal('sent'), v.literal('delivered'), v.literal('read'), v.literal('failed')),
		statusAt: v.number(),
		errorCode: v.optional(v.number()),
		errorTitle: v.optional(v.string()),
		createdAt: v.number(),
	})
		.index('by_channel_and_providerMessageId', ['channel', 'providerMessageId'])
		.index('by_sessionId', ['sessionId'])
		// P2-5: retention reads (maintenance.ts).
		.index('by_channelEventId', ['channelEventId'])
		.index('by_status_and_createdAt', ['status', 'createdAt']),

	/** Approved static utility templates per WhatsApp Business Account, refreshed from Graph after 15 minutes. */
	whatsappTemplateCache: defineTable({
		businessAccountId: v.string(),
		templates: v.array(v.object({ name: v.string(), language: v.string(), text: v.string() })),
		fetchedAt: v.number(),
		// Set when a send proved the list stale; only a list fetched after it is served or stored.
		invalidatedAt: v.optional(v.number()),
	}).index('by_businessAccountId', ['businessAccountId']),


	/** Durable, idempotent ingress for staff-owned channels (email, SMS). One row per provider message. */
	staffChannelInbound: defineTable({
		channel: v.union(v.literal('email'), v.literal('sms')),
		providerKey: v.string(),
		accountAddress: v.string(),
		status: v.union(v.literal('pending'), v.literal('recorded'), v.literal('rejected'), v.literal('failed')),
		attempts: v.number(),
		nextAttemptAt: v.number(),
		/** Set while one worker owns the row; an expired lease can be reclaimed by the row's watchdog. */
		leaseExpiresAt: v.optional(v.number()),
		sessionId: v.optional(v.id('conversations')),
		messageId: v.optional(v.id('messages')),
		error: v.optional(v.string()),
		createdAt: v.number(),
		updatedAt: v.number()
	})
		.index('by_channel_and_providerKey', ['channel', 'providerKey'])
		.index('by_status_and_nextAttemptAt', ['status', 'nextAttemptAt'])
		.index('by_sessionId', ['sessionId']),

	/**
	 * Thread references for staff-owned channels. Email keys are scoped to the resort address and the guest
	 * address (`msgid:<resort> <guest> <Message-ID>`, `token:<resort> <guest> <token>`); `resend:<id>` marks an
	 * accepted send still waiting for its RFC Message-ID.
	 */
	staffChannelRefs: defineTable({
		channel: v.union(v.literal('email'), v.literal('sms')),
		refKey: v.string(),
		sessionId: v.id('conversations'),
		createdAt: v.number()
	})
		.index('by_channel_and_refKey', ['channel', 'refKey'])
		.index('by_sessionId', ['sessionId']),

	/** Per-resort SMS consent bound to an exact E.164 destination and resort SMS sender. */
	smsConsents: defineTable({
		accountAddress: v.string(),
		phoneE164: v.string(),
		status: smsConsentStatusValidator,
		source: v.string(),
		wordingVersion: v.optional(v.string()),
		guestName: v.optional(v.string()),
		customerId: v.optional(v.id('customers')),
		propertyId: v.optional(v.id('properties')),
		recordedBy: v.optional(v.string()),
		createdAt: v.number(),
		updatedAt: v.number()
	})
		.index('by_accountAddress_and_phoneE164', ['accountAddress', 'phoneE164'])
		.index('by_status_and_updatedAt', ['status', 'updatedAt'])
		.index('by_updatedAt', ['updatedAt']),

	chatStaticSuggestionInteractions: defineTable({
		sessionId: v.id('conversations'),
		suggestionKey: v.string(),
		shownAt: v.optional(v.number()),
		clickedAt: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number()
	})
		.index('by_session', ['sessionId'])
		.index('by_session_and_suggestionKey', ['sessionId', 'suggestionKey'])
};
