import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { internalMutation, staffMutation, staffQuery } from '../auth/model';
import { cappedPage, pageSize, requireCompanyScope } from '../pos/model';
import { maskContact, phoneLookupDigits } from '../shared/phone';
import { applyGuestRule, guestCandidates, linkState, linkStateValidator, staffLinkGuest, staffUnlinkGuest } from './private/guestLinks';

/**
 * The Customers side of stays: a profile's linked stays, the review queue and staff link/unlink.
 * Company-wide staff only (owners today), like the rest of Customers: bookings carry no branch yet.
 * Booking endpoints shared with managers and cashiers return none of these fields.
 */

const STAYS_PAGE_MAX = 20;
/** One fixed review page: each row reads its contact matches (≤ 9 ranges), so a page stays ≤ 90 ranges. */
const REVIEW_PAGE = 10;
/** The Needs review tab counts up to this many ("99+" beyond). */
const REVIEW_COUNT_MAX = 100;
/** Bookings read per contact form when suggesting stays to link, before leaving out the profile's own. */
const SUGGESTIONS_PER_FORM = 50;
const SUGGESTIONS = 10;
/** The Today board asks about at most this many bookings at once. */
const TODAY_LINKS_MAX = 200;
/** Existing bookings checked per batch: ≤ 9 contact reads each stays far inside Convex's 4,096 ranges. */
const LINK_EXISTING_BATCH = 100;

type Customer = Doc<'customers'>;
const customerRow = (customer: Customer) => ({
	_id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email),
	archived: Boolean(customer.archivedAt), mergedInto: customer.mergedInto ?? null,
});

/** Villa names for a page of stays, read once per villa. */
async function villaNames(ctx: QueryCtx, bookings: Doc<'bookings'>[]) {
	const ids = [...new Set(bookings.map(booking => booking.propertyId))];
	const properties = await Promise.all(ids.map(id => ctx.db.get(id)));
	return new Map(ids.map((id, i) => [id, properties[i]?.name ?? 'Unknown villa']));
}

const stayRow = (booking: Doc<'bookings'>, villa: string) => ({
	_id: booking._id, propertyName: villa, guestName: booking.guestName, checkIn: booking.checkIn, checkOut: booking.checkOut, nights: booking.nights,
	status: booking.status, stayStatus: booking.stayStatus ?? null, confirmationCode: booking.confirmationCode ?? null,
	link: booking.customerLink ?? null, state: linkState(booking),
});

/** A profile's linked stays, latest check-in first. */
export const customerStays = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		pageSize(args.paginationOpts.numItems);
		const result = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', args.customerId))
			.order('desc').paginate(cappedPage(args.paginationOpts, STAYS_PAGE_MAX));
		const names = await villaNames(ctx, result.page);
		return { ...result, page: result.page.map(booking => stayRow(booking, names.get(booking.propertyId)!)) };
	}
});

/**
 * Up to 10 stays whose guest phone or email matches this profile and that aren't linked to it, to
 * link from the profile. Reads ≤ 50 per contact form (≤ 9 forms) before leaving out the profile's own.
 * A stay linked to someone else names that customer, so staff confirm the move.
 */
export const staySuggestions = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		requireCompanyScope(ctx.staff);
		const customer = await ctx.db.get(customerId);
		if (!customer) return [];
		const email = customer.emailNormalized;
		const reads = [
			...(customer.phone ? phoneLookupDigits(customer.phone) : []).map(digits => ctx.db.query('bookings').withIndex('by_guestPhoneDigits', q => q.eq('guestPhoneDigits', digits)).order('desc').take(SUGGESTIONS_PER_FORM)),
			...(email ? [ctx.db.query('bookings').withIndex('by_guestEmailNormalized', q => q.eq('guestEmailNormalized', email)).order('desc').take(SUGGESTIONS_PER_FORM)] : []),
		];
		const found = new Map<Id<'bookings'>, Doc<'bookings'>>();
		for (const booking of (await Promise.all(reads)).flat()) if (booking.customerId !== customerId) found.set(booking._id, booking);
		const bookings = [...found.values()].sort((a, b) => b.checkIn.localeCompare(a.checkIn)).slice(0, SUGGESTIONS);
		const names = await villaNames(ctx, bookings);
		const owners = await Promise.all(bookings.map(booking => booking.customerId ? ctx.db.get(booking.customerId) : null));
		return bookings.map((booking, i) => ({ ...stayRow(booking, names.get(booking.propertyId)!), currentCustomer: owners[i] ? { _id: owners[i]._id, name: owners[i].name } : null }));
	}
});

/** A booking's guest link for the booking detail: the linked profile, or who the guest's contact matches. */
export const bookingCustomer = staffQuery({
	capability: 'customers',
	args: { bookingId: v.id('bookings') },
	handler: async (ctx, { bookingId }) => {
		requireCompanyScope(ctx.staff);
		const booking = await ctx.db.get(bookingId);
		if (!booking) return null;
		const customer = booking.customerId ? await ctx.db.get(booking.customerId) : null;
		return {
			customer: customer ? customerRow(customer) : null,
			link: booking.customerLink ?? null,
			state: linkState(booking),
			candidates: customer ? [] : (await guestCandidates(ctx, booking)).map(customerRow),
		};
	}
});

/**
 * Stays whose guest contact matched more than one customer, latest check-in first, each with its
 * matches. Manual Previous/Next pages of 10, as the directory: an end cursor could stretch a
 * reactive page past its row cap in production (Convex ignores the caps then), multiplying the
 * per-row contact reads.
 */
export const linkReviewQueue = staffQuery({
	capability: 'customers',
	args: { paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		pageSize(args.paginationOpts.numItems);
		const result = await ctx.db.query('bookings').withIndex('by_customerLinkReview_and_checkIn', q => q.eq('customerLinkReview', 'pending'))
			.order('desc').paginate({ numItems: Math.min(args.paginationOpts.numItems, REVIEW_PAGE), cursor: args.paginationOpts.cursor });
		const names = await villaNames(ctx, result.page);
		const page = await Promise.all(result.page.map(async booking => ({
			...stayRow(booking, names.get(booking.propertyId)!),
			guest: { name: booking.guestName, phone: booking.guestPhone, email: booking.guestEmail ?? null },
			candidates: (await guestCandidates(ctx, booking)).map(customerRow),
		})));
		return { page, isDone: result.isDone, continueCursor: result.continueCursor };
	}
});

/** How many stays await review, up to 100 (the tab shows "99+" beyond 99). */
export const linkReviewCount = staffQuery({
	capability: 'customers',
	args: {},
	handler: async ctx => {
		requireCompanyScope(ctx.staff);
		const rows = await ctx.db.query('bookings').withIndex('by_customerLinkReview_and_checkIn', q => q.eq('customerLinkReview', 'pending')).take(REVIEW_COUNT_MAX);
		return { count: rows.length, more: rows.length >= REVIEW_COUNT_MAX };
	}
});

/** Which of these bookings have a linked guest profile, for the Today board's "View customer". */
export const todayCustomerLinks = staffQuery({
	capability: 'customers',
	args: { bookingIds: v.array(v.id('bookings')) },
	handler: async (ctx, { bookingIds }) => {
		requireCompanyScope(ctx.staff);
		if (bookingIds.length > TODAY_LINKS_MAX) throw new ConvexError(`Ask about at most ${TODAY_LINKS_MAX} stays at once.`);
		const bookings = await Promise.all(bookingIds.map(id => ctx.db.get(id)));
		return bookings.flatMap(booking => booking?.customerId ? [{ bookingId: booking._id, customerId: booking.customerId }] : []);
	}
});

async function loadBooking(ctx: QueryCtx, bookingId: Id<'bookings'>) {
	const booking = await ctx.db.get(bookingId);
	if (!booking) throw new ConvexError('Booking not found');
	return booking;
}

/** Staff links a stay's guest to a customer. `expected`: the link state the screen showed. Returns the new state. */
export const linkGuestCustomer = staffMutation({
	capability: 'customers',
	args: { bookingId: v.id('bookings'), customerId: v.id('customers'), expected: linkStateValidator },
	returns: linkStateValidator,
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const booking = await loadBooking(ctx, args.bookingId);
		return await staffLinkGuest(ctx, booking, await ctx.db.get(args.customerId), args.expected, ctx.staff.email);
	}
});

/**
 * Staff unlinks a stay, or leaves a stay under review unlinked; history keeps the old link. With
 * `reopenReview` (Undo of a review decision) the stay goes back to Needs review. Returns the new state.
 */
export const unlinkGuestCustomer = staffMutation({
	capability: 'customers',
	args: { bookingId: v.id('bookings'), expected: linkStateValidator, reopenReview: v.optional(v.boolean()) },
	returns: linkStateValidator,
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		return await staffUnlinkGuest(ctx, await loadBooking(ctx, args.bookingId), args.expected, ctx.staff.email, args.reopenReview ?? false);
	}
});

/**
 * Applies the contact rule to bookings made before stays were linked: one bounded batch, oldest
 * first. Bookings already decided (linked, under review, or a staff choice) are skipped, so a
 * rerun from any cursor is safe. With `chain`, the next batch is scheduled until the end; the
 * returned cursor resumes a stopped run. Operator command (README Phase 2 notes):
 * `npx convex run bookings/guestLinks:linkExistingBookings '{"cursor":null,"chain":true}'`.
 */
export const linkExistingBookings = internalMutation({
	args: { cursor: v.union(v.string(), v.null()), chain: v.optional(v.boolean()) },
	returns: v.object({ checked: v.number(), linked: v.number(), review: v.number(), isDone: v.boolean(), continueCursor: v.string() }),
	handler: async (ctx, { cursor, chain }) => {
		const result = await ctx.db.query('bookings').order('asc').paginate({ numItems: LINK_EXISTING_BATCH, cursor });
		let linked = 0, review = 0;
		for (const booking of result.page) {
			if (booking.customerId || booking.customerLink || booking.customerLinkReview) continue;
			const outcome = await applyGuestRule(ctx, booking, 'system:link-existing-bookings');
			if (outcome === 'linked') linked++;
			if (outcome === 'review') review++;
		}
		if (chain && !result.isDone) await ctx.scheduler.runAfter(0, internal.bookings.guestLinks.linkExistingBookings, { cursor: result.continueCursor, chain });
		return { checked: result.page.length, linked, review, isDone: result.isDone, continueCursor: result.continueCursor };
	}
});
