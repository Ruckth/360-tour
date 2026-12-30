import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { deskCustomerQuery, internalMutation, staffMutation, staffQuery } from '../auth/model';
import { cappedPage, customerTiers, erasingProfiles, openCustomer, pageSize, requireCustomerSection, withoutErasing } from '../pos/model';
import { maskContact, phoneHint, phoneLookupDigits } from '../shared/phone';
import { arrivingStays } from './private/arrivals';
import { applyGuestRule, confirmsGuest, guestCandidates, linkableStay, linkState, linkStateValidator, staffLinkGuest, staffUnlinkGuest, undoGuestLink } from './private/guestLinks';
import { refuse } from '../shared/refuse';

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

/**
 * A stay's contact matches, each saying whether it confirms the guest (same identity phone or
 * exact email) and its phone as "+66 …1234", so a near miss (+66 vs +687) is visible.
 */
async function candidatesFor(ctx: QueryCtx, booking: Doc<'bookings'>) {
	return (await withoutErasing(ctx, await guestCandidates(ctx, booking), customer => customer._id)).map(customer => ({ ...customerRow(customer), confirms: confirmsGuest(customer, booking), phoneHint: phoneHint(customer.phone) }));
}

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

/**
 * A profile's linked stays in one of two bounded index ranges: `upcoming` (check-in after `today`,
 * soonest first) or `earlier` (check-in on or before `today`, latest first: stays in progress, then
 * past ones). The next arrival is always on the first upcoming page.
 */
export const customerStays = deskCustomerQuery({
	capability: 'customers',
	permission: 'any',
	args: { customerId: v.id('customers'), range: v.union(v.literal('upcoming'), v.literal('earlier')), today: v.string(), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'stays', args.customerId);
		pageSize(args.paginationOpts.numItems);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(args.today)) throw new ConvexError('Invalid date');
		const result = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => args.range === 'upcoming'
			? q.eq('customerId', args.customerId).gt('checkIn', args.today) : q.eq('customerId', args.customerId).lte('checkIn', args.today))
			.order(args.range === 'upcoming' ? 'asc' : 'desc').paginate(cappedPage(args.paginationOpts, STAYS_PAGE_MAX));
		const names = await villaNames(ctx, result.page);
		return { ...result, page: result.page.map(booking => stayRow(booking, names.get(booking.propertyId)!)) };
	}
});

/**
 * Up to 10 stays whose guest phone or email matches this profile and that aren't linked to it, to
 * link from the profile. Reads ≤ 50 per contact form (≤ 9 forms) before leaving out the profile's
 * own and the stays staff unlinked (an explicit decision; the booking detail can still link them).
 * A stay linked to someone else names that customer, with their masked contact and who linked it,
 * so staff confirm the move.
 */
export const staySuggestions = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		requireCustomerSection(ctx.staff, 'directory');
		const customer = await ctx.db.get(customerId);
		if (!customer || (await erasingProfiles(ctx, [customerId])).size) return [];
		const email = customer.emailNormalized;
		const reads = [
			...(customer.phone ? phoneLookupDigits(customer.phone) : []).map(digits => ctx.db.query('bookings').withIndex('by_guestPhoneDigits', q => q.eq('guestPhoneDigits', digits)).order('desc').take(SUGGESTIONS_PER_FORM)),
			...(email ? [ctx.db.query('bookings').withIndex('by_guestEmailNormalized', q => q.eq('guestEmailNormalized', email)).order('desc').take(SUGGESTIONS_PER_FORM)] : []),
		];
		const found = new Map<Id<'bookings'>, Doc<'bookings'>>();
		for (const booking of await withoutErasing(ctx, (await Promise.all(reads)).flat(), stay => stay.customerId)) {
			const staffUnlinked = !booking.customerId && booking.customerLink?.source === 'staff';
			if (booking.customerId !== customerId && !staffUnlinked) found.set(booking._id, booking);
		}
		const bookings = [...found.values()].sort((a, b) => b.checkIn.localeCompare(a.checkIn)).slice(0, SUGGESTIONS);
		const names = await villaNames(ctx, bookings);
		const owners = await Promise.all(bookings.map(booking => booking.customerId ? ctx.db.get(booking.customerId) : null));
		return bookings.map((booking, i) => {
			const owner = owners[i];
			return { ...stayRow(booking, names.get(booking.propertyId)!), currentCustomer: owner ? { _id: owner._id, name: owner.name, contact: maskContact(owner.phone, owner.email) } : null };
		});
	}
});

/** A booking's guest link for the booking detail: the linked profile, or who the guest's contact matches. */
export const bookingCustomer = staffQuery({
	capability: 'customers',
	args: { bookingId: v.id('bookings') },
	handler: async (ctx, { bookingId }) => {
		requireCustomerSection(ctx.staff, 'directory');
		const booking = await ctx.db.get(bookingId);
		if (!booking) return null;
		const erasing = (await erasingProfiles(ctx, [booking.customerId])).size > 0;
		const customer = booking.customerId && !erasing ? await ctx.db.get(booking.customerId) : null;
		// The earned tier only (no VIP flag or money), for hospitality at the desk.
		const tier = customer ? (await customerTiers(ctx, [customer._id])).get(customer._id)! : null;
		return {
			customer: customer ? { ...customerRow(customer), tier } : null,
			link: booking.customerLink ?? null,
			state: linkState(booking),
			candidates: customer || erasing ? [] : await candidatesFor(ctx, booking),
			guestPhoneHint: phoneHint(booking.guestPhone),
		};
	}
});

/** A review page position: which range (check-in today or later, then earlier) and its own cursor. */
function reviewCursor(raw: string | null): { range: 'upcoming' | 'past'; cursor: string | null } {
	if (raw === null) return { range: 'upcoming', cursor: null };
	try {
		const parsed = JSON.parse(raw) as { range?: unknown; cursor?: unknown };
		if ((parsed.range === 'upcoming' || parsed.range === 'past') && (parsed.cursor === null || typeof parsed.cursor === 'string')) return { range: parsed.range, cursor: parsed.cursor };
	} catch { /* Refused below. */ }
	refuse('InvalidCursor', 'The list has changed since. Open it again.');
}

/**
 * Stays awaiting review (several matches, a phone/email conflict, or a match that doesn't
 * confirm), each with its matches: check-in today or later first, soonest first, then earlier
 * stays, newest first. Manual Previous/Next pages of 10, as the directory: an end cursor could
 * stretch a reactive page past its row cap in production (Convex ignores the caps then),
 * multiplying the per-row contact reads. The cursor names its range, so pages run on from one
 * range into the next.
 */
export const linkReviewQueue = staffQuery({
	capability: 'customers',
	args: { today: v.string(), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		pageSize(args.paginationOpts.numItems);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(args.today)) throw new ConvexError('Invalid date');
		const at = reviewCursor(args.paginationOpts.cursor);
		const pending = ctx.db.query('bookings');
		const range = (which: 'upcoming' | 'past') => which === 'upcoming'
			? pending.withIndex('by_customerLinkReview_and_checkIn', q => q.eq('customerLinkReview', 'pending').gte('checkIn', args.today)).order('asc')
			: pending.withIndex('by_customerLinkReview_and_checkIn', q => q.eq('customerLinkReview', 'pending').lt('checkIn', args.today)).order('desc');
		const numItems = Math.min(args.paginationOpts.numItems, REVIEW_PAGE);
		// Nothing checks in today or later: the first page is the earlier range's first page, never
		// blank. Decided with first(), because a Convex query may paginate only once.
		const current = at.range === 'upcoming' && at.cursor === null && (await range('upcoming').first()) === null ? 'past' : at.range;
		const result = await range(current).paginate({ numItems, cursor: at.cursor });
		// The upcoming range ran out: the next page starts the earlier range, if it has any stays.
		const intoPast = current === 'upcoming' && result.isDone;
		const isDone = intoPast ? (await range('past').first()) === null : result.isDone;
		const next = intoPast ? { range: 'past' as const, cursor: null } : { range: current, cursor: result.continueCursor };
		const names = await villaNames(ctx, result.page);
		const page = await Promise.all(result.page.map(async booking => ({
			...stayRow(booking, names.get(booking.propertyId)!),
			guest: { name: booking.guestName, phone: booking.guestPhone, email: booking.guestEmail ?? null, phoneHint: phoneHint(booking.guestPhone) },
			candidates: await candidatesFor(ctx, booking),
		})));
		return { page, isDone, continueCursor: JSON.stringify(next) };
	}
});

/** How many stays await review, up to 100 (the tab shows "99+" beyond 99). */
export const linkReviewCount = staffQuery({
	capability: 'customers',
	args: {},
	handler: async ctx => {
		requireCustomerSection(ctx.staff, 'directory');
		const rows = await ctx.db.query('bookings').withIndex('by_customerLinkReview_and_checkIn', q => q.eq('customerLinkReview', 'pending')).take(REVIEW_COUNT_MAX);
		return { count: rows.length, more: rows.length >= REVIEW_COUNT_MAX };
	}
});

/** Which of these bookings have a linked guest profile, with its earned tier, for the Today board's "View customer". */
export const todayCustomerLinks = staffQuery({
	capability: 'customers',
	args: { bookingIds: v.array(v.id('bookings')) },
	handler: async (ctx, { bookingIds }) => {
		requireCustomerSection(ctx.staff, 'directory');
		if (bookingIds.length > TODAY_LINKS_MAX) throw new ConvexError(`Ask about at most ${TODAY_LINKS_MAX} stays at once.`);
		const bookings = await withoutErasing(ctx, await Promise.all(bookingIds.map(id => ctx.db.get(id))), booking => booking?.customerId);
		const linked = bookings.flatMap(booking => booking?.customerId ? [{ bookingId: booking._id, customerId: booking.customerId }] : []);
		const tiers = await customerTiers(ctx, linked.map(link => link.customerId));
		return linked.map(link => ({ ...link, tier: tiers.get(link.customerId)! }));
	}
});

/**
 * The same for everyone due to arrive from `from` to `to`, so Today asks it beside the list of stays instead of after it.
 * Every stay it looked at has a row, also one without a customer: a stay without a row is asked about by its id.
 */
export const arrivalCustomers = staffQuery({
	capability: 'customers',
	args: { from: v.string(), to: v.string() },
	handler: async (ctx, { from, to }) => {
		requireCustomerSection(ctx.staff, 'directory');
		for (const day of [from, to]) if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ConvexError('Invalid date');
		const stays = await arrivingStays(ctx, from, to);
		const erasing = await erasingProfiles(ctx, stays.map(stay => stay.customerId));
		const customerOf = (stay: Doc<'bookings'>) => stay.customerId && !erasing.has(stay.customerId) ? stay.customerId : null;
		const tiers = await customerTiers(ctx, stays.flatMap(stay => customerOf(stay) ?? []));
		return stays.map(stay => { const customerId = customerOf(stay); return { bookingId: stay._id, customerId, tier: customerId ? tiers.get(customerId)! : null }; });
	}
});

async function loadBooking(ctx: QueryCtx, bookingId: Id<'bookings'>) {
	const booking = await ctx.db.get(bookingId);
	if (!booking) throw new ConvexError('Booking not found');
	return booking;
}

const maskedContact = v.union(
	v.object({ kind: v.literal('phone'), last4: v.string() }), v.object({ kind: v.literal('email'), masked: v.string() }),
	v.object({ kind: v.literal('phoneOnFile') }), v.object({ kind: v.literal('none') }),
);
const customerResult = v.object({ _id: v.id('customers'), name: v.string(), contact: maskedContact });
const changeResult = v.object({ state: linkStateValidator, changeId: v.union(v.id('recordChanges'), v.null()) });

/**
 * Staff links a stay's guest to a customer. `expected`: the link state the screen showed. Returns
 * the new state, the change Undo refers to, and the linked customer (name, masked contact) for the toast.
 */
export const linkGuestCustomer = staffMutation({
	capability: 'customers',
	args: { bookingId: v.id('bookings'), customerId: v.id('customers'), expected: linkStateValidator },
	returns: v.object({ ...changeResult.fields, customer: customerResult }),
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		const booking = await loadBooking(ctx, args.bookingId);
		const { state, changeId, customer } = await staffLinkGuest(ctx, booking, await ctx.db.get(args.customerId), args.expected, ctx.staff.email);
		return { state, changeId, customer: { _id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email) } };
	}
});

/** Staff unlinks a stay, or leaves a stay under review unlinked; history keeps the old link. */
export const unlinkGuestCustomer = staffMutation({
	capability: 'customers',
	args: { bookingId: v.id('bookings'), expected: linkStateValidator },
	returns: changeResult,
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		return await staffUnlinkGuest(ctx, await loadBooking(ctx, args.bookingId), args.expected, ctx.staff.email);
	}
});

/**
 * Undo of one link change (the toast's `changeId`): restores the exact fields from before it, if
 * it is still the stay's latest change and the earlier customer is still active. Audited.
 */
export const undoGuestLinkChange = staffMutation({
	capability: 'customers',
	args: { bookingId: v.id('bookings'), changeId: v.id('recordChanges') },
	returns: v.object({ state: linkStateValidator }),
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		const { state } = await undoGuestLink(ctx, await loadBooking(ctx, args.bookingId), args.changeId, ctx.staff.email);
		return { state };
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
			if (booking.customerId || booking.customerLink || booking.customerLinkReview || !linkableStay(booking)) continue;
			const outcome = await applyGuestRule(ctx, booking, 'system:link-existing-bookings');
			if (outcome === 'linked') linked++;
			if (outcome === 'review') review++;
		}
		if (chain && !result.isDone) await ctx.scheduler.runAfter(0, internal.bookings.guestLinks.linkExistingBookings, { cursor: result.continueCursor, chain });
		return { checked: result.page.length, linked, review, isDone: result.isDone, continueCursor: result.continueCursor };
	}
});
