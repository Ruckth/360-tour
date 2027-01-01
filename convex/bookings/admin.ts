import { appointmentRevision, wasUndone } from '../shared/appointmentWindow';
import { OVERDUE_DEPARTURE_DAYS, visitStays } from '../shared/stayCancel';
import { checkoutExpiresAt } from '../shared/siteSettings';
import { unpaidHoldUntil } from '../shared/stayHold';
import { planStayFinal } from './private/rangeFinal';
import { deliverySummaries } from './private/confirmationDelivery';
import { readStayAppointments, MAX_STAY_APPOINTMENTS } from './private/stayAppointments';
import { activeOrderFor, onlyToday, seesContacts, reachesContact, reachReader, stayBills, stayExtraRows, staysWithoutErasing, withoutErasing } from '../pos/model';
import { orderTitle } from '../shared/orderMath';
import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { parsePhoneNumberFromString } from 'libphonenumber-js/min';
import { asciiPhoneText, looksLikePhone, phoneLookupDigits } from '../shared/phone';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { adminQuery, alsoNeeds, canAccessResortDesk, type StaffAccess } from '../auth/model';
import { assertBookingRevision, isHistoricalStay, resolveNotify } from '../shared/bookingMoney';
import { stayMoney } from '../shared/stayMoney';
import { calculateDirectQuote } from '../shared/pricing';
import { assertCapacity, assertStayDates, assertStayFree } from './private/bookingWrites';
import { addDaysIso, nightsBetween } from '../shared/dates';
import { inGroups, readBudget, whileRoom } from '../lib/readBudget';
import { stayFinancials } from './private/stayCorrections';
import { memberPrices, stayDue } from './private/stayDue';
import { rangedPriceValidator } from '../shared/rangedPrice';
import { movingGuests } from './private/guestRegister';
import { payableStayRangeOffer } from './private/stayRange';
import { currentBookingTerms, stayPolicyText } from './private/bookingTerms';
import { isOurs, MAX_ROWS_PER_NIGHT, scanOverlappingBookings, scanOverlappingDateBlocks } from './private/stayOverlap';
import { assertValidIsoDate } from '../shared/validation';
import { nightsSoldIn } from './private/soldNights';
import { mayBeGuest } from '../shared/siteStays';
import { archivedVillaBlocker, archivedVillaPolicy, isShorterStay, assertBookingEditable, CLEANUP_SCAN_LIMIT, DAY_MS, deleteBlocker, GuestSuggestion, loadBooking, MAX_CALENDAR_DAYS, MAX_CALENDAR_VILLAS, MAX_GUEST_SUGGESTIONS, planBookingEditPricing, SEARCH_SCAN_LIMIT, toAdminBooking, type AdminBooking } from './private/stays';
import { staysCovering } from './private/stayFinder';
import { isItsNight } from '../shared/siteGuest';
import { agentNames } from './private/bookedThrough';
import { refuse } from '../shared/refuse';
import { lateArrivalDay, resortTodayIso } from '../shared/time';
import { realPictures } from '../shared/pictures';
import { chatGuestDetails } from '../notifications/model';
import { GUEST_EMAIL_COPY } from './private/guestEmailCopy';
import { fill, formatMoney, stayDate } from './private/guestEmailLayout';
import { withoutContactFields } from '../shared/customerPermissions';
import { seenOnArg } from '../shared/customerToday';
import { visitCost } from '../shared/serviceAddOns';

function calendarProperty(property: Doc<'properties'>) {
	const [imageUrl] = realPictures(property.images);
	return {
		_id: property._id,
		slug: property.slug,
		name: property.name,
		...(imageUrl ? { imageUrl } : {}),
		maxGuests: property.maxGuests,
		...(property.deskExtraGuests ? { deskExtraGuests: property.deskExtraGuests } : {}),
		status: property.status,
		pricePerNight: property.pricePerNight,
		...(property.rangedPrice ? { rangedPrice: property.rangedPrice } : {}),
		directDiscountPercent: property.directDiscountPercent,
		currency: property.currency,
		...(property.calendarColor ? { calendarColor: property.calendarColor } : {})
	};
}

/** Stable villa options for the calendar and its booking dialogs, independent of the visible dates. */
export const listCalendarProperties = adminQuery({
	right: 'bookings',
	args: {},
	returns: v.array(v.object({
		_id: v.id('properties'), slug: v.string(), name: v.string(), imageUrl: v.optional(v.string()),
		maxGuests: v.number(), deskExtraGuests: v.optional(v.number()), status: v.union(v.literal('active'), v.literal('draft'), v.literal('archived')),
		pricePerNight: v.number(), rangedPrice: v.optional(rangedPriceValidator), directDiscountPercent: v.number(), currency: v.string(), calendarColor: v.optional(v.string())
	})),
	handler: async (ctx) => (await ctx.db.query('properties').take(MAX_CALENDAR_VILLAS)).map(calendarProperty)
});

/** How many of a villa's newest never-recorded departures of the last month the Today lists look through for money still owed. */
const MAX_UNRECORDED_DEPARTED = 50;
/** How many of those, newest first over all villas, get their money worked out: each takes a few reads of its own. */
const MAX_UNRECORDED_OWING = 100;
/** Stays whose money is worked out side by side, and the reads that must be left to start one: enough for such a group and what follows it. */
const MONEY_AT_ONCE = 10, MONEY_RESERVE = 500;
async function roomForMoney(ctx: QueryCtx) {
	const { databaseQueries, documentsRead, bytesRead } = await ctx.meta.getTransactionMetrics();
	return databaseQueries.remaining > MONEY_RESERVE && documentsRead.remaining > 8 * MONEY_RESERVE && bytesRead.remaining > 2 * 1024 * 1024;
}

/** Rows of one range up to `limit`, within the read budget; `whole` is false when there are more or the budget ran out. */
async function rowsUpTo<T>(ctx: QueryCtx, range: AsyncIterable<T>, limit: number) {
	const budget = readBudget(ctx), rows: T[] = [];
	if (!budget.range()) return { rows, whole: false };
	for await (const row of range) {
		if (!budget.document(row) || rows.length === limit) return { rows, whole: false };
		rows.push(row);
	}
	return { rows, whole: true };
}

/** `closed`: the site itself says these nights are only closed there, no guest. */
type CalendarBlock = { propertyId: Id<'properties'>; date: string; source: string; stay?: Id<'icalStays'>; name?: string; closed?: true };
/** Villas read side by side. */
const VILLAS_AT_ONCE = 10;

/** What `listForAdmin` shows of one villa. `complete` is false when a limit or the read budget cut it short; null when nothing was left to start it. */
async function calendarVilla(
	ctx: QueryCtx, propertyId: Id<'properties'>,
	{ from, to, bookingsOnly, includeRecordedStays }: { from: string; to: string; bookingsOnly?: boolean; includeRecordedStays?: boolean }
) {
	const budget = readBudget(ctx);
	if (budget.exhausted) return null;
	if (bookingsOnly) {
		const none = { rows: [], whole: true };
		const [overlap, overdue, early] = await Promise.all([
			scanOverlappingBookings(ctx, propertyId, from, to),
			// Recorded in-house guests outside the scheduled date window.
			includeRecordedStays ? rowsUpTo(ctx, ctx.db.query('bookings').withIndex('by_property_stayStatus_checkOut',
				q => q.eq('propertyId', propertyId).eq('stayStatus', 'checked_in').lte('checkOut', from)), MAX_ROWS_PER_NIGHT) : none,
			includeRecordedStays ? rowsUpTo(ctx, ctx.db.query('bookings').withIndex('by_property_stayStatus_checkIn',
				q => q.eq('propertyId', propertyId).eq('stayStatus', 'checked_in').gte('checkIn', to)), MAX_ROWS_PER_NIGHT) : none,
		]);
		return { bookings: [...overlap.bookings, ...overdue.rows, ...early.rows], blocks: [], dateBlocks: [], complete: overlap.complete && overdue.whole && early.whole };
	}
	const [overlap, hostBlocks, nights] = await Promise.all([
		scanOverlappingBookings(ctx, propertyId, from, to),
		// Host blocks come from both their start and end indexes, so a long block whose nights
		// were never mirrored still shows.
		scanOverlappingDateBlocks(ctx, propertyId, from, to),
		// OTA/iCal nights (read-only here).
		rowsUpTo(ctx, ctx.db.query('availability').withIndex('by_property_date',
			q => q.eq('propertyId', propertyId).gte('date', from).lt('date', to)), nightsBetween(from, to) * MAX_ROWS_PER_NIGHT),
	]);
	const ours = [
		...overlap.bookings.filter(booking => booking.status !== 'cancelled').map(booking => ({ start: booking.checkIn, end: booking.checkOut })),
		...hostBlocks.blocks,
	];
	const imported = nights.rows.filter(row => row.status !== 'available' && !row.bookingId && !row.dateBlockId
		// Our own stay or block, closed there because we told that site: it is on the calendar already.
		&& !(isOurs(row) && ours.some(range => range.start <= row.date && row.date < range.end))
		// The stay of a guest staff added is that booking.
		&& !overlap.bookings.some(booking => booking.status !== 'cancelled' && booking.checkIn <= row.date && row.date < booking.checkOut && isItsNight(booking.siteStay, row)));
	// Which stay each night belongs to, so two guests in a row are two bars with their own names.
	const stays = imported.some(row => row.icalSourceId) && budget.range()
		? (await ctx.db.query('icalStays').withIndex('by_propertyId_and_end', q => q.eq('propertyId', propertyId).gt('end', from)).take(500))
			.filter(stay => budget.document(stay) && !stay.goneAt && stay.start < to)
		: [];
	const blocks = imported.map((row): CalendarBlock => {
		const stay = stays.find(item => item.sourceId === row.icalSourceId && item.start <= row.date && row.date < item.end);
		return { propertyId: row.propertyId, date: row.date, source: row.source, ...(stay ? { stay: stay._id, ...(stay.guestName ? { name: stay.guestName } : {}), ...(mayBeGuest(stay.site, stay) ? {} : { closed: true as const }) } : {}) };
	});
	return { bookings: overlap.bookings, blocks, dateBlocks: hostBlocks.blocks, complete: overlap.complete && hostBlocks.complete && nights.whole };
}

/**
 * Villas, bookings, OTA blocks and host date blocks overlapping [from, to) for the admin calendar.
 * The Today strip requests bookings only and skips both block reads and villa projections.
 * Every read counts against one shared read budget. `complete` is false when there are more villas
 * than shown, a villa had more rows than one read can check, or the budget ran out; the calendar
 * then says so instead of passing a partial view off as the whole picture.
 */
export const listForAdmin = adminQuery({
	right: 'bookings',
	args: {
		from: v.string(), to: v.string(), propertyId: v.optional(v.id('properties')),
		bookingsOnly: v.optional(v.boolean()), includeRecordedStays: v.optional(v.boolean()),
		/** Days that passed (the same ones last year), to say per villa how many of their nights were sold. */
		before: v.optional(v.object({ from: v.string(), to: v.string() })), ...seenOnArg
	},
	handler: async (ctx, args) => {
		if (!(await canAccessResortDesk(ctx, 'bookings'))) {
			return { properties: [], bookings: [], blocks: [], dateBlocks: [], complete: true };
		}
		assertValidIsoDate(args.from, 'From date');
		assertValidIsoDate(args.to, 'To date');
		if (args.to <= args.from) refuse('refused', 'To date must be after from date');
		const { before } = args, days = Math.max(nightsBetween(args.from, args.to), before ? nightsBetween(before.from, before.to) : 0);
		if (before) {
			assertValidIsoDate(before.from, 'From date');
			assertValidIsoDate(before.to, 'To date');
		}
		if (days > MAX_CALENDAR_DAYS) refuse('refused', `Show at most ${MAX_CALENDAR_DAYS} days at a time`);

		const budget = readBudget(ctx);
		budget.range();
		const properties: ReturnType<typeof calendarProperty>[] = [];
		// Today's lists and day board say the villas' names; they ask for nothing else of them.
		const villas: Pick<ReturnType<typeof calendarProperty>, '_id' | 'name' | 'status'>[] | undefined = args.bookingsOnly && args.includeRecordedStays ? [] : undefined;
		const bookings: Doc<'bookings'>[] = [];
		const blocks: CalendarBlock[] = [];
		const dateBlocks: Doc<'dateBlocks'>[] = [];
		const villaIds: Id<'properties'>[] = [];
		let complete = true;
		const atOnce = whileRoom(ctx, VILLAS_AT_ONCE);
		// A group at a time from the list itself, so a long one never leaves the first villas' guests without room.
		let group: Doc<'properties'>[] = [];
		const readGroup = async () => {
			const read = await inGroups(group.map(property => () => calendarVilla(ctx, property._id, args)), group.length);
			for (const [index, villa] of read.entries()) {
				complete &&= villa?.complete ?? false;
				if (!villa) continue;
				if (!args.bookingsOnly) properties.push(calendarProperty(group[index]));
				villas?.push({ _id: group[index]._id, name: group[index].name, status: group[index].status });
				bookings.push(...villa.bookings);
				blocks.push(...villa.blocks);
				dateBlocks.push(...villa.dateBlocks);
			}
			group = [];
		};
		for await (const property of args.propertyId ? [await ctx.db.get(args.propertyId)] : ctx.db.query('properties')) {
			if (!property) continue;
			if (!budget.document(property) || villaIds.length === MAX_CALENDAR_VILLAS) {
				complete = false;
				break;
			}
			villaIds.push(property._id);
			group.push(property);
			if (group.length >= atOnce()) await readGroup();
		}
		await readGroup();

		// eslint-disable-next-line convex-queries/no-clock -- money: whose balance is worked out first; the page asks with its own days, new ones at midnight
		const now = Date.now();
		const reach = reachReader(ctx, ctx.operationsAccess), member = memberPrices(ctx), lateDay = lateArrivalDay(now);
		const withMoney = (list: Doc<'bookings'>[]) => inGroups(list.map(booking => async () => {
			// Its visits, and the bills with something of it: its own, those naming it, those charging its villa. What else
			// they take grows with its bills, so what the function really has left is asked too.
			const room = [1, 2, 3, 4].every(() => budget.range()) && await roomForMoney(ctx);
			// Somebody still to arrive: what was sold for them already, their pick-up too, paid or not.
			const arriving = Boolean(args.bookingsOnly && args.includeRecordedStays && !booking.stayStatus && booking.status === 'confirmed' && booking.checkIn < args.to
				// One leaving today only when they are a late arrival of last night or said to be still coming, as the lists have it.
				&& (booking.checkOut > args.from || booking.checkOut === args.from && (booking.checkIn >= lateDay || booking.stillComingOn))) && room;
			const bills = arriving ? await stayBills(ctx, booking, { list: true }) : undefined;
			const contact = await reach.guestContact(booking);
			const due = room ? await stayDue(ctx, booking, { on: member, bills }) : null;
			// Said, never dropped quietly: without its spa a balance looks smaller than it is.
			if (!due?.complete || bills?.listed === false) complete = false;
			return { ...toAdminBooking(booking, contact), ...(bills && due ? { extras: (await stayExtraRows(ctx, booking, due.goods, bills, Boolean(contact), reach)).extras } : {}), villaDue: due?.villa ?? 0, spaDue: due?.spa ?? 0, spaApart: due?.apart ?? 0, extrasDue: due?.extras ?? 0, extrasApart: due?.extrasApart ?? 0 };
		}), MONEY_AT_ONCE);
		// Today's guests first, before those who left in the days asked for too: whatever is read after them can never leave one of them looking as if nothing is owed.
		const day = resortTodayIso(now), here = (booking: Doc<'bookings'>) => booking.stayStatus === 'checked_in' || !booking.stayStatus && booking.checkIn <= day && booking.checkOut >= lateDay;
		const rows = [...await withMoney(bookings.filter(here)), ...await withMoney(bookings.filter(booking => !here(booking)))];
		if (args.bookingsOnly && args.includeRecordedStays) {
			// A guest who should have left, was never recorded as leaving and still owes stays listed for a month.
			// `to` is the day after the one listed.
			const since = addDaysIso(args.to, -1 - OVERDUE_DEPARTURE_DAYS);
			const departed = await inGroups(villaIds.map(propertyId => () => rowsUpTo(ctx, ctx.db.query('bookings').withIndex('by_property_stayStatus_checkOut',
				q => q.eq('propertyId', propertyId).eq('stayStatus', undefined).gte('checkOut', since).lte('checkOut', args.from)).order('desc'), MAX_UNRECORDED_DEPARTED)), atOnce);
			complete &&= departed.every(villa => villa.whole);
			const owing = departed.flatMap(villa => villa.rows).filter(booking => booking.status === 'confirmed' && stayMoney(booking).owed > 0);
			owing.sort((a, b) => b.checkOut.localeCompare(a.checkOut));
			if (owing.length > MAX_UNRECORDED_OWING) complete = false;
			// One whose money can't be worked out is left out, never listed as owing nothing.
			rows.push(...(await withMoney(owing.slice(0, MAX_UNRECORDED_OWING))).filter(row => row.villaDue + row.spaDue + row.extrasDue > 0));
		}
		// Last, with what is left: without it only last year is not said.
		const whole = complete && !budget.exhausted;
		const sold = before ? await inGroups(villaIds.map(propertyId => async () => ({ propertyId, nights: await nightsSoldIn(ctx, propertyId, before) })), atOnce) : [];
		return {
			properties,
			...(villas ? { villas } : {}),
			bookings: rows,
			blocks,
			...(before ? { before: sold.flatMap(({ propertyId, nights }) => nights ? [{ propertyId, ...nights }] : []) } : {}),
			dateBlocks: dateBlocks.map(({ _id, propertyId, start, end, reason }) => ({ _id, propertyId, start, end, reason })),
			complete: whole
		};
	}
});

/** Full booking detail for the admin sheet, including the private pay-link token while unpaid. */
export const getForAdmin = adminQuery({
	right: 'bookings',
	args: { bookingId: v.string(), ...seenOnArg },
	handler: async (ctx, args) => {
		if (!(await canAccessResortDesk(ctx, 'bookings'))) return null;
		const bookingId = ctx.db.normalizeId('bookings', args.bookingId);
		if (!bookingId) return null;
		const booking = await ctx.db.get(bookingId);
		if (!booking) return null;
		const property = await ctx.db.get(booking.propertyId);
		const confirmationDeliveries = await deliverySummaries(ctx, booking);
		const guestDelivery = confirmationDeliveries.find(row => row.recipient === 'guest');
		const payable = booking.status !== 'cancelled' && (booking.paymentStatus === 'pending' || (booking.rangeOffer && booking.rangeFinal && stayMoney(booking).owed > 0));
		const reviewableRange = await payableStayRangeOffer(ctx, booking, property);
		const redemption = booking.promotion ? await ctx.db.get(booking.promotion.redemptionId) : null;
		const reach = reachReader(ctx, ctx.operationsAccess), contact = await reach.guestContact(booking);
		const bills = await stayBills(ctx, booking, { list: true });
		const due = await stayDue(ctx, booking, { ahead: true, bills });
		const named = async (visit: Doc<'appointments'>) => ({ _id: visit._id, serviceName: visit.serviceNameSnapshot ?? (await ctx.db.get(visit.serviceId))?.name ?? 'Spa', start: visit.start });
		const [rows, unmarked, stillBooked] = await Promise.all([
			stayExtraRows(ctx, booking, due.goods, bills, Boolean(contact), reach),
			Promise.all(due.unmarked.map(async visit => ({ ...await named(visit), revision: visit.revision ?? 0 }))),
			Promise.all(due.stillBooked.map(async ({ visit, due: amount, counted }) => ({ ...await named(visit), due: amount, counted }))),
		]);
		return {
			...toAdminBooking(booking, contact),
			/** What the villa and the stay's spa still cost, at what its bill asks (stayDue). dueComplete is false when it has more visits or open bills than one read takes, spaComplete also when not every paid bill is looked at for `extras`. */
			villaDue: due.villa, spaDue: due.spa, dueComplete: due.complete, spaComplete: due.complete && bills.listed,
			/** Breakfast and other extras sold for the stay, not paid yet; `extrasApart` of it is on a bill of its own. */
			extrasDue: due.extras, extrasApart: due.extrasApart,
			/** `extras`: what its guests get, whoever pays, unpaid first; `extrasForOthers`: what it owes for another stay (stayExtraRows). */
			extras: rows.extras, extrasForOthers: rows.forOthers,
			/** Of spaDue: taken on the appointment itself, and still booked for today, which check-out asks about instead. */
			spaApart: due.apart, spaBooked: due.booked,
			/** Unpaid visits up to today still booked: check-out asks whether they were done or a no-show. */
			unmarked,
			/** Visits still booked that the bill Take payment opens asks for; `counted`: in spaDue already. */
			stillBooked,
			/** Set when its nights don't all cost the same: each run of nights at one price, first night first. */
			nightPrices: booking.nightPrices,
			...(reviewableRange ? { reviewableRange, rangedReviewComplete: Boolean(booking.rangeReview) } : {}),
			redemption: redemption ? { state: redemption.state, overLimit: redemption.overLimit ?? false } : null,
			/** Release 3a: which marketing link brought the booking (frozen at creation); null when none. */
			marketingAttribution: booking.marketingAttribution ?? null,
			/** What the guest told staff about how they heard of us; null when not recorded. */
			heardFrom: booking.heardFrom ?? null,
			/** Where the booking was made, and by which agent; null when not noted. */
			bookedThrough: booking.bookedThrough ?? null, agentName: booking.agentName ?? null,
			propertyName: property?.name ?? 'Unknown villa',
			propertyStatus: property?.status ?? 'archived',
			reopenVillaBlocker: archivedVillaBlocker(property, booking.checkIn),
			// The booking detail and property editor both require operations admin access.
			canOpenVilla: property !== null,
			subtotal: booking.subtotal,
			discountAmount: booking.discountAmount,
			priceOverride: booking.priceOverride ?? null,
			paidAt: booking.paidAt,
			refundedAt: booking.refundedAt,
			hasStripePayment: Boolean(booking.stripePaymentIntentId),
			// eslint-disable-next-line convex-queries/no-clock -- payment state: whether Stripe's checkout can still be paid; its own expiry event changes the booking
			checkoutLive: checkoutExpiresAt(booking) > Date.now(),
			adminNotes: contact ? booking.adminNotes : undefined,
			accessToken: payable && contact ? booking.accessToken : undefined,
			money: stayMoney(booking),
			createdBy: booking.createdBy,
			cancelledAt: booking.cancelledAt,
			cancelledBy: booking.cancelledBy,
			cancelReason: booking.cancelReason,
			...(booking.rangeCancelRefundTarget ? { rangeCancelRefundTarget: booking.rangeCancelRefundTarget } : {}),
			cancellationException: booking.cancellationException ?? null,
			/** What the guest agreed to online; null for staff-entered, chat-only and older stays. */
			termsAcceptance: booking.termsAcceptance ?? null,
			/** The policy saved when the stay was created (W11), which the guest is told keeps applying; '' when none was set, null for stays from before saved policies. */
			savedCancellationPolicy: stayPolicyText(booking) ?? null,
			/** Today's policy, shown only for stays with neither an agreement nor a saved policy, labelled as current. */
			currentCancellationPolicy: (await currentBookingTerms(ctx)).cancellationPolicy,
			/** Started before today: corrections default to not emailing the guest. */
			historical: isHistoricalStay(booking),
			guestEmailsOff: booking.guestEmailsOff ?? false,
			/** The chosen language the guest is written to; absent reads as English. */
			guestLocale: booking.guestLocale,
			/** The language we noticed them use, when nobody chose one. */
			noticedLocale: booking.noticedLocale,
			/** The guest's yes to booking updates on WhatsApp. */
			whatsappUpdates: booking.whatsappUpdates,
			/** The desk can offer a first guest confirmation while recording payment. */
			confirmationEmailed: (guestDelivery ?? confirmationDeliveries[0]).status !== 'unsent',
			confirmationDeliveries,
			/** What a staff action does about guest email when not told otherwise. */
			notifyByDefault: resolveNotify(undefined, booking)
		};
	}
});

/** Stays a search shows; one more is returned when there are others, so the screen can say so. */
const SEARCH_SHOWN = 20;
/** Stays read among those sharing the last four digits of a longer ending. */
const ENDING_READ = 200;

/** How a number typed from its start may be stored: as typed, or in its local or country form. */
function phonePrefixes(digits: string) {
	return [...new Set([digits, digits.startsWith('0') ? `66${digits.slice(1)}` : digits.startsWith('66') ? `0${digits.slice(2)}` : `66${digits}`])];
}

/**
 * Guest search by name, phone, email or confirmation code, in two bounded reads side by side. Indexes
 * find old stays too: a whole number in any shape, its last digits or its start; a whole email or its
 * start; a code or its start; names by word, also a word's start. The newest stays are read as well, for
 * any part of a name, email, code or number ("donald", "@example.org", middle digits); `older` says there
 * are stays beyond them. Someone with their own list finds a guest by phone or email only where they may
 * see them.
 */
async function staysFound(ctx: QueryCtx & { operationsAccess: StaffAccess }, query: string) {
	const nothing = { stays: [] as AdminBooking[], more: false, older: false };
	if (!(await canAccessResortDesk(ctx, 'bookings'))) return nothing;
	const raw = query.trim();
	const text = raw.toLowerCase();
	if (text.length < 2 || text.length > 100) return nothing;
	// A number copied from a phone's contacts can carry hidden marks and unusual dashes.
	const typed = asciiPhoneText(raw.replace(/\p{Cf}/gu, '')).trim();
	const digits = typed.replace(/\D/g, '');
	const phone = looksLikePhone(typed) && digits.length >= 3;
	const read = SEARCH_SHOWN + 1;
	const bookings = () => ctx.db.query('bookings');
	const startsWith = (value: string) => [value, `${value}\uffff`] as const;
	const whole = phone && phoneLookupDigits(typed).length ? phoneLookupDigits(typed) : digits.length >= 3 ? [digits] : [];
	// A word alone is searched as a whole code only: its start would bring up every code.
	const code = text.includes('@') ? null : raw.toUpperCase();
	const [byPhone, byEnding, byStart, byEmail, byCode, byName, newest] = await Promise.all([
		Promise.all(whole.map(form => bookings().withIndex('by_guestPhoneDigits', (q) => q.eq('guestPhoneDigits', form)).order('desc').take(read))).then(rows => rows.flat()),
		phone && digits.length >= 4 ? bookings().withIndex('by_guestPhoneLast4', (q) => q.eq('guestPhoneLast4', digits.slice(-4))).order('desc').take(digits.length === 4 ? read : ENDING_READ) : [],
		phone ? Promise.all(phonePrefixes(digits).map(form => bookings().withIndex('by_guestPhoneDigits', (q) => q.gte('guestPhoneDigits', startsWith(form)[0]).lt('guestPhoneDigits', startsWith(form)[1])).take(read))).then(rows => rows.flat()) : [],
		phone ? [] : bookings().withIndex('by_guestEmailNormalized', (q) => q.gte('guestEmailNormalized', startsWith(text)[0]).lt('guestEmailNormalized', startsWith(text)[1])).take(read),
		!code ? [] : bookings().withIndex('by_confirmationCode', (q) => /[\d-]/.test(code) ? q.gte('confirmationCode', startsWith(code)[0]).lt('confirmationCode', startsWith(code)[1]) : q.eq('confirmationCode', code)).take(read),
		bookings().withSearchIndex('search_guestName', (q) => q.search('guestName', raw)).take(read),
		bookings().order('desc').take(SEARCH_SCAN_LIMIT + 1)
	]);
	const newestFirst = (a: Doc<'bookings'>, b: Doc<'bookings'>) => b.createdAt - a.createdAt;
	const substring = newest.slice(0, SEARCH_SCAN_LIMIT).filter(
		(b) =>
			b.guestName.toLowerCase().includes(text) ||
			(b.guestEmail ?? '').toLowerCase().includes(text) ||
			(b.confirmationCode ?? '').toLowerCase().includes(text) ||
			(digits.length >= 3 && b.guestPhone.replace(/\D/g, '').includes(digits))
	);
	const exact = [...byPhone, ...byEmail.filter(b => b.guestEmailNormalized === text), ...byCode.filter(b => b.confirmationCode === code)];
	const partial = [...byName, ...substring, ...byEnding.filter(b => b.guestPhoneDigits.endsWith(digits)), ...byStart, ...byEmail, ...byCode];
	// Exact matches first, then name and part matches; newest first within each.
	const merged = new Map<Id<'bookings'>, Doc<'bookings'>>();
	for (const b of exact.sort(newestFirst)) merged.set(b._id, b);
	for (const b of partial.sort(newestFirst)) merged.set(b._id, b);
	const named = new Set([...byCode, ...byName].map(b => b._id));
	const reach = reachReader(ctx, ctx.operationsAccess), results: AdminBooking[] = [];
	for (const b of await withoutErasing(ctx, [...merged.values()], row => row.customerId)) {
		if (results.length === read) break;
		const contact = await reach.guestContact(b);
		if (contact || named.has(b._id) || b.guestName.toLowerCase().includes(text) || (b.confirmationCode ?? '').toLowerCase().includes(text)) results.push(toAdminBooking(b, contact));
	}
	return { stays: results.slice(0, SEARCH_SHOWN), more: results.length > SEARCH_SHOWN, older: newest.length > SEARCH_SCAN_LIMIT };
}

export const findStays = adminQuery({
	right: 'bookings',
	args: { query: v.string(), ...seenOnArg },
	handler: async (ctx, { query }) => await staysFound(ctx, query)
});

/** The same for a page opened before `findStays`, which draws the list itself. Remove it in the next release. */
export const searchBookings = adminQuery({
	right: 'bookings',
	args: { query: v.string(), ...seenOnArg },
	handler: async (ctx, { query }) => (await staysFound(ctx, query)).stays
});

/** Search a bounded date-indexed range for stays that can receive a Spa appointment. */
export const searchAttachableStays = adminQuery({
	args: { query: v.string(), date: v.string(), ...seenOnArg },
	handler: async (ctx, { query, date }) => {
		const text = query.trim().toLowerCase();
		if (text.length < 2 || text.length > 100 || !(await canAccessResortDesk(ctx, 'bookings'))) {
			return { stays: [], limited: false };
		}
		assertValidIsoDate(date, 'Appointment date');
		const { stays, limited } = await staysCovering(ctx, ctx.operationsAccess, { query: text, date });
		return {
			stays: stays.map(({ booking, villaName }) => ({
				_id: booking._id, guestName: booking.guestName, villaName, checkIn: booking.checkIn, checkOut: booking.checkOut,
				status: booking.stayStatus ?? booking.status, confirmationCode: booking.confirmationCode,
			})),
			limited,
		};
	}
});

/** The agents named on earlier bookings, offered while one is typed in "Booked through". */
export const listAgents = adminQuery({
	right: 'bookings',
	args: {},
	returns: v.array(v.string()),
	handler: async (ctx) => onlyToday(ctx.operationsAccess) || !await canAccessResortDesk(ctx, 'bookings') ? [] : await agentNames(ctx)
});

/**
 * Previous guests whose phone or email matches what the host is typing in the new-booking form.
 * Exact phone and email matches come from indexes (any age); partial ones from the most recent bookings.
 */
export const findGuests = adminQuery({
	right: 'bookings',
	args: { phone: v.optional(v.string()), email: v.optional(v.string()) },
	handler: async (ctx, args): Promise<GuestSuggestion[]> => {
		const phone = (args.phone ?? '').trim();
		const digits = phone.replace(/\D/g, '');
		const email = (args.email ?? '').trim().toLowerCase();
		const parsed = parsePhoneNumberFromString(phone);
		const national = parsed?.formatNational();
		const rawForms = [...new Set([phone, national, national?.replace(/\D/g, '')])]
			.filter((value): value is string => Boolean(value));
		// Country-aware input emits E.164; older bookings may hold national numbers.
		const digitForms = [...new Set([digits, parsed?.nationalNumber, national?.replace(/\D/g, '')])]
			.filter((value): value is string => Boolean(value && value.length >= 4));
		if (digits.length < 4 && email.length < 3) return [];
		// Earlier guests are everyone: with their own list a person needs `openAll` to look among them.
		// A suggestion is a guest's phone and email: nothing for someone who may not read those.
		if (onlyToday(ctx.operationsAccess) || !await seesContacts(ctx, ctx.operationsAccess)) return [];

		const [exactPhone, exactDigits, exactEmail, recent] = await Promise.all([
			// Raw national forms also find old contacts without guestPhoneDigits.
			Promise.all(rawForms.map((form) =>
				ctx.db.query('bookings').withIndex('by_guestPhone', (q) => q.eq('guestPhone', form)).order('desc').take(50)
			)).then((rows) => rows.flat()),
			Promise.all(digitForms.map((form) =>
				ctx.db.query('bookings').withIndex('by_guestPhoneDigits', (q) => q.eq('guestPhoneDigits', form)).order('desc').take(50)
			)).then((rows) => rows.flat()),
			email.includes('@')
				? ctx.db.query('bookings').withIndex('by_guestEmailNormalized', (q) => q.eq('guestEmailNormalized', email)).order('desc').take(50)
				: [],
			ctx.db.query('bookings').order('desc').take(SEARCH_SCAN_LIMIT)
		]);
		const seen = new Set<string>();
		const guests = new Map<string, GuestSuggestion>();
		for (const booking of await staysWithoutErasing(ctx, [...exactPhone, ...exactDigits, ...exactEmail, ...recent])) {
			if (seen.has(booking._id)) continue;
			seen.add(booking._id);
			const bookingDigits = booking.guestPhone.replace(/\D/g, '');
			const bookingEmail = (booking.guestEmail ?? '').toLowerCase();
			const matches =
				digitForms.some((form) => bookingDigits.includes(form)) || (email.length >= 3 && bookingEmail.includes(email));
			if (!matches) continue;
			const contact = parsePhoneNumberFromString(booking.guestPhone, 'TH');
			const key = contact?.isValid() && !contact.ext ? contact.number : bookingDigits || bookingEmail;
			const guest = guests.get(key);
			if (guest) {
				guest.stays++;
				if (booking.checkIn > guest.lastCheckIn) guest.lastCheckIn = booking.checkIn;
				guest.guestEmail ??= booking.guestEmail;
			} else {
				guests.set(key, {
					guestName: booking.guestName,
					guestPhone: booking.guestPhone,
					guestEmail: booking.guestEmail,
					stays: 1,
					lastCheckIn: booking.checkIn
				});
			}
		}
		return [...guests.values()].slice(0, MAX_GUEST_SUGGESTIONS);
	}
});

/** Preview the same pricing editBooking applies, without reserving capacity or changing the ledger. */
export const quoteBookingEdit = adminQuery({
	right: 'bookings',
	args: {
		bookingId: v.id('bookings'), propertySlug: v.string(), checkIn: v.string(), checkOut: v.string(), guests: v.number(),
		clearPriceOverride: v.optional(v.boolean()), revision: v.optional(v.number()),
		/** For a guest in the villa who leaves sooner: a price-range stay says what the nights slept cost (`leaving`). */
		leavingEarly: v.optional(v.boolean()),
		// A fresh subscription when the desk explicitly requests a new quote.
		refreshKey: v.optional(v.string())
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.revision, false);
		assertBookingEditable(booking);
		const property = await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', args.propertySlug)).first();
		if (!property) refuse('not_found', 'Property not found');
		const stayChanged = property._id !== booking.propertyId || args.checkIn !== booking.checkIn || args.checkOut !== booking.checkOut;
		// Archived historical stays still need a reason on save; the quote has no reason input.
		const shorter = isShorterStay(booking, { ...args, propertyId: property._id });
		if (stayChanged && !shorter) archivedVillaPolicy(property, args.checkIn, undefined, false);
		if (!shorter || args.guests !== booking.guests) assertCapacity(property, args.guests, { staff: true });
		const nights = assertStayDates(args.checkIn, args.checkOut, { allowPastCheckIn: true });
		const { pricing, nightGroups, addedNights, slept } = await planBookingEditPricing(ctx, booking, property, { checkIn: args.checkIn, checkOut: args.checkOut, nights }, args.clearPriceOverride ? null : undefined, admin.email, args.leavingEarly && shorter ? {} : undefined);
		if (stayChanged && !shorter) await assertStayFree(ctx, property._id, args.checkIn, args.checkOut, booking._id);
		const next = { ...booking, ...pricing };
		const promotion = next.priceOverride ? undefined : next.promotion;
		return {
			subtotal: next.subtotal, discountAmount: next.discountAmount, total: next.total, currency: next.currency,
			promotion: promotion ? { code: promotion.code, couponVersion: promotion.couponVersion, discount: promotion.discount } : null,
			couponRemoved: Boolean(booking.promotion && !next.promotion), repriced: pricing.total !== undefined,
			// Which nights keep their price and which are new, with what one night costs now.
			...(nightGroups ? { nights: {
				groups: nightGroups.map((group, index) => ({ nights: group.nights, total: group.subtotal - group.discount, added: addedNights > 0 && index === nightGroups.length - 1 })),
				rateNow: calculateDirectQuote(property, 1).directTotal,
			} } : {}),
			...(pricing.rangeOffer ? { rangeOffer: pricing.rangeOffer } : {}),
			...(slept !== undefined ? { leaving: { slept } } : {}),
			...(property._id !== booking.propertyId ? { movingGuests: await movingGuests(ctx, ctx.operationsAccess, booking, property._id) } : {})
		};
	}
});

/** What a ranged stay costs at the nightly rate being typed, before it is saved (finalizeStayRange). */
export const quoteStayFinal = adminQuery({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), rate: v.number() },
	handler: async (ctx, { bookingId, rate }) => {
		const booking = await loadBooking(ctx, bookingId);
		const offer = booking.rangeOffer;
		if (!offer || !Number.isSafeInteger(rate) || rate < offer.minimum || rate > offer.maximum) return null;
		const { code, notUsed, quote, priorCoupon, discount, total } = await planStayFinal(ctx, booking, offer, rate);
		const paid = stayMoney(booking).net;
		return { nights: offer.nights, subtotal: quote.subtotal, discount: quote.subtotal - total, total, currency: booking.currency, paid, due: Math.max(0, total - paid), credit: Math.max(0, paid - total),
			coupon: code ? { code, amount: priorCoupon ? priorCoupon.pricing.promotion?.discount ?? 0 : discount?.discount ?? 0, ...(notUsed ? { notUsed } : {}) } : null };
	}
});

/** When dates a guest is still paying for online are free again: null when something else has them, or nothing does. */
export const datesHeldUntil = adminQuery({
	right: 'bookings',
	args: { propertyId: v.id('properties'), checkIn: v.string(), checkOut: v.string(), excludeBookingId: v.optional(v.id('bookings')) },
	returns: v.union(v.object({ until: v.number(), payingUntil: v.union(v.number(), v.null()) }), v.null()),
	handler: async (ctx, args) => {
		if (!(await canAccessResortDesk(ctx, 'bookings'))) return null;
		assertStayDates(args.checkIn, args.checkOut, { allowPastCheckIn: true });
		const { bookings } = await scanOverlappingBookings(ctx, args.propertyId, args.checkIn, args.checkOut);
		const others = bookings.filter(booking => booking._id !== args.excludeBookingId && booking.status !== 'cancelled');
		const holds = others.map(booking => ({ until: unpaidHoldUntil(booking), payingUntil: checkoutExpiresAt(booking) || null })).sort((a, b) => (b.until ?? 0) - (a.until ?? 0));
		if (!holds.length || holds.some(hold => hold.until === null)) return null;
		const night = (await scanOverlappingDateBlocks(ctx, args.propertyId, args.checkIn, args.checkOut)).blocks.length;
		return night ? null : { until: holds[0].until!, payingUntil: holds[0].payingUntil };
	}
});

/**
 * Bookings the "Clean up" dialog offers to delete: deletable (unpaid pending or cancelled) and either
 * entered by hand in admin or created more than `olderThanDays` ago. Newest first.
 */
export const listCleanupCandidates = adminQuery({
	args: { olderThanDays: v.number(), refreshToken: v.optional(v.string()), ...seenOnArg },
	handler: async (ctx, args) => {
		alsoNeeds(ctx.operationsAccess, 'bookings');
		if (!Number.isSafeInteger(args.olderThanDays) || args.olderThanDays < 0) refuse('refused', 'Enter a number of days.');
		// eslint-disable-next-line convex-queries/no-clock -- decides which bookings may be deleted: unpaid holds that have run out
		const now = Date.now();
		const cutoff = now - args.olderThanDays * DAY_MS;
		const byStatus = (status: 'pending' | 'cancelled') =>
			ctx.db
				.query('bookings')
				.withIndex('by_status', (q) => q.eq('status', status))
				.order('desc')
				.take(CLEANUP_SCAN_LIMIT);
		const rows = [...(await byStatus('pending')), ...(await byStatus('cancelled'))];
		const reach = reachReader(ctx, ctx.operationsAccess);
		return await Promise.all(rows
			.filter((b) => deleteBlocker(b, now) === null && (b.source === 'admin' || b.createdAt <= cutoff))
			.sort((a, b) => b.createdAt - a.createdAt)
			.map(async b => toAdminBooking(b, await reach.guestContact(b))));
	}
});

/** The booking's payments, refunds and amounts, for the booking sheet and later receipt/refund screens. */
export const bookingFinancials = adminQuery({
	right: 'bookings',
	args: { bookingId: v.id('bookings') },
	handler: async (ctx, args) => {
		const booking = await ctx.db.get(args.bookingId);
		return booking ? await stayFinancials(ctx, booking) : null;
	}
});

/**
 * The booking's history, newest first (recordChanges, entity type `booking`). Starts when booking
 * history shipped; a deleted booking's history stays readable by id.
 */
export const bookingHistory = adminQuery({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), paginationOpts: paginationOptsValidator, ...seenOnArg },
	handler: async (ctx, args) => {
		const { numItems } = args.paginationOpts;
		if (!Number.isInteger(numItems) || numItems < 1 || numItems > 50) refuse('refused', 'Page size must be 1–50');
		const page = await ctx.db
			.query('recordChanges')
			.withIndex('by_entityType_and_entityId_and_recordedAt', (q) => q.eq('entityType', 'booking').eq('entityId', args.bookingId))
			.order('desc')
			.paginate(args.paginationOpts);
		if (await reachesContact(ctx, ctx.operationsAccess, 'bookings', args.bookingId)) return page;
		return { ...page, page: page.page.map(row => ({ ...row, before: withoutContactFields(row.before), after: withoutContactFields(row.after) })) };
	}
});

/** Appointments belonging to this stay, including paid/cancelled rows (not those taken back with Undo) and their active order. */
export const stayAppointments = adminQuery({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), ...seenOnArg },
	handler: async (ctx, { bookingId }) => {
		const booking = await loadBooking(ctx, bookingId);
		const rows = await readStayAppointments(ctx, bookingId);
		const { spa: spaDue, byVisit } = await stayDue(ctx, booking, { rows });
		const appointments = await Promise.all(rows.slice(0, MAX_STAY_APPOINTMENTS).filter(row => !wasUndone(row)).map(async (appointment) => {
			const order = await activeOrderFor(ctx, { appointmentId: appointment._id });
			const serviceName = appointment.serviceNameSnapshot ?? (await ctx.db.get(appointment.serviceId))?.name ?? 'Spa';
			return {
				_id: appointment._id, guestName: appointment.guestName, serviceName, start: appointment.start, price: visitCost(appointment),
				currency: appointment.currency, status: appointment.status, paymentStatus: appointment.paymentStatus,
				therapist: appointment.staffNameSnapshot ?? (await ctx.db.get(appointment.staffId))?.name ?? '', revision: appointmentRevision(appointment),
				/** Why it stays when the stay is cancelled; null: it can go with it. */
				stays: visitStays(appointment),
				/** What it still costs (a member pays less); 0 when nothing is owed for it now. */
				due: byVisit.get(appointment._id) ?? 0,
				onOrder: order ? { _id: order._id, title: orderTitle(order.orderNumber) } : null
			};
		}));
		return { appointments: appointments.sort((a, b) => a.start - b.start), spaDue, complete: rows.length <= MAX_STAY_APPOINTMENTS };
	}
});

/**
 * For booking from a chat: the language the guest writes in, and the newest stay tied to the chat worded for
 * them, so staff can send it back. No name, contact or link: it goes into the reply box as it is.
 */
export const chatBooking = adminQuery({
	right: 'bookings',
	args: { sessionId: v.id('conversations') },
	handler: async (ctx, { sessionId }) => {
		if (!(await canAccessResortDesk(ctx, 'bookings'))) return null;
		const chat = await chatGuestDetails(ctx, sessionId);
		const stay = await ctx.db.query('bookings').withIndex('by_chatSession', (q) => q.eq('chatSessionId', sessionId)).order('desc').first();
		const villa = stay && await ctx.db.get(stay.propertyId);
		if (!stay || !villa) return { locale: chat.locale, summary: null };
		const locale = stay.guestLocale ?? chat.locale ?? 'en', copy = GUEST_EMAIL_COPY[locale];
		return { locale: chat.locale, summary: [
			...(stay.status === 'confirmed' ? [fill(copy.confirmed.lead, { villa: villa.name })] : []),
			`${copy.villa}: ${villa.name}`,
			`${copy.checkIn}: ${stayDate(stay.checkIn, locale)}`,
			`${copy.checkOut}: ${stayDate(stay.checkOut, locale)}`,
			`${copy.nights}: ${stay.nights}`,
			`${copy.guests}: ${stay.guests}`,
			// A ranged stay has no total until staff set it.
			...(stay.total > 0 ? [`${copy.total}: ${formatMoney(stay.total, stay.currency)}`] : []),
			...(stay.confirmationCode ? [stay.confirmationCode] : []),
		].join('\n') };
	}
});
