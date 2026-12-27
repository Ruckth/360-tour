import { affiliateState, creditState, affiliateSnapshot } from '../shared/affiliateTypes';
import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { couponRefusalProblemValidator, couponRefusalSurfaceValidator } from '../shared/marketingReport';
import { couponItemKind } from '../shared/guestCouponScope';
import { programmeSettingsValidator } from '../shared/referralProgram';
import { partValidator, payeeValidator, stageValidator } from '../shared/referralLedger';
import { checkValidator, payeeKind, withholdingValidator } from '../shared/affiliateStatements';
import { partnerLocale, partnerPayee, partnerPayoutMethod } from '../shared/partnerPayout';
import { inviteCategory, newGuestRule } from '../shared/inviteOffers';
import { storedPaymentMethod } from '../shared/financeValidators';
import { reportGapSource, reportSource, storedSaleValidator } from '../shared/marketingReport';
import { storedProfitLineValidator } from '../shared/profitability';

// Owned by marketing; assembled only by convex/schema.ts.
export const marketingTables = {

	// Marketing release 1: campaigns, short links and coupon catalog (see convex/marketing.ts).

  serviceProfitViews: defineTable({
    owner: v.string(), from: v.string(), to: v.string(), named: v.boolean(), expiresAt: v.number(),
    parentViewId: v.optional(v.id('serviceProfitViews')), scope: v.optional(v.string()),
  })
    .index('by_owner_range_parent', ['owner', 'from', 'to', 'named', 'parentViewId'])
    .index('by_parent_scope', ['parentViewId', 'scope'])
    .index('by_parent_expiry', ['parentViewId', 'expiresAt'])
    .index('by_owner_parent_expiry', ['owner', 'parentViewId', 'expiresAt']),
  serviceProfitViewChunks: defineTable({
    viewId: v.id('serviceProfitViews'), sequence: v.number(), payload: v.string(),
  }).index('by_view', ['viewId', 'sequence']),

  serviceCostSchedules: defineTable({
    serviceId: v.id('services'), from: v.string(), staff: v.number(),
    materials: v.number(), tools: v.number(), actor: v.string(), reason: v.optional(v.string()), recordedAt: v.number(),
  }).index('by_serviceId_and_from', ['serviceId', 'from']),

  serviceFinanceMonths: defineTable({
    month: v.string(), excludedCampaignIds: v.optional(v.array(v.id('marketingCampaigns'))), campaignIds: v.array(v.id('marketingCampaigns')), overhead: v.number(), otherExpenses: v.number(), tax: v.number(),
    otherIncome: v.number(), actor: v.string(), reason: v.optional(v.string()), recordedAt: v.number(),
  }).index('by_month', ['month']),

	marketingAffiliates: defineTable({
		name: v.string(),
		slug: v.string(),
		campaignId: v.id('marketingCampaigns'),
		canonicalLinkId: v.optional(v.id('marketingLinks')),
		status: affiliateState,
		contactEmail: v.optional(v.string()),
		propertySlugs: v.optional(v.array(v.string())),
		startsOn: v.optional(v.string()),
		endsOn: v.optional(v.string()),
		notes: v.optional(v.string()),
		createdAt: v.number(),
		updatedAt: v.number(),
		updatedByEmail: v.string(),
		// Affiliate programme and partner portal fields.
		partnerType: v.optional(v.string()),
		contactPhone: v.optional(v.string()),
		// LINE ID, portal sign-in state (off → invited → active) and portal language.
		lineId: v.optional(v.string()),
		portal: v.optional(v.union(v.literal('off'), v.literal('invited'), v.literal('active'))),
		locale: v.optional(partnerLocale)
	}).index('by_slug', ['slug'])
		// A partner claims its portal by a verified email or phone. Keyed by portal state too,
		// so partners outside the portal sharing that contact never crowd out the invited one.
		.index('by_contactEmail_and_portal', ['contactEmail', 'portal']).index('by_contactPhone_and_portal', ['contactPhone', 'portal']),

	// Net collections and manual referral approval only. These records never calculate a commission or payout.
	affiliateCredits: defineTable({
		sourceKey: v.string(),
		bookingId: v.optional(v.id('bookings')),
		orderId: v.optional(v.id('orders')),
		snapshot: affiliateSnapshot,
		affiliateId: v.optional(v.id('marketingAffiliates')),
		state: creditState,
		eligibleNet: v.number(),
		approvedNet: v.number(),
		eligible: v.boolean(),
		revision: v.number(),
		reason: v.optional(v.string()),
		createdAt: v.number(),
		updatedAt: v.number(),
		// The programme lifecycle (shared/referralLedger). Absent on sales captured while
		// AFFILIATE_PROGRAMME_ENABLED was off; those keep today's manual review only.
		programVersion: v.optional(v.number()),
		stage: v.optional(stageValidator),
		payee: v.optional(payeeValidator),
		/** Flat copy of snapshot.invite.customerId, for the index. */
		inviterCustomerId: v.optional(v.id('customers')),
		parts: v.optional(v.array(partValidator)),
		/** The estimate now; it becomes the earn line at release. */
		expected: v.optional(v.number()),
		completedAt: v.optional(v.number()),
		releaseAt: v.optional(v.number()),
		/** SHA-256 of the consented visitor key. */
		deviceKey: v.optional(v.string()),
		prepicked: v.optional(v.boolean()),
		autoApproved: v.optional(v.boolean())
	}).index('by_sourceKey', ['sourceKey'])
		.index('by_affiliateId_and_state', ['affiliateId', 'state'])
		.index('by_state', ['state'])
		.index('by_stage_and_releaseAt', ['stage', 'releaseAt'])
		.index('by_inviterCustomerId_and_createdAt', ['inviterCustomerId', 'createdAt'])
		.index('by_deviceKey_and_createdAt', ['deviceKey', 'createdAt'])
		// A partner's own referrals, newest first, for the portal.
		.index('by_affiliateId_and_createdAt', ['affiliateId', 'createdAt']),

	// Append-only: one row for each credit revision; decision reasons and amount/reversal changes are retained.
	affiliateCreditChanges: defineTable({
		creditId: v.id('affiliateCredits'),
		revision: v.number(),
		actor: v.string(),
		kind: v.string(),
		reason: v.optional(v.string()),
		state: creditState,
		eligibleNet: v.number(),
		approvedNet: v.number(),
		affiliateId: v.optional(v.id('marketingAffiliates')),
		recordedAt: v.number()
	}).index('by_creditId_and_revision', ['creditId', 'revision']),


	marketingCampaigns: defineTable({
		name: v.string(),
		source: v.string(),
		medium: v.string(),
		status: v.union(v.literal('draft'), v.literal('active'), v.literal('paused'), v.literal('ended'), v.literal('archived')),
		startsOn: v.optional(v.string()),
		endsOn: v.optional(v.string()),
		budget: v.optional(v.number()),
		notes: v.optional(v.string()),
		createdAt: v.number(),
		updatedAt: v.number(),
		updatedByEmail: v.string()
	}).index('by_status', ['status']),


	marketingLinks: defineTable({
		affiliateId: v.optional(v.id('marketingAffiliates')),
		slug: v.string(),
		name: v.string(),
		campaignId: v.id('marketingCampaigns'),
		placement: v.optional(v.string()),
		destination: v.union(
			v.object({ kind: v.literal('home') }),
			v.object({ kind: v.literal('booking'), propertySlug: v.optional(v.string()) }),
			v.object({ kind: v.literal('villa'), propertySlug: v.string() }),
			v.object({ kind: v.literal('experiences') }),
			v.object({ kind: v.literal('chat') }),
			// The spa menu (/services).
			v.object({ kind: v.literal('services') })
		),
		locale: v.optional(v.string()),
		couponId: v.optional(v.id('coupons')),
		entry: v.union(v.literal('link'), v.literal('qr')),
		status: v.union(v.literal('draft'), v.literal('active'), v.literal('paused'), v.literal('archived')),
		opens: v.number(),
		createdAt: v.number(),
		updatedAt: v.number(),
		updatedByEmail: v.string()
	})
		.index('by_slug', ['slug'])
		.index('by_campaign', ['campaignId', 'status'])
		.index('by_status', ['status'])
		.index('by_couponId', ['couponId'])
		.index('by_affiliateId', ['affiliateId']),


	marketingEvents: defineTable({
		linkId: v.id('marketingLinks'),
		kind: v.literal('open'),
		bot: v.boolean(),
		occurredAt: v.number()
	}).index('by_occurredAt', ['occurredAt']),


	// Release 3a: one consented browser session (see convex/shared/marketingAttribution.ts). No personal data.
	marketingSessions: defineTable({
		/** Server-minted, kept in the browser only after analytics consent. */
		visitorKey: v.string(),
		linkId: v.optional(v.id('marketingLinks')),
		campaignId: v.optional(v.id('marketingCampaigns')),
		landingPath: v.string(),
		referrerHost: v.optional(v.string()),
		startedAt: v.number()
	})
		.index('by_visitorKey_and_startedAt', ['visitorKey', 'startedAt'])
		.index('by_startedAt', ['startedAt']),


	// Release 3b: consented sessions per Bangkok day, link and the campaign the link belonged to then,
	// kept by startSession so the report never reads raw sessions.
	marketingSessionDays: defineTable({
		day: v.string(),
		/** Absent = sessions that arrived without a link. */
		linkId: v.optional(v.id('marketingLinks')),
		campaignId: v.optional(v.id('marketingCampaigns')),
		count: v.number()
	}).index('by_day_and_linkId_and_campaignId', ['day', 'linkId', 'campaignId']),


	// Release 3b: what a campaign cost, entered by staff in integer satang and spread evenly over its days.
	marketingSpend: defineTable({
		campaignId: v.id('marketingCampaigns'),
		amount: v.number(),
		from: v.string(),
		to: v.string(),
		note: v.optional(v.string()),
		/** Soft delete: kept for history, left out of every report. */
		deletedAt: v.optional(v.number()),
		deletedByEmail: v.optional(v.string()),
		createdAt: v.number(),
		createdByEmail: v.string(),
		updatedAt: v.number(),
		updatedByEmail: v.string()
	})
		.index('by_campaignId_and_from', ['campaignId', 'from'])
		.index('by_to', ['to']),


	// Release 3b: coupon refusals per Bangkok day. No guest data and never the typed text (unknown codes have no couponId).
	couponRefusalDays: defineTable({
		day: v.string(),
		couponId: v.optional(v.id('coupons')),
		problem: couponRefusalProblemValidator,
		surface: couponRefusalSurfaceValidator,
		count: v.number()
	})
		.index('by_day_and_couponId_and_problem_and_surface', ['day', 'couponId', 'problem', 'surface'])
		.index('by_couponId_and_day', ['couponId', 'day']),


	coupons: defineTable({
		affiliateId: v.optional(v.id('marketingAffiliates')),
		code: v.string(),
		campaignId: v.optional(v.id('marketingCampaigns')),
		status: v.union(v.literal('draft'), v.literal('active'), v.literal('paused'), v.literal('archived')),
		currentVersion: v.number(),
		used: v.number(),
		discountGranted: v.number(),
		// Release 2: slots and discount held by unpaid bookings (see convex/marketing/couponRedemptions.ts).
		held: v.optional(v.number()),
		heldDiscount: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number(),
		updatedByEmail: v.string(),
		// A friend-offer coupon (one per category, code `__invite_<category>`), never typed or listed.
		system: v.optional(v.literal('invite')),
		inviteCategory: v.optional(inviteCategory)
	})
		.index('by_code', ['code'])
		.index('by_status', ['status'])
		.index('by_campaignId', ['campaignId'])
		.index('by_affiliateId', ['affiliateId']),


	// One row per coupon use. held -> consumed (first payment) | released (unpaid stay cancelled/expired);
	// consumed -> reversed (stay cancelled after payment; the slot is NOT given back).
	couponRedemptions: defineTable({
		couponId: v.id('coupons'),
		couponVersion: v.number(),
		code: v.string(),
		bookingId: v.optional(v.id('bookings')),
		/** Release 2b: a checkout order's coupon use. Exactly one of bookingId / orderId is set. */
		orderId: v.optional(v.id('orders')),
		state: v.union(v.literal('held'), v.literal('consumed'), v.literal('released'), v.literal('reversed')),
		discount: v.number(),
		// Captured money is always honoured: set when a late payment consumed a slot past the limit or budget.
		overLimit: v.optional(v.boolean()),
		createdAt: v.number(),
		updatedAt: v.number()
	})
		.index('by_orderId', ['orderId'])
		.index('by_couponId_and_createdAt', ['couponId', 'createdAt']),


	// Immutable: a change to the offer writes a new version; redemptions keep the version they used.
	couponVersions: defineTable({
		couponId: v.id('coupons'),
		version: v.number(),
		benefit: v.union(
			v.object({ kind: v.literal('percent'), percent: v.number() }),
			v.object({ kind: v.literal('fixed'), amount: v.number() })
		),
		scope: v.union(v.literal('accommodation'), v.literal('services'), v.literal('accommodation_and_services')),
		/**
		 * Shop W12a: the item kinds a services scope covers. Absent = services
		 * only, as every version before it. Never stored for stays-only versions or as services alone.
		 */
		eligibleKinds: v.optional(v.array(couponItemKind)),
		/** Shop W12a: branches an items-only version is limited to. Absent = every branch. */
		branchIds: v.optional(v.array(v.id('branches'))),
		propertySlugs: v.optional(v.array(v.string())),
		bookFrom: v.optional(v.string()),
		bookTo: v.optional(v.string()),
		stayFrom: v.optional(v.string()),
		stayTo: v.optional(v.string()),
		minNights: v.optional(v.number()),
		minEligibleSubtotal: v.optional(v.number()),
		maxSaving: v.optional(v.number()),
		usageLimit: v.optional(v.number()),
		discountBudget: v.optional(v.number()),
		terms: v.optional(v.string()),
		createdAt: v.number(),
		createdByEmail: v.string(),
		// Friend-offer rules, checked at hold and again at payment (marketing/inviteCoupons.ts).
		newGuest: v.optional(newGuestRule),
		onePerGuest: v.optional(v.boolean())
	}).index('by_coupon_and_version', ['couponId', 'version']),

	// Affiliate programme settings, referral ledger and statements.
	// Immutable once effective: one programme settings document per version (shared/referralProgram).
	// A version still in the future is rebased by earlier saves; it can be cancelled until it starts.
	affiliateProgramVersions: defineTable({
		version: v.number(),
		settings: programmeSettingsValidator,
		/** Save time, or resort midnight of `effectiveFrom`. */
		effectiveAt: v.number(),
		/** Resort ISO date. */
		effectiveFrom: v.string(),
		status: v.union(v.literal('active'), v.literal('cancelled')),
		/** 1–500 chars; required for money changes. */
		reason: v.optional(v.string()),
		/** Set by Undo (the 5-second SaveStatus undo). */
		undone: v.optional(v.boolean()),
		/** The latest scheduled save that replaced rows of this one (all of them when it is cancelled); Undo looks it up. */
		replacedBy: v.optional(v.number()),
		/**
		 * Own changes, plus `from` rows an earlier-starting save carried into this scheduled version (“also
		 * includes vN”). A row a later scheduled save took over keeps `replacedBy` and, for Undo, its value as
		 * JSON in `replacedValue`.
		 */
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

	// Append-only referral money: earn, reversal (negative) and milestone lines, integer satang.
	referralLedger: defineTable({
		creditId: v.id('affiliateCredits'),
		payeeKind: v.union(v.literal('partner'), v.literal('guest')),
		affiliateId: v.optional(v.id('marketingAffiliates')),
		customerId: v.optional(v.id('customers')),
		kind: v.union(v.literal('earn'), v.literal('reversal'), v.literal('milestone')),
		amount: v.number(),
		programVersion: v.number(),
		note: v.optional(v.string()),
		/** Partner lines: set when a statement closes. */
		statementId: v.optional(v.id('affiliateStatements')),
		/** Guest lines: set when the credit is issued. */
		voucherId: v.optional(v.id('vouchers')),
		/**
		 * Guest lines with no voucher to point at, when the sweep settled them: a reward capped at ฿0, one
		 * reversed before it was issued, or one that went to spent credit the guest owed.
		 */
		settledAt: v.optional(v.number()),
		createdAt: v.number(),
		actor: v.string()
	}).index('by_creditId', ['creditId'])
		.index('by_affiliateId_and_statementId', ['affiliateId', 'statementId'])
		.index('by_customerId_and_createdAt', ['customerId', 'createdAt'])
		.index('by_payeeKind_and_voucherId_and_settledAt', ['payeeKind', 'voucherId', 'settledAt']),

	// One partner's statement for one payout period. One period = one payout run.
	affiliateStatements: defineTable({
		affiliateId: v.id('marketingAffiliates'),
		periodFrom: v.string(),
		periodTo: v.string(),
		status: v.union(v.literal('closed'), v.literal('carried'), v.literal('paid')),
		createdAt: v.number(),
		revision: v.number(),
		// Money (integer satang), tax and payment. Lines are summed by kind at close.
		/** Earn and milestone lines of the period. */
		commission: v.number(),
		/** Reversal lines of the period (≤ 0): refunds after payment net here. */
		reversals: v.number(),
		/** Lines from before the period: a carried balance, plus or minus. */
		carriedIn: v.number(),
		gross: v.number(),
		/** Only with AFFILIATE_WITHHOLDING_ENABLED and a known payee type; frozen when paid. */
		withholding: v.optional(withholdingValidator),
		net: v.number(),
		/** Masked snapshot of where the money goes; frozen when paid. */
		payTo: v.optional(v.object({ kind: v.union(v.literal('promptpay'), v.literal('bank'), v.literal('wise')), bank: v.string(), account: v.string() })),
		checks: v.array(checkValidator),
		checkedAt: v.number(),
		/** The programme version in force at close (schedule, payday, minimum payout). */
		programVersion: v.number(),
		/** The minimum payout and carry-over rule frozen at close. */
		minPayout: v.number(),
		carryOver: v.boolean(),
		payBy: v.string(),
		lineCount: v.number(),
		/** A carried statement: the period its balance moved to. */
		carriedTo: v.optional(v.string()),
		/** Finance confirmed the partner's recently changed payout details. */
		detailsConfirmedAt: v.optional(v.number()),
		/** When Mark paid was recorded. */
		paidAt: v.optional(v.number()),
		/** The transfer date finance entered (resort date): the paid date on the statement and the 50 ทวิ. */
		paidOn: v.optional(v.string()),
		paidByEmail: v.optional(v.string()),
		transferRef: v.optional(v.string()),
		undoUntil: v.optional(v.number()),
		/** The resort as payer on the 50 ทวิ, frozen when paid. */
		payer: v.optional(v.object({ taxId: v.string(), branch: v.string(), name: v.string(), address: v.string() })),
		/** The partner's tax details as paid (full tax ID), frozen when paid for the 50 ทวิ and the statement. */
		payee: v.optional(v.object({ payeeType: payeeKind, legalName: v.string(), taxId: v.string(), taxBranch: v.string(), address: v.string() })),
		/** The full payout account the money went to, frozen when paid; only the finance print view reads it. */
		account: v.optional(v.object({ kind: v.string(), bank: v.string(), account: v.string(), name: v.string() })),
		/** A 50 ทวิ comes with this payment (withholding on, issue50 on and tax withheld), frozen when paid. */
		certificate: v.optional(v.boolean()),
		/** The 50 ทวิ's running number in the resort calendar year (`2027/0001`). */
		certificateNo: v.optional(v.string()),
		/** Numbers given by a Mark paid that was undone: never reused. */
		voidedCertificateNos: v.optional(v.array(v.string()))
	}).index('by_affiliateId_and_periodTo', ['affiliateId', 'periodTo'])
		.index('by_status_and_periodTo', ['status', 'periodTo'])
		.index('by_periodTo_and_status', ['periodTo', 'status']),

	// The last 50 ทวิ number given in a resort calendar year (`year` = 'YYYY').
	affiliateCertificateCounters: defineTable({
		year: v.string(),
		last: v.number()
	}).index('by_year', ['year']),

	// Partner payout and tax profiles.
	/**
	 * A partner's own payout and tax details and the programme version of the terms they accepted, kept
	 * from the portal. Every read masks the tax ID and account numbers. `changedAt` moves only when
	 * payout or tax details change (a pre-pay check).
	 */
	partnerPayoutProfiles: defineTable({
		affiliateId: v.id('marketingAffiliates'),
		payee: v.optional(partnerPayee),
		legalName: v.optional(v.string()),
		taxId: v.optional(v.string()),
		taxBranch: v.optional(v.string()),
		address: v.optional(v.string()),
		method: v.optional(partnerPayoutMethod),
		termsVersion: v.optional(v.number()),
		termsAcceptedAt: v.optional(v.number()),
		// Shared/partnerPortal `partnerTermsDigest` of the terms accepted; a different one is "New terms".
		termsDigest: v.optional(v.string()),
		changedAt: v.optional(v.number()),
		revision: v.number()
	}).index('by_affiliateId', ['affiliateId']),

	// A returning guest's personal invite code (`/i/<code>`). Unique against coupons.by_code.
	referralInviters: defineTable({
		customerId: v.id('customers'),
		code: v.string(),
		status: v.union(v.literal('active'), v.literal('paused'), v.literal('blocked')),
		/** Human opens of the `/i/` link (bots are not counted). */
		opens: v.number(),
		/** Why staff paused or blocked the code. */
		statusReason: v.optional(v.string()),
		/**
		 * Satang of invite credit the guest spent before a refund reversed it (spent credit
		 * stays spent). It comes off the next invite credit issued to them.
		 */
		creditOwed: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number(),
		updatedByEmail: v.optional(v.string())
	}).index('by_code', ['code']).index('by_customerId', ['customerId']),

	// Partner media kit items.
	/**
	 * The media kit: resort photos the owner cleared for partners to post, in the owner's order. Each is
	 * one of a property's own public image URLs, with alt text and optional captions per portal language.
	 */
	partnerKitItems: defineTable({
		url: v.string(),
		propertyId: v.optional(v.id('properties')),
		alt: v.string(),
		caption: v.object({ en: v.optional(v.string()), th: v.optional(v.string()), zh: v.optional(v.string()) }),
		order: v.number(),
		updatedAt: v.number(),
		updatedByEmail: v.string()
	}).index('by_order', ['order']),

	/**
	 * The Marketing report's reading of the sales: one row per sale for each day it is counted on, so any range is one
	 * read. Made from the bill, stay or visit in the mutation that changes it (auth/private/reportSources,
	 * marketing/private/reportRows) and never adjusted: the money records stay the only truth. Nothing else reads it.
	 */
	reportSales: defineTable({
		sourceId: v.union(v.id('orders'), v.id('bookings'), v.id('appointments')),
		day: v.string(),
		/** The day the sale itself counts on (`ReportSale.createdDay`), the same on all its rows. */
		createdDay: v.string(),
		/** The whole sale to date, the same on all its rows. Absent: in another currency, so only counted as left out. */
		sale: v.optional(storedSaleValidator),
		/** What came in or went out on this day. */
		moves: v.array(v.object({ kind: v.union(v.literal('payment'), v.literal('refund')), method: storedPaymentMethod, amount: v.number() })),
		/** On one row of a stay paid for after a recorded visit: the day that visit began. */
		visitDay: v.optional(v.string())
	}).index('by_sourceId', ['sourceId']).index('by_day', ['day']).index('by_visitDay', ['visitDay']),

	/**
	 * Profitability's reading of the delivered visits and of the fees on bills: one row for each day a visit earned, lost or
	 * was paid something. Made with `reportSales`, by the same rules for when (marketing/private/profitRows).
	 */
	profitLines: defineTable({
		sourceId: v.union(v.id('appointments'), v.id('orders')),
		day: v.string(),
		/** Who the visit was for, as recorded on it. A merge into somebody else is followed when it is read. */
		customerId: v.optional(v.id('customers')),
		/** Absent: in another currency, so only counted as left out. */
		line: v.optional(storedProfitLineValidator)
	}).index('by_sourceId', ['sourceId']).index('by_day', ['day']).index('by_customerId_and_day', ['customerId', 'day']),

	/**
	 * What a customer's own visits earned, day by day, summed from their `profitLines`: lifetime revenue and the first paid
	 * visit are both asked "as of" any day. A merged customer keeps a row of their own, also without visits when someone
	 * else was merged into them, so the way to the kept customer is always here.
	 */
	customerSpaHistory: defineTable({
		customerId: v.id('customers'),
		name: v.string(),
		mergedInto: v.optional(v.id('customers')),
		mergedAt: v.optional(v.number()),
		/** `paid`: a delivery was paid for by this day; the first one makes the customer new. */
		days: v.array(v.object({ day: v.string(), amount: v.number(), paid: v.optional(v.boolean()) })),
		lastDay: v.optional(v.string())
	}).index('by_customerId', ['customerId']).index('by_lastDay', ['lastDay']).index('by_mergedInto', ['mergedInto']),

	/** What still has to be made again: sources waiting for the job (`waiting`), or one that could not be made (`failed`), which the reports name until it is. */
	reportGaps: defineTable({
		waiting: v.optional(v.array(reportGapSource)),
		failed: v.optional(reportSource),
		/** Which rows of it; absent: all of them. */
		part: v.optional(v.union(v.literal('sales'), v.literal('profit')))
	}).index('by_failed', ['failed']),

	/** What the nightly check found different from the records and put right. Shown for 30 days, then deleted. */
	reportFixes: defineTable({
		sourceId: reportSource,
		/** Whose figures were different. */
		report: v.union(v.literal('marketing'), v.literal('missingSeller'), v.literal('profit')),
		/** Net money of the sale, what was left on its lines without a seller, or what a visit earned after its recorded costs, before and after. */
		was: v.number(), now: v.number(),
		at: v.number()
	}).index('by_report_and_at', ['report', 'at']),

	/** One row: by which rules every record has its report rows (shared/reportSources REPORT_RULES, PROFIT_RULES), and how far the nightly check is. */
	reportState: defineTable({
		rules: v.optional(v.number()),
		profitRules: v.optional(v.number()),
		filledAt: v.optional(v.number()),
		fillStartedAt: v.optional(v.number()),
		checkedAt: v.optional(v.number()),
		/** Where the check of older records goes on. */
		older: v.optional(v.object({ table: v.union(v.literal('orders'), v.literal('bookings'), v.literal('appointments')), after: v.number() }))
	})
};
