import { confirmationDetails, confirmationRecipient } from './validators';
import { intakePreferencesValidator } from '../shared/intakeCatalog';
import { intakeAnswersValidator } from '../shared/intakeRules';
import { availabilityStatus, cancellationExceptionValidator, registrationRevealPurpose, termsAcceptanceValidator } from './validators';
import { affiliateSnapshot } from '../shared/affiliateTypes';
import { promotionInvite } from '../shared/inviteOffers';
import { stayRangeFinalValidator, stayRangeOfferValidator } from '../shared/stayRange';
import { vatProfile } from '../shared/commerce/validators';
import {
  stayAddOnChargeUnitValidator,
  stayAddOnLimitValidator,
  stayAddOnPropertyScopeValidator,
  stayAddOnStatusValidator,
} from '../shared/stayAddOns';
import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { bookingPriceOverride, gatewayTender, paymentProvider, stayPaymentOrigin, storedPaymentMethod, storedRefundMethod } from '../shared/financeValidators';
import { marketingAttributionValidator } from '../shared/marketingAttribution';
import { heardFromValidator } from '../shared/heardFrom';
import { bookedThroughValidator } from '../shared/bookedThrough';
import { siteStayValidator } from '../shared/siteGuest';
import { policySnapshotValidator } from '../shared/guestPolicyValidators';
import { messageLanguage } from '../shared/guestProfileOptions';
import { notificationBookingFields } from '../shared/notifications/types';
import { transferTables } from './transferTables';
import { tripTables } from './tripTables';
import { lifecycleEmailTables } from './lifecycleEmailTables';

// Owned by bookings; assembled only by convex/schema.ts.
export const bookingsTables = {
  ...tripTables,
  ...lifecycleEmailTables,
  ...transferTables,
  // The old English-only confirmation path; nothing reads or writes it now. Drop it with the next data wipe.
  bookingConfirmationDeliveries: defineTable({
    bookingId: v.id('bookings'), recipient: confirmationRecipient,
    generation: v.string(), attempt: v.number(),
    status: v.union(v.literal('queued'), v.literal('sending'), v.literal('accepted'), v.literal('failed'), v.literal('review')),
    details: v.object(confirmationDetails),
    guestPhone: v.optional(v.string()),
    envelope: v.optional(v.object({ from: v.string(), to: v.string(), subject: v.string(), html: v.string() })),
    firstSendAt: v.optional(v.number()), providerId: v.optional(v.string()), issue: v.optional(v.string()),
    queuedAt: v.optional(v.number()),
  }),

  stayingGuests: defineTable({
    bookingId: v.id('bookings'),
    propertyId: v.id('properties'),
    number: v.number(),
    revision: v.number(),
    status: v.union(v.literal('pending'), v.literal('registered'), v.literal('expired'), v.literal('removed')),
    hasDocumentNumber: v.boolean(),
    addRequestId: v.string(),
  }).index('by_bookingId_and_propertyId', ['bookingId', 'propertyId'])
    .index('by_bookingId_and_propertyId_and_addRequestId', ['bookingId', 'propertyId', 'addRequestId']),

  occupantRegistrations: defineTable({
    occupantId: v.id('stayingGuests'),
    profileRevision: v.string(),
    answers: intakeAnswersValidator,
    purgeAt: v.number(),
  }).index('by_occupantId', ['occupantId']).index('by_purgeAt', ['purgeAt']),

  occupantRegistrationEvents: defineTable({
    bookingId: v.id('bookings'),
    propertyId: v.id('properties'),
    occupantId: v.id('stayingGuests'),
    actor: v.optional(v.string()),
    kind: v.union(v.literal('added'), v.literal('opened_for_edit'), v.literal('revealed_document_number'), v.literal('confirmed'), v.literal('removed'), v.literal('purged'), v.literal('moved')),
    /** `moved`: the villa the guest was registered in before; `propertyId` is the new one. */
    fromPropertyId: v.optional(v.id('properties')),
    purpose: v.optional(registrationRevealPurpose),
    reason: v.optional(v.union(v.literal('duplicate'), v.literal('did_not_stay'), v.literal('wrong_villa'), v.literal('headcount_changed'))),
    revision: v.number(),
    requestId: v.optional(v.string()),
    at: v.number(),
  }).index('by_occupantId_and_kind_and_requestId', ['occupantId', 'kind', 'requestId']),

 stripeCheckoutAttempts: defineTable({
  bookingId: v.id('bookings'), sessionId: v.optional(v.string()), attempt: v.number(),
  amount: v.number(), currency: v.string(), propertyId: v.id('properties'),
  checkIn: v.string(), checkOut: v.string(), expiresAt: v.number(),
  rangeOfferVersion: v.optional(v.string()),
  expiredRevision: v.optional(v.number()),
  /** W1a-2: the one way to pay this session offers. Absent: an older card-only session. */
  method: v.optional(gatewayTender),
 }).index('by_sessionId', ['sessionId']).index('by_bookingId_and_attempt', ['bookingId', 'attempt']),

 /**
  * W1a-2: signed Stripe events for stays, one row per event (`eventId`), so a redelivery replays the
  * first result. Refund rows keep each refund's status history; `state` is what staff still need to
  * do: `waiting` (processing payment or refund in progress, next check at `nextCheckAt`), `review`
  * (failed refund, unresolved processing), `done` (applied, superseded or resolved).
  */
 stayGatewayEvents: defineTable({
  provider: paymentProvider,
  eventId: v.string(),
  type: v.string(),
  kind: v.union(
   v.literal('captured'), v.literal('processing'), v.literal('closed_unpaid'),
   v.literal('refund_requires_action'), v.literal('refund_pending'), v.literal('refund_succeeded'), v.literal('refund_failed'), v.literal('refund_canceled'),
  ),
  /** The Checkout Session or Refund id. */
  objectId: v.string(),
  bookingId: v.optional(v.id('bookings')),
  /** `<bookingId>:<attempt>`: our reference for the checkout attempt (metadata[attempt] on new sessions). */
  attemptKey: v.optional(v.string()),
  paymentIntentId: v.optional(v.string()),
  chargeId: v.optional(v.string()),
  amountMinor: v.optional(v.number()),
  currency: v.optional(v.string()),
  tender: v.optional(gatewayTender),
  /** The webhook endpoint's API version that shaped this event. */
  apiVersion: v.optional(v.string()),
  eventCreated: v.number(),
  receivedAt: v.number(),
  state: v.union(v.literal('waiting'), v.literal('review'), v.literal('done')),
  nextCheckAt: v.optional(v.number()),
  orphaned: v.optional(v.boolean()),
  /** A Thai QR refund Stripe reported succeeded that the stay's ledger could not count yet: closes when it does. */
  ledgerBehind: v.optional(v.boolean()),
  /** A refund Stripe has not sent (now) that the stay's ledger already counts as refunded, in minor units. */
  countedMinor: v.optional(v.number()),
  /** The webhook API version Thai QR was proven with, when this event came with another: staff close it. */
  apiVersionExpected: v.optional(v.string()),
  note: v.optional(v.string()),
  resolvedBy: v.optional(v.string()),
 }).index('by_provider_and_eventId', ['provider', 'eventId'])
  .index('by_state_and_nextCheckAt', ['state', 'nextCheckAt'])
  .index('by_objectId', ['objectId'])
  .index('by_paymentIntentId', ['paymentIntentId']),

 /**
  * When a Stripe refund of a stay payment was last asked for, which erasing waits by. Apart from the payment:
  * it is written whatever the switches say, and the old version's schema would refuse a new field there.
  * A pending refund without a row is from before these were kept.
  */
 stayRefundRequests: defineTable({
		paymentId: v.id('bookingPayments'), requestedAt: v.number(),
		/** Stripe's own id of this refund, once it has taken the request: only news about it counts. */
		refundId: v.optional(v.string()),
	}).index('by_paymentId', ['paymentId']),

 stripeCaptureReviews: defineTable({
  bookingReference: v.string(), sessionId: v.string(), paymentIntentId: v.string(),
  amount: v.number(), currency: v.string(), reason: v.string(),
  status: v.union(v.literal('open'), v.literal('resolved')),
  resolution: v.optional(v.string()), resolvedBy: v.optional(v.string()), resolvedAt: v.optional(v.number()),
 }).index('by_sessionId', ['sessionId']).index('by_status', ['status']),

 /** When the daily review request first ran with email set up: one row. Stays over by then are never asked. */
 reviewRequestStart: defineTable({ key: v.literal('default'), since: v.number() }).index('by_key', ['key']),

 bookingCreateAttempts: defineTable({
  key: v.string(), actor: v.string(), bookingId: v.id('bookings'), fingerprint: v.string(), recordedAt: v.number(), quotedTotal: v.optional(v.number())
 }).index('by_key', ['key']),

	/**
	 * What somebody saved from the hotel calendar in one go, for an hour (cleaned by bookings/maintenance): asked again
	 * after a lost answer it is not saved twice, and Undo finds what was there. Ids, days and amounts only; `fingerprint` is a hash.
	 */
	staySaves: defineTable({
		key: v.string(), actor: v.string(), fingerprint: v.string(), savedAt: v.number(), bookingId: v.id('bookings'),
		kind: v.union(v.literal('new'), v.literal('changed'), v.literal('cancelled')),
		/** Its revision after the save: a higher one means somebody changed it since. */
		revision: v.number(),
		/** The history row with what the save changed, as it was before. */
		changeId: v.optional(v.id('recordChanges')),
		/** The stay's `nightPrices` before, which its history doesn't keep. */
		nightPrices: v.optional(v.array(v.object({ nights: v.number(), subtotal: v.number(), discount: v.number() }))),
		/** Nights another site's calendar closed there though the stay had them. */
		feedNights: v.optional(v.array(v.string())),
		/** The villa its registered guests came from, and their rows after the move. */
		movedFrom: v.optional(v.id('properties')),
		guests: v.optional(v.array(v.object({ guestId: v.id('stayingGuests'), revision: v.number() }))),
		/** The bill made for the extras of a new stay, and its revision then. */
		extras: v.optional(v.object({ orderId: v.id('orders'), revision: v.number() })),
		/** Spa visits were cancelled with it (`appointmentSaves`). */
		visits: v.optional(v.literal(true)),
		undoneAt: v.optional(v.number()),
		/** Undo: the massages that could not go back on the unpaid bill they were on. */
		offBill: v.optional(v.array(v.string())),
	}).index('by_key', ['key']).index('by_savedAt', ['savedAt']),


	bookings: defineTable({
		propertyId: v.id('properties'),
		guestName: v.string(),
		guestEmail: v.optional(v.string()),
		guestPhone: v.string(),
		// Exact-lookup forms of the guest's phone (digits only) and email (trimmed, lower case).

		guestPhoneDigits: v.string(),
		/** The digits' last four ('' below four), for "phone ends 4821" search. Absent: saved before it, until bookings/maintenance:fillGuestPhoneEndings. */
		guestPhoneLast4: v.optional(v.string()),
		guestEmailNormalized: v.optional(v.string()),
		source: v.optional(
			v.union(
				v.literal('web'),
				v.literal('whatsapp'),
				v.literal('messenger'),
				v.literal('line'),
				v.literal('instagram'),
				v.literal('admin')
			)
		),
		chatSessionId: v.optional(v.id('conversations')),
		/**
		 * The customer profile of the staying guest (not necessarily the payer: orders.customerId).
		 * Set automatically only for one unambiguous phone/email match, or by staff; see guestLinks.ts.
		 */
		customerId: v.optional(v.id('customers')),
		/**
		 * Who decided the current link: `auto` (the contact rule) or `staff`. With no `customerId`, a
		 * `staff` entry means staff chose to leave the stay unlinked, so the rule never links it again.
		 */
		customerLink: v.optional(v.object({ source: v.union(v.literal('auto'), v.literal('staff')), at: v.number(), by: v.string() })),
		/** Set while the guest's contact matches more than one customer (or phone and email disagree). */
		customerLinkReview: v.optional(v.literal('pending')),
		/** The latest `bookingCustomer` history row for these link fields; only that change can be undone. */
		customerLinkChangeId: v.optional(v.id('recordChanges')),
		checkIn: v.string(),
		checkOut: v.string(),
		guests: v.number(),
		nights: v.number(),
		rangeOffer: v.optional(stayRangeOfferValidator),
		rangeReview: v.optional(v.object({ version: v.string(), locale: v.string(), acceptedAt: v.number() })),
		rangeFinal: v.optional(stayRangeFinalValidator),
		subtotal: v.number(),
		discountAmount: v.number(),
		total: v.number(),
		/** Nights priced on different days (an extra night takes that day's price): see shared/pricing bookedNights. Absent: all at one price. */
		nightPrices: v.optional(v.array(v.object({ nights: v.number(), subtotal: v.number(), discount: v.number() }))),
		currency: v.string(),
		paidAt: v.optional(v.number()),
		// What the guest actually paid; the total can change later if an admin edits the stay.
		// Gross: every payment received, before refunds (see lib/orderMath bookingBalance).
		amountPaid: v.number(),

		amountRefunded: v.number(),
		/** Provider returns waived from collection; parent orderMath must subtract this from owed. */
		providerRefundWaived: v.optional(v.number()),
		/** When the stay became fully refunded (business date for recorded refunds). */
		refundedAt: v.optional(v.number()),
		/** A custom price set by staff instead of the villa rate; `total` follows it. */
		priceOverride: v.optional(bookingPriceOverride),
		// Release 2: the coupon this stay was priced with (frozen version and amount).
		promotion: v.optional(v.object({
			couponId: v.id('coupons'),
			couponVersion: v.number(),
			code: v.string(),
			discount: v.number(),
			redemptionId: v.id('couponRedemptions'),
			/** The friend offer came from this guest's invite code; `code` is the invite code. */
			invite: v.optional(promotionInvite)
		})),
		/** Release 3a: which marketing link brought a web or web-chat booking. Set once at creation; never on admin bookings. */
		marketingAttribution: v.optional(marketingAttributionValidator),
		/** What the guest told staff about how they found us (shared/heardFrom). Staff-set; never on a stay with a tracked link. */
		heardFrom: v.optional(heardFromValidator),
		/** Where the booking itself was made (shared/bookedThrough), and which agent. Absent: not noted. */
		bookedThrough: v.optional(bookedThroughValidator),
		agentName: v.optional(v.string()),
		/** Made for a guest of another site: its stay there, which stays in that site's calendar. The villa is paid on that site. */
		siteStay: v.optional(siteStayValidator),
		affiliateSnapshot: v.optional(affiliateSnapshot),
		/** W11: the guest policy in force when the stay was created (shared/guestPolicy); its cancellation text stays this version when Settings change. */
		policySnapshot: v.optional(policySnapshotValidator),
		/** W1a: the language the guest booked in online, or the one staff chose; absent reads as English. */
		guestLocale: v.optional(messageLanguage),
		...notificationBookingFields,
		/**
		 * W1a: the guest bank transfer check that holds this stay (bookings/transferChecks.ts). While set, no
		 * other payment, edit or cancellation may touch the stay until staff confirm or close the check.
		 */
		activeTransferCheckId: v.optional(v.id('guestTransferChecks')),
		/** Bumped on every staff/system write that goes through shared/bookingMoney.ts; absent = 0. */
		revision: v.optional(v.number()),
		/** `from` and `prior`: what the last check-in or check-out found, for its short Undo. */
		stayStatusTransition: v.optional(v.object({
			revision: v.number(), actor: v.string(), reason: v.optional(v.string()), at: v.optional(v.number()),
			from: v.optional(v.union(v.literal('checked_in'), v.literal('checked_out'), v.literal('none'))),
			prior: v.optional(v.object({ actor: v.string(), reason: v.optional(v.string()), at: v.optional(v.number()) })),
		})),
		stayStatus: v.optional(v.union(v.literal("checked_in"), v.literal("checked_out"))),

		createdBy: v.optional(v.string()),
		/** Set for historical entries created without guest notification; lifecycle emails then skip it. */
		guestEmailsOff: v.optional(v.boolean()),
		cancelledAt: v.optional(v.number()),
		cancelledBy: v.optional(v.string()),
		cancelReason: v.optional(v.string()),
		/** Cancelled because the guest never came; cleared on reopen. */
		noShow: v.optional(v.boolean()),
		/** Not here on the check-in day, and staff said on this resort day that the guest is still coming. */
		stillComingOn: v.optional(v.string()),
		rangeCancelRefundTarget: v.optional(v.number()),
		/** Set when an owner or manager cancelled outside the cancellation policy; cleared on reopen (history keeps it). */
		cancellationException: v.optional(cancellationExceptionValidator),
		/**
		 * The terms and cancellation policy the guest agreed to online (booking form or proposal link).
		 * Absent for staff-entered stays, stays confirmed only in chat and older records: nothing is inferred.
		 */
		termsAcceptance: v.optional(termsAcceptanceValidator),
		paymentMethod: v.optional(v.string()),
		confirmationCode: v.optional(v.string()),
		invoiceNumber: v.optional(v.string()),
		receiptNumber: v.optional(v.string()),
		accessToken: v.optional(v.string()),
		// Order that last instructed collection for this stay. Its payment evidence survives edits to the cart.
		deskCollectionOrderId: v.optional(v.id('orders')),
		stripeCheckoutAmount: v.optional(v.number()),
		stripeCheckoutSessionId: v.optional(v.string()),
		stripePaymentIntentId: v.optional(v.string()),
		/**
		 * The Stripe payment taken before payments were itemised, captured (with the stay's gross at
		 * the time) when its first itemised payment is written. Provider refunds and completion
		 * redeliveries for it must still match this amount exactly; nothing is inferred from it.
		 */
		stripeCheckoutUrl: v.optional(v.string()),
		stripeCheckoutExpiresAt: v.optional(v.number()),
		/** W1a-2: the way to pay the saved session offers. Absent: card (older sessions were card-only). */
		stripeCheckoutMethod: v.optional(gatewayTender),
		/**
		 * W1a-2: Stripe said the session completed but the money is not in yet. The session's claim on the
		 * stay (stripeCheckoutExpiresAt) is extended until the payment succeeds or fails.
		 */
		stripeCheckoutProcessingAt: v.optional(v.number()),

		unpaidHoldExpiresAt: v.optional(v.number()),
		checkoutAttempt: v.optional(v.number()),
		checkoutRequest: v.optional(v.object({
			attempt: v.number(),
			expiresAt: v.number(),
			total: v.number(),
			currency: v.string(),
			checkIn: v.string(),
			checkOut: v.string(),
			propertyName: v.string(),
			siteUrl: v.string(),
			guestEmail: v.optional(v.string()),
			/** W1a-2: the way to pay the guest chose, frozen with the retry key. Absent: an older card request. */
			method: v.optional(gatewayTender),
			/** W1a-2: the guest's language for Stripe's page and the return links, frozen for retries. */
			locale: v.optional(messageLanguage),
			/** W1a-2: the Stripe-Version the request pins, frozen so a retry after a deploy replays it exactly. */
			apiVersion: v.optional(v.string())
		})),
		confirmationEmailsQueuedAt: v.optional(v.number()),
		// A missing recipient row means unsent only when this cycle started under recipient tracking.
		confirmationRecipientsTracked: v.optional(v.literal(true)),
		cancellationEmailQueuedAt: v.optional(v.number()),
		preArrivalEmailQueuedAt: v.optional(v.number()),
		reviewEmailQueuedAt: v.optional(v.number()),
		adminNotes: v.optional(v.string()),
		paymentStatus: v.union(
			v.literal('pending'),
			v.literal('paid'),
			v.literal('failed'),
			v.literal('refunded')
		),
		status: v.union(
			v.literal('pending'),
			v.literal('confirmed'),
			v.literal('cancelled'),
			v.literal('completed')
		),
		createdAt: v.number()
	})
		.index('by_property', ['propertyId'])
		.index('by_property_stayStatus_checkOut', ['propertyId', 'stayStatus', 'checkOut'])
		.index('by_property_stayStatus_checkIn', ['propertyId', 'stayStatus', 'checkIn'])
		.index('by_property_checkIn', ['propertyId', 'checkIn'])
		.index('by_property_checkOut', ['propertyId', 'checkOut'])
		.index('by_checkOut', ['checkOut'])
		.index('by_status', ['status'])
		.index('by_status_createdAt', ['status', 'createdAt'])
		.index('by_createdAt', ['createdAt'])
		.index('by_marketingAttribution_session_startedAt_and_sessionId', ['marketingAttribution.session.startedAt', 'marketingAttribution.sessionId'])
		.index('by_paidAt', ['paidAt'])
		.index('by_refundedAt', ['refundedAt'])
		.index('by_status_checkIn', ['status', 'checkIn'])
		.index('by_status_checkOut', ['status', 'checkOut'])
		.index('by_stripePaymentIntentId', ['stripePaymentIntentId'])
		.index('by_chatSession', ['chatSessionId'])
		.index('by_guestPhone', ['guestPhone'])
		.index('by_guestPhoneDigits', ['guestPhoneDigits'])
		.index('by_guestPhoneLast4', ['guestPhoneLast4'])
		.index('by_guestEmailNormalized', ['guestEmailNormalized'])
		// Find my trip reads each status in its own bounded range, so lapsed holds cannot crowd out a real stay.
		.index('by_guestEmailNormalized_and_status', ['guestEmailNormalized', 'status'])
		// Find my trip splits cancelled stays into paid and never paid, so lapsed holds cannot crowd out a refund.
		.index('by_guestEmailNormalized_and_status_and_amountPaid', ['guestEmailNormalized', 'status', 'amountPaid'])
		.index('by_confirmationCode', ['confirmationCode'])
		.index('by_customerId_and_checkIn', ['customerId', 'checkIn'])
		.index('by_customerLinkReview_and_checkIn', ['customerLinkReview', 'checkIn'])
		.index('by_agentName', ['agentName'])
		.index('by_siteStay_and_checkOut', ['siteStay.sourceId', 'checkOut'])
		.index('by_siteAsk_and_checkOut', ['siteStay.ask', 'checkOut'])
		.searchIndex('search_guestName', { searchField: 'guestName' }),


	/**
	 * Money received for a stay, one row per recorded payment (shared/bookingMoney.ts). The booking's
	 * `amountPaid` is the transactional total; these rows say where each part came from. Rows are
	 * never deleted: a mistaken manual entry is marked cancelled, and online money is never changed.
	 * Every new payment has an explicit source row.
	 */
	bookingPayments: defineTable({
		bookingId: v.id('bookings'),
		providerPaymentIntentId: v.optional(v.string()),
		origin: stayPaymentOrigin,
		amount: v.number(),
		currency: v.string(),
		/** Manual: how it was received. POS: `order` (tenders are on the order). Online: the provider. */
		method: storedPaymentMethod,
		/** The order that settled it (POS). */
		orderId: v.optional(v.id('orders')),
		/** Business date the money was received, distinct from when it was recorded. */
		effectiveAt: v.number(),
		recordedAt: v.number(),
		recordedBy: v.string(),
		idempotencyKey: v.optional(v.string()),
		note: v.optional(v.string()),
		/** Sum of refunds recorded against this payment. */
		refunded: v.number(),
		rangeRefund: v.optional(v.object({
			amount: v.number(), reason: v.string(), refundedBefore: v.number(),
			status: v.union(v.literal('pending'), v.literal('failed'), v.literal('succeeded')),
			/** Staff said not to tell the guest: no receipt when the provider confirms it. */
			quiet: v.optional(v.boolean()),
		})),
		priceStage: v.optional(v.union(v.literal("deposit"), v.literal("balance"))),
		// Older deposits may have no provable per-payment disclosure.
		depositOffer: v.optional(stayRangeOfferValidator),
		status: v.union(v.literal('recorded'), v.literal('cancelled')),
		cancelledAt: v.optional(v.number()),
		cancelledBy: v.optional(v.string()),
		cancelReason: v.optional(v.string()),
		amendedAt: v.optional(v.number()),
		amendedBy: v.optional(v.string()),
		/** W1a: the bank credit staff matched to a guest transfer check before this payment was posted. */
		bankEvidence: v.optional(v.object({
			checkId: v.id('guestTransferChecks'), accountKey: v.string(), creditKey: v.string(), receivedAt: v.number()
		})),
		/** W1a-2: the gateway and the way the guest paid on its page (online payments from now on). */
		provider: v.optional(paymentProvider),
		tender: v.optional(gatewayTender)
	})
		.index('by_bookingId_and_recordedAt', ['bookingId', 'recordedAt'])
		.index('by_bookingId_and_priceStage_and_status', ['bookingId', 'priceStage', 'status'])
		.index('by_orderId', ['orderId'])
		.index('by_providerPaymentIntentId', ['providerPaymentIntentId'])
		.index('by_idempotencyKey', ['idempotencyKey'])
		// Release 3b: the marketing report's cash view reads money by business date.
		.index('by_effectiveAt', ['effectiveAt']),


	/** Refunds recorded on a stay. Recording one moves no money; staff give it back themselves. */
	bookingRefunds: defineTable({
		requestFingerprint: v.optional(v.string()),
		bookingId: v.id('bookings'),
		amount: v.number(),
		currency: v.string(),
		method: storedRefundMethod,
		providerChargeId: v.optional(v.string()),
		providerRefundId: v.optional(v.string()),
		providerEventId: v.optional(v.string()),
		providerCumulative: v.optional(v.number()),
		reason: v.string(),
		/** `credit`: what exceeded the price of a live stay. `cancellation`: money kept on a cancelled stay. */
		context: v.union(v.literal('credit'), v.literal('cancellation')),
		paymentId: v.optional(v.id('bookingPayments')),
		orderId: v.optional(v.id('orders')),
		effectiveAt: v.number(),
		recordedAt: v.number(),
		recordedBy: v.string(),
		idempotencyKey: v.string(),
		netBefore: v.number(),
		netAfter: v.number()
	})
		.index('by_bookingId_and_recordedAt', ['bookingId', 'recordedAt'])
		.index('by_orderId', ['orderId'])
		.index('by_orderId_and_effectiveAt', ['orderId', 'effectiveAt'])
		.index('by_idempotencyKey', ['idempotencyKey'])
		.index('by_providerRefundId', ['providerRefundId'])
		.index('by_recordedAt', ['recordedAt']),


	/** High-water mark of authoritative charge.refunded snapshots, in minor units. */
	stripeRefundCharges: defineTable({
		bookingId: v.id('bookings'), chargeId: v.string(), paymentIntentId: v.string(),
		amount: v.number(), currency: v.string(), cumulative: v.number(), eventId: v.string()
	}).index('by_chargeId', ['chargeId']).index('by_bookingId', ['bookingId']),


	// Phase 2: Availability & iCal sync
	icalSources: defineTable({
		propertyId: v.id('properties'),
		platform: v.string(),
		icalUrl: v.string(),
		lastSyncedAt: v.optional(v.number()),
		lastSyncError: v.optional(v.string()),
		// Set when an admin removes the feed; its nights are deleted in batches, then the row itself.
		deletingAt: v.optional(v.number()),
		// Bumped by each applied sync and URL change, so a stale background prune stops.
		syncGeneration: v.optional(v.number()),
		// Bumped when a sync starts (before its fetch), on URL change and on removal. Only the sync
		// holding the current ticket may apply its result or record its error.
		syncTicket: v.optional(v.number()),
		// Removed by staff: no longer read, but its coming nights stay closed until its new link is read or staff open them.
		removedAt: v.optional(v.number()),
		// Which of our links is this calendar's own (shared/siteStays nextLinkKey). It never changes: the site keeps that address.
		linkKey: v.optional(v.string()),
		// What was last applied, and when: a read that says the same is applied again only a few times a day.
		feedHash: v.optional(v.string()),
		appliedAt: v.optional(v.number()),
		// Events of the last read that could not be taken over whole.
		skipped: v.optional(v.array(v.object({
			why: v.union(v.literal('repeats'), v.literal('no_date'), v.literal('bad_dates')), date: v.optional(v.string()), title: v.optional(v.string())
		})))
	}).index('by_property', ['propertyId']),


	/** One closed range of another site's calendar, as its last read listed it. Its nights are `availability` rows. */
	icalStays: defineTable({
		propertyId: v.id('properties'),
		sourceId: v.id('icalSources'),
		/** Its site, kept for when the calendar itself is removed. */
		site: v.string(),
		start: v.string(),
		end: v.string(),
		uid: v.optional(v.string()),
		title: v.optional(v.string()),
		link: v.optional(v.string()),
		/** Typed by staff ("Add name"). */
		guestName: v.optional(v.string()),
		/** When these dates were first seen in the calendar. */
		seenAt: v.number(),
		/** The part that is only our own nights sent back, of the ranges a site lists; the rest is its guest's. */
		ours: v.optional(v.array(v.object({ start: v.string(), end: v.string() }))),
		/** Overlapped something else when last looked at; Today looks again before it says so. */
		clash: v.optional(v.literal(true)),
		/** Overlaps staff said are no problem: the other side with its dates (private/siteStays pairKey). */
		accepted: v.optional(v.array(v.string())),
		/** Suddenly not in the calendar any more, since `leftAt`. All its nights are kept until `keptUntil`, then only tonight. */
		left: v.optional(v.literal(true)),
		leftAt: v.optional(v.number()),
		keptUntil: v.optional(v.number()),
		/** Staff opened its nights although the site still lists them, until it lists other dates. */
		open: v.optional(v.literal(true)),
		/** Cancelled there; its nights are open again. Kept two weeks for Today. */
		goneAt: v.optional(v.number()),
		/** A line on Today until staff press Done. */
		news: v.optional(v.union(v.literal('new'), v.literal('moved'), v.literal('cancelled'))),
		newsAt: v.optional(v.number()),
		was: v.optional(v.object({ start: v.string(), end: v.string() }))
	})
		.index('by_propertyId_and_end', ['propertyId', 'end'])
		.index('by_sourceId_and_goneAt_and_end', ['sourceId', 'goneAt', 'end'])
		.index('by_clash_and_end', ['clash', 'end'])
		.index('by_left_and_end', ['left', 'end'])
		.index('by_newsAt', ['newsAt']),


	/** What a site was told when it last read its link of ours; `key` is '' for the first link, made for no site in particular. */
	icalLinkReads: defineTable({
		propertyId: v.id('properties'),
		key: v.string(),
		readAt: v.optional(v.number()),
		/** When `told` or our links last changed: the site's calendar is looked at again after that. */
		changedAt: v.optional(v.number()),
		told: v.array(v.object({ start: v.string(), end: v.string(), since: v.optional(v.number()), until: v.optional(v.number()), maybe: v.optional(v.literal(true)) }))
	}).index('by_propertyId_and_key', ['propertyId', 'key']),


	// Host date blocks (owner stay, maintenance); each night is mirrored as an availability row.
	dateBlocks: defineTable({
		propertyId: v.id('properties'),
		start: v.string(),
		end: v.string(),
		reason: v.string(),
		createdAt: v.number()
	})
		.index('by_property_start', ['propertyId', 'start'])
		// With by_property_start, lets the calendar find every block overlapping a range (see stayOverlap.ts).
		.index('by_propertyId_and_end', ['propertyId', 'end']),


	availability: defineTable({
		propertyId: v.id('properties'),
		date: v.string(),
		status: availabilityStatus,
		source: v.union(
			v.literal('direct'),
			v.literal('airbnb'),
			v.literal('booking_com'),
			v.literal('agoda'),
			v.literal('expedia'),
			v.literal('trip_com'),
			v.literal('google'),
			v.literal('manual')
		),
		bookingId: v.optional(v.id('bookings')),
		icalSourceId: v.optional(v.id('icalSources')),
		/** An imported night that is, or may be, our own sent back by the site (shared/siteStays Echo). */
		echo: v.optional(v.union(v.literal('sure'), v.literal('unsure'), v.literal('again'))),
		echoAt: v.optional(v.number()),
		/** It showed up as our own would not, so a guest may have booked it there too. Stays with the night, however the site joins it later. */
		doubt: v.optional(v.literal(true)),
		dateBlockId: v.optional(v.id('dateBlocks'))
	})
		.index('by_property', ['propertyId'])
		.index('by_icalSourceId_and_date', ['icalSourceId', 'date'])
		.index('by_dateBlockId', ['dateBlockId'])
		.index('by_bookingId', ['bookingId'])
        .index('by_property_date', ['propertyId', 'date']),

	/** Stay add-ons catalogue (Hotel › Stay add-ons › Catalogue). Archived items stay in DB for sold rows. */
	stayAddOns: defineTable({
		name: v.string(),
		description: v.string(),
		imageUrl: v.optional(v.string()),
		imageStorageId: v.optional(v.id('_storage')),
		/** Price in integer satang (minor units). */
		price: v.number(),
		currency: v.literal('THB'),
		chargeUnit: stayAddOnChargeUnitValidator,
		vatProfile,
		noticeHours: v.number(),
		limit: stayAddOnLimitValidator,
		propertyScope: stayAddOnPropertyScopeValidator,
		propertyIds: v.array(v.id('properties')),
		requiresConfirmation: v.boolean(),
		questionPreferences: intakePreferencesValidator,
		status: stayAddOnStatusValidator,
		archivedAt: v.optional(v.number()),
		revision: v.number(),
		createdAt: v.number(),
		updatedAt: v.number(),
	}).index('by_status', ['status']),
};
