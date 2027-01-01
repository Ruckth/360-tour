import { bookedThroughName } from '../shared/bookedThrough';
import { paidOnSite } from '../shared/siteGuest';
import { acceptedTermsInput, bookingsCreateResult, bookingsGetBookingTermsResult, bookingsGetByIdResult, bookingsGetConfirmProposalResult, bookingsGetConfirmProposalStatusResult, bookingsConfirmProposalResult } from './validators';
import { acceptedTermsSnapshot, bookingTermsForPolicy, currentBookingTerms, recordFirstTermsAcceptance, stayBookingTerms, stayPolicyText, type TermsAcceptance } from './private/bookingTerms';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { internalMutation, internalQuery, publicMutation, publicQuery, requireAdmin } from '../auth/model';
import { flags } from '../lib/env';
import { releaseBookingDates } from './private/availabilityWrites';
import { stayMoney } from '../shared/stayMoney';
import { writeBooking } from './private/money';
import { bookingsByPhone } from './private/bookingPhone';
import { createBookingRecord, guestStayRefusal, loadProperty, quoteBookableStay, type BookingSource } from './private/bookingWrites';
import { activeGuestCoupon, assertGuestSuppliedCoupon, couponSnapshotIdentity, quoteChatStay } from './private/chatCoupon';
import type { ChatCouponSnapshot } from '../shared/chatCouponTypes';
import { assertChatWriteAllowed } from '../messaging/model';
import { guestDetailFields, hasWhatsappYes, saidYes } from '../notifications/model';
import { invalidatedServiceListPatch } from '../shared/serviceChatContact';
import { assertSameProposal } from '../shared/chatWriteGuard';
import { demoCode, signProposal, verifyProposal } from '../shared/codes';
import { randomSecret, sha256 } from '../shared/displayTokens';
import { cleanCapture, marketingCaptureValidator, type MarketingCapture } from '../shared/marketingAttribution';
import { normalizeCouponCode } from '../shared/offers';
import { enforceRateLimit } from '../messaging/model';
import { checkoutExpiresAt } from '../shared/siteSettings';
import { holdLapsed, holdsMoney, ownHoldUntil } from '../shared/stayHold';
import { getEffectiveSettings, getGuestPolicy } from '../settings/model';
import { guestPolicyFrom, stayTerms } from '../shared/guestPolicy';
import { assertValidEmail } from '../shared/validation';
import { currentClaim, durableToolValidator, durableTurnValidator, startDurablePreparation, withDurableTool } from '../messaging/model';
import { queueCancellationEmail } from './private/stays';
import { guestAmountOwed, guestPayment, guestPayState, holdExpired } from './private/guestPay';
import { activeCheck } from './private/transferCheck';
import { stayCalendar } from './private/tripAccess';
import { refuse } from '../shared/refuse';
import { canonicalPhone } from '../shared/phone';
import { linkedGuest } from '../pos/model';

function assertBookingAccess(
	booking: Doc<'bookings'>,
	accessToken: string | undefined
): void {
	if (!booking.accessToken || accessToken !== booking.accessToken) {
		// ConvexError keeps this refusal (same message) distinguishable from outages in production.
		throw new ConvexError('Booking access denied');
	}
}

function toPublicBooking(booking: Doc<'bookings'>) {
	return {
		_id: booking._id,
		checkIn: booking.checkIn,
		checkOut: booking.checkOut,
		guests: booking.guests,
		nights: booking.nights,
		subtotal: booking.subtotal,
		discountAmount: booking.discountAmount,
		customPrice: booking.priceOverride !== undefined,
		// Guests see the code and amount only, never internal coupon or ledger ids.
		promotion: booking.priceOverride === undefined && booking.promotion ? {
			code: booking.promotion.code, couponVersion: booking.promotion.couponVersion, discount: booking.promotion.discount,
			// The inviter's first name only, for "Invited by Mali" on the stay pass.
			...(flags.guestInvites() && booking.promotion.invite ? { invitedBy: booking.promotion.invite.firstName } : {}),
		} : undefined,
		total: booking.total,
		currency: booking.currency,
		paymentStatus: booking.paymentStatus,
		status: booking.status,
		confirmationCode: booking.confirmationCode,
		invoiceNumber: booking.invoiceNumber,
		receiptNumber: booking.receiptNumber
	};
}

// A recovery credential is a temporary capability held only by the submitting browser tab.
async function guestRetryKey(credential: string) {
 if (!/^[a-zA-Z0-9_-]{43}$/.test(credential)) throw new ConvexError('Invalid booking recovery credential');
 return `guest:${await sha256(credential)}`;
}

async function recoverGuestStay(ctx: QueryCtx, attempt: Doc<'bookingCreateAttempts'>) {
 if (attempt.actor !== 'guest:web' || Date.now() >= attempt.recordedAt + 86_400_000) return null;
 const booking = await ctx.db.get(attempt.bookingId);
 if (!booking?.accessToken || guestPayState(booking, Date.now()) !== 'payable') return null;
 return { bookingId: booking._id, accessToken: booking.accessToken, quotedTotal: attempt.quotedTotal };
}

export const resumeGuestBooking = publicMutation({
 reason: 'A private high-entropy retry credential recovers only its own payable web booking within 24 hours.',
 args: { credential: v.string() },
 returns: v.union(v.null(), v.literal('closed'), bookingsCreateResult),
 handler: async (ctx, { credential }) => {
  const key = await guestRetryKey(credential);
  const attempt = await ctx.db.query('bookingCreateAttempts').withIndex('by_key', q => q.eq('key', key)).unique();
  return attempt ? await recoverGuestStay(ctx, attempt) ?? 'closed' as const : null;
 },
});

export const create = publicMutation({
  returns: bookingsCreateResult,
  reason: "Anonymous booking form; validated contact details and booking rate limits.",
	args: {
		retryCredential: v.optional(v.string()),
		/** Price displayed on the submission that created the hold; used only for the pay-page comparison. */
		quotedTotal: v.optional(v.number()),
		propertySlug: v.string(),
		guestName: v.string(),
		guestEmail: v.string(),
		guestPhone: v.string(),
		checkIn: v.string(),
		checkOut: v.string(),
		guests: v.number(),
		/** Release 2: optional coupon. Throws ConvexError { code: 'coupon_unavailable', message, problem? } when it can't be used now. */
		couponCode: v.optional(v.string()),
		/**
		 * `link` when the browser pre-filled the code from a friend's invite link, so the
		 * invite claims as a link; typed otherwise. Untrusted: under the default order it
		 * can only lower the invite's claim.
		 */
		couponVia: v.optional(v.union(v.literal('link'), v.literal('typed'))),
		/** Release 3a: the link this tab arrived through and, after consent, the visitor key. Untrusted. */
		marketing: v.optional(marketingCaptureValidator),
		/** The terms version the form showed and the guest agreed to; without it nothing is recorded. */
		acceptedTerms: v.optional(acceptedTermsInput),
		/**
		 * The guest policy revision (Settings `policyRevision`: hold minutes, times, cancellation text) the
		 * form showed when the guest agreed. When sent, the stay is written only under that same revision;
		 * otherwise `policy_changed`. Older pages send none and are not checked.
		 */
		policyRevision: v.optional(v.number()),
		/** The browser's zone and the WhatsApp tick. Older pages send neither. */
		guestTimeZone: v.optional(v.string()),
		whatsappUpdates: v.optional(v.boolean())
	},
	handler: async (ctx, { acceptedTerms, policyRevision, retryCredential, quotedTotal, ...args }) => {
    if (quotedTotal !== undefined && (!Number.isSafeInteger(quotedTotal) || quotedTotal < 0)) throw new ConvexError('Invalid displayed price.');
    const key = retryCredential === undefined ? undefined : await guestRetryKey(retryCredential);
    // Attribution is captured at first submission. Only material reservation inputs identify a retry.
    const fingerprint = key ? await sha256(JSON.stringify([args.propertySlug, args.checkIn, args.checkOut, args.guests,
      args.guestName.trim(), args.guestPhone.trim(), args.guestEmail.trim().toLowerCase(), normalizeCouponCode(args.couponCode ?? ''),
      acceptedTerms?.version, acceptedTerms?.locale])) : '';
    if (key) {
      const previous = await ctx.db.query('bookingCreateAttempts').withIndex('by_key', q => q.eq('key', key)).unique();
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new ConvexError('This booking was already sent with other details. Reload the page and start again.');
        const restored = await recoverGuestStay(ctx, previous);
        if (!restored) throw new ConvexError('This reservation is no longer payable.');
        return restored;
      }
    }
		assertValidEmail(args.guestEmail);
		// Villa budgets; chat service bookings count under their own keys (services/serviceBookings).
		const { guestBookingsPerHour, siteBookingsPerHour } = (await getEffectiveSettings(ctx)).bookingRules;
		await enforceRateLimit(ctx, `booking-email:${args.guestEmail.trim().toLowerCase()}`, guestBookingsPerHour, 60 * 60 * 1000);
		// One budget per number however it is typed ("081 234 5678", "+66812345678").
		await enforceRateLimit(ctx, `booking-phone:${canonicalPhone(args.guestPhone) ?? args.guestPhone.trim()}`, guestBookingsPerHour, 60 * 60 * 1000);
		await enforceRateLimit(ctx, 'booking:global', siteBookingsPerHour, 60 * 60 * 1000);
		const termsAcceptance = await acceptedTermsSnapshot(ctx, acceptedTerms, 'booking_form');
		// The terms version covers the cancellation text; the revision also covers the hold and times.
		if (policyRevision !== undefined && policyRevision !== (await getGuestPolicy(ctx)).policyRevision) {
			throw new ConvexError({ code: 'policy_changed', message: 'The booking terms changed. Review them and agree again.' });
		}
		// A signed-in guest's linked record is who they are for invite offers.
		const identity = args.couponCode ? await ctx.auth.getUserIdentity() : null;
		const guest = identity ? await linkedGuest({ ...ctx, identity }) : null;
		try {
			const result = await createBookingRecord(ctx, { ...args, source: 'web', termsAcceptance, ...(guest ? { guestCustomerId: guest.customer._id } : {}) });
      if (key) await ctx.db.insert('bookingCreateAttempts', { key, actor: 'guest:web', bookingId: result.bookingId, fingerprint, recordedAt: Date.now(), quotedTotal });
      return { ...result, quotedTotal };
		} catch (error) {
			// Expected refusals (dates taken, booking rules) carry a code the form can explain.
			throw guestStayRefusal(error) ?? error;
		}
	}
});

/** The booking terms version and cancellation policy the booking form shows before the guest agrees. */
export const getBookingTerms = publicQuery({
  returns: bookingsGetBookingTermsResult,
  reason: "Anonymous booking form; the public cancellation policy and the terms version it agrees to.",
	args: {},
	handler: async (ctx) => await currentBookingTerms(ctx)
});

export const getById = publicQuery({
  returns: bookingsGetByIdResult,
  reason: "Booking capability token or operations identity; handler checks the specific booking.",
	// A string, so a malformed link id is a plain "not found" instead of a validator error.
	args: { id: v.string(), accessToken: v.optional(v.string()) },
	handler: async (ctx, args) => {
		const id = ctx.db.normalizeId('bookings', args.id);
		const booking = id ? await ctx.db.get(id) : null;
		if (!booking) return null;
		if (args.accessToken) assertBookingAccess(booking, args.accessToken);
		else await requireAdmin(ctx);
		// Read only after access is established, so an unauthorized link learns nothing about the stay.
		const property = await ctx.db.get(booking.propertyId);
		// eslint-disable-next-line convex-queries/no-clock -- payment state: an unpaid hold past its deadline can no longer be paid
		const { rangeOffer, payState, amountDue } = await guestPayment(ctx, booking, property, Date.now());
		// An open bank transfer check keeps the dates; a sent one until staff answer, so there is no time to name (bookings/transferChecks.ts).
		const transfer = await activeCheck(ctx, booking);
		const heldUntil = ownHoldUntil(booking);
		const holdExpiresAt = payState === 'payable' && heldUntil !== null && transfer?.state !== 'submitted' ? Math.max(heldUntil, transfer?.dueAt ?? 0) : undefined;
		const pendingTerms = args.accessToken && payState === 'payable'
      ? rangeOffer && !booking.rangeFinal && booking.termsAcceptance?.version !== rangeOffer.termsVersion
        ? { version: rangeOffer.termsVersion, cancellationPolicy: rangeOffer.cancellationPolicy }
        : !booking.termsAcceptance ? await stayBookingTerms(ctx, booking) : undefined
      : undefined;
		const depositLimit = 20;
		const deposits = booking.rangeOffer ? await ctx.db.query('bookingPayments')
			.withIndex('by_bookingId_and_priceStage_and_status', q => q
				.eq('bookingId', booking._id).eq('priceStage', 'deposit').eq('status', 'recorded'))
			.take(depositLimit + 1) : undefined;
		const rangeDeposits = deposits?.slice(0, depositLimit).map(({ _id, amount, currency, depositOffer }) => ({
			id: _id, amount, currency, offer: depositOffer,
		}));
		// `terms`: the cancellation terms this stay keeps (W11); never today's Settings presented as the guest's.
		// `paymentProcessing`: Stripe is still confirming a payment (W1a-2 Thai QR); the success page says so.
		// The times, calendar identity and `amountPaid` (net of refunds) fill the success page's stay pass.
		return { ...toPublicBooking(booking), ...await stayCalendar(ctx, booking), amountPaid: stayMoney(booking).net, ...(booking.stripeCheckoutProcessingAt ? { paymentProcessing: true } : {}), pendingTerms, terms: stayTerms(booking), rangeDeposits,
      rangeDepositsTruncated: deposits ? deposits.length > depositLimit : undefined, propertyName: rangeOffer?.propertyName ?? property?.name, payState,
      amountDue, holdExpiresAt,
      rangeOffer, rangeFinal: booking.rangeFinal ? { rate: booking.rangeFinal.rate, condition: booking.rangeFinal.condition,
        ...(booking.rangeFinal.couponNotUsed ? { couponCode: booking.rangeOffer?.couponCode, couponNotUsed: booking.rangeFinal.couponNotUsed } : {}) } : undefined,
      rangeRevision: rangeOffer ? booking.revision ?? 0 : undefined, netPaid: rangeOffer ? stayMoney(booking).net : undefined };

	}
});

// --- AI chat booking (prepare → confirm in chat or pay page) ---

const chatSourceByChannel: Record<Doc<'conversations'>['channel'], BookingSource> = {
	web: 'web',
	whatsapp: 'whatsapp',
	facebook: 'messenger',
	line: 'line',
	instagram: 'instagram',
	// Staff-owned channels never run AI turns; a staff booking from them is manual.
	email: 'admin',
	sms: 'admin'
};

async function loadChatSession(ctx: QueryCtx | MutationCtx, sessionId: Id<'conversations'>) {
	const session = await ctx.db.get(sessionId);
	if (!session) refuse('not_found', 'Session not found');
	return session;
}

/** Whether the next message in this chat should be routed to the AI booking flow. */
export const touchChatBookingFlow = internalMutation({
	args: { durableTurn: v.optional(durableTurnValidator), sessionId: v.id('conversations') },
	handler: async (ctx, args) => {
    if (args.durableTurn) {
      const event = await currentClaim(ctx, args.durableTurn.eventId, args.durableTurn.claimToken);
      if (event.sessionId !== args.sessionId) throw new Error('Turn conversation mismatch'); // invariant-only: AI turn plumbing
    }
		await ctx.db.patch(args.sessionId, { bookingFlowAt: Date.now() });
	}
});

/** Invalidate the old draft even when a replacement tool call later fails parsing or validation. */
export const invalidateChatProposal = internalMutation({
	args: { durableTool: v.optional(durableToolValidator), durableTurn: v.optional(durableTurnValidator), sessionId: v.id('conversations'), kind: v.union(v.literal('villa'), v.literal('service')), deadlineAt: v.optional(v.number()) },
	handler: async (ctx, args) => {
    if (args.durableTurn) {
      const event = await currentClaim(ctx, args.durableTurn.eventId, args.durableTurn.claimToken);
      if (event.sessionId !== args.sessionId) throw new Error('Turn conversation mismatch'); // invariant-only: AI turn plumbing
    }
		const session = await loadChatSession(ctx, args.sessionId);
		assertChatWriteAllowed(session, args.deadlineAt);
		if (args.durableTool) {
			if (args.durableTool.name !== (args.kind === 'villa' ? 'prepare_booking' : 'prepare_service_booking')) throw new Error('Preparation kind mismatch'); // invariant-only: AI turn plumbing
			if (!await startDurablePreparation(ctx, args.sessionId, args.durableTool)) return;
		}
		await ctx.db.patch(args.sessionId, args.kind === 'villa' ? { pendingBookingQuote: undefined } : invalidatedServiceListPatch(session));
	}
});

/** A coupon price preview for web or messaging; never holds dates or coupon capacity. */
export const previewChatCoupon = internalQuery({
  args: { sessionId: v.id('conversations'), couponCode: v.string(), propertySlug: v.string(), checkIn: v.string(), checkOut: v.string(), guests: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const code = normalizeCouponCode(args.couponCode);
    await assertGuestSuppliedCoupon(ctx, args.sessionId, code);
    const { property, nights, quote, offer, coupon } = await quoteChatStay(ctx, { ...args, couponCode: code, guests: args.guests ?? 1 });
    return { property: property.name, propertySlug: property.slug, checkIn: args.checkIn, checkOut: args.checkOut,
      nights, guests: args.guests ?? 1, subtotal: offer.subtotal, discountAmount: offer.discount, total: offer.total, currency: quote.currency, coupon };
  }
});

type PrepareChatBookingInput = {
  sessionId: Id<'conversations'>; propertySlug: string; checkIn: string; checkOut: string; guests: number;
  guestName: string; guestPhone?: string; couponCode?: string; deadlineAt?: number;
};

async function prepareChatBookingRecord(ctx: MutationCtx, args: PrepareChatBookingInput, byGuest = false) {
	const session = await loadChatSession(ctx, args.sessionId);
	if (!byGuest) assertChatWriteAllowed(session, args.deadlineAt);
	// WhatsApp numbers are verified by WhatsApp, so never trust a model-supplied phone there.
	const guestPhone = (
		session.channel === 'whatsapp' ? session.visitorPhone : (args.guestPhone ?? session.visitorPhone)
	)?.trim();
	if (!guestPhone) refuse('refused', 'Ask the guest for their phone number before preparing the booking.');
	const guestName = args.guestName.trim() || session.visitorName?.trim();
	if (!guestName) refuse('refused', 'Ask the guest for their name before preparing the booking.');

	const couponCode = normalizeCouponCode(args.couponCode ?? await activeGuestCoupon(ctx, args.sessionId) ?? '');
	if (couponCode) await assertGuestSuppliedCoupon(ctx, args.sessionId, couponCode);
	const { property, nights, quote, offer, coupon } = await quoteChatStay(ctx, { ...args, couponCode });
	const now = Date.now();
	const settings = await getEffectiveSettings(ctx);
	const { bookingRules } = settings;
	// The summary carries the policy it was prepared under; confirming under a newer one asks again.
	const policy = guestPolicyFrom(settings);
	const proposalId = crypto.randomUUID();
	const confirmSecret = randomSecret();
	const expiresAt = now + bookingRules.chatQuoteValidityMinutes * 60_000;
	const payload = `${args.sessionId}.${proposalId}.${expiresAt}`;
	const confirmToken = `${payload}.${await signProposal(payload, confirmSecret)}`;
	await ctx.db.patch(args.sessionId, {
		bookingFlowAt: now,
		pendingBookingQuote: {
			propertySlug: property.slug,
			checkIn: args.checkIn,
			checkOut: args.checkOut,
			guests: args.guests,
			guestName,
			guestPhone,
			nights,
			total: offer.total,
			subtotal: offer.subtotal,
			discountAmount: offer.discount,
			...(coupon ? { coupon } : {}),
			currency: quote.currency,
			createdAt: now,
			proposalId,
			confirmSecret,
			expiresAt,
			policyRevision: policy.policyRevision
		}
	});

	return {
		confirmToken,
		expiresAt,
		property: property.name,
		checkIn: args.checkIn,
		checkOut: args.checkOut,
		nights,
		guests: args.guests,
		guestName,
		guestPhone,
		total: offer.total,
		subtotal: offer.subtotal,
		discountAmount: offer.discount,
		...(coupon ? { coupon } : {}),
		currency: quote.currency,
		// What the guest reads before saying yes (chat shows both; W11).
		cancellationPolicy: policy.cancellationText,
		unpaidHoldMinutes: policy.newStayHoldMinutes
	};
}

/** A ranged villa gets a booking link, not a proposal: refuse it for the same reasons a proposal would be. */
export const checkChatRangedStay = internalQuery({
	args: { propertySlug: v.string(), checkIn: v.string(), checkOut: v.string(), guests: v.number() },
	returns: v.null(),
	handler: async (ctx, args) => {
		await quoteBookableStay(ctx, args);
		return null;
	}
});

export const prepareChatBooking = internalMutation({
	args: { durableTool: v.optional(durableToolValidator),
		sessionId: v.id('conversations'),
		propertySlug: v.string(),
		checkIn: v.string(),
		checkOut: v.string(),
		guests: v.number(),
		guestName: v.string(),
		guestPhone: v.optional(v.string()),
		couponCode: v.optional(v.string()),
		deadlineAt: v.optional(v.number())
	},
	handler: (ctx, args) => withDurableTool(ctx, args.sessionId, args.durableTool, () => prepareChatBookingRecord(ctx, args))
});

/** A confirmed proposal shows the booking's actual frozen saving, including later staff edits. */
function bookedChatCoupon(booking: Doc<'bookings'>): ChatCouponSnapshot | undefined {
  const promotion = booking.priceOverride === undefined ? booking.promotion : undefined;
  return promotion ? { code: promotion.code, couponId: promotion.couponId, version: promotion.couponVersion,
    status: 'applied' as const, discount: promotion.discount, capped: false } : undefined;
}

/** A stay confirmed in chat and then opened on the proposal page: the page says where the guest is and takes their tick. */
async function recordProposalPageDetails(ctx: MutationCtx, bookingId: Id<'bookings'>, guest: ProposalPageGuest | undefined) {
	const booking = guest ? await ctx.db.get(bookingId) : null;
	if (!guest || !booking) return;
	const { noticedLocale, guestTimeZone, whatsappUpdates } = await guestDetailFields(ctx, { noticedLocale: guest.noticedLocale, timeZone: guest.guestTimeZone, whatsappUpdates: guest.whatsappUpdates });
	const seen = {
		// The page may replace the chat's guess; a zone already known stays.
		...(noticedLocale && noticedLocale !== booking.noticedLocale ? { noticedLocale } : {}),
		...(guestTimeZone && !booking.guestTimeZone ? { guestTimeZone } : {}),
	};
	// Neither is in the history, so no row for them.
	if (Object.keys(seen).length) await ctx.db.patch(bookingId, seen);
	if (whatsappUpdates && !await hasWhatsappYes(ctx, booking)) await writeBooking(ctx, booking, saidYes(whatsappUpdates), { actor: 'guest:web', kind: 'edited' });
}

/** What the proposal page sends about the guest. */
type ProposalPageGuest = { noticedLocale?: string; guestTimeZone?: string; whatsappUpdates?: boolean };

async function confirmPreparedBooking(
	ctx: MutationCtx,
	args: { sessionId: Id<'conversations'>; deadlineAt?: number; expectedProposal?: string; byGuest?: boolean; marketing?: MarketingCapture; termsAcceptance?: TermsAcceptance; guest?: ProposalPageGuest }
) {
	const session = await loadChatSession(ctx, args.sessionId);
	// The guest pressing Confirm & pay is not an AI write, so a staff takeover does not block it.
	if (!args.byGuest) assertChatWriteAllowed(session, args.deadlineAt);
	const pending = session.pendingBookingQuote;
	assertSameProposal(pending, args.expectedProposal);
	if (!pending) refuse('refused', 'No prepared booking. Call prepare_booking first.');

	// Already confirmed (e.g. the guest said "yes" twice): return the same booking.
	const existing = pending.bookingId ? await ctx.db.get(pending.bookingId) : null;
	if (existing) {
		if (existing.status === 'cancelled')
			refuse('refused', 'That booking has been cancelled. Prepare a new booking if the guest requests one.');
		// Confirmed in chat first, then agreed on the proposal page: record it once; an earlier acceptance is kept.
		await recordFirstTermsAcceptance(ctx, existing, args.termsAcceptance);
		await recordProposalPageDetails(ctx, existing._id, args.guest);
		return {
			bookingId: existing._id,
			accessToken: existing.accessToken ?? '',
			confirmationCode: existing.confirmationCode ?? '',
			property: (await ctx.db.get(existing.propertyId))?.name ?? 'Villa',
			checkIn: existing.checkIn,
			checkOut: existing.checkOut,
			guests: existing.guests,
			nights: existing.nights,
			total: existing.total,
			currency: existing.currency,
			paymentStatus: existing.paymentStatus,
			...(bookedChatCoupon(existing) ? { coupon: bookedChatCoupon(existing) } : {}),
			needsReview: false as const,
			alreadyConfirmed: true
		};
	}

	if (
		Date.now() >=
		(pending.expiresAt ??
			pending.createdAt + (await getEffectiveSettings(ctx)).bookingRules.chatQuoteValidityMinutes * 60_000)
	) {
		await ctx.db.patch(args.sessionId, { pendingBookingQuote: undefined });
		refuse('refused', 'The prepared booking expired. Call prepare_booking again.');
	}

	const activeCode = await activeGuestCoupon(ctx, args.sessionId);
	const currentQuote = await quoteChatStay(ctx, { ...pending, couponCode: activeCode });
	// The summary shows the policy it was prepared under (W11). Once Settings move on, or for a summary from
	// before revisions, the guest gets a new summary with the current policy and confirms that one instead.
	const policyMoved = pending.policyRevision !== (await getGuestPolicy(ctx)).policyRevision;
	if (policyMoved || activeCode !== pending.coupon?.code || currentQuote.offer.total !== pending.total || currentQuote.quote.currency !== pending.currency
      || (pending.subtotal !== undefined && currentQuote.offer.subtotal !== pending.subtotal)
      || (pending.discountAmount !== undefined && currentQuote.offer.discount !== pending.discountAmount)
      || couponSnapshotIdentity(currentQuote.coupon) !== couponSnapshotIdentity(pending.coupon)) {
    // A new summary under today's price and policy; the guest confirms it again.
    const quote = await prepareChatBookingRecord(ctx, {
      sessionId: args.sessionId, propertySlug: pending.propertySlug, checkIn: pending.checkIn, checkOut: pending.checkOut,
      guests: pending.guests, guestName: pending.guestName, guestPhone: pending.guestPhone, couponCode: activeCode, deadlineAt: args.deadlineAt
    }, args.byGuest);
    return { needsReview: true as const, policyChanged: policyMoved, quote };
  }
  if (pending.coupon?.status === 'applied' && pending.total <= 0) refuse('refused', 'This code covers the whole stay. Please contact the host to book.');
	const { bookingId, accessToken } = await createBookingRecord(ctx, {
		propertySlug: pending.propertySlug,
		checkIn: pending.checkIn,
		checkOut: pending.checkOut,
		guests: pending.guests,
		guestName: pending.guestName,
		guestPhone: pending.guestPhone,
		...(session.visitorEmail ? { guestEmail: session.visitorEmail } : {}),
		source: chatSourceByChannel[session.channel],
		chatSessionId: args.sessionId,
		...(args.termsAcceptance ? { termsAcceptance: args.termsAcceptance } : {}),
		...args.guest,
		...(pending.coupon?.status === 'applied' ? { couponCode: pending.coupon.code } : {}),
		// The confirming page's own capture beats the one the chat last saw.
		marketing: session.channel === 'web' ? (args.marketing !== undefined ? cleanCapture(args.marketing) : session.marketingCapture) : undefined
	});
	const confirmationCode = demoCode('CONF', bookingId as string);
	await ctx.db.patch(bookingId, { confirmationCode });
	await ctx.db.patch(args.sessionId, { pendingBookingQuote: { ...pending, bookingId } });

	return {
		bookingId,
		accessToken,
		confirmationCode,
		property: currentQuote.property.name,
		checkIn: pending.checkIn,
		checkOut: pending.checkOut,
		guests: pending.guests,
		nights: pending.nights,
		total: pending.total,
		currency: pending.currency,
		paymentStatus: 'pending' as const,
		...(pending.coupon ? { coupon: pending.coupon } : {}),
		needsReview: false as const,
		alreadyConfirmed: false
	};
}

/** Never a real proposal secret: verified against when nothing matches, so every refusal costs one HMAC. */
const UNMATCHED_PROPOSAL_SECRET = 'unmatched-proposal';

/** The signed proposal this token names, if it is still the chat's current one (expired or not). */
async function authenticProposal(ctx: QueryCtx | MutationCtx, token: string) {
	const parts = token.split('.');
	if (parts.length !== 4) return null;
	const [sessionKey, proposalId, expiry, signature] = parts;
	const sessionId = ctx.db.normalizeId('conversations', sessionKey);
	const session = sessionId ? await ctx.db.get(sessionId) : null;
	const pending = session?.pendingBookingQuote;
	const current = !!session && !!pending?.confirmSecret && pending.proposalId === proposalId && String(pending.expiresAt) === expiry;
	const verified = await verifyProposal(parts.slice(0, 3).join('.'), signature, current ? pending.confirmSecret! : UNMATCHED_PROPOSAL_SECRET);
	return current && verified ? { session, pending, expiresAt: Number(expiry) } : null;
}

/** Validate a capability without writing; GETs and messaging-app previews never reserve dates. */
async function loadConfirmProposal(ctx: QueryCtx | MutationCtx, token: string) {
	const proposal = await authenticProposal(ctx, token);
	if (!proposal) return null;
	const { session, pending } = proposal;
	// Once confirmed, the link keeps leading to that booking's payment while its hold lasts.
	if (!pending.bookingId && Date.now() >= proposal.expiresAt) return null;
	const booking = pending.bookingId ? await ctx.db.get(pending.bookingId) : null;
	if (pending.bookingId && (!booking
		|| (booking.status !== 'pending' && booking.status !== 'confirmed')
		|| stayMoney(booking).net >= booking.total
		|| holdLapsed(booking, Date.now()))) return null;
	return { session, pending, booking };
}

export const getConfirmProposal = publicQuery({
  returns: bookingsGetConfirmProposalResult,
  reason: "Signed, expiring proposal link; handler verifies signature and live proposal.",
	args: { token: v.string() },
	handler: async (ctx, args) => {
		const result = await loadConfirmProposal(ctx, args.token);
		if (!result) return null;
		const { pending, booking } = result;
		const settings = await getEffectiveSettings(ctx);
		const terms = booking?.termsAcceptance ?? bookingTermsForPolicy(stayPolicyText(booking) ?? settings.cancellationPolicy);
		const property = booking ? await ctx.db.get(booking.propertyId) : await loadProperty(ctx, pending.propertySlug);
		if (!property) return null;
		const stay = booking ?? pending;
		const coupon = booking ? bookedChatCoupon(booking) : pending.coupon;
		return {
			property: property.name,
			checkIn: stay.checkIn,
			checkOut: stay.checkOut,
			guests: stay.guests,
			nights: stay.nights,
			...(coupon ? { coupon } : {}),
			subtotal: booking?.subtotal ?? pending.subtotal,
			discountAmount: booking?.discountAmount ?? pending.discountAmount,
			total: stay.total,
			currency: stay.currency,
			cancellationPolicy: terms.cancellationPolicy,
			termsVersion: terms.version,
			termsAlreadyAccepted: Boolean(booking?.termsAcceptance),
			unpaidHoldMinutes: settings.bookingRules.unpaidHoldMinutes,
			holdExpiresAt: booking && !(booking.source === 'admin' && booking.rangeOffer) ? ownHoldUntil(booking) : null
		};
	}
});

/**
 * Why `getConfirmProposal` returned null. Only a verified signature on the chat's current proposal
 * earns a specific answer; forged, altered, replaced and unknown links are all `unavailable`.
 */
export const getConfirmProposalStatus = publicQuery({
  returns: bookingsGetConfirmProposalStatusResult,
  reason: "Signed proposal link; handler verifies the signature before naming expiry or settlement.",
	args: { token: v.string() },
	handler: async (ctx, args) => {
		const proposal = await authenticProposal(ctx, args.token);
		if (!proposal) return 'unavailable' as const;
		// eslint-disable-next-line convex-queries/no-clock -- booking and hold expiry: says why this link can't be confirmed any more
		const now = Date.now();
		const { pending } = proposal;
		if (!pending.bookingId) return now >= proposal.expiresAt ? 'summary_expired' as const : 'unavailable' as const;
		const booking = await ctx.db.get(pending.bookingId);
		if (!booking) return 'unavailable' as const;
		if (holdExpired(booking, now)) return 'hold_expired' as const;
		if (booking.status !== 'cancelled' && stayMoney(booking).net >= booking.total) return 'settled' as const;
		return 'unavailable' as const;
	}
});

export const confirmProposal = publicMutation({
  returns: bookingsConfirmProposalResult,
  reason: "Signed, expiring proposal link; handler revalidates quote and proposal before confirmation.",
	args: {
		token: v.string(),
		/** Release 3a: this page's tab and consent; `{}` means none. Overrides the chat's last capture. */
		marketing: v.optional(marketingCaptureValidator),
		/** The terms version the page showed and the guest agreed to; without it nothing is recorded. */
		acceptedTerms: v.optional(acceptedTermsInput),
		guestTimeZone: v.optional(v.string()),
		whatsappUpdates: v.optional(v.boolean())
	},
	handler: async (ctx, args) => {
		const result = await loadConfirmProposal(ctx, args.token);
		if (!result) throw new ConvexError({ code: 'PROPOSAL_UNAVAILABLE', message: 'This summary has expired. Ask in the chat for a new one.' });
		const termsAcceptance = result.booking?.termsAcceptance ? undefined : await acceptedTermsSnapshot(ctx, args.acceptedTerms, 'proposal_link', stayPolicyText(result.booking));
		return await confirmPreparedBooking(ctx, { sessionId: result.session._id, byGuest: true, marketing: args.marketing, termsAcceptance,
			guest: { noticedLocale: args.acceptedTerms?.locale, guestTimeZone: args.guestTimeZone, whatsappUpdates: args.whatsappUpdates } });
	}
});

export const confirmChatBooking = internalMutation({
	args: { durableTool: v.optional(durableToolValidator),
		sessionId: v.id('conversations'),
		deadlineAt: v.optional(v.number()),
		expectedProposal: v.optional(v.string())
	},
	handler: async (ctx, args) => withDurableTool(ctx, args.sessionId, args.durableTool, async () => {
		return await confirmPreparedBooking(ctx, args);
	})
});

/** Bookings this chat guest may see: made in this chat, or (WhatsApp) under their verified number. */
async function guestBookingsForSession(ctx: QueryCtx | MutationCtx, session: Doc<'conversations'>) {
	const fromChat = await ctx.db
		.query('bookings')
		.withIndex('by_chatSession', (q) => q.eq('chatSessionId', session._id))
		.take(20);
	const phone = session.channel === 'whatsapp' ? session.visitorPhone?.trim() : undefined;
	const byPhone = phone
		? await bookingsByPhone(ctx, phone, 20)
		: [];
	const unique = new Map([...fromChat, ...byPhone].map((b) => [b._id, b]));
	return [...unique.values()].sort((a, b) => b.createdAt - a.createdAt);
}

function bookingReference(booking: Doc<'bookings'>) {
	return booking.confirmationCode ?? demoCode('CONF', booking._id as string, booking.createdAt);
}

export const listChatGuestBookings = internalQuery({
	args: { sessionId: v.id('conversations') },
	handler: async (ctx, args) => {
		const session = await loadChatSession(ctx, args.sessionId);
		const bookings = await guestBookingsForSession(ctx, session);
		return await Promise.all(
			bookings.slice(0, 10).map(async (b) => {
				const property = await ctx.db.get(b.propertyId);
				const money = stayMoney(b);
				// A ranged stay has no total until staff set the final rate (as on My trip).
				const priceNotFinal = Boolean(b.rangeOffer && !b.rangeFinal);
				return {
					bookingId: b._id,
					reference: bookingReference(b),
					property: property?.name ?? 'Unknown villa',
					checkIn: b.checkIn,
					checkOut: b.checkOut,
					guests: b.guests,
					...(paidOnSite(b) ? { villaPaidOn: bookedThroughName(paidOnSite(b)!) } : {}),
					...(priceNotFinal ? { priceNotFinal } : paidOnSite(b) && !b.total ? {} : { total: b.total }),
					amountPaid: money.net,
					// eslint-disable-next-line convex-queries/no-clock -- money: what is owed ends with the hold; read once for each answer in the chat
					amountOwed: await guestAmountOwed(ctx, b, property, Date.now()),
					...(money.refunded > 0 ? { amountRefunded: money.refunded } : {}),
					currency: b.currency,
					status: b.status,
					paymentStatus: b.paymentStatus,
					// The terms this stay keeps (W11), for answers about it; never today's policy.
					cancellationTerms: stayTerms(b),
					accessToken: b.paymentStatus === 'pending' && b.status === 'pending' ? b.accessToken : undefined
				};
			})
		);
	}
});

/**
 * Two-step cancel: the first call holds the cancellation and asks the guest to confirm;
 * a call on a later turn (after the guest replied) cancels. `turnStartedAt` marks the current turn.
 */
export const cancelChatBooking = internalMutation({
	args: { durableTool: v.optional(durableToolValidator),
		sessionId: v.id('conversations'),
		reference: v.string(),
		turnStartedAt: v.number(),
		deadlineAt: v.optional(v.number())
	},
	handler: async (ctx, args) => withDurableTool(ctx, args.sessionId, args.durableTool, async () => {
		const session = await loadChatSession(ctx, args.sessionId);
		assertChatWriteAllowed(session, args.deadlineAt);
		const reference = args.reference.trim().toUpperCase();
		const booking = (await guestBookingsForSession(ctx, session)).find(
			(b) => bookingReference(b).toUpperCase() === reference
		);
		if (!booking) refuse('refused', 'No booking with that reference was found for this guest.');
		if (booking.status === 'cancelled') {
			return { state: 'already_cancelled' as const, reference: bookingReference(booking) };
		}
		if (booking.paymentStatus === 'paid' || booking.status !== 'pending' || holdsMoney(booking)) {
			refuse('refused', 'Paid bookings are cancelled by the host (refunds are handled manually). Offer to connect the guest with the host.');
		}
		if (checkoutExpiresAt(booking) > Date.now()) {
			refuse('refused', 'The payment checkout is active. Please wait for it to expire before cancelling.');
		}
		if (booking.activeTransferCheckId) {
			refuse('refused', 'A bank transfer is open for this booking, and staff must check it before it can be cancelled. Offer to connect the guest with the host.');
		}

		const pending = session.pendingCancellation;
		const confirmedByGuest =
			pending?.bookingId === booking._id &&
			pending.createdAt < args.turnStartedAt &&
			Date.now() - pending.createdAt < (await getEffectiveSettings(ctx)).bookingRules.chatQuoteValidityMinutes * 60_000;

		const summary = {
			reference: bookingReference(booking),
			checkIn: booking.checkIn,
			checkOut: booking.checkOut,
			total: booking.total,
			currency: booking.currency
		};

		if (!confirmedByGuest) {
			await ctx.db.patch(args.sessionId, {
				bookingFlowAt: Date.now(),
				pendingCancellation: { bookingId: booking._id, createdAt: Date.now() }
			});
			return { state: 'needs_confirmation' as const, ...summary };
		}

		await writeBooking(ctx, booking, { status: 'cancelled', cancelledAt: Date.now(), cancelledBy: 'guest:chat' }, { actor: 'guest:chat', kind: 'cancelled' });
		await queueCancellationEmail(ctx, booking);
		await releaseBookingDates(ctx, booking);
		await ctx.db.patch(args.sessionId, { pendingCancellation: undefined });
		return { state: 'cancelled' as const, ...summary };
	})
});
