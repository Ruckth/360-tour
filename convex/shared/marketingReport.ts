import { roundRatio } from "./money";
import { v, type Infer } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { addDays, isIsoDate } from './dates';
import { ATTRIBUTION_MODEL } from './marketingAttribution';
import { heardFromValidator, type HeardFrom } from './heardFrom';

/**
 * Release 3b: what the marketing dashboard reads.
 *
 * The server (convex/marketing/report.ts getReport, from the stored rows of marketing/private/saleRows) returns one flat list of sales for the range,
 * with their money and attribution already worked out. The admin UI groups them by source,
 * campaign, link or coupon, filters by property and switches last/first touch without another
 * read. The CSV export is built from the same data.
 *
 * Money rules (each fixed by a convex-test gate):
 * - One sale is counted once. A stay balance paid at the POS is on the stay (its bookingPayments row,
 *   origin `pos`), so the order that took it counts only its other money: tenders minus that stay part.
 * - Money on a stay or visit with no payment row has no date and no method, so it is in no figure: the report names
 *   the sale instead (`ReportHealth.late`). No code writes such a record.
 * - A desk payment for an appointment is its own sale, also when the appointment belongs to a stay.
 * - Collected is money received (recorded payments, never `orders.total`). Cancelled payment rows and
 *   orders voided with "no money received" count nothing. An order voided with the money kept counts.
 * - Refunds are their own figure, dated by their business date. Net = collected - refunded. Net is not profit.
 * - Discount is the coupon discount only, counted on first payment or checkout settlement.
 * - Days are Bangkok business days (UTC+7, `resortLocalParts`). Money uses its business date
 *   (`effectiveAt`, an order's `paymentEffectiveAt ?? paidAt`), not when it was typed in.
 * - THB only. Rows in another currency are left out and counted in `excluded.nonThb`.
 */

/** Live ranges are capped so one read stays inside the read budget. */
export const MAX_REPORT_DAYS = 92;

/** cohort: sales made in the range, with all their money to date. cash: money and coupon settlements dated in the range. */
export type ReportBasis = 'cohort' | 'cash';
export const reportBasisValidator = v.union(v.literal('cohort'), v.literal('cash'));

/**
 * tracked: a web or web-chat stay whose snapshot has a link, or a POS coupon applied from a scanned link.
 * unknown: web or web-chat with no link (typed address, declined measurement, other device, direct visit).
 * staff: admin bookings, checkout orders and desk appointments without a scanned link.
 * messaging: stays booked through LINE, WhatsApp, Messenger or Instagram.
 * told: stays with no tracked link where staff recorded what the guest said ("Heard from"). Staff-reported,
 *   so never part of tracked figures; without an answer such a stay stays in staff, messaging or unknown.
 */
export type ReportBucket = 'tracked' | 'unknown' | 'staff' | 'messaging' | 'told';

/** A link touch. Stays use the frozen booking snapshot; scanned POS coupons use the link as it is now. */
export type ReportTouch = {
	linkId: Id<'marketingLinks'>;
	campaignId: Id<'marketingCampaigns'>;
	slug: string;
	campaignName: string;
	source: string;
	medium: string;
	entry: 'link' | 'qr';
};

export type ReportSale = {
	kind: 'stay' | 'order' | 'appointment';
	/** The booking, bill or appointments id. */
	id: string;
	/** Staff-facing: guest or customer name, else "Walk-in". */
	label: string;
	/** Confirmation code, "Order #118" or the appointment's service name. */
	ref?: string;
	/** Stays, and orders attached to a stay. Sales without one show only under All properties. */
	propertyId?: Id<'properties'>;
	/** web_chat: a web stay booked through the concierge. pos: checkout order. desk: appointment desk payment. */
	channel: 'web' | 'web_chat' | 'messaging' | 'admin' | 'pos' | 'desk';
	bucket: ReportBucket;
	/** Told staff sales only: the guest's answer. */
	heardFrom?: HeardFrom;
	/** How the touch is known. Only on tracked sales. */
	evidence?: 'tracked' | 'current_link' | 'scanned';
	/** Verified attribution.sessionId and its recorded cohort; never includes visitor identity. */
	session?: { id: Id<'marketingSessions'>; day: string; linkId?: Id<'marketingLinks'>; campaignId?: Id<'marketingCampaigns'> };
	/** Coupon attribution is retained, but a custom price grants no reportable coupon discount. */
	customPrice?: boolean;
	last?: ReportTouch;
	/** Stays with tracked evidence only. Scanned and current-link sales have no separate first touch. */
	first?: ReportTouch;
	coupon?: { couponId: Id<'coupons'>; code: string; campaignId?: Id<'marketingCampaigns'> };
	/** Stays: the day booked. Orders: settlement day. Appointments: the day first paid. */
	createdDay: string;
	/** Day of first recorded money for fixed stays and other sales. For ranged stays, day the final amount was covered. */
	paidDay?: string;
	/** Checkout orders and ranged stays: settlement day, including settlement with no additional tender. */
	settlementDay?: string;
	/** Fixed stays and appointments: at least one recorded payment. Ranged stays: final amount covered. Orders: settled. Refunds keep it paid. */
	paid: boolean;
	/** Money received to date, every date. A stay's equals its stay money gross, less any old order's part (see above). */
	collected: number;
	/** Refunds to date, every date, as a positive number. */
	refunded: number;
	/** Coupon discount granted; 0 before first payment or checkout settlement. */
	discount: number;
  /** Finance: the parts of this money that are earned after the last month chosen. */
  held?: HeldPart[];
  /** Marketing: the part of `refunded` that was given back after the last day chosen. */
  refundedLater?: number;
};

/** Money of the chosen dates that is earned later: on the check-in, the day of the appointment, or the day it was cancelled. */
export type HeldPart = { day: string; what: 'check_in' | 'appointment' | 'cancelled'; amount: number };

/** Cash basis only: one dated payment or refund. Amounts are positive. */
export type ReportMoneyEvent = { saleId: string; kind: 'payment' | 'refund'; day: string; amount: number };

export type ReportSpend = {
	id: Id<'marketingSpend'>;
	campaignId: Id<'marketingCampaigns'>;
	/** Integer satang for the whole entry, spread evenly over its days. */
	amount: number;
	from: string;
	to: string;
	note?: string;
};

export type ReportData = {
	asOf: number;
	from: string;
	to: string;
	basis: ReportBasis;
	timeZone: 'Asia/Bangkok';
	currency: 'THB';
	model: typeof ATTRIBUTION_MODEL;
	/**
	 * cohort: paid stays booked in range, checkout orders settled in range and desk appointments first paid in range.
	 * cash: every sale with an event in `events` or a positive coupon discount settled in range.
	 */
	sales: ReportSale[];
	/** Cash basis: payments and refunds dated in the range, each pointing at a sale above. Empty for cohort. */
	events: ReportMoneyEvent[];
	/** Finance: `held` was looked up for every sale. Without it nothing is known about what is earned later. */
	heldRead?: boolean;
	/** Consented visit sessions per day and link (linkId absent = arrived without a link). Diagnostic, not people. */
	sessions: { day: string; linkId?: Id<'marketingLinks'>; campaignId?: Id<'marketingCampaigns'>; count: number }[];
	/** Paid-stay sessions started in range, independently of the selected money dates. */
	convertedSessions?: NonNullable<ReportSale['session']>[];
	campaigns: { id: Id<'marketingCampaigns'>; name: string; source: string; medium: string; status: string; budget?: number }[];
	links: { id: Id<'marketingLinks'>; slug: string; name: string; campaignId: Id<'marketingCampaigns'>; entry: 'link' | 'qr'; status: string }[];
	coupons: { id: Id<'coupons'>; code: string; campaignId?: Id<'marketingCampaigns'>; status: string }[];
	properties: { id: Id<'properties'>; name: string }[];
	/** Spend entries that overlap the range (deleted ones left out). */
	spend: ReportSpend[];
	/** Money by the way it was paid, day by day. On cash dates a stay paid on a bill is under what the guest handed over. */
	tenderByDay?: { day: string; method: string; moneyIn: number; moneyOut: number }[];
	excluded: { nonThb: number };
	/** The read budget ran out: figures are incomplete and the UI must say so. */
	truncated: boolean;
	/** Whether the figures are complete and checked. The UI must show what this says. */
	health: ReportHealth;
};

const reportEntry = v.union(v.literal('link'), v.literal('qr'));
const reportSession = v.object({
  id: v.id('marketingSessions'), day: v.string(), linkId: v.optional(v.id('marketingLinks')), campaignId: v.optional(v.id('marketingCampaigns'))
});
const reportTouch = v.object({
  linkId: v.id('marketingLinks'), campaignId: v.id('marketingCampaigns'), slug: v.string(), campaignName: v.string(),
  source: v.string(), medium: v.string(), entry: reportEntry
});
const reportSale = v.object({
  kind: v.union(v.literal('stay'), v.literal('order'), v.literal('appointment')),
  id: v.string(), label: v.string(), ref: v.optional(v.string()), propertyId: v.optional(v.id('properties')),
  channel: v.union(v.literal('web'), v.literal('web_chat'), v.literal('messaging'), v.literal('admin'), v.literal('pos'), v.literal('desk')),
  bucket: v.union(v.literal('tracked'), v.literal('unknown'), v.literal('staff'), v.literal('messaging'), v.literal('told')),
  heardFrom: v.optional(heardFromValidator),
  evidence: v.optional(v.union(v.literal('tracked'), v.literal('current_link'), v.literal('scanned'))),
  session: v.optional(reportSession), customPrice: v.optional(v.boolean()), last: v.optional(reportTouch), first: v.optional(reportTouch),
  coupon: v.optional(v.object({ couponId: v.id('coupons'), code: v.string(), campaignId: v.optional(v.id('marketingCampaigns')) })),
  createdDay: v.string(), paidDay: v.optional(v.string()), settlementDay: v.optional(v.string()),
  paid: v.boolean(), collected: v.number(), refunded: v.number(), discount: v.number(),
  saleValue: v.optional(v.number()), vatBase: v.optional(v.number()), vat: v.optional(v.number()),
  // Ranged POS return credits dated within the cash selection, or lifetime for cohort views.
  refundedVatBase: v.optional(v.number()), refundedVat: v.optional(v.number()),
  /** Finance: the parts of this money that are earned after the last month chosen. */
  held: v.optional(v.array(v.object({ day: v.string(), what: v.union(v.literal('check_in'), v.literal('appointment'), v.literal('cancelled')), amount: v.number() }))),
  /** Marketing: the part of `refunded` that was given back after the last day chosen. */
  refundedLater: v.optional(v.number())
});

/**
 * A sale as `reportSales` keeps it: what the report shows, without what the reader looks up fresh (a scanned link's
 * campaign, a coupon's campaign) or works out for the chosen dates (VAT given back).
 */
export const storedSaleValidator = reportSale.omit('id', 'createdDay', 'coupon', 'session', 'refundedVatBase', 'refundedVat', 'held', 'refundedLater').extend({
  coupon: v.optional(v.object({ couponId: v.id('coupons'), code: v.string() })),
  /** Bills: the link whose code was scanned. */
  viaLinkId: v.optional(v.id('marketingLinks')),
  session: v.optional(reportSession),
  /** VAT base of the whole receipt, and what was given back of it by day, when anything taxable was. `vat`: a package session given back, with the VAT of its own that is not in `base`. */
  returnedVat: v.optional(v.object({ base: v.number(), days: v.array(v.object({ day: v.string(), amount: v.number(), vat: v.optional(v.number()) })) })),
});
export type StoredSale = Infer<typeof storedSaleValidator>;

/** What report rows are made from: a bill, stay or visit, and the customer whose visits a history adds up. */
export const reportSource = v.union(v.id('orders'), v.id('bookings'), v.id('appointments'), v.id('customers'));
/** One of them; a changed row whose bill is still to be looked up; or a stay with everything on it. */
export const reportGapSource = v.union(
  v.object({ id: reportSource }),
  v.object({ row: v.string() }),
  v.object({ villa: v.id('bookings') })
);

/** How far the nightly turn through the older records is. */
export const olderRecordsPlace = v.object({ table: v.union(v.literal('orders'), v.literal('bookings'), v.literal('appointments')), after: v.number() });

/** Whether the figures are complete, for the note beside them. Titles only for people who may see which sale it is. */
export const reportHealthValidator = v.object({
  /** Every record has its stored rows. Until then a report shows no figures. */
  ready: v.boolean(),
  /** When the nightly check last went through. */
  checkedAt: v.optional(v.number()),
  /** Sales changed a moment ago and still being added up. */
  updating: v.number(),
  /** Sales whose rows could not be made: the figures miss their last change. */
  late: v.array(v.object({ title: v.optional(v.string()) })),
  /** What the nightly check put right in the last 30 days: money that counted before and after. The newest 20, and one more when there are more. */
  fixes: v.array(v.object({ title: v.optional(v.string()), was: v.number(), now: v.number(), at: v.number() })),
});
export type ReportHealth = Infer<typeof reportHealthValidator>;

export const reportDataValidator = v.object({
  asOf: v.number(), from: v.string(), to: v.string(), basis: reportBasisValidator, timeZone: v.literal('Asia/Bangkok'),
  currency: v.literal('THB'), model: v.literal(ATTRIBUTION_MODEL),
  sales: v.array(reportSale),
  events: v.array(v.object({ saleId: v.string(), kind: v.union(v.literal('payment'), v.literal('refund')), day: v.string(), amount: v.number() })),
  heldRead: v.optional(v.boolean()),
  sessions: v.array(v.object({ day: v.string(), linkId: v.optional(v.id('marketingLinks')), campaignId: v.optional(v.id('marketingCampaigns')), count: v.number() })),
  convertedSessions: v.optional(v.array(reportSession)),
  campaigns: v.array(v.object({ id: v.id('marketingCampaigns'), name: v.string(), source: v.string(), medium: v.string(), status: v.string(), budget: v.optional(v.number()) })),
  links: v.array(v.object({ id: v.id('marketingLinks'), slug: v.string(), name: v.string(), campaignId: v.id('marketingCampaigns'), entry: reportEntry, status: v.string() })),
  coupons: v.array(v.object({ id: v.id('coupons'), code: v.string(), campaignId: v.optional(v.id('marketingCampaigns')), status: v.string() })),
  properties: v.array(v.object({ id: v.id('properties'), name: v.string() })),
  spend: v.array(v.object({ id: v.id('marketingSpend'), campaignId: v.id('marketingCampaigns'), amount: v.number(), from: v.string(), to: v.string(), note: v.optional(v.string()) })),
  tenderByDay: v.array(v.object({ day: v.string(), method: v.string(), moneyIn: v.number(), moneyOut: v.number() })),
  /** Vouchers and credit: stored-value movements, prepaid guest credit (Customers Phase 4c) included. */
  voucherByDay: v.array(v.object({ day: v.string(), kind: v.union(v.literal('issued'), v.literal('redeemed'), v.literal('credited'), v.literal('revoked'), v.literal('expired')), paid: v.number(), goodwill: v.number() })),
  goodwillByDay: v.array(v.object({ day: v.string(), target: v.union(v.literal('voucher'), v.literal('grant')), reasonCode: v.optional(v.string()), units: v.number(), faceValue: v.number() })),
  excluded: v.object({ nonThb: v.number() }), truncated: v.boolean(), health: reportHealthValidator
});

/** Days from `from` to `to` inclusive, or null when either is not a YYYY-MM-DD date or to < from. */
export function reportDayCount(from: string, to: string): number | null {
	if (!isIsoDate(from) || !isIsoDate(to)) return null;
	const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
	return days >= 1 ? days : null;
}

import { DAY_MS, resortMidnight } from './time';
/** The last day of the month `day` is in. */
export const monthEnd = (day: string) => addDays(`${addDays(`${day.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1);

/** [start, end) instants of a Bangkok day range. */
export function reportRangeBounds(from: string, to: string): { start: number; end: number } {
	return {
		start: resortMidnight(from),
		end: resortMidnight(to) + DAY_MS
	};
}

// ---------------------------------------------------------------- spend

export type SpendDraft = { campaignId: Id<'marketingCampaigns'>; amount: number; from: string; to: string; note?: string };
export const MAX_SPEND_AMOUNT = 10_000_000_000;
export const MAX_SPEND_DAYS = 366;
export const MAX_SPEND_NOTE = 500;

/** Shared by the spend dialog and saveSpend. Returns the first problem in plain words, or null. */
export function validateSpend(draft: Omit<SpendDraft, 'campaignId'>): string | null {
	if (!Number.isInteger(draft.amount) || draft.amount < 1) return 'Enter a positive amount with at most two decimals.';
	if (draft.amount > MAX_SPEND_AMOUNT) return 'That amount is too large.';
	const days = reportDayCount(draft.from, draft.to);
	if (days === null) return 'Choose a start date on or before the end date.';
	if (days > MAX_SPEND_DAYS) return 'One entry can cover at most a year.';
	if ((draft.note ?? '').length > MAX_SPEND_NOTE) return 'Keep the note under 500 characters.';
	return null;
}

/** The part of a spend entry that falls in [from, to], allocated by cumulative rounded days, preserving the whole entry across adjacent ranges. */
export function spendInRange(entry: Pick<ReportSpend, 'amount' | 'from' | 'to'>, from: string, to: string): number {
	const start = entry.from > from ? entry.from : from;
	const end = entry.to < to ? entry.to : to;
	const overlap = reportDayCount(start, end);
	const total = reportDayCount(entry.from, entry.to);
	if (!overlap || !total) return 0;
  const before = reportDayCount(entry.from, start)! - 1;
  return roundRatio(BigInt(entry.amount) * BigInt(before + overlap), total) - roundRatio(BigInt(entry.amount) * BigInt(before), total);
}

// ---------------------------------------------------------------- coupon refusals

/** Engine codes (shared/offers.ts), POS codes (shared/posCoupons.ts), the settle-time change, and "direct offer was better". */
export const couponRefusalProblemValidator = v.union(
	v.literal('not_found'), v.literal('not_active'), v.literal('not_started'), v.literal('expired'), v.literal('sold_out'),
	v.literal('budget_used'), v.literal('wrong_property'), v.literal('stay_outside_dates'), v.literal('min_nights'),
	v.literal('min_subtotal'), v.literal('nothing_eligible'),
	v.literal('villa_only'), v.literal('already_on_stay'), v.literal('order_too_large'), v.literal('link_without_offer'),
	v.literal('coupon_changed'), v.literal('coupon_worse'),
	// Invite-code refusals.
	v.literal('own_invite'), v.literal('not_new_guest'), v.literal('invite_used')
);
export type CouponRefusalProblem = Infer<typeof couponRefusalProblemValidator>;
export const COUPON_REFUSAL_PROBLEMS: readonly CouponRefusalProblem[] = couponRefusalProblemValidator.members.map(m => m.value);

/** booking: the guest booking funnel. admin_booking: staff New booking. pos: checkout order. */
export const couponRefusalSurfaceValidator = v.union(v.literal('booking'), v.literal('admin_booking'), v.literal('pos'));
export type CouponRefusalSurface = Infer<typeof couponRefusalSurfaceValidator>;

export type CouponRefusalSummary = {
	/** First day counted (YYYY-MM-DD, Bangkok). */
	since: string;
	/** Refusals only: `coupon_worse` (valid, but the direct offer was better) is not a refusal and is left out. */
	total: number;
	/** Every problem with a count, including `coupon_worse`, which the UI shows apart as "not used". */
	byProblem: { problem: CouponRefusalProblem; count: number }[];
	/** Refusals only, like `total`. */
	bySurface: { surface: CouponRefusalSurface; count: number }[];
};
