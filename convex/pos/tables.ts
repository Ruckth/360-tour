import { rangedPriceValidator } from '../shared/rangedPrice';
import { storedApprovalPayload, approvalStatus, storedApprovalStatus } from '../shared/staffTypes';
import { affiliateSnapshot } from '../shared/affiliateTypes';
import { promotionInvite } from '../shared/inviteOffers';
import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { correctedTender, guestSaleSource, receiptCustomer, saleOrigin, storedPaymentMethod, tenderMethod, tenderProvider } from '../shared/financeValidators';
import { vatProfile } from '../shared/commerce/validators';
import { messageLanguage } from '../shared/guestProfileOptions';
import { posCouponProblemValidator } from '../shared/posCoupons';
import { tierValidator } from '../shared/customerValue';
import { tagColorValidator } from '../shared/customerTags';
import { consentChannel, storedConsentSource, outreachTrigger } from '../shared/customerConsent';
import { MEMBERSHIP_CATEGORIES } from '../shared/membership';
import { guestAccountTables } from './guestAccountTables';
import { onlinePaymentTables } from './onlinePaymentTables';
import { paperTables } from './paperTables';
import { tillPaymentRollout } from './private/tillPayments';

import {
  adjustmentApprovalPayload, checkoutApprovalKind, chosenVariant, orderLineCoverage, orderLineDiscount, orderLineKind, orderLinePriceOverride, orderLineSaleSnapshot,
  orderPaymentTenderFields, orderRefundTenderFields, orderReturnStatus, packedPart, paymentAttemptReview,
  paymentAttemptRefusal, paymentAttemptStatus, paymentExternalLeg, returnClaim, returnEffect, returnItemsApprovalPayload,
  returnPart, returnSourceOwner, returnVoucherCredit,
} from './validators';

const membershipCategory = v.union(...MEMBERSHIP_CATEGORIES.map(category => v.literal(category)));

const approvalFields = {
  reason: v.string(),
  requesterEmail: v.string(),
  requesterTokenIdentifier: v.string(),
  requesterAccessFingerprint: v.string(),
  rulesRevision: v.number(),
  rulesFingerprint: v.optional(v.string()),
  status: approvalStatus,
  createdAt: v.number(),
  expiresAt: v.number(),
  resolvedAt: v.optional(v.number()),
  approverEmail: v.optional(v.string()),
  approverTokenIdentifier: v.optional(v.string()),
  resolutionReason: v.optional(v.string()),
  /** Who may decide it and opened it first, for the cashier who waits. Looking decides nothing. */
  seenByEmail: v.optional(v.string()),
};

const orderApprovalFields = {
  ...approvalFields,
  orderId: v.id('orders'),
  // The order's selling branch at request time, including credit-only orders.
  stockBranchId: v.optional(v.id('branches')),
  lineId: v.optional(v.id('orderLines')),
  orderFingerprint: v.string(),
  orderRevision: v.number(),
  totalBefore: v.number(),
  totalAfter: v.number(),
  amount: v.number(),
  percent: v.optional(v.number()),
};

const orderRefundFields = {
  orderId: v.id('orders'), lineId: v.id('orderLines'), amount: v.number(), currency: v.string(),
  returnId: v.optional(v.id('orderReturns')),
  reason: v.string(), idempotencyKey: v.string(), createdBy: v.string(), createdByEmail: v.string(),
  createdAt: v.number(), businessDate: v.string(),
};

const orderPaymentFields = {
  orderId: v.id('orders'),
  amount: v.number(),
  idempotencyKey: v.string(),
  createdBy: v.string(),
  createdAt: v.number(),
  /** Business date the money was received. Absent means createdAt. */
  effectiveAt: v.optional(v.number()),
  /** W1b-1: the online rail that took it (gateway or guest transfer). Absent: taken at the till. */
  provider: v.optional(tenderProvider),
};

// Owned by pos; assembled only by convex/schema.ts.
export const posTables = {
	/** One row per list backfill that has finished, by name. */
	listBackfills: defineTable({ name: v.literal('returnedOrders') }).index('by_name', ['name']),

  staffApprovalRequests: defineTable(v.union(
    v.object({
      ...orderApprovalFields,
      kind: checkoutApprovalKind,
      orderNumberAtRequest: v.optional(v.number()),
      payload: storedApprovalPayload,
    }),
    v.object({ ...orderApprovalFields, kind: v.literal('returnItems'), payload: returnItemsApprovalPayload, status: storedApprovalStatus,
      commerceRevision: v.optional(v.number()), payoutSummary: v.optional(v.array(v.object({ label: v.string(), amount: v.number(), destinationMask: v.optional(v.string()) }))) }),
    v.object({
      ...approvalFields,
      kind: v.literal('adjustment'),
      payload: adjustmentApprovalPayload,
    }),
  )).index('by_orderId_and_status', ['orderId', 'status'])
    .index('by_orderId_and_createdAt', ['orderId', 'createdAt'])
    .index('by_status_and_createdAt', ['status', 'createdAt'])
    .index('by_status_and_expiresAt', ['status', 'expiresAt'])
    .index('by_kind_and_requesterTokenIdentifier_and_payload_clientKey', ['kind', 'requesterTokenIdentifier', 'payload.clientKey']),


	/**
	 * An order (convex/pos/): the persistent commercial record with a permanent order number,
	 * its items, payments and receipt. The table keeps its original name so existing ids, payments
	 * and audit rows stay valid. An order may link to a booking or appointment and, separately,
	 * to a reusable customer; it may also have neither.
	 */
	orders: defineTable({

		status: v.union(v.literal('draft'), v.literal('paid'), v.literal('void'), v.literal('discarded')),
		/** Somebody chose to keep this bill, or a payment was begun on it, so leaving it never sets it aside (pos.leaveBill). */
		kept: v.optional(v.boolean()),
    /** A short name staff gave an open bill ("blue shirt"). Theirs alone: never on a receipt or in a message, and erased with the guest. */
    label: v.optional(v.string()),
		stockBranchId: v.optional(v.id('branches')),
		/**
		 * The selling branch of prepaid credit (Customers Phase 4c) on an order without a stock branch:
		 * where its top-up adds credit or its payment spends it. Set with a top-up row or a payment that
		 * spends credit; branch access checks use it as they use `stockBranchId`, which takes precedence.
		 */
		creditBranchId: v.optional(v.id('branches')),
		/**
		 * The branch whose drawer took the money of a bill that names none itself (only services on it): set at payment when
		 * whoever took it doesn't work at the resort. For the end-of-day count alone; it decides no access and no stock.
		 */
		paidAtBranchId: v.optional(v.id('branches')),
		/**
		 * Gift vouchers whose code staff entered on this open bill (pos/vouchers enterCode), at most two.
		 * Payment spends only these, and only while that code is still the voucher's own: a voucher id
		 * alone never spends one, and a new code takes the old one off every bill.
		 */
		enteredVouchers: v.optional(v.array(v.object({ voucherId: v.id('vouchers'), codeId: v.id('voucherCodes') }))),

		orderNumber: v.number(),
		activeAttemptId: v.optional(v.id('paymentAttempts')),
		/** W1b-1: the guest's online payment holding this bill (pos/private/orderPaymentClaim.ts). Never set with activeAttemptId. */
		activeOnlineAttemptId: v.optional(v.id('onlinePaymentAttempts')),
		/** W1b-1: set by the server entry point of a guest sale, with the guest's language. Absent: a staff or older sale. */
		saleOrigin: v.optional(saleOrigin),
		guestLocale: v.optional(messageLanguage),
		guestSource: v.optional(guestSaleSource),
		/** The guest's related stay for a guest sale (My trip). Not a charge on it: that is orderLines.bookingId. */
		tripBookingId: v.optional(v.id('bookings')),
		/** Stay reference frozen at payment so paid receipts keep "For stay …" even if the booking is later removed. */
		tripBookingCode: v.optional(v.string()),
		vatVersion: v.optional(v.number()),
		returnedTotal: v.optional(v.number()),
		/** Return items: Σ saleSnapshot.returnedAmount over this receipt's rows, written only from an exact sum. Absent: read the rows. */
		rowReturnedTotal: v.optional(v.number()),
		/** Money came back or a return completed: the Returned list's own index (pos/private/returnedOrders). */
		returned: v.optional(v.boolean()),


		/** The reusable customer (payer) this order is for, if any. Not the booking's guest. */
		customerId: v.optional(v.id('customers')),
		/** The stay this order belongs to. Its checkout reuses the open order rather than starting another. */
		bookingId: v.optional(v.id('bookings')),
		/** The standalone appointment (not part of a stay) this order belongs to. */
		appointmentId: v.optional(v.id('appointments')),

		implicitSourceLink: v.optional(v.boolean()),
		/** For a later charge on a booking whose earlier order was already paid: that earlier order. */
		parentOrderId: v.optional(v.id('orders')),
		/** Who the receipt was issued to, frozen when the order is paid so later profile edits don't rewrite it. */
		customerSnapshot: v.optional(v.object({ name: v.string(), phone: v.optional(v.string()), email: v.optional(v.string()) })),
		currency: v.string(),
		// Kept in step with the lines so the orders list needs no line reads.
		itemCount: v.number(),
		total: v.number(),

		due: v.number(),
		/** itemCount > 0, indexed so empty orders (e.g. one created with a booking) stay out of the orders list. */
		hasItems: v.boolean(),
		/** Bumped on every change to the lines or customer; a payment reviewed on an older one is refused. */
		revision: v.number(),
		/** Advances in the transaction that changes this order's commerce effects. */
		commerceRevision: v.optional(v.number()),
		/** Sequential, issued once when paid and never reused (also not after a void). */
		receiptNumber: v.optional(v.number()),
		/** Idempotency key of the payment attempt that settled the bill. */
		settleKey: v.optional(v.string()),
		/** The order revision a guest's online payment paid. Absent on a till's receipt: its payment attempt holds what was reviewed. */
		settledRevision: v.optional(v.number()),
		paidAt: v.optional(v.number()),
		paidBy: v.optional(v.string()),
		voidedAt: v.optional(v.number()),
		voidedBy: v.optional(v.string()),
		voidReason: v.optional(v.string()),
		/** Set when the void said no money was ever received, so the charged sources were reopened. */
		voidUnreceived: v.optional(v.boolean()),
		/** Business date the payment was received; `paidAt` stays the receipt's issue time. Absent = paidAt. */
		paymentEffectiveAt: v.optional(v.number()),
		/** The linked customer's revision when the receipt was issued. */
		customerRevisionAtPayment: v.optional(v.number()),
		/** Bumped by every orderCorrections row; corrections send the revision they reviewed. Absent = 0. */
		correctionRevision: v.optional(v.number()),
		/** Corrected tenders (same total). The original orderPayments rows are never changed. */
		amendedTenders: v.optional(v.array(correctedTender)),
		/** Corrected payer; null = no named customer. `customerSnapshot` stays what the receipt was issued with. */
		amendedCustomer: v.optional(v.union(v.null(), receiptCustomer)),
		/** Set while discarded (pos.discardOrder); cleared on restore. recordChanges keeps every discard and restore. */
		discardedAt: v.optional(v.number()),
		discardedBy: v.optional(v.string()),
		discardReason: v.optional(v.string()),
		/** Attempt key of the latest discard or restore, so a retried request returns the first result. */
		lifecycleKey: v.optional(v.string()),
		/**
		 * Marketing release 2b: the order's one coupon (pos.applyOrderCoupon). Its version is frozen when
		 * applied; the rows carry the split (orderLines.couponDiscount). Nothing is held while unpaid:
		 * Payment re-checks it and writes a consumed couponRedemptions row in the same transaction.
		 */
		promotion: v.optional(v.object({
			couponId: v.id('coupons'),
			couponVersion: v.number(),
			code: v.string(),
			/** Sum of the rows' couponDiscount; 0 while `problem` is set. */
			discount: v.number(),
			/** Why the coupon no longer fits the order as it stands; settle refuses while set. */
			problem: v.optional(posCouponProblemValidator),
			/** Set when the order is paid. */
			redemptionId: v.optional(v.id('couponRedemptions')),
			appliedAt: v.number(),
			appliedBy: v.string(),
			/** Release 3a: set when staff applied the coupon by scanning or pasting a marketing link. Coupon origin only. */
			viaLinkId: v.optional(v.id('marketingLinks')),
			/** The friend offer came from this guest's invite code; `code` is the invite code. */
			invite: v.optional(promotionInvite)
		})),
		affiliateSnapshot: v.optional(affiliateSnapshot),
		createdBy: v.string(),
		createdAt: v.number(),
		updatedAt: v.number()
	})
		// The orders list: orders with items by status, newest change first. Status is a range so

		.index('by_hasItems_and_status_and_updatedAt', ['hasItems', 'status', 'updatedAt'])
		.index('by_hasItems_and_status_and_returned_and_updatedAt', ['hasItems', 'status', 'returned', 'updatedAt'])
		.index('by_orderNumber', ['orderNumber'])
		.index('by_receiptNumber', ['receiptNumber'])
		.index('by_bookingId_and_status', ['bookingId', 'status'])
		.index('by_tripBookingId_and_status', ['tripBookingId', 'status'])
		.index('by_appointmentId_and_status', ['appointmentId', 'status'])
		.index('by_customerId_and_updatedAt', ['customerId', 'updatedAt'])
		// A customer's receipts and bills by status, with empty orders kept apart.
		.index('by_customerId_and_status_and_hasItems', ['customerId', 'status', 'hasItems'])
		// A customer's receipts by receipt time (paid and voided keep paidAt): the profile timeline.
		.index('by_customerId_and_paidAt', ['customerId', 'paidAt'])
		// Release 3b: settled orders by receipt time, and orders whose payment date was corrected.
		.index('by_status_and_paidAt', ['status', 'paidAt'])
		.index('by_paymentEffectiveAt', ['paymentEffectiveAt']),


	/**
	 * A reusable customer profile. Orders link to it by id; nothing is matched or merged by name,
	 * so two people with the same name stay two customers.
	 */
	customers: defineTable({
		revision: v.optional(v.number()),
		archivedAt: v.optional(v.number()),
		mergedInto: v.optional(v.id('customers')),
		mergedAt: v.optional(v.number()),
		mergeKey: v.optional(v.string()),
		mergeReason: v.optional(v.string()),
		/** Set while this person's care data is being erased (visits careErasureJobs): the visit page refuses them at once. */
		erasingAt: v.optional(v.number()),
		/** Erased (visits/erasure): the record holds no words about anyone any more. */
		erasedAt: v.optional(v.number()),
		name: v.string(),
		phone: v.optional(v.string()),
		/** Digits of `phone`, for exact lookup. */
		phoneDigits: v.optional(v.string()),
		/**
		 * The last 4 of `phoneDigits` (Customers redesign PR 3), for "phone ends 4821" search. Written with
		 * `phoneDigits`; profiles saved before it are filled by pos/customerSearch:writePhoneEndings.
		 */
		phoneLast4: v.optional(v.string()),
		email: v.optional(v.string()),
		/** Trimmed, lower-case `email`, for exact lookup. */
		emailNormalized: v.optional(v.string()),
		notes: v.optional(v.string()),
		/** Customers Phase 4b: optional occasions as `MM-DD` (month and day only, never a year), with their own revision (not Checkout's). */
		birthday: v.optional(v.string()),
		anniversary: v.optional(v.string()),
		occasionsRevision: v.optional(v.number()),
		createdBy: v.string(),
		createdAt: v.number(),
		updatedAt: v.number()
	})
		.index('by_mergedInto', ['mergedInto'])
		// The few people being erased right now, left out of every list and search.
		.index('by_erasingAt', ['erasingAt'])
		// Archive state follows the contact, so an active or archived lookup pages without filtering.
		.index('by_phoneDigits_and_archivedAt', ['phoneDigits', 'archivedAt'])
		.index('by_phoneLast4_and_archivedAt', ['phoneLast4', 'archivedAt'])
		.index('by_emailNormalized_and_archivedAt', ['emailNormalized', 'archivedAt'])
		.index('by_archivedAt', ['archivedAt'])
		.searchIndex('search_name', { searchField: 'name', filterFields: ['archivedAt'] }),


    /** Durable, bounded customer reference migration. Original identities and receipt snapshots remain. */
    customerMergeJobs: defineTable({
        sourceId: v.id('customers'), destinationId: v.id('customers'),
        reason: v.string(), actor: v.string(), status: v.union(v.literal('running'), v.literal('completed')),
        stage: v.optional(v.union(v.literal('orders'), v.literal('stays'), v.literal('followUps'), v.literal('consent'), v.literal('credit'), v.literal('memberships'), v.literal('tags'))),
        movedOrders: v.number(),
        /** Stays (bookings.customerId) moved after the orders; absent on merges from before stays were linked. */
        movedBookings: v.optional(v.number()),
        /** Why the last batch stopped without moving anything (cleared when one moves again). */
        stopped: v.optional(v.union(v.literal('kept_archived'), v.literal('identities_changed'))),
        before: v.object({
            sourceId: v.id('customers'), destinationId: v.id('customers'),
            source: v.object({ name: v.string(), phone: v.optional(v.string()), email: v.optional(v.string()), notes: v.optional(v.string()) }),
            destination: v.object({ name: v.string(), phone: v.optional(v.string()), email: v.optional(v.string()), notes: v.optional(v.string()) })
        }), createdAt: v.number(), updatedAt: v.number(), completedAt: v.optional(v.number())
    }).index('by_sourceId', ['sourceId']).index('by_destinationId_and_status', ['destinationId', 'status']),

	/**
	 * Customer tags (Customers redesign PR 2): a shared, staff-only list. At most 300 tags in all,
	 * archived ones included, and one per `nameKey` (shared/customerTags). Archived tags leave the
	 * picker and the directory but keep their links, so Restore puts them back. While `mergingInto`
	 * is set, a scheduled batch moves the tag's links onto that tag, then deletes this one.
	 */
	customerTags: defineTable({
		name: v.string(),
		/** Trimmed, single-spaced, lower-case `name`: what makes two names the same tag. */
		nameKey: v.string(),
		color: tagColorValidator,
		archivedAt: v.optional(v.number()),
		/** How many customers carry it: kept with every link written or removed, so lists never count rows. */
		customers: v.number(),
		mergingInto: v.optional(v.id('customerTags')),
		/** Who started the merge, for its history row when the last batch finishes. */
		mergeActor: v.optional(v.string()),
		/** The merge's next scheduled batch, so asking again resumes only a chain that stopped. */
		mergeBatch: v.optional(v.id('_scheduled_functions')),
		createdBy: v.string(),
		createdAt: v.number(),
		updatedAt: v.optional(v.number()),
	})
		.index('by_nameKey', ['nameKey'])
		.index('by_archivedAt_and_name', ['archivedAt', 'name'])
		// Tags merging into a tag: that tag can't itself be merged away until they finish.
		.index('by_mergingInto', ['mergingInto']),

	/** One tag on one customer: at most 20 per customer (shared/customerTags), each tag once. */
	customerTagLinks: defineTable({
		customerId: v.id('customers'),
		tagId: v.id('customerTags'),
		addedBy: v.string(),
		addedAt: v.number(),
	})
		.index('by_customerId_and_tagId', ['customerId', 'tagId'])
		.index('by_tagId_and_addedAt', ['tagId', 'addedAt']),

	/**
	 * One row per canonical customer: the facts their value is worked out from, recomputed from the
	 * source records (pos/private/customerValue.ts), never adjusted by deltas. Stay status,
	 * lifecycle and the score depend on today, so they are worked out when read (shared/customerValue).
	 * Kept off `customers` so recomputes don't bump the revision Checkout reviews. `stale` rows are
	 * queued for a recompute; `refreshOn` is the day after the held stay ends, when the next one is held.
	 */
	customerMetrics: defineTable({
		customerId: v.id('customers'),
		/** Not archived and not merged; the directory views list active rows only. */
		active: v.boolean(),
		stale: v.boolean(),
		/** 0 until the first recompute lands. */
		computedAt: v.number(),
		/** The day the held stay's successor is held; absent when no date change is due. */
		refreshOn: v.optional(v.string()),
		/** Lifetime net THB paid (satang): payer receipts, then stay and service money without a payer. */
		spend: v.number(),
		/** What the tier is earned on: spend, with partly refunded payments at what was paid. */
		basis: v.number(),
		/** The read budget or a read cap ran out, so spend may be low. */
		partial: v.boolean(),
		/** Records in other currencies were left out. */
		otherCurrency: v.boolean(),
		tier: tierValidator,
		/** When the tier was last promoted, and the tier before it (for the 30-day clawback). */
		tierAt: v.optional(v.number()),
		tierBefore: v.optional(tierValidator),
		/** The floor's own promotion time and floor, so a clawback to the floor can itself be clawed back. */
		floorAt: v.optional(v.number()),
		floorBefore: v.optional(tierValidator),
		vip: v.boolean(),
		/** Completed linked stays when computed, how many were linked automatically, and the last one's check-out. */
		stays: v.number(),
		autoStays: v.number(),
		lastStay: v.optional(v.string()),
		/** The last day with paid activity other than a stay (receipt or service), and how many such days. */
		lastActivity: v.optional(v.string()),
		/** The id of the record behind the last visit (a stay, receipt or visit); server-only, it keys a return offer (Phase 4b). */
		lastVisitRef: v.optional(v.string()),
		visitDays: v.number(),
		/** The stay in house (or the next one booked) when computed, and whether it was checked in. */
		heldIn: v.optional(v.string()),
		heldOut: v.optional(v.string()),
		checkedIn: v.boolean(),
		/** Arriving view: the next check-in not yet arrived (separate from the held stay, so a same-day transfer arrives). */
		nextIn: v.optional(v.string()),
		/** In house view: the held stay's last in-house day (UNTIL_CHECKED_OUT once checked in). */
		houseUntil: v.optional(v.string()),
		/** Not back in: the last visit, the held stay's last in-house day while one is held, or the day of a visit still booked. */
		quietFrom: v.optional(v.string()),
		/** Finance only: recognized service revenue before VAT, the part with a known cost, and that cost. */
		serviceRevenue: v.number(),
		coveredRevenue: v.number(),
		serviceCost: v.number(),
	})
		.index('by_customerId', ['customerId'])
		.index('by_stale_and_computedAt', ['stale', 'computedAt'])
		.index('by_refreshOn', ['refreshOn'])
		.index('by_computedAt', ['computedAt'])
		.index('by_active_and_spend', ['active', 'spend'])
		.index('by_active_and_lastStay', ['active', 'lastStay'])
		.index('by_active_and_houseUntil', ['active', 'houseUntil'])
		.index('by_active_and_nextIn', ['active', 'nextIn'])
		.index('by_active_and_quietFrom', ['active', 'quietFrom'])
		.index('by_active_and_vip_and_spend', ['active', 'vip', 'spend']),

	/**
	 * Customers Phase 4a: what is due to chase for one canonical customer (pos/private/customerChase.ts).
	 * Balances and expiring instruments are worked out from the source records (openBills, the ledger);
	 * the due fields are set only while their reason applies, so each To chase filter is one index range,
	 * earliest due first (overdue, then today, then upcoming). `stale` rows are queued for a recompute.
	 */
	customerChase: defineTable({
		customerId: v.id('customers'),
		/** Not archived and not merged; the queue lists active rows only. */
		active: v.boolean(),
		stale: v.boolean(),
		/** 0 until the first recompute lands. */
		computedAt: v.number(),
		/** The day an expiring instrument enters the 14-day window, the soonest one has ended, or an unpaid stay starts. */
		refreshOn: v.optional(v.string()),
		/** The read budget or a cap ran out, so a balance or an expiring instrument may be missing. */
		partial: v.boolean(),
		/** The open bill to open first, what counted bills, stays and visits still owe (THB) and how many; `balanceFrom`: when it is due. */
		billId: v.optional(v.id('orders')),
		/** The stay or visit owed first that is on no bill ("Stay at …"); absent when only bills are owed. */
		balanceLabel: v.optional(v.string()),
		balance: v.number(),
		bills: v.number(),
		balanceFrom: v.optional(v.string()),
		/** The soonest usable instrument ending within 14 days (its last valid day), its name and how many end in that window. */
		expiringFrom: v.optional(v.string()),
		expiringLabel: v.optional(v.string()),
		expiring: v.number(),
		/** Open manual follow-ups and the earliest one's due date (snoozed ones from their snooze date). */
		followUps: v.number(),
		/** Due dates as the queue sorts them: a snoozed balance or expiry is due when the snooze ends. */
		balanceDue: v.optional(v.string()),
		expiringDue: v.optional(v.string()),
		followUpDue: v.optional(v.string()),
		/**
		 * Customers Phase 4b: outreach due now, worked out from the source records (completed stays, the
		 * lifecycle, occasions) for a customer with an agreed channel, keyed by what each is about; done keys
		 * are left out. `channels`: the channels agreed to when computed. `outreachDue`: the earliest due.
		 */
		outreachItems: v.optional(v.array(v.object({
			key: v.string(), trigger: outreachTrigger, label: v.optional(v.string()), aboutDate: v.string(),
			/** Due from (snoozes move it later) and the last day it is useful. */
			from: v.string(), until: v.string(),
		}))),
		channels: v.optional(v.array(consentChannel)),
		outreachDue: v.optional(v.string()),
		/** Outreach not done, with its due date after any snooze, kept in step with every follow-up write: Marketing's audience input. */
		outreachOpen: v.optional(v.array(v.object({ trigger: outreachTrigger, due: v.string() }))),
		/** The earliest operational due date (balance, expiry, follow-up; not outreach): Today's "due now" count. */
		opsDue: v.optional(v.string()),
		/** The earliest of these: the All filter. */
		due: v.optional(v.string()),
		/** When a hook last marked the row stale (0: for the refresh chain at once), so the chain leaves a scheduled recompute to run. */
		staleAt: v.optional(v.number()),
	})
		.index('by_customerId', ['customerId'])
		.index('by_refreshOn', ['refreshOn'])
		.index('by_computedAt', ['computedAt'])
		.index('by_active_and_due', ['active', 'due'])
		.index('by_active_and_balanceDue', ['active', 'balanceDue'])
		.index('by_active_and_expiringDue', ['active', 'expiringDue'])
		.index('by_active_and_followUpDue', ['active', 'followUpDue'])
		.index('by_active_and_outreachDue', ['active', 'outreachDue'])
		.index('by_active_and_opsDue', ['active', 'opsDue'])
		.index('by_stale_and_staleAt', ['stale', 'staleAt']),

	/**
	 * Follow-up tasks (Customers Phase 4a): a manual task added from the profile, or the staff state of a
	 * derived To chase item (`balance`, `expiring`), kept against its source key so claims, snoozes and
	 * outcomes stay with it. A derived task closes itself when its reason clears. Each change appends a
	 * `customerFollowUp` row to recordChanges (the outcome history); `revision` refuses stale writes.
	 */
	followUps: defineTable({
		customerId: v.id('customers'),
		kind: v.union(v.literal('manual'), v.literal('balance'), v.literal('expiring'), v.literal('outreach')),
		/** Manual tasks: what to do. */
		title: v.optional(v.string()),
		/**
		 * Outreach (Customers Phase 4b): the staff state of a derived outreach item, keyed by what it is about
		 * (`review:<stay>`, `return:<lapse start>`, `occasion:<birthday|anniversary>:<year>`). A done key never comes back.
		 */
		trigger: v.optional(outreachTrigger),
		sourceKey: v.optional(v.string()),
		/** Outreach: the stay's check-out, the lapse start, or the occasion's date; and the last day it is useful. */
		aboutDate: v.optional(v.string()),
		outreachUntil: v.optional(v.string()),
		status: v.union(v.literal('open'), v.literal('snoozed'), v.literal('done')),
		ownerEmail: v.optional(v.string()),
		ownerName: v.optional(v.string()),
		/** Manual tasks: the resort date it is due. */
		due: v.optional(v.string()),
		/** Manual tasks while open or snoozed: when due (the due date, or the snooze date when later), so they read soonest first. */
		openDue: v.optional(v.string()),
		snoozeUntil: v.optional(v.string()),
		lastOutcome: v.optional(v.object({
			kind: v.union(v.literal('reached'), v.literal('no_answer'), v.literal('left_message'), v.literal('paid'), v.literal('not_interested'), v.literal('other'), v.literal('sent')),
			note: v.optional(v.string()), at: v.number(), by: v.string(),
			/** Outreach outcomes: the channel used (it had active consent then). */
			channel: v.optional(consentChannel),
		})),
		revision: v.number(),
		createdAt: v.number(),
		createdBy: v.string(),
		doneAt: v.optional(v.number()),
		doneBy: v.optional(v.string()),
	})
		.index('by_customerId_and_status', ['customerId', 'status'])
		.index('by_customerId_and_kind_and_status', ['customerId', 'kind', 'status'])
		.index('by_customerId_and_kind_and_openDue', ['customerId', 'kind', 'openDue'])
		.index('by_sourceKey_and_customerId', ['sourceKey', 'customerId']),

	/**
	 * Customers Phase 4b: marketing consent (PDPA), append-only. One event per channel each time staff
	 * record a grant or a withdrawal; a channel's state is its latest event (none: Not asked, off).
	 * Events are never edited or deleted; a merge re-points them to the kept customer.
	 */
	customerConsents: defineTable({
		customerId: v.id('customers'),
		channel: consentChannel,
		granted: v.boolean(),
		source: storedConsentSource,
		/** The consent wording version shown (shared/customerConsent). */
		wording: v.string(),
		at: v.number(),
		by: v.string(),
		byName: v.string(),
	})
		.index('by_customerId_and_channel_and_at', ['customerId', 'channel', 'at'])
		.index('by_customerId_and_at', ['customerId', 'at']),

	/**
	 * Customers Phase 4b: count-only marketing audiences, worked out by the nightly outreach run. Each
	 * audience counts customers per channel with active consent (`any`: at least one channel). No names,
	 * contacts or ids. The latest `ready` snapshot is the one read.
	 */
	outreachAudiences: defineTable({
		date: v.string(),
		status: v.union(v.literal('building'), v.literal('ready')),
		startedAt: v.number(),
		computedAt: v.optional(v.number()),
		/** A stage stopped at its call limit, so counts may be low. */
		partial: v.boolean(),
		counts: v.record(v.string(), v.record(v.string(), v.number())),
		/** Where the run resumes: its stage, that stage's cursor, and the calls the stage has used. */
		stage: v.optional(v.literal('rows')),
		cursor: v.optional(v.union(v.string(), v.null())),
		stageCalls: v.optional(v.number()),
	}).index('by_status_and_date', ['status', 'date']),


	/**
	 * Customers Phase 4d: paid membership plans, set up by the owner. A plan never changes once created
	 * (only `archivedAt`, which stops selling it): stop selling it and create another.
	 */
	membershipPlans: defineTable({
		name: v.string(),
		price: v.number(),
		durationMonths: v.number(),
		/** Basis points, whole percents. */
		discountPercent: v.number(),
		categories: v.array(membershipCategory),
		archivedAt: v.optional(v.number()),
		createdAt: v.number(),
		createdBy: v.string(),
		updatedAt: v.number(),
	}).index('by_archivedAt', ['archivedAt']),

	/**
	 * Customers Phase 4d: a membership sold at Checkout, with its plan's terms as sold. Active from
	 * `startsOn` to `endsOn` (resort dates, inclusive) while its sale stands: a void or a full refund
	 * of its row ends it (read live). No auto-renew. A merge re-points it to the kept customer.
	 */
	customerMemberships: defineTable({
		customerId: v.id('customers'),
		planId: v.id('membershipPlans'),
		name: v.string(),
		price: v.number(),
		durationMonths: v.number(),
		discountPercent: v.number(),
		categories: v.array(membershipCategory),
		startsOn: v.string(),
		endsOn: v.string(),
		orderId: v.id('orders'),
		lineId: v.id('orderLines'),
		soldAt: v.number(),
		soldBy: v.string(),
	})
		.index('by_customerId_and_endsOn', ['customerId', 'endsOn'])
		.index('by_lineId', ['lineId']),

	/** A retry of a product add must return the same order and line, even from a new-order screen. */
	retailCartAdds: defineTable({
		actor: v.string(), clientKey: v.string(), branchId: v.id('branches'), fingerprint: v.string(),
		orderId: v.id('orders'), lineId: v.id('orderLines'),
	}).index('by_actor_and_clientKey', ['actor', 'clientKey']),

	orderLines: defineTable({
		orderId: v.id('orders'),
		kind: orderLineKind,
    retailRange: v.optional(v.object({
      offer: rangedPriceValidator, quantity: v.number(), variantId: v.id('productVariants'), branchId: v.id('branches'),
      reservationId: v.id('stockReservations'), pickupBy: v.number(), acceptedAt: v.number(), acceptedBy: v.string(),
      acceptedLocale: v.optional(v.string()), disclosedCancellation: v.optional(v.string()),
      exempt: v.boolean(), sourceLineId: v.optional(v.id('orderLines')), finalReason: v.optional(v.string()),
      finalizedBy: v.optional(v.string()), finalizedAt: v.optional(v.number()),
    })),
    retailRangeState: v.optional(v.union(v.literal('draft'), v.literal('reserved'), v.literal('quoted'), v.literal('fulfilled'), v.literal('cancelled'))),
    rangeSurplus: v.optional(v.number()),
    rangeReturnedUnits: v.optional(v.number()),
    rangeCancellation: v.optional(v.object({
      reason: v.string(), actor: v.string(), at: v.number(), refundDue: v.number(), byBusiness: v.boolean(),
    })),
    rangeBalanceLineId: v.optional(v.id('orderLines')),
    // A voided balance may be recollected without consuming its goods again.
    recollectionDepositLineId: v.optional(v.id('orderLines')),
		variantId: v.optional(v.id('productVariants')),
		packageVersionId: v.optional(v.id('packageVersions')),
		coverage: v.optional(orderLineCoverage),
		packing: v.optional(v.array(packedPart)),
		saleSnapshot: v.optional(orderLineSaleSnapshot),
		serviceId: v.optional(v.id('services')),
		durationMin: v.optional(v.number()),
		propertyId: v.optional(v.id('properties')),
		/** Catalogue stay add-on (Hotel › Stay add-ons). Separate sale, never sets bookingId. */
		stayAddOnId: v.optional(v.id('stayAddOns')),
		/** VAT treatment frozen on the row when the catalogue item can be exempt (e.g. stay_addon). */
		vatProfile: v.optional(vatProfile),
		bookingId: v.optional(v.id('bookings')),
		appointmentId: v.optional(v.id('appointments')),
		/**
		 * An add-on of a visit, on an `appointment` row under the visit's own. Deliberately not `appointmentId`, which
		 * means "charges the massage": money back for one never changes what the massage was paid.
		 */
		addOnAppointmentId: v.optional(v.id('appointments')),
		serviceAddOnId: v.optional(v.id('serviceAddOns')),
		name: v.string(),
		/** Short second line, e.g. "60 min" or "12 Oct – 15 Oct". */
		detail: v.optional(v.string()),
		/** Optional internal desk note (e.g. stay add-on scheduling note); shown in checkout only, never printed on receipts. */
		staffNote: v.optional(v.string()),
		/** The flight a pick-up waits for (its day and time are `schedule`); in checkout and on the stay only, never printed. */
		flight: v.optional(v.string()),
		unitPrice: v.number(),

		catalogUnitPrice: v.number(),
		/** Currency of unitPrice when the row was added (always THB). */
		currency: v.string(),
		qty: v.number(),
		/** Absent = any therapist. */
		staffId: v.optional(v.id('staff')),
		/** The therapist's name as printed on the receipt, frozen when the order is paid. */
		staffName: v.optional(v.string()),
		/**
		 * Who sold a product, package, membership, credit top-up or stay add-on row (staff pay,
		 * shared/staffPay/lines isSellerLine). Set at the till or, when absent, to the paying login's
		 * linked staff member at payment; a manager changes it on a paid bill (pos.changePaidSeller).
		 */
		sellerId: v.optional(v.id('staff')),


		startAt: v.optional(v.number()),

		schedule: v.optional(v.object({ date: v.optional(v.string()), time: v.optional(v.string()) })),
		discount: v.optional(orderLineDiscount),
		priceOverride: v.optional(orderLinePriceOverride),
		/** Paid before checkout (an attached booking's online payment); deducted from what is due. */
		deposit: v.optional(v.number()),
		/** This row's share of the order's coupon (orders.promotion), in satang. Recomputed while unpaid, frozen once paid. */
		couponDiscount: v.optional(v.number()),
		/**
		 * A no-show or late-cancellation fee (pos.addAppointmentFee), on an `extra` row. It refers to the
		 * appointment without charging it: the appointment keeps its status and stays unpaid.
		 */
		fee: v.optional(v.object({
			kind: v.union(v.literal('no_show'), v.literal('late_cancellation')),
			reason: v.optional(v.string()),
			by: v.string(),
			at: v.number()
		})),
		/** The appointment a fee row is for (with `fee`). Deliberately not `appointmentId`, which means "charges it". */
		feeAppointmentId: v.optional(v.id('appointments')),
		/**
		 * A prepaid credit top-up (Customers Phase 4c), on a `voucher` row: paying it adds its amount to the
		 * payer's credit at the selling branch instead of issuing a gift voucher.
		 */
		topUp: v.optional(v.literal(true)),
		/**
		 * A gift voucher sale, on a `voucher` row: the product it came from (absent for a custom amount),
		 * how many days it lasts, and who it is for: a guest, only a name, or (both absent) the bill's guest.
		 */
		voucherSale: v.optional(v.object({
			templateId: v.optional(v.id('voucherTemplates')), validityDays: v.optional(v.number()),
			customerId: v.optional(v.id('customers')), name: v.optional(v.string()),
		})),
		/** A membership sale (Customers Phase 4d), on an `extra` row: paying it starts the plan for the payer. */
		membershipPlanId: v.optional(v.id('membershipPlans')),
		/**
		 * The payer's membership percent on this row (Customers Phase 4d), in basis points, after the staff
		 * discount. Recomputed while unpaid, frozen once paid (shared/membership).
		 */
		memberDiscount: v.optional(v.object({ membershipId: v.id('customerMemberships'), percent: v.number() })),
		/** The products the guest chose for an unpaid package row; the sale keeps them in its snapshot (chosenVariants). */
		packageChoices: v.optional(v.array(chosenVariant)),
		createdAt: v.number()
	})
		.index('by_orderId', ['orderId'])
		.index('by_range_branch_state', ['retailRange.branchId', 'retailRangeState'])
		.index('by_feeAppointmentId', ['feeAppointmentId'])
		// The booking and appointment rows of an order, for the booking references the orders list shows.
		.index('by_orderId_and_kind', ['orderId', 'kind'])
		.index('by_orderId_and_saleSnapshot_returnedAmount', ['orderId', 'saleSnapshot.returnedAmount'])
		.index('by_bookingId', ['bookingId'])
		.index('by_appointmentId', ['appointmentId'])
		.index('by_addOnAppointmentId', ['addOnAppointmentId']),


	/** Append-only POS returns, in integer satang. Recording moves no money. */
  orderRefunds: defineTable(v.union(
    v.object({ ...orderRefundFields, ...orderRefundTenderFields[0] }),
    v.object({ ...orderRefundFields, ...orderRefundTenderFields[1] }),
  )).index('by_orderId', ['orderId']).index('by_orderId_and_businessDate', ['orderId', 'businessDate']).index('by_lineId', ['lineId'])
    .index('by_idempotencyKey', ['idempotencyKey']).index('by_businessDate', ['businessDate']),

  orderPayments: defineTable(v.union(
    // Cash handed over. Change is received - amount.
    v.object({ ...orderPaymentFields, ...orderPaymentTenderFields[0], received: v.optional(v.number()) }),
    v.object({ ...orderPaymentFields, ...orderPaymentTenderFields[1] }),
  )).index('by_orderId', ['orderId'])
    .index('by_orderId_and_method', ['orderId', 'method'])
    // Release 3b: tenders are written with createdAt = the order's paidAt.
    .index('by_createdAt', ['createdAt'])
    // W1b-1: a gateway capture posts once, per provider (capture ids are each provider's own).
    .index('by_provider_providerId_and_providerCaptureId', ['provider.providerId', 'provider.providerCaptureId']),

  paymentAttempts: defineTable({
    orderId: v.id('orders'), key: v.string(), fingerprint: v.string(),
    reviewedRequest: paymentAttemptReview, legs: v.array(paymentExternalLeg),
    status: paymentAttemptStatus,
    owner: v.string(), tillId: v.string(), ownerRevision: v.number(),
    ownerToken: v.optional(v.string()), ownerTab: v.optional(v.string()),
    ownerDisplayName: v.optional(v.string()), tillLabel: v.optional(v.string()),
    parentAttemptId: v.optional(v.id('paymentAttempts')),
    stayBookingIds: v.optional(v.array(v.id('bookings'))),
    /** The cashier's booking payment confirmation email choice, kept across reloads and handovers. */
    notifyGuest: v.optional(v.boolean()),
    /** Warn: the short lines the cashier confirmed in hand (the numbers they saw), who ticked and when. */
    stockReview: v.optional(v.object({
      rows: v.array(v.object({ variantId: v.id('productVariants'), quantity: v.number(), onHandSeen: v.number() })),
      reviewedBy: v.string(), reviewedAt: v.number(),
    })),
    refusal: v.optional(paymentAttemptRefusal),
    resolution: v.optional(v.object({
      settledAttemptId: v.optional(v.id('paymentAttempts')),
      giveBackLegs: v.array(paymentExternalLeg),
      resolvedAt: v.number(),
    })),
    createdAt: v.number(), updatedAt: v.number(),
  }).index('by_key', ['key'])
    .index('by_status', ['status']),

  orderReturns: defineTable({
    orderId: v.id('orders'), key: v.string(), fingerprint: v.string(),
    parts: v.array(returnPart),
    effectsApplied: v.array(returnEffect),
    visitReturns: v.optional(v.array(v.object({
      appointmentId: v.id('appointments'), lineId: v.id('orderLines'),
      expectedRevision: v.number(), amount: v.number(),
      restore: v.optional(v.object({ useId: v.id('sessionUses'), grantId: v.id('sessionGrants'), grantRevision: v.number() })),
    }))),
    claims: v.array(returnClaim),
    voucherCredits: v.array(returnVoucherCredit),
    status: orderReturnStatus,
    operator: v.string(), tillId: v.string(), operatorRevision: v.number(),
    approvalId: v.optional(v.id('staffApprovalRequests')),
    reason: v.string(), createdAt: v.number(), completedAt: v.optional(v.number()),
    hasReplacementSlips: v.optional(v.boolean()),
    /**
     * What each selected credit top-up row refunds (Customers Phase 4c): one whose credit another
     * top-up on the receipt already took refunds 0 and stays open. Absent on returns without top-ups.
     */
    lineAmounts: v.optional(v.array(v.object({ lineId: v.id('orderLines'), amount: v.number() }))),
    /** How the holder of a package that was passed on agreed to give its sessions back. */
    consent: v.optional(v.string()),
    consentFrom: v.optional(v.array(v.id('customers'))),
  }).index('by_key', ['key']).index('by_orderId_and_status', ['orderId', 'status'])
    .index('by_status', ['status'])
    .index('by_completedAt', ['completedAt'])
    .index('by_orderId_and_hasReplacementSlips', ['orderId', 'hasReplacementSlips']),

  returnPayouts: defineTable({
    returnId: v.id('orderReturns'), orderId: v.optional(v.id('orders')), key: v.string(), destinationKey: v.string(),
    amount: v.number(), method: tenderMethod, businessDate: v.string(),
    sourceOwner: returnSourceOwner, operator: v.string(), reference: v.optional(v.string()), createdAt: v.number(),
  }).index('by_businessDate', ['businessDate']).index('by_key', ['key'])
    .index('by_orderId_and_businessDate', ['orderId', 'businessDate']),


	/**
	 * Audited corrections to a paid order (pos.amendOrderPayment, pos.voidUnreceivedOrder). The issued
	 * receipt, its payments and audit rows stay as they were; each row records before and after.
	 */
	orderCorrections: defineTable({
		orderId: v.id('orders'),
		/** The order's correctionRevision this row produced (1, 2, …). A `seller` row moves no money: it keeps the revision it was made on. */
		sequence: v.number(),
		/** `linked` / `unlinked`: a paid row applied to (or taken off) an appointment or stay later (pos.linkPaidLine). */
		kind: v.union(v.literal('amended'), v.literal('void_unreceived'), v.literal('linked'), v.literal('unlinked'), v.literal('seller')),
		reason: v.string(),
		actor: v.string(),
		recordedAt: v.number(),
		idempotencyKey: v.string(),
		/** Link corrections: the row, the link and its target, and the amount applied. */
		lineId: v.optional(v.id('orderLines')),
		linkId: v.optional(v.id('orderLineLinks')),
		appointmentId: v.optional(v.id('appointments')),
		bookingId: v.optional(v.id('bookings')),
		amount: v.optional(v.number()),
		/** `seller`: the row's seller before (null = none) and after (pos.changePaidSeller). */
		sellerBefore: v.optional(v.union(v.null(), v.id('staff'))),
		sellerAfter: v.optional(v.id('staff')),
		tendersBefore: v.optional(v.array(correctedTender)),
		tendersAfter: v.optional(v.array(correctedTender)),
		customerBefore: v.optional(v.union(v.null(), receiptCustomer)),
		customerAfter: v.optional(v.union(v.null(), receiptCustomer)),
		customerIdBefore: v.optional(v.union(v.null(), v.id('customers'))),
		customerIdAfter: v.optional(v.union(v.null(), v.id('customers'))),
		effectiveAtBefore: v.optional(v.number()),
		effectiveAtAfter: v.optional(v.number()),
    recollectionOrderId: v.optional(v.id('orders')),
    voucherRestorations: v.optional(v.array(v.object({
      voucherId: v.id('vouchers'), creditedVoucherId: v.id('vouchers'), paid: v.number(), goodwill: v.number(),
    }))),
	})
		.index('by_orderId_and_sellerAfter_and_sequence', ['orderId', 'sellerAfter', 'sequence'])
		.index('by_idempotencyKey', ['idempotencyKey']),


	/**
	 * A paid service or room row applied later to the appointment or stay it paid for
	 * (pos.linkPaidLine). The row and its issued receipt never change: the link lives here, and the
	 * target is recorded as paid by this order exactly as checkout would have done (an appointment's
	 * payment fields; a stay's `bookingPayments` row with `orderId`). One active link per row and per
	 * target. Unlinking (or voiding the order as unreceived) reverses exactly what the link applied
	 * and keeps the row as `unlinked`. Every link and unlink is also a orderCorrections row.
	 */
	orderLineLinks: defineTable({
		orderId: v.id('orders'),
		lineId: v.id('orderLines'),
		kind: v.union(v.literal('appointment'), v.literal('booking')),
		appointmentId: v.optional(v.id('appointments')),
		bookingId: v.optional(v.id('bookings')),
		/** What this order charged for the row (lineNet), applied to the target. */
		amount: v.number(),
		currency: v.string(),
		status: v.union(v.literal('active'), v.literal('unlinked')),
		/** The money's business date: the order's payment date. */
		effectiveAt: v.number(),
		/** Appointment: its price before the link set it to `amount`, restored on unlink. */
		appointmentPriceBefore: v.optional(v.number()),
		/** Stay: the payment row the link recorded, and the stay's payment status and date before it. */
		bookingPaymentId: v.optional(v.id('bookingPayments')),
		bookingPaymentStatusBefore: v.optional(v.union(v.literal('pending'), v.literal('paid'), v.literal('failed'), v.literal('refunded'))),
		bookingPaidAtBefore: v.optional(v.number()),
		reason: v.string(),
		linkedAt: v.number(),
		linkedBy: v.string(),
		/** The orderCorrections sequence that made it, and the one that ended it. */
		sequence: v.number(),
		unlinkedAt: v.optional(v.number()),
		unlinkedBy: v.optional(v.string()),
		unlinkReason: v.optional(v.string()),
		unlinkSequence: v.optional(v.number())
	})
		.index('by_orderId_and_status', ['orderId', 'status'])
		.index('by_lineId_and_status', ['lineId', 'status'])
		.index('by_appointmentId_and_status', ['appointmentId', 'status'])
		.index('by_bookingId_and_status', ['bookingId', 'status']),


	/** Price overrides, customer links, source updates, payments and voids on an order: who, when, why, old and new price. */
	orderAudit: defineTable({
		orderId: v.id('orders'),
		lineId: v.optional(v.id('orderLines')),
		at: v.number(),
		actor: v.string(),
		kind: v.union(
			v.literal('price_override'),
			v.literal('refund'),
			v.literal('cleared'),
			v.literal('paid'),
			v.literal('void'),
			v.literal('customer_linked'),
			v.literal('customer_unlinked'),
			v.literal('source_updated'),
			v.literal('source_removed')
		),
		customerId: v.optional(v.id('customers')),
		fromPrice: v.optional(v.number()),
		toPrice: v.optional(v.number()),
		note: v.optional(v.string())
	}).index('by_orderId_and_at', ['orderId', 'at']),



	orderCounters: defineTable({ key: v.string(), value: v.number() }).index('by_key', ['key']),

	/** One row: the checkout's frequent-item keys, recomputed by the 'refresh catalog ranking' cron. */
	posCatalogRanking: defineTable({ keys: v.array(v.string()), computedAt: v.number(), newestLineId: v.optional(v.id('orderLines')) }),


	/**
	 * The shop's till: a single row with key 'default'. `orderId` is the order the customer display
	 * shows, published by displays.showOrder. Only the checkout tab whose id is `driverId` (the one
	 * that last connected or took over the display) may publish it. `publishedAt` is its last publish.
	 * `leaseId` is the publishing checkout's lease: an open order is shown only while it holds one
	 * (renewed in `displayDriverLeases`). Pairing links are valid only for `pairGeneration`.
	 */
	tills: defineTable({
		key: v.union(v.literal('default'), v.literal('payment'), v.literal('retired')),
		/** What a manager calls it; without one it is "Till" and `number`. */
		name: v.optional(v.string()),
		/** The order in which it first opened Checkout: written once, worked out for tills from before. */
		number: v.optional(v.number()),
		paymentDeviceHash: v.optional(v.string()),
		orderId: v.optional(v.id('orders')),
		driverId: v.optional(v.string()),
		publishedAt: v.optional(v.number()),
		leaseId: v.optional(v.string()),
		pairGeneration: v.optional(v.number()),
		paymentRollout: v.optional(tillPaymentRollout),
	}).index('by_key', ['key']).index('by_paymentDeviceHash', ['paymentDeviceHash']),


	/**
	 * When the till's lease (`tills.leaseId`) runs out unless the driving checkout renews it. Kept
	 * apart from `tills` so renewals don't re-run the checkouts' `listDisplays`; `displays.current`
	 * reads it only while an open order is shown. One per till.
	 */
	displayDriverLeases: defineTable({
		tillId: v.id('tills'),
		leaseId: v.string(),
		expiresAt: v.number()
	}).index('by_tillId', ['tillId']),


	/** A guest-facing screen paired to a till. Only the SHA-256 of its device token is stored. */
	displays: defineTable({
		tillId: v.id('tills'),
		name: v.string(),
		tokenHash: v.string(),
		status: v.union(v.literal('pending'), v.literal('active'), v.literal('revoked')),
		pairCode: v.optional(v.string()),
		pairCodeExpiresAt: v.optional(v.number()),
		createdAt: v.number(),
		pairedAt: v.optional(v.number()),
		revokedAt: v.optional(v.number())
	})
		.index('by_tokenHash', ['tokenHash'])
		.index('by_pairCode', ['pairCode'])
		.index('by_tillId_and_status', ['tillId', 'status']),


	/** Display heartbeats, kept apart from `displays` so they don't re-run every `displays.current` subscription. */
	displayPresence: defineTable({
		displayId: v.id('displays'),
		lastSeenAt: v.number()
	}).index('by_displayId', ['displayId']),


	/** One-time pairing links. Only the SHA-256 of the secret is stored. Deleted once expired (displays.cleanPending). */
	displayPairLinks: defineTable({
		tillId: v.id('tills'),
		secretHash: v.string(),
		expiresAt: v.number(),
		usedAt: v.optional(v.number()),
		createdByEmail: v.string(),
		/** The checkout tab that made the link; it drives the display once the link is claimed. */
		driverId: v.string(),
		/** The till's `pairGeneration` when made. A newer link, a pairing or a disconnect moves it on; links without one never claim. */
		generation: v.optional(v.number())
	})
		.index('by_secretHash', ['secretHash'])
		.index('by_expiresAt', ['expiresAt']),


	/**
	 * Receipt on phone: the guest scans the QR on the customer display's Paid screen and opens their
	 * receipt at `/receipt/<secret>` (pos/receiptLinks.ts). Only the SHA-256 of the purpose-labelled
	 * secret is stored. A display that reloads issues another link and older ones keep working, up to
	 * RECEIPT_LINKS_PER_ORDER for one order.
	 */
	receiptLinks: defineTable({
		/** An order's receipt; absent on a link to one paper, which must never open the order's receipt instead. */
		orderId: v.optional(v.id('orders')),
		/** One tax paper, or one receipt as it was printed (paperTables). */
		documentId: v.optional(v.id('taxDocuments')), snapshotId: v.optional(v.id('receiptSnapshots')),
		secretHash: v.string(),
		createdAt: v.number(),
		/** Nothing opens after this: a year after payment, as long as My trip keeps receipts. */
		expiresAt: v.number(),
		/** When the guest's phone first opened it; the display then shows "On your phone". */
		openedAt: v.optional(v.number())
	})
		.index('by_secretHash', ['secretHash'])
		.index('by_orderId', ['orderId'])
		.index('by_documentId', ['documentId']).index('by_snapshotId', ['snapshotId'])
		/** The nightly purge (pos/receiptLinks.ts purgeExpired). */
		.index('by_expiresAt', ['expiresAt']),

	/**
	 * End-of-day counts of the resort's one drawer (pos/cashCounts.ts), in satang. A count is never changed: another one
	 * the same day corrects it, and both stay. Only its note and `left` may be filled in afterwards. It posts nothing.
	 */
	cashCounts: defineTable({
		day: v.string(),
		/** 1, 2, 3 on one day; the highest counts. */
		sequence: v.number(),
		/** The cash in the drawer, and the change that was already in it when the day began. */
		counted: v.number(), float: v.number(),
		/** What had come in and gone back by each way of paying at that moment. */
		methods: v.array(v.object({ method: storedPaymentMethod, in: v.number(), out: v.number() })),
		/** What stayed in the drawer for the next day, when some was taken out. */
		left: v.optional(v.number()),
		/** Counted while the day's reports still missed a sale that could not be added: what was expected may be too little. */
		salesMissing: v.optional(v.literal(true)),
		note: v.optional(v.string()),
		countedBy: v.string(), countedByEmail: v.string(), at: v.number(),
		clientKey: v.string()
	})
		.index('by_day_and_sequence', ['day', 'sequence']),
	...guestAccountTables,
	...onlinePaymentTables,
	...paperTables,
};
