import { checkoutExpiresAt } from '../../shared/siteSettings';
import { queueBookingEmails } from './confirmationDelivery';
import { queueLifecycleGuestEmail, removeGuestEmails } from './deliveryJobs';
import { refuse } from '../../shared/refuse';
export { queueBookingEmails };
import { stayDepositDue } from '../../shared/stayRange';
import { planRangeEnd } from './rangeFinal';
import { currentStayRangeOffer, reviseStayRangeOffer } from './stayRange';
import { ConvexError, v } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { assertStayPrice, bookingRevision, cleanReason, effectiveTime, resolveNotify, TRANSFER_CHECK_OPEN, type BookingPatch } from '../../shared/bookingMoney';
import { demoCode } from '../../shared/codes';
import { nightsBetween } from '../../shared/dates';
import { resortTodayIso } from '../../shared/time';
import { refundMethod } from '../../shared/financeValidators';
import { deletePlaceholderOrders, keepStayPayment, orderDeleteBlocker, schedulePointsSource } from '../../pos/model';
import { roundMoney } from '../../shared/orderMath';
import { calculateDirectQuote, keepBookedNights, spreadDiscount, type NightPrice } from '../../shared/pricing';
import { unpaidHoldUntil } from '../../shared/stayHold';
import { checkoutBalance, stayMoney } from '../../shared/stayMoney';
import { quoteCouponBooking } from '../../marketing/model';
import { assertMoney, satangToBaht } from '../../shared/money';
import { blockBookingDates, releaseBookingDates } from './availabilityWrites';
import { assertBookableProperty, assertStayDates, assertStayFree, PROPERTY_UNAVAILABLE } from './bookingWrites';
import { appendBookingHistory, bookingSnapshot, writeBooking } from './money';
import { assertNoBookingOverlap } from './stayOverlap';
import { appendRecordHistory } from '../../audit/model';
import { notifyStay, removeNotifications } from '../../notifications/model';
import { paidOnSite } from '../../shared/siteGuest';
import { withoutGuestContact } from '../../shared/customerPermissions';

function assertNotCancelled(booking: Doc<'bookings'>): void {
	if (booking.status === 'cancelled') {
		refuse('refused', 'This booking was cancelled.');
	}
}

export { checkoutBalance };

/** Pending or confirmed stays may pay their remaining, unwaived balance online (card or guest transfer). */
export function isPayable(booking: Doc<'bookings'>) {
	return (booking.status === 'pending' || booking.status === 'confirmed') &&
		(booking.paymentStatus === 'pending' || booking.paymentStatus === 'paid' || isDocumentedLiveRefund(booking)) && checkoutBalance(booking) > 0;
}

export function isDocumentedLiveRefund(booking: Doc<'bookings'>) {
	return booking.status !== 'cancelled' && booking.paymentStatus === 'refunded' &&
		booking.amountPaid !== undefined && booking.amountRefunded !== undefined &&
		roundMoney(booking.amountRefunded) === roundMoney(booking.amountPaid);
}

export type StayPaymentInput = {
	origin: 'manual' | 'pos' | 'online';
	method: Doc<'bookingPayments'>['method'];
	/** Admin email, or `system:<provider>`. */
	actor: string;

	paymentLabel: string;
	/** Business date the money was received; defaults to now. */
	effectiveAt?: number;
	orderId?: Id<'orders'>;
	idempotencyKey?: string;
	note?: string;
	/** How the guest paid on the gateway's page. */
	tender?: Doc<'bookingPayments'>['tender'];
	/** Undefined: default (online always; staff paths per shared/bookingMoney.ts resolveNotify). */
	notifyGuest?: boolean;
	/** The amount staff reviewed; refused if the stay now owes something else. */
	expectedAmount?: number;
	rangeDeposit?: number;
	/**
	 * Records only this part of what the stay owes (a paid order row linked later, pos.linkPaidLine).
	 * Refused above the balance. A part payment keeps the stay's payment status (pending stays pending).
	 */
	amount?: number;
	/** A deposit taken at the desk doesn't confirm a stay by itself: only paying everything it owes does. Its nights are kept either way. */
	partLeavesStatus?: boolean;
};

/**
 * Records money received for everything the stay still owes (or `input.amount` of it), confirms it and holds its nights, in
 * the caller's transaction. Writes a bookingPayments row, adds it to the gross `amountPaid` (so
 * earlier deposits and recorded refunds stay counted) and appends the booking history. A stay that
 * owes nothing is left alone and returns `paymentId: null`.
 */
export async function recordStayPayment(ctx: MutationCtx, bookingId: Id<'bookings'>, input: StayPaymentInput) {
	const booking = await ctx.db.get(bookingId);
	if (!booking) {
		refuse('not_found', 'Booking not found');
	}
	assertNotCancelled(booking);
	if (booking.paymentStatus === 'failed' || (booking.paymentStatus === 'refunded' && !isDocumentedLiveRefund(booking))) {
		refuse('refused', 'Reopen this booking before recording a payment on it.');
	}
	if (input.origin !== 'online' && checkoutExpiresAt(booking) > Date.now()) {
		refuse('refused', 'An active Stripe checkout must expire before changing this booking manually.');
	}
	// The staff transfer confirmation releases its own check in the same transaction before posting.
	if (booking.activeTransferCheckId) throw new ConvexError(TRANSFER_CHECK_OPEN);
	const money = stayMoney(booking);
	const unpriced = Boolean(booking.rangeOffer && !booking.rangeFinal);
	const due = unpriced ? stayDepositDue(booking.rangeOffer!, money.net, booking.providerRefundWaived) : money.owed;
	if (unpriced && (!booking.rangeReview || !input.rangeDeposit || input.rangeDeposit !== due)) {
		refuse('refused', 'Collect the reviewed stay deposit before setting the final price.');
	}
	if (input.expectedAmount !== undefined && roundMoney(input.expectedAmount) !== due) {
		refuse('refused', `This stay now owes ${satangToBaht(due)}, not ${satangToBaht(roundMoney(input.expectedAmount))}. Review the balance and try again.`);
	}
	if (due <= 0) return { booking, paymentId: null };
	const amount = input.amount ?? due;
	if (input.amount !== undefined) {
		assertMoney(amount);
		if (amount > due) refuse('refused', `This stay owes ${satangToBaht(due)}, less than ${satangToBaht(amount)}.`);
		// `refunded` counts all money as returned and `failed` needs a reopen, so a part payment needs a live status.
		if (amount < due && booking.paymentStatus !== 'pending' && booking.paymentStatus !== 'paid') {
			refuse('refused', 'Record what the stay owes in full, or reopen it first.');
		}
	}
	const full = !unpriced && amount === due;
	const status = input.partLeavesStatus && amount < due ? booking.status : 'confirmed';
	// Validates (no overlapping confirmed booking, no other hold or block) and holds the nights in
	// this transaction; a conflict throws before anything is marked paid.
	await blockBookingDates(ctx, booking, bookingId);

	const now = Date.now();
	const effectiveAt = effectiveTime(input.effectiveAt, now);
	const paymentId = await ctx.db.insert('bookingPayments', {
		bookingId, origin: input.origin, amount, currency: booking.currency, method: input.method,
		...(input.orderId ? { orderId: input.orderId } : {}),
		effectiveAt, recordedAt: now, recordedBy: input.actor,
		...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
		...(input.note ? { note: input.note } : {}),
		...(input.tender ? { tender: input.tender } : {}),
		refunded: 0, status: 'recorded',
		...(booking.rangeOffer && unpriced
			? { priceStage: 'deposit', depositOffer: booking.rangeOffer }
			: booking.rangeOffer ? { priceStage: 'balance' } : {})
	});
	const bookingIdText = bookingId as string;
	// The guest started an online payment themselves, so it is always confirmed to them.
	// Of a stay that isn't confirmed yet they hear once it is: that message says what was paid and what is left.
	const notify = status === 'pending' ? false : input.origin === 'online' ? (input.notifyGuest ?? true) : resolveNotify(input.notifyGuest, booking);
	const updated = await writeBooking(ctx, booking, {
		paymentStatus: full ? 'paid' : booking.paymentStatus,
		status,
		// The first payment's business date; a later balance payment keeps it. A part payment leaves it.
		paidAt: !full ? booking.paidAt : booking.paymentStatus === 'paid' ? (booking.paidAt ?? effectiveAt) : effectiveAt,
		// Paid in full: a deposit taken earlier is part of the total, not on top of it.
		amountPaid: roundMoney(money.gross + amount),
		paymentMethod: booking.paymentMethod ?? input.paymentLabel,
		confirmationCode: booking.confirmationCode ?? demoCode('CONF', bookingIdText, booking.createdAt),
		invoiceNumber: booking.invoiceNumber ?? demoCode('INV', bookingIdText),
		receiptNumber: unpriced ? undefined : booking.receiptNumber ?? demoCode('REC', bookingIdText)
	}, {
		actor: input.actor, kind: 'payment_recorded', effectiveAt,
		...(input.note ? { reason: input.note } : {}),
		details: {
			paymentId, origin: input.origin, method: input.method, amount, ...(input.orderId ? { orderId: input.orderId } : {})
		}
	}, { tell: notify });

	await keepStayPayment(ctx, paymentId);
	if (notify && !unpriced) await queueBookingEmails(ctx, booking);
	return { booking: updated, paymentId };
}

export async function markBookingPaid(ctx: MutationCtx, bookingId: Id<'bookings'>, paymentMethod: string, options: Partial<Omit<StayPaymentInput, 'paymentLabel'>> = {}) {
	const origin = options.origin ?? (paymentMethod === 'admin' ? 'manual' : paymentMethod === 'pos' ? 'pos' : 'online');
	if (origin === 'online') {
		const booking = await ctx.db.get(bookingId);
		if (booking?.paymentStatus === 'paid') return booking;
	}
	const method = options.method ?? (origin === 'manual' ? 'unrecorded' : origin === 'pos' ? 'order' : paymentMethod === 'stripe' ? 'stripe' : 'provider');
	const { booking } = await recordStayPayment(ctx, bookingId, {
		...options, origin, method, actor: options.actor ?? `system:${paymentMethod}`, paymentLabel: paymentMethod
	});
	return booking;
}

/** Tells the guest their stay is cancelled: `booking` is the stay as it was before. `wait`: how long that stays unsent, while whoever cancelled can still take it back. */
export async function queueCancellationEmail(ctx: MutationCtx, booking: Doc<'bookings'>, wait = 0) {
	if (booking.status === 'cancelled' || booking.cancellationEmailQueuedAt) return;
	const told = await notifyStay(ctx, booking._id, 'cancelled', { wait });
	if (!told && !booking.guestEmail?.trim()) return;
	await ctx.db.patch(booking._id, { cancellationEmailQueuedAt: Date.now() });
	if (told) return;
	if (wait) await queueLifecycleGuestEmail(ctx, booking._id, 'cancellation', wait);
	else await ctx.scheduler.runAfter(0, internal.bookings.emails.sendCancellation, { bookingId: booking._id });
}

export const SEARCH_SCAN_LIMIT = 1000;

function bookingRow(booking: Doc<'bookings'>) {
	return {
		_id: booking._id,
		propertyId: booking.propertyId,
		guestName: booking.guestName,
		guestPhone: booking.guestPhone,
		guestEmail: booking.guestEmail,
		checkIn: booking.checkIn,
		checkOut: booking.checkOut,
		guests: booking.guests,
		nights: booking.nights,
		total: booking.total,
		owed: stayMoney(booking).owed,
		promotion: booking.promotion,
		...(booking.rangeOffer ? { rangeOffer: booking.rangeOffer } : {}),
		...(booking.rangeFinal ? { rangeFinal: booking.rangeFinal } : {}),
		currency: booking.currency,
		status: booking.status,
		paymentStatus: booking.paymentStatus,
		paymentMethod: booking.paymentMethod,
		// Preserve gross payments and refund facts so previews use the same balance as writes.
		amountPaid: booking.amountPaid,
		amountRefunded: booking.amountRefunded,
		...(booking.providerRefundWaived !== undefined ? { providerRefundWaived: booking.providerRefundWaived } : {}),
		source: booking.source ?? 'web',
		/** The site this guest booked and pays the villa on. */
		...(paidOnSite(booking) ? { paidOn: paidOnSite(booking) } : {}),
		chatSessionId: booking.chatSessionId,
		confirmationCode: booking.confirmationCode,
		createdAt: booking.createdAt,
		/** Send it back with a correction so a change made meanwhile is not overwritten. */
		revision: bookingRevision(booking),
		...(booking.stayStatus ? { stayStatus: booking.stayStatus } : {}),
		/** Cancelled because the guest never came. */
		...(booking.noShow ? { noShow: true } : {}),
		...(booking.stillComingOn ? { stillComingOn: booking.stillComingOn } : {}),
		/** An unpaid online booking keeps its nights until then. `payingUntil`: the guest really started a payment, open until then. */
		heldUntil: unpaidHoldUntil(booking),
		payingUntil: checkoutExpiresAt(booking) || null,
		/** "Book spa" from a stay starts in its language. */
		...(booking.guestLocale ? { guestLocale: booking.guestLocale } : {})
	};
}

export type AdminBooking = ReturnType<typeof bookingRow> & { contactHidden?: true };

/** `contact` false: for someone with their own list who may not see how to reach this guest. */
export const toAdminBooking = (booking: Doc<'bookings'>, contact = true): AdminBooking => contact ? bookingRow(booking) : withoutGuestContact(bookingRow(booking));

/** The calendar asks for at most ~6 weeks; this leaves room without letting one call read a year. */
export const MAX_CALENDAR_DAYS = 62;

/** The calendar shows at most this many villas; a 101st makes the view incomplete. */
export const MAX_CALENDAR_VILLAS = 100;

export const MAX_GUEST_SUGGESTIONS = 5;

/** `stays` counts the matching bookings this lookup read (exact matches plus recent ones), not a lifetime total. */
export type GuestSuggestion = { guestName: string; guestPhone: string; guestEmail?: string; stays: number; lastCheckIn: string };

export const priceOverrideInput = v.object({ total: v.number(), reason: v.string() });

export const refundInput = {
	amount: v.number(),
	currency: v.string(),
	method: refundMethod,
	reason: v.string(),
	idempotencyKey: v.string(),
	/** Business date the money was given back; defaults to now. */
	effectiveAt: v.optional(v.number()),

	paymentId: v.optional(v.id('bookingPayments')),
	orderId: v.optional(v.id('orders')),
};

export async function loadBooking(ctx: QueryCtx | MutationCtx, bookingId: Id<'bookings'>) {
	const booking = await ctx.db.get(bookingId);
	if (!booking) refuse('not_found', 'Booking not found');
	return booking;
}

/** Staff's own notes on a stay; none when empty. */
export function cleanNotes(value: string): string | undefined {
	const notes = value.trim();
	if (notes.length > 2000) refuse('refused', 'Notes are limited to 2,000 characters.');
	return notes || undefined;
}

/** Confirms a pending stay without payment (pay later / on arrival) and holds its nights. */
export async function confirmStay(ctx: MutationCtx, booking: Doc<'bookings'>, actor: string, notifyGuest: boolean | undefined) {
	if (booking.status !== 'pending') return;
	if (booking.rangeOffer) refuse('refused', 'Collect the reviewed stay deposit before confirming.');
	await blockBookingDates(ctx, booking, booking._id);
	const notify = resolveNotify(notifyGuest, booking);
	await writeBooking(ctx, booking, {
		status: 'confirmed',
		confirmationCode: booking.confirmationCode ?? demoCode('CONF', booking._id as string, booking.createdAt)
	}, { actor, kind: 'confirmed', details: { notifiedGuest: notify } });
	if (notify) await queueBookingEmails(ctx, booking);
}

/**
 * An archived villa is accepted only to record a stay that started in the past, with a reason
 * that is logged. Returns the cleaned reason, or undefined for an active villa.
 */
export function archivedVillaBlocker(property: Pick<Doc<'properties'>, 'status'> | null, checkIn: string) {
	if (property?.status === 'active') return null;
	if (property?.status !== 'archived') return 'unavailable';
	return checkIn >= resortTodayIso() ? 'archived' : null;
}

export function archivedVillaPolicy(property: Doc<'properties'>, checkIn: string, archivedVillaReason: string | undefined, requireReason = true) {
	if (property.status === 'active') return undefined;
	const blocker = archivedVillaBlocker(property, checkIn);
	if (blocker === 'unavailable') refuse('refused', PROPERTY_UNAVAILABLE);
	if (blocker === 'archived') refuse('refused', 'Archived villas can only be used to record stays that started in the past.');
	const reason = cleanReason(archivedVillaReason, 'Reason for using an archived villa', false);
	if (!reason && requireReason) refuse('refused', 'This villa is archived. Give a reason to record a past stay in it.');
	assertBookableProperty(property, { allowArchivedProperty: true });
	return reason;
}

/** Fewer nights in the same villa and on the same days: nothing new is booked, so what the villa asks of new nights by now does not count. */
export const isShorterStay = (booking: Pick<Doc<'bookings'>, 'propertyId' | 'checkIn' | 'checkOut'>, stay: { propertyId: Id<'properties'>; checkIn: string; checkOut: string }) =>
	stay.propertyId === booking.propertyId && stay.checkIn >= booking.checkIn && stay.checkOut <= booking.checkOut && (stay.checkIn > booking.checkIn || stay.checkOut < booking.checkOut);

/** `archivedVillaPolicy` for a shorter stay: only the reason, whatever day it began. */
export function shorterStayReason(property: Doc<'properties'>, reason: string | undefined) {
	if (property.status === 'active') return undefined;
	const cleaned = cleanReason(reason, 'Reason for using an archived villa', false);
	if (!cleaned) refuse('refused', 'This villa is archived. Give a reason to change this stay.');
	return cleaned;
}

export function cleanPriceOverride(input: { total: number; reason: string }) {
	assertStayPrice(input.total);
	return { total: input.total, reason: cleanReason(input.reason, 'Reason for the custom price')! };
}

export function assertBookingEditable(booking: Doc<'bookings'>) {
	if (booking.status === 'cancelled') refuse('refused', 'Cancelled bookings are read-only. Reopen it first.');
	if (checkoutExpiresAt(booking) > Date.now()) {
		refuse('refused', 'The guest has a Stripe checkout open. Wait for it to finish or expire before editing.');
	}
	if (booking.activeTransferCheckId) throw new ConvexError(TRANSFER_CHECK_OPEN);
}

/** One read-only policy for preview and save, including override reset and frozen coupon rules. */
export async function planBookingEditPricing(
	ctx: QueryCtx | MutationCtx,
	booking: Doc<'bookings'>,
	property: Doc<'properties'>,
	stay: { checkIn: string; checkOut: string; nights: number },
	priceOverride: null | { total: number; reason: string } | undefined,
	actor: string,
	/** A guest who leaves early: the price a price-range stay then has (planRangeEnd), left out for a quote. */
	leaving?: { total?: number }
) {
	const { nights } = stay;
	const stayChanged = property._id !== booking.propertyId || stay.checkIn !== booking.checkIn || stay.checkOut !== booking.checkOut;
	const shorter = isShorterStay(booking, { ...stay, propertyId: property._id });
	if (booking.rangeOffer && leaving) {
		const { slept, pricing, coupon } = await planRangeEnd(ctx, booking, booking.rangeOffer, stay, leaving.total, actor);
		return { pricing, priceReason: undefined, couponQuote: coupon, nightGroups: undefined, addedNights: 0, slept };
	}
	if (booking.rangeOffer && (stayChanged || priceOverride !== undefined)) {
		if (property._id !== booking.propertyId || priceOverride !== undefined) {
			throw new ConvexError('A reviewed ranged stay can be re-dated at its original villa and pricing terms.');
		}
		const rangeOffer = booking.rangeReview || booking.amountPaid > 0
			? reviseStayRangeOffer(booking.rangeOffer, stay)
			: await currentStayRangeOffer(ctx, property, stay, booking.rangeOffer.couponCode);
		if (!rangeOffer) throw new ConvexError('Start a new booking to change to a fixed rate.');
		const pricing: BookingPatch = {
			rangeOffer, rangeReview: undefined, rangeFinal: undefined, paymentStatus: 'pending',
			subtotal: 0, discountAmount: 0, total: 0, paidAt: undefined, receiptNumber: undefined, providerRefundWaived: undefined,
		};
		return { pricing, priceReason: 'Revised stay dates require a new guest review', couponQuote: null, nightGroups: undefined, addedNights: 0, slept: undefined };
	}
	// The villa is paid on another site: other dates or another villa cost nothing here for as many nights as it had. More
	// nights than that are sold by us, as for anybody.
	const paidThere = paidOnSite(booking) ? nightsBetween(booking.siteStay!.start, booking.siteStay!.end) : 0;
	if (paidThere && priceOverride === null && booking.priceOverride) {
		const quote = calculateDirectQuote(property, nights - paidThere);
		const nightGroups: NightPrice[] | undefined = nights > paidThere
			? [{ nights: paidThere, subtotal: 0, discount: 0 }, { nights: nights - paidThere, subtotal: quote.subtotal, discount: quote.discountAmount }] : undefined;
		return { pricing: { subtotal: quote.subtotal, discountAmount: quote.discountAmount, total: quote.directTotal, currency: quote.currency, priceOverride: undefined, nightPrices: nightGroups }, priceReason: 'Back to what the site was paid', couponQuote: null, nightGroups, addedNights: 0, slept: undefined };
	}
	if (paidThere && priceOverride === undefined && !booking.priceOverride && booking.total === 0 && nights <= Math.max(paidThere, booking.nights)) {
		return { pricing: {}, priceReason: undefined, couponQuote: null, nightGroups: undefined, addedNights: 0, slept: undefined };
	}
	if (property.rangedPrice && priceOverride === null && booking.priceOverride) {
		throw new ConvexError('This villa now has ranged pricing. Create a new booking to use the villa rate.');
	}
	if (stayChanged && !shorter && property.rangedPrice) throw new ConvexError('Create a new booking to move a fixed stay to a villa with ranged pricing.');
	// Price: on a stay change the nights already booked keep theirs (another villa has its own), a custom price, or back to the villa rate.
	let pricing: BookingPatch = {};
	let nightGroups: NightPrice[] | undefined;
	let addedNights = 0;
	let priceReason: string | undefined;
	const existing = booking.priceOverride;
	if (priceOverride === undefined || (priceOverride === null && !existing)) {
		if (stayChanged && existing) {
			refuse('refused', 'This booking has a custom price. Enter the price for the new stay, or go back to the villa rate.');
		}
		if (stayChanged && (property._id === booking.propertyId || paidThere) && (shorter || property.currency === booking.currency)) {
			const kept = keepBookedNights(booking, property, nights);
			nightGroups = kept.groups;
			addedNights = kept.added;
			pricing = { subtotal: kept.subtotal, discountAmount: kept.discount, total: kept.subtotal - kept.discount, currency: booking.currency };
		} else if (stayChanged) {
			const quote = calculateDirectQuote(property, nights);
			pricing = { subtotal: quote.subtotal, discountAmount: quote.discountAmount, total: quote.directTotal, currency: quote.currency };
		}
	} else if (priceOverride === null) {
		const quote = calculateDirectQuote(property, nights);
		pricing = { subtotal: quote.subtotal, discountAmount: quote.discountAmount, total: quote.directTotal, currency: quote.currency, priceOverride: undefined };
		priceReason = 'Back to the villa rate';
	} else {
		const custom = cleanPriceOverride(priceOverride);
		const unchanged = !stayChanged && existing?.total === custom.total && existing.reason === custom.reason;
		if (!unchanged) {
			// What the booked nights cost without the custom price.
			const kept = shorter ? keepBookedNights({ ...booking, total: booking.subtotal - booking.discountAmount }, property, nights) : null;
			const quote = kept ? { subtotal: kept.subtotal, discountAmount: kept.discount, directTotal: kept.subtotal - kept.discount, currency: booking.currency } : calculateDirectQuote(property, nights);
			pricing = {
				subtotal: quote.subtotal, discountAmount: quote.discountAmount, total: custom.total, currency: quote.currency,
				priceOverride: { total: custom.total, quotedTotal: quote.directTotal, reason: custom.reason, by: actor, at: Date.now() }
			};
			priceReason = custom.reason;
		}
	}

	const resetPrice = priceOverride === null && existing !== undefined;
	const couponQuote = booking.promotion && !pricing.priceOverride && (!existing || resetPrice) && (stayChanged || resetPrice)
		? await quoteCouponBooking(ctx, booking, nightGroups ? { ...property, currency: booking.currency } : property, stay, nightGroups && { subtotal: pricing.subtotal!, added: addedNights }) : null;
	if (couponQuote) pricing = { ...pricing, ...couponQuote.pricing };
	if (nightGroups && couponQuote) nightGroups = spreadDiscount(nightGroups, couponQuote.pricing.discountAmount!);
	// Kept only while the nights have different prices; every other new price is one price for all nights.
	if (pricing.total !== undefined) pricing = { ...pricing, nightPrices: nightGroups && nightGroups.length > 1 ? nightGroups : undefined };
	// Guard the currency actually being written, including custom prices and override resets.
	if (pricing.currency !== undefined && pricing.currency !== booking.currency && (booking.paymentStatus === 'paid' || stayMoney(booking).gross > 0)) {
		refuse('refused', 'Paid bookings cannot move to a villa with a different currency.');
	}
	return { pricing, priceReason, couponQuote, nightGroups, addedNights, slept: undefined };
}

/** Refuses a save whose price isn't the one staff reviewed (rates, coupon or currency moved meanwhile). */
export function assertReviewedPrice(expected: { total: number; currency: string }, saved: { total: number; currency: string }) {
	if (expected.total === saved.total && expected.currency === saved.currency) return;
	const money = (p: { total: number; currency: string }) => `${p.currency} ${satangToBaht(p.total).toLocaleString('en-US')}`;
	refuse('refused', `The price changed to ${money(saved)} since you reviewed ${money(expected)}. Check the new price and save again.`);
}

/** Why a booking can't be deleted, or null. Anything that involved money must be cancelled instead. */
export function deleteBlocker(booking: Doc<'bookings'>, now: number): string | null {
	if (booking.stayStatus) return 'This stay has an operational history.';
	const touchedMoney =
		booking.paymentStatus === 'paid' ||
		booking.paymentStatus === 'refunded' ||
		booking.paidAt !== undefined ||
		booking.stripePaymentIntentId !== undefined ||
		(booking.amountPaid ?? 0) > 0 ||
		(booking.amountRefunded ?? 0) > 0;
	if ((booking.status !== 'pending' && booking.status !== 'cancelled') || touchedMoney) {
		return 'Only unpaid pending or cancelled bookings can be deleted.';
	}
	if (checkoutExpiresAt(booking) > now) {
		return 'The guest has a Stripe checkout open. Wait for it to expire before deleting.';
	}
	if (booking.activeTransferCheckId) return TRANSFER_CHECK_OPEN;
	return null;
}

// Withdraw guests explicitly before moving or deleting the stay.
export async function bookingHasStayingGuests(ctx: QueryCtx, booking: Doc<'bookings'>) {
  const rows = await ctx.db.query('stayingGuests').withIndex('by_bookingId_and_propertyId', q => q
    .eq('bookingId', booking._id).eq('propertyId', booking.propertyId)).take(200);
  return rows.some(row => row.status !== 'removed');
}

/** Retained operational or financial references block deletion. */
export async function recordsBlocker(ctx: MutationCtx, booking: Doc<'bookings'>): Promise<string | null> {
	const [payment, refund, hasStayingGuests] = await Promise.all([
		ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', (q) => q.eq('bookingId', booking._id)).first(),
		ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', (q) => q.eq('bookingId', booking._id)).first(),
		bookingHasStayingGuests(ctx, booking),
	]);
	if (hasStayingGuests) return 'Remove the staying guests before deleting this booking.';
	if (payment || refund) return 'This booking has payment records. Cancel it instead of deleting it.';
	return await orderDeleteBlocker(ctx, booking._id);
}

/**
 * Deletes the booking and releases its nights. Its last state is kept in the booking history
 * (recordChanges) and each appointment unlinked from it gets an `appointment` history row, so the
 * removal is traceable. The appointments themselves are kept.
 */
export async function deleteBookingRecord(ctx: MutationCtx, booking: Doc<'bookings'>, actor: string) {
	await removeGuestEmails(ctx, booking._id);
	await removeNotifications(ctx, 'stay', booking._id);
	if (booking.promotion) await writeBooking(ctx, booking, { status: 'cancelled' }, { actor, kind: 'cancelled', reason: 'Booking deleted' });
	await releaseBookingDates(ctx, booking);
	const session = booking.chatSessionId ? await ctx.db.get(booking.chatSessionId) : null;
	if (session?.pendingBookingQuote?.bookingId === booking._id) {
		await ctx.db.patch(session._id, { pendingBookingQuote: undefined });
	}
	if (session?.pendingCancellation?.bookingId === booking._id) {
		await ctx.db.patch(session._id, { pendingCancellation: undefined });
	}
	const appointments = await ctx.db
		.query('appointments')
		.withIndex('by_booking', (q) => q.eq('bookingId', booking._id))
		.take(51);
	if (appointments.length > 50) refuse('refused', 'This booking has more than 50 service appointments. Remove some before deleting it.');
	for (const appointment of appointments) {
		await ctx.db.patch(appointment._id, { bookingId: undefined });
		await appendRecordHistory(ctx, {
			entityType: 'appointment', entityId: appointment._id, actor, kind: 'booking_unlinked',
			reason: 'Its booking was deleted', before: { bookingId: booking._id }, after: { bookingId: null }
		});
	}
	// The empty order created with the booking goes with it (recordsBlocker refused any used order).
	await deletePlaceholderOrders(ctx, booking._id);
	await appendBookingHistory(ctx, booking._id, {
		actor, kind: 'deleted',
		before: { ...bookingSnapshot(booking), unlinkedAppointments: appointments.map((a) => a._id) }
	});
	await ctx.db.delete(booking._id);
	if (booking.customerId) await schedulePointsSource(ctx, `stay:${booking._id}`);
}

export const DAY_MS = 86_400_000;

export const CLEANUP_SCAN_LIMIT = 500;

export const MAX_BATCH_DELETE = 100;

// Host date blocks (owner stay, maintenance). `end` is exclusive: the first free night.

export const dateBlockArgs = {
	propertyId: v.id('properties'),
	start: v.string(),
	end: v.string(),
	reason: v.string()
};

export const MAX_BLOCKED_NIGHTS_PER_CALL = 1500;

export function dateBlockSnapshot(row: { propertyId: Id<'properties'>; start: string; end: string; reason: string }) {
	return { propertyId: row.propertyId, start: row.start, end: row.end, reason: row.reason };
}

export function assertDateBlockUnchanged(row: ReturnType<typeof dateBlockSnapshot>, expected?: ReturnType<typeof dateBlockSnapshot>) {
	if (expected && Object.keys(expected).some(key => row[key as keyof typeof row] !== expected[key as keyof typeof expected]))
		refuse('refused', 'This block changed. Reopen it and review the latest dates before saving.');
}

export function blockReason(value: string) {
	const reason = value.trim();
	if (!reason) refuse('refused', 'Add a reason for the block.');
	if (reason.length > 200) refuse('refused', 'Keep the reason under 200 characters.');
	return reason;
}

export async function validateDateBlock(
	ctx: MutationCtx,
	args: { propertyId: Id<'properties'>; start: string; end: string; reason: string },
	{ rowsCheckedOnWrite = false } = {}
) {
	if (!(await ctx.db.get(args.propertyId))) refuse('not_found', 'Property not found');
	assertStayDates(args.start, args.end, { allowPastCheckIn: true });
	const reason = blockReason(args.reason);
	// An edit leaves the night check to writeDateBlockRows, which lets it keep nights it held.
	if (rowsCheckedOnWrite) await assertNoBookingOverlap(ctx, args.propertyId, args.start, args.end);
	else await assertStayFree(ctx, args.propertyId, args.start, args.end);
	return reason;
}

/**
 * Why an appointment on `appointmentDate` (resort date) can't be attached to this stay, or null. An attached
 * appointment shares the stay's checkout order; attaching never charges anything by itself.
 */
export function stayAttachProblem(booking: Doc<'bookings'> | null, appointmentDate: string): string | null {
	if (!booking) return 'That stay no longer exists. Choose another stay or book without one.';
	if (booking.status === 'cancelled') return 'That stay is cancelled. Choose another stay or book without one.';
	if (appointmentDate < booking.checkIn || appointmentDate > booking.checkOut) {
		return `That stay runs ${booking.checkIn} to ${booking.checkOut}; the appointment must fall within it.`;
	}
	return null;
}
