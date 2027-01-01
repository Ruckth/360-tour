import { intakeAnswersValidator, intakeSnapshotValidator } from '../shared/intakeRules';
import { publicServiceFields } from './validators';
import { billPlaceValidator } from '../shared/orderRow';
import { serviceRangeAcceptedValidator, serviceRangeFinalValidator, serviceRangeOfferValidator } from '../shared/serviceRange';
import { defineTable } from 'convex/server';
import { messageLanguage } from '../shared/guestProfileOptions';
import { notificationBookingFields } from '../shared/notifications/types';
import { payPlanValidator } from '../shared/payPlan';
import { timeWishValidator } from '../shared/timeWish';
import { v } from 'convex/values';
import { storedPaymentMethod, storedRefundMethod } from '../shared/financeValidators';
import { commissionReason } from '../shared/staffPay/commission';
import { payProgrammeValidator, rateValidator, saleTypeValidator } from '../shared/staffPay/programme';
import { planChangeValidator } from '../shared/staffPay/plans';

const timeOffTimes = v.object({ start: v.number(), end: v.number(), label: v.string() });
const busyTimes = v.array(v.object({ from: v.number(), to: v.number() }));

// Owned by services; assembled only by convex/schema.ts.
export const servicesTables = {
  serviceSupplies: defineTable({
    serviceId: v.id('services'), variantId: v.id('productVariants'), quantity: v.number(),
  }).index('by_serviceId', ['serviceId']),
  appointmentSupplyUses: defineTable({
    appointmentId: v.id('appointments'), revision: v.number(),
    lines: v.array(v.object({
      variantId: v.id('productVariants'), postedQuantity: v.number(),
      movementId: v.optional(v.id('stockMovements')), exceptionId: v.optional(v.id('stockExceptions')),
    })),
  }).index('by_appointmentId', ['appointmentId']),

 appointmentFeeAttempts: defineTable({
  key: v.string(), actor: v.string(), fingerprint: v.string(), orderId: v.id('orders'), lineId: v.id('orderLines')
 }).index('by_key', ['key']),

	/**
	 * What somebody booked, moved or cancelled in one go, for an hour (cleaned by services/maintenance): asked again after a
	 * lost answer it is not saved twice, and Undo finds what was there. Ids and times, and a bill row's own price with its reason; `fingerprint` is a hash.
	 */
	appointmentSaves: defineTable({
		key: v.string(), actor: v.string(), fingerprint: v.string(), savedAt: v.number(),
		rows: v.array(v.object({
			appointmentId: v.id('appointments'),
			/** Its revision after the save: a higher one means somebody changed it since. */
			revision: v.number(),
			/**
			 * Where a moved or cancelled booking was, and what of that time its therapist was not free for even then; `booked`: what of it
			 * was with another guest, which time off must not hide, and `off`: what of it was time off, which the end of a shift must
			 * not hide. Missing: it was booked.
			 */
			before: v.optional(v.object({
				start: v.number(), staffId: v.id('staff'), busy: busyTimes, booked: v.optional(busyTimes), off: v.optional(busyTimes),
				/** Its length and price, when the save made it shorter. */
				terms: v.optional(v.object({ end: v.number(), blockedUntil: v.number(), price: v.number(), serviceDurationMin: v.optional(v.number()), serviceNameSnapshot: v.optional(v.string()) })),
			})),
			/** Whether this guest is told, where it is not as for the others of the save (`told`): the one booking that made room. */
			told: v.optional(v.boolean()),
			/** What it was before it was cancelled. */
			cancelled: v.optional(v.union(v.literal('booked'), v.literal('arrived'))),
			/** Whether the guest knew of it then, so taking the cancellation back is no news to them. */
			guestKnew: v.optional(v.boolean()),
			/** The unpaid bill it was on then, and whether Undo could not put it back there. */
			bill: v.optional(billPlaceValidator),
			offBill: v.optional(v.literal(true)),
		})),
		/** Bookings that were there before and got their mark from this save (`togetherId`). */
		marked: v.optional(v.array(v.id('appointments'))),
		/** A move or a cancellation the guest is told about; so is the way back. */
		told: v.optional(v.boolean()),
		/** The most beds in use where they were before a move or a cancellation, while Settings says never. */
		bedsBefore: v.optional(v.number()),
		/** Time off it added (no `was`), changed or took away (no `now`). `inside`: who was booked in it then, so Undo knows a newer one. */
		timeOff: v.optional(v.array(v.object({
			timeOffId: v.id('staffTimeOff'), staffId: v.id('staff'), was: v.optional(timeOffTimes), now: v.optional(timeOffTimes),
			inside: v.optional(v.array(v.id('appointments'))),
		}))),
		/** The guest it put on the waiting list, or who came off it: on again with Undo. */
		waiting: v.optional(v.object({ waitingId: v.id('spaWaiting'), was: v.union(v.literal('new'), v.literal('open')) })),
		undoneAt: v.optional(v.number()),
	}).index('by_key', ['key']).index('by_savedAt', ['savedAt']),

	/**
	 * Guests who want a massage there is no place for yet (services/private/waiting), until they are booked or taken off,
	 * or 30 days after the day they wished for (services/maintenance:cleanWaiting). Nobody is told by themselves.
	 */
	spaWaiting: defineTable({
		guestName: v.string(),
		/** As typed, or as on the booking they had. Whoever was found has theirs on their profile or stay. */
		guestPhone: v.optional(v.string()), guestEmail: v.optional(v.string()), guestLocale: v.optional(messageLanguage),
		customerId: v.optional(v.id('customers')), bookingId: v.optional(v.id('bookings')),
		/** The same massage for everybody who comes. */
		serviceId: v.id('services'), durationMin: v.number(), people: v.number(),
		/** The day they wished for, and when on it; missing: any time. */
		date: v.string(), time: v.optional(timeWishValidator),
		/** The therapist they asked for. */
		staffId: v.optional(v.id('staff')),
		notes: v.optional(v.string()),
		createdBy: v.string(), createdAt: v.number(),
		/** Since when they are off the list, kept for Undo, and whether that was with a booking. */
		goneAt: v.optional(v.number()), booked: v.optional(v.boolean()),
	}).index('by_goneAt_and_date', ['goneAt', 'date']),

	appointmentPayments: defineTable({
		appointmentId: v.id('appointments'), amount: v.number(), currency: v.string(), method: storedPaymentMethod,
		origin: v.optional(v.union(v.literal('desk'), v.literal('online'))),
		kind: v.optional(v.union(v.literal('full'), v.literal('deposit'), v.literal('balance'))),
		providerSessionId: v.optional(v.string()),
		providerPaymentIntentId: v.optional(v.string()),
		effectiveAt: v.number(), recordedAt: v.number(), recordedBy: v.string(), idempotencyKey: v.string(),
		status: v.union(v.literal('recorded'), v.literal('cancelled')), refunded: v.number(),
		amendedAt: v.optional(v.number()), amendedBy: v.optional(v.string()),
		cancelledAt: v.optional(v.number()), cancelledBy: v.optional(v.string()), cancelReason: v.optional(v.string())
	}).index('by_appointmentId_and_recordedAt', ['appointmentId', 'recordedAt']).index('by_idempotencyKey', ['idempotencyKey'])
		.index('by_effectiveAt', ['effectiveAt'])
		.index('by_providerPaymentIntentId', ['providerPaymentIntentId']),

	appointmentPaymentCorrections: defineTable({
		appointmentId: v.id('appointments'), paymentId: v.id('appointmentPayments'), idempotencyKey: v.string(),
		requestFingerprint: v.string(), actor: v.string(), recordedAt: v.number(), reason: v.string()
	}).index('by_idempotencyKey', ['idempotencyKey']),

	appointmentRefunds: defineTable({
		appointmentId: v.id('appointments'), amount: v.number(), currency: v.string(), method: v.union(storedRefundMethod, v.literal('voucher')),
		status: v.optional(v.union(v.literal('recorded'), v.literal('pending'), v.literal('confirmed'))),
		reason: v.string(), effectiveAt: v.number(), recordedAt: v.number(), recordedBy: v.string(), idempotencyKey: v.string(),
		paymentId: v.optional(v.id('appointmentPayments')), orderId: v.optional(v.id('orders')),
		returnId: v.optional(v.id('orderReturns')),
		providerChargeId: v.optional(v.string()),
		providerRefundId: v.optional(v.string()),
		providerEventId: v.optional(v.string()),
		providerCumulative: v.optional(v.number()),
		netBefore: v.number(), netAfter: v.number()
	}).index('by_appointmentId_and_recordedAt', ['appointmentId', 'recordedAt'])
		.index('by_orderId', ['orderId']).index('by_orderId_and_effectiveAt', ['orderId', 'effectiveAt'])
		.index('by_idempotencyKey', ['idempotencyKey'])
		.index('by_providerRefundId', ['providerRefundId'])
		.index('by_recordedAt', ['recordedAt']).index('by_effectiveAt', ['effectiveAt']),

	serviceStripeCheckoutAttempts: defineTable({
		appointmentId: v.id('appointments'),
		sessionId: v.optional(v.string()),
		attempt: v.number(),
		kind: v.union(v.literal('deposit'), v.literal('balance')),
		amount: v.number(),
		currency: v.string(),
		serviceId: v.id('services'),
		start: v.number(),
		durationMin: v.number(),
		offerVersion: v.string(),
		expectedRevision: v.optional(v.number()),
		expiresAt: v.number(),
		expiredRevision: v.optional(v.number()),
	}).index('by_sessionId', ['sessionId']).index('by_appointmentId_and_attempt', ['appointmentId', 'attempt']),

	serviceStripeCaptureReviews: defineTable({
		appointmentReference: v.string(),
		sessionId: v.string(),
		paymentIntentId: v.string(),
		amount: v.number(),
		currency: v.string(),
		reason: v.string(),
		status: v.union(v.literal('open'), v.literal('resolved')),
		resolution: v.optional(v.string()),
		resolvedBy: v.optional(v.string()),
		resolvedAt: v.optional(v.number()),
	}).index('by_sessionId', ['sessionId']).index('by_status', ['status']),

	serviceStripeRefundCharges: defineTable({
		appointmentId: v.id('appointments'),
		chargeId: v.string(),
		paymentIntentId: v.string(),
		amount: v.number(),
		currency: v.string(),
		cumulative: v.number(),
		eventId: v.string(),
	}).index('by_chargeId', ['chargeId']),

	staff: defineTable({
		name: v.string(),
		/** Retained on archive; restoration validates each surviving service. */
		archivedAt: v.optional(v.number()),
		archivedServiceIds: v.optional(v.array(v.id('services'))),
		role: v.string(),
		avatarUrl: v.optional(v.string()),
		/** Set when `avatarUrl` is a photo uploaded from the staff admin, so replacing or removing it can delete the file. */
		avatarStorageId: v.optional(v.id('_storage')),
		color: v.string(),
		status: v.union(v.literal('active'), v.literal('archived')),
		workingHours: v.array(v.object({ weekday: v.number(), start: v.string(), end: v.string() })),
		breaks: v.array(v.object({ weekday: v.number(), start: v.string(), end: v.string(), label: v.string() })),
		createdAt: v.number(),
		updatedAt: v.number(),
		hireDate: v.optional(v.string()), // resort ISO date; absent = resortDay(createdAt)
	}).index('by_status', ['status']).index('by_avatarUrl', ['avatarUrl'])
		// Staff pay: people archived since a month started (pay months read leavers without a cap).
		.index('by_status_and_archivedAt', ['status', 'archivedAt']),


	/** Staff and service photo uploads not yet attached to a record. Attaching removes the row; a cron deletes stale ones. */
	staffAvatarUploads: defineTable({
		storageId: v.id('_storage'),
		createdAt: v.number()
	}).index('by_storageId', ['storageId']).index('by_createdAt', ['createdAt']),


	services: defineTable({
		revision: v.optional(v.number()),
		slug: publicServiceFields.slug,
		name: publicServiceFields.name,
		description: publicServiceFields.description,
		category: publicServiceFields.category,
		durationMin: publicServiceFields.durationMin,
		bufferMin: v.number(),
		/** False: done without one of the resort's beds (a foot massage, in the villa). Missing means it uses one. */
		usesBed: v.optional(v.boolean()),
		price: publicServiceFields.price,
		rangedPrice: publicServiceFields.rangedPrice,
		options: v.optional(publicServiceFields.options),
		currency: publicServiceFields.currency,
		staffIds: v.array(v.id('staff')),
		/** Optional photo shown in the admin service picker; `imageStorageId` is set when it was uploaded here. */
		imageUrl: publicServiceFields.imageUrl,
		imageStorageId: v.optional(v.id('_storage')),
		status: v.union(v.literal('active'), v.literal('archived')),
		createdAt: v.number(),
		updatedAt: v.number()
	})
		.index('by_slug', ['slug'])
		.index('by_status', ['status'])
		.index('by_status_and_category', ['status', 'category'])
		.searchIndex('search_name', { searchField: 'name', filterFields: ['status', 'category'] }),


	/**
	 * Spa add-ons a guest can add to a service, e.g. Hot stones. Price in satang; `durationMin` keeps the
	 * therapist booked before the turnaround. Applies to whole `categories` and single `serviceIds`, never
	 * to a range-priced service (shared/serviceAddOns). Archived, never deleted.
	 */
	serviceAddOns: defineTable({
		name: v.string(),
		price: v.number(),
		currency: v.string(),
		durationMin: v.number(),
		categories: v.array(v.string()),
		serviceIds: v.array(v.id('services')),
		status: v.union(v.literal('active'), v.literal('archived')),
		revision: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number()
	}).index('by_status', ['status']),


	staffTimeOff: defineTable({
		staffId: v.id('staff'),
		start: v.number(),
		end: v.number(),
		label: v.string(),
		createdByAdminEmail: v.optional(v.string())
	}).index('by_staff_start', ['staffId', 'start']),


	/** Observed/proven weekly defaults. Append-only, independent of the undo buffer. */
	staffPatternVersions: defineTable({
		staffId: v.id('staff'),
		effectiveFrom: v.string(),
		recordedAt: v.number(),
		actor: v.string(),
		provenance: v.union(v.literal('created'), v.literal('observed'), v.literal('change')),
		workingHours: v.array(v.object({ weekday: v.number(), start: v.string(), end: v.string() })),
		breaks: v.array(v.object({ weekday: v.number(), start: v.string(), end: v.string(), label: v.string() }))
	}).index('by_staffId_and_effectiveFrom', ['staffId', 'effectiveFrom']),


	/** Roster override for one person on one resort-local date; replaces the weekly pattern. No shifts = off. */
	staffDays: defineTable({
		staffId: v.id('staff'),
		date: v.string(),
		shifts: v.array(v.object({ start: v.string(), end: v.string() })),
		breaks: v.array(v.object({ start: v.string(), end: v.string(), label: v.string() })),
		note: v.optional(v.string()),
		updatedAt: v.number()
	})
		.index('by_staff_date', ['staffId', 'date'])
		.index('by_date', ['date']),


	/** One bulk roster action, kept so the latest one can be undone. */
	rosterBatches: defineTable({
		label: v.string(),
		status: v.union(v.literal('running'), v.literal('undoing'), v.literal('done'), v.literal('undone')),
		createdByAdminEmail: v.string(),
		undoByAdminEmail: v.optional(v.string()),
		patternVersionIds: v.optional(v.array(v.object({ staffId: v.id('staff'), versionId: v.id('staffPatternVersions') }))),
		createdAt: v.number(),
		// makeDefault only: each person's weekly pattern before the change.
		patterns: v.optional(v.array(v.object({
			staffId: v.id('staff'),
			workingHours: v.array(v.object({ weekday: v.number(), start: v.string(), end: v.string() })),
			breaks: v.array(v.object({ weekday: v.number(), start: v.string(), end: v.string(), label: v.string() }))
		})))
	}),


	/** A cell's state before a batch changed it; null = no override (the pattern applied). */
	rosterBatchItems: defineTable({
		batchId: v.id('rosterBatches'),
		staffId: v.id('staff'),
		date: v.string(),
		previous: v.union(v.null(), v.object({
			shifts: v.array(v.object({ start: v.string(), end: v.string() })),
			breaks: v.array(v.object({ start: v.string(), end: v.string(), label: v.string() })),
			note: v.optional(v.string())
		}))
	}).index('by_batch', ['batchId']),


	appointmentIntakeAnswers: defineTable({
		appointmentId: v.id('appointments'), subject: v.literal('activity'), snapshot: intakeSnapshotValidator,
		bookingAnswers: intakeAnswersValidator, beforeServiceAnswers: v.optional(intakeAnswersValidator), revision: v.number(),
	}).index('by_appointmentId', ['appointmentId']),
	/**
	 * What a customer had answered when an appointment stopped being theirs (services/private/intake setAnswersAside),
	 * written only while the visit page is on and never changed. A row without `answered` only says when: answers
	 * from before it are nobody's, or erased.
	 */
	setAsideIntakeAnswers: defineTable({
		appointmentId: v.id('appointments'), at: v.number(), customerId: v.optional(v.id('customers')),
		answered: v.optional(v.object({
			/** The day and service of the booking then. */
			date: v.string(), service: v.string(),
			snapshot: intakeSnapshotValidator, bookingAnswers: intakeAnswersValidator, beforeServiceAnswers: v.optional(intakeAnswersValidator),
		})),
	}).index('by_appointmentId_and_at', ['appointmentId', 'at']).index('by_customerId_and_at', ['customerId', 'at']),
	serviceStaffIdentities: defineTable({
		staffId: v.id('staff'), tokenIdentifier: v.string(),
	}).index('by_staffId', ['staffId']).index('by_tokenIdentifier', ['tokenIdentifier']),
	appointments: defineTable({
		intakeRevision: v.optional(v.string()),
		attendeeId: v.optional(v.id('customers')),
		/** Finance-verified identity for reports. Operational package attendance takes precedence. */
		reportCustomerId: v.optional(v.id('customers')),
		actualCosts: v.optional(v.object({ staff: v.number(), materials: v.number(), tools: v.number(), version: v.number() })),
		receiptVatShare: v.optional(v.number()),
		/** Of `amountPaid`: the add-ons, when all of it was taken on the appointment itself. */
		addOnsPaid: v.optional(v.number()),
		/**
		 * What the add-ons' own rows on its bill took, what of that went back, and its VAT: money beside `amountPaid`,
		 * which is the massage's. Missing on a visit paid before add-ons were charged, which never owes them
		 * (shared/serviceAddOns visitCost).
		 */
		addOnsBilled: v.optional(v.number()),
		addOnsRefunded: v.optional(v.number()),
		addOnsVat: v.optional(v.number()),
		costScheduleId: v.optional(v.id('serviceCostSchedules')),
		restoredCoverageAt: v.optional(v.number()),
		coverage: v.optional(v.object({ grantId: v.id('sessionGrants'), useId: v.id('sessionUses'), priceBefore: v.optional(v.number()) })),
		pendingReturn: v.optional(v.object({ returnId: v.id('orderReturns'), remaining: v.number() })),
		serviceId: v.id('services'),
		staffId: v.id('staff'),

		amountPaid: v.number(),
		amountRefunded: v.number(),
		financialRevision: v.optional(v.number()),
		serviceNameSnapshot: v.string(),
		staffNameSnapshot: v.string(),
		createdBy: v.optional(v.string()),
		paidAt: v.optional(v.number()),
		paidBy: v.optional(v.string()),
		start: v.number(),
		end: v.number(),
		blockedUntil: v.number(),
		/** The booked service length in minutes. Rows saved before it use `end − start` (shared/appointmentWindow serviceMinutes). */
		serviceDurationMin: v.optional(v.number()),
		/**
		 * Spa add-ons as sold (name, extra minutes, integer satang), so later catalogue edits don't change
		 * the booking. `price` stays the service price; shared/serviceAddOns visitCost adds these.
		 * `end` covers the service and these minutes; the turnaround follows. Missing means none.
		 */
		addOns: v.optional(v.array(v.object({
			addOnId: v.id('serviceAddOns'),
			name: v.string(),
			minutes: v.number(),
			price: v.number(),
		}))),
		guestName: v.string(),
		guestPhone: v.string(),
		guestEmail: v.optional(v.string()),
		/** The language the guest is written to, as on `bookings`. */
		guestLocale: v.optional(messageLanguage),
		...notificationBookingFields,
		// Exact-lookup forms of the guest's phone (digits only, '' when it has none) and email
		// (trimmed, lower case), written with every appointment (convex/services/private/serviceSlots.ts
		// appointmentLookupFields). Missing guestPhoneDigits means a row saved before these fields;

		guestPhoneDigits: v.string(),
		guestEmailNormalized: v.optional(v.string()),
		bookingId: v.optional(v.id('bookings')),
		/** How it will be paid, as said when booking: a plan only (shared/payPlan). Missing means nobody said. */
		payPlan: v.optional(payPlanValidator),
		/**
		 * People who came together: a random mark, the same on each of them, made when they are booked in one save or
		 * somebody is added. It ties only those with the same start. Missing: the phone number ties them
		 * (src/lib/admin/parties.ts).
		 */
		togetherId: v.optional(v.string()),
		/** The therapist the guest asked for, whoever they are with. Missing: not known, which is not "nobody". */
		askedStaffId: v.optional(v.id('staff')),
		chatSessionId: v.optional(v.id('conversations')),
		source: v.union(
			v.literal('web'),
			v.literal('whatsapp'),
			v.literal('messenger'),
			v.literal('line'),
			v.literal('instagram'),
			v.literal('admin')
		),
		status: v.union(
			v.literal('booked'),
			v.literal('arrived'),
			v.literal('in_service'),
			v.literal('completed'),
			v.literal('cancelled'),
			v.literal('no_show')
		),
		paymentStatus: v.union(v.literal('unpaid'), v.literal('paid'), v.literal('refunded')),
		refundedAt: v.optional(v.number()),
		price: v.number(),
		currency: v.string(),
		rangeOffer: v.optional(serviceRangeOfferValidator),
		rangeReview: v.optional(serviceRangeAcceptedValidator),
		rangeFinal: v.optional(serviceRangeFinalValidator),
		depositPaidAt: v.optional(v.number()),
		holdExpiresAt: v.optional(v.number()),
		receiptNumber: v.optional(v.string()),
		checkoutAttempt: v.optional(v.number()),
		checkoutRequest: v.optional(v.object({
			attempt: v.number(),
			expiresAt: v.number(),
			amount: v.number(),
			kind: v.union(v.literal('deposit'), v.literal('balance')),
			currency: v.string(),
			serviceName: v.string(),
			durationMin: v.number(),
			start: v.number(),
			siteUrl: v.string(),
			guestEmail: v.optional(v.string()),
			offerVersion: v.string(),
			expectedRevision: v.optional(v.number()),
		})),
		stripeCheckoutSessionId: v.optional(v.string()),
		stripeCheckoutUrl: v.optional(v.string()),
		stripeCheckoutExpiresAt: v.optional(v.number()),
		stripeCheckoutAmount: v.optional(v.number()),
		stripePaymentIntentId: v.optional(v.string()),
		notes: v.optional(v.string()),
		confirmationCode: v.string(),
		accessToken: v.string(),
		createdAt: v.number(),
		// Bumped on every change; a confirmation made against an older revision is refused. Missing = 0.
		revision: v.optional(v.number()),
		cancelledAt: v.optional(v.number()),
		/** Admin email, or "guest" for a chat cancellation. */
		cancelledBy: v.optional(v.string()),
		cancellationReason: v.optional(v.string()),
		/** Taken back with Undo right after it was booked, while it is cancelled (shared/appointmentWindow:wasUndone). */
		undone: v.optional(v.literal(true)),
		/** The last arrived, in service or no-show tap, for its short Undo (private/statusStep). Good while `revision` is still the row's. */
		statusStep: v.optional(v.object({ from: v.union(v.literal('booked'), v.literal('arrived')), actor: v.string(), at: v.number(), revision: v.number(), bill: v.optional(billPlaceValidator) })),
		/** The cancelled or no-show appointment this one was booked again from. */
		rebookedFromId: v.optional(v.id('appointments'))
	})
		.index('by_attendeeId_and_start', ['attendeeId', 'start'])
		.index('by_status_and_end', ['status', 'end'])
		.index('by_restoredCoverageAt', ['restoredCoverageAt'])
		.index('by_reportCustomerId_and_status_and_end', ['reportCustomerId', 'status', 'end'])
		.index('by_paidAt', ['paidAt'])
		.index('by_refundedAt', ['refundedAt'])
		.index('by_attendeeId_and_status_and_end', ['attendeeId', 'status', 'end'])
		// What one customer still has to pay, however old (pos/private/customerToPay).
		.index('by_attendeeId_and_paymentStatus_and_start', ['attendeeId', 'paymentStatus', 'start'])
		.index('by_reportCustomerId_and_paymentStatus_and_start', ['reportCustomerId', 'paymentStatus', 'start'])
		.index('by_staff_start', ['staffId', 'start'])
		.index('by_staffId_and_status_and_start', ['staffId', 'status', 'start'])
		.index('by_service_start', ['serviceId', 'start'])
		.index('by_start', ['start'])
		.index('by_booking', ['bookingId'])
		.index('by_chatSession', ['chatSessionId'])
		.index('by_stripePaymentIntentId', ['stripePaymentIntentId'])
		.index('by_holdExpiresAt', ['holdExpiresAt'])
		.index('by_guestPhone', ['guestPhone'])
		// Checkout's "Add booking" finds unpaid appointments by the guest's phone digits or email.

		.index('by_guestPhoneDigits_and_paymentStatus', ['guestPhoneDigits', 'paymentStatus'])
		.index('by_guestEmailNormalized_and_paymentStatus', ['guestEmailNormalized', 'paymentStatus'])
		// Checkout's "Add booking" search finds appointments by their reference too.
		.index('by_confirmationCode', ['confirmationCode'])
		// Checkout's attach search finds guests who booked only an appointment.
		.searchIndex('search_guestName', { searchField: 'guestName' }),

	// Pay programme versions (shared/staffPay/programme): a copy of affiliateProgramVersions. Immutable once effective;
	// a version still in the future is rebased by earlier saves and can be cancelled until it starts.
	payProgrammeVersions: defineTable({
		version: v.number(),
		programme: payProgrammeValidator,
		/** Save time, or resort midnight of `effectiveFrom`. */
		effectiveAt: v.number(),
		/** Resort ISO date. */
		effectiveFrom: v.string(),
		status: v.union(v.literal('active'), v.literal('cancelled')),
		/** 1–500 chars; required for money changes. */
		reason: v.optional(v.string()),
		/** Set by Undo. */
		undone: v.optional(v.boolean()),
		/** The latest scheduled save that replaced rows of this one (all of them when it is cancelled); Undo looks it up. */
		replacedBy: v.optional(v.number()),
		/** Own changes, plus `from` rows carried in by an earlier-starting save; a row taken over keeps `replacedBy` and `replacedValue`. */
		changes: v.array(v.object({
			path: v.string(), before: v.string(), after: v.string(), from: v.optional(v.number()),
			replacedBy: v.optional(v.number()), replacedValue: v.optional(v.string())
		})),
		money: v.boolean(),
		savedAt: v.number(),
		savedByEmail: v.string()
	}).index('by_version', ['version'])
		.index('by_status_and_effectiveAt', ['status', 'effectiveAt'])
		.index('by_replacedBy', ['replacedBy']),
	// Append-only partial pay plan rows (shared/staffPay/plans foldPlan); cancelling a future row sets its status.
	staffPayPlans: defineTable({
		staffId: v.id('staff'),
		/** Resort ISO date. */
		effectiveFrom: v.string(),
		recordedAt: v.number(),
		change: planChangeValidator,
		source: v.union(v.literal('manual'), v.literal('rule'), v.literal('request')),
		/** payChangeRequests id as a string. */
		requestId: v.optional(v.string()),
		reason: v.string(),
		/** “The employee agreed in writing”: required to lower a salary by hand. */
		writtenConsent: v.optional(v.literal(true)),
		status: v.union(v.literal('active'), v.literal('cancelled')),
		actor: v.string()
	}).index('by_staffId_and_effectiveFrom', ['staffId', 'effectiveFrom'])
		// Removing a level or group finds the rows that name it.
		.index('by_change_levelId_and_status', ['change.levelId', 'status'])
		.index('by_change_group_groupId_and_status', ['change.group.groupId', 'status']),

	staffMonthMetrics: defineTable({
		staffId: v.id('staff'), month: v.string(),
		values: v.object({ serviceSales: v.number(), servicesDone: v.number(), addOnRate: v.number(), rebookRate: v.number(),
			lateCancels: v.number(), monthsAtShop: v.number(), retailSales: v.optional(v.number()), packagesSold: v.optional(v.number()) }),
		final: v.boolean(), partial: v.boolean(), computedAt: v.number(),
	}).index('by_month_and_staffId', ['month', 'staffId']).index('by_staffId_and_month', ['staffId', 'month']),

  commissionEntries: defineTable({
    staffId: v.id('staff'), month: v.string(), saleType: saleTypeValidator, sourceKey: v.string(),
    orderId: v.optional(v.id('orders')), lineId: v.optional(v.id('orderLines')), appointmentId: v.optional(v.id('appointments')),
    label: v.string(), base: v.number(), units: v.number(), amount: v.number(),
    rate: rateValidator, rateScope: v.union(v.literal('group'), v.literal('category'), v.literal('item'), v.literal('override')),
    // A cleared override restores the original plan rate, even if the first sale was overridden.
    planRate: rateValidator, planScope: v.union(v.literal('group'), v.literal('category'), v.literal('item')),
    groupId: v.string(), programmeVersion: v.number(), shareBps: v.number(),
    reason: commissionReason,
    eventAt: v.number(), paidAt: v.number(), createdAt: v.number(), actor: v.optional(v.string()),
  }).index('by_sourceKey', ['sourceKey']).index('by_month_and_staffId', ['month', 'staffId']).index('by_staffId_and_month_and_saleType', ['staffId', 'month', 'saleType']),
  commissionSourceRules: defineTable({
    sourceKey: v.string(), override: v.optional(rateValidator),
    shares: v.optional(v.array(v.object({ staffId: v.id('staff'), bps: v.number() }))),
    reason: v.string(), updatedAt: v.number(), updatedBy: v.string(), revision: v.number(),
  }).index('by_sourceKey', ['sourceKey']),
  /**
   * Paid lines nobody earns commission on, for Staff pay > Month: one row per line with money left and no seller, or no
   * therapist on a walk-in service. Made with the bill's report rows (marketing/private/reportRows), whether staff pay is on or off.
   */
  commissionGaps: defineTable({
    kind: v.union(v.literal('seller'), v.literal('therapist')),
    orderId: v.id('orders'), lineId: v.id('orderLines'), receiptNumber: v.optional(v.number()),
    name: v.string(), amount: v.number(), paidAt: v.number(),
  }).index('by_orderId', ['orderId']).index('by_kind_and_paidAt', ['kind', 'paidAt']),
  payMonths: defineTable({
    month: v.string(), status: v.union(v.literal('open'), v.literal('closed'), v.literal('paid')),
    closedAt: v.optional(v.number()), closedBy: v.optional(v.string()), paidAt: v.optional(v.number()), paidBy: v.optional(v.string()),
    totals: v.optional(v.object({ commission: v.number(), salaries: v.number(), bonuses: v.number(), topUps: v.number(), adjustments: v.number() })),
    revision: v.number(),
  }).index('by_month', ['month']),

	// Staff pay level engine: change requests and monthly evaluation markers.
	payChangeRequests: defineTable({
		staffId: v.id('staff'),
		kind: v.union(v.literal('level_up'), v.literal('step_down')),
		ruleId: v.string(),
		fromLevelId: v.string(),
		toLevelId: v.string(),
		effectiveFrom: v.string(),
		months: v.array(v.object({
			month: v.string(),
			values: v.record(v.string(), v.number()),
			met: v.boolean(),
		})),
		groupChange: v.union(v.literal('auto'), v.literal('ask')),
		applied: v.boolean(),
		salary: v.union(v.null(), v.object({ current: v.number(), suggested: v.number() })),
		status: v.union(v.literal('pending'), v.literal('approved'), v.literal('declined'), v.literal('superseded')),
		decision: v.optional(v.object({
			salary: v.optional(v.number()),
			reason: v.string(),
			by: v.string(),
			at: v.number(),
		})),
		programmeVersion: v.number(),
		createdAt: v.number(),
	}).index('by_status_and_createdAt', ['status', 'createdAt'])
		.index('by_staffId_and_createdAt', ['staffId', 'createdAt']),

	payEvaluations: defineTable({
		month: v.string(),
		evaluatedAt: v.number(),
		requests: v.number(),
	}).index('by_month', ['month']),

	// Staff pay PR8: bonus, top-up and adjustment lines of a pay month (shared/staffPay/month). Closing a month writes
	// its top-ups and challenge bonuses (`fromClose`); reopening and removing set `status: 'removed'`, never delete.
	payLines: defineTable({
		staffId: v.id('staff'), month: v.string(),
		kind: v.union(v.literal('bonus'), v.literal('top_up'), v.literal('adjustment')),
		/** Signed satang: a deduction is negative. */
		amount: v.number(), label: v.string(), challengeId: v.optional(v.string()), reason: v.optional(v.string()),
		fromClose: v.boolean(), status: v.union(v.literal('active'), v.literal('removed')), actor: v.string(), createdAt: v.number(),
		/** Day or hour pay the owner confirmed from the roster's suggestion: one active line per person and month. */
		origin: v.optional(v.literal('roster')),
		/** The press that added it to several people at once: pressed again, it adds nothing. */
		requestKey: v.optional(v.string()),
	}).index('by_month_and_staffId', ['month', 'staffId']).index('by_staffId_and_month', ['staffId', 'month']),

	// Staff pay PR8: each person's pay in a closed or paid month, as it was when the month closed. Closing writes one row
	// per person; reopening deletes the month's rows. A closed month's report and payroll CSV read only these rows, so
	// later plan, level or staff changes never alter it.
	payMonthPeople: defineTable({
		month: v.string(), staffId: v.id('staff'), name: v.string(), onTeam: v.boolean(),
		/** The level (with its medal's metal) and commission group the month was paid at, by name. */
		level: v.union(v.null(), v.object({
			id: v.string(), name: v.string(),
			metal: v.union(v.literal('bronze'), v.literal('silver'), v.literal('gold'), v.literal('platinum')),
		})),
		groupName: v.string(),
		salary: v.object({
			kind: v.union(v.literal('monthly'), v.literal('daily'), v.literal('hourly'), v.literal('none')),
			amount: v.number(), monthFigure: v.union(v.number(), v.null()),
		}),
		/** The month's guaranteed minimum, prorated; null without one. */
		floor: v.union(v.number(), v.null()),
		commission: v.object({ service: v.number(), product: v.number(), package: v.number(), session: v.number(), stayAddon: v.number() }),
		commissionTotal: v.number(), bonus: v.number(), topUp: v.number(), adjustments: v.number(), total: v.number(),
		/** What of the commission corrects bills of earlier months; not kept for months closed before it was shown. */
		earlier: v.optional(v.array(v.object({ month: v.string(), amount: v.number() }))),
		/** When this person's pay was ticked as sent, and by whom. A month marked paid without ticks was paid to everybody. */
		paidAt: v.optional(v.number()), paidBy: v.optional(v.string()),
	}).index('by_month_and_staffId', ['month', 'staffId']),

	// One row per stretch of time staff pay has been counting without a break, for the note on Staff pay > Month:
	// bills paid from `from` on are counted. The nightly check moves `through`, and starts a new row after a longer pause.
	payCounting: defineTable({ from: v.number(), through: v.number() }).index('by_from', ['from']),
};
