import { bookedThroughName } from '../shared/bookedThrough';
import { paidOnSite } from '../shared/siteGuest';
import { ConvexError, v, type Infer } from 'convex/values';
import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { mergedStream } from 'convex-helpers/server/stream';
import { streams } from '../lib/streams';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { authenticatedMutation, authenticatedQuery, staffMutation, staffQuery } from '../auth/model';
import { ReadBudgetExceeded } from '../lib/readBudget';
import { CHANNEL_LABELS, CONSENT_WORDING, consentChannel, isMonthDay, WITHDRAWAL_WORDING } from '../shared/customerConsent';
import { stayState } from '../shared/customerValue';
import { isCalendarDate } from '../shared/dates';
import { sha256 } from '../shared/displayTokens';
import { LOYALTY_CURRENCY } from '../shared/loyalty';
import { appointmentMoney } from '../shared/appointmentMoney';
import { wasUndone } from '../shared/appointmentWindow';
import { roundMoney } from '../shared/orderMath';
import { holdLapsed } from '../shared/stayHold';
import { stayMoney } from '../shared/stayMoney';
import { resortMidnight, resortTodayIso } from '../shared/time';
import { cappedPage, requireCustomerSection } from './private/customerAccess';
import { markChaseStale } from './private/customerChaseQueue';
import { ledgerRows, orderedLedgerRows, ownedBenefits, ownedList, type LedgerRow, type Owner } from './private/customerLedger';
import { NAME_MAX } from './private/customerModel';
import { budgetedReads } from './private/customerReads';
import { consentState, recordConsent } from './private/consentModel';
import { claimGuest, resolveGuest, type GuestResolution } from './private/guestIdentity';
import { servicePolicy, stayPolicy } from './private/guestBookingPolicy';
import { pointsAccount, readProgram } from './private/loyaltyModel';
import { activeMemberships } from './private/membershipModel';
import { readGuestUnpaid } from './private/openBills';
import {
	bookingName, canSeeGuestStay, guestActor, guestOwners as ownerRecords, guestPointsSource, linkedGuest, ownsGuestCustomer, ownsGuestStay,
	requireLinkedGuest as requireGuest, type LinkedGuest as Guest,
} from './private/guestSession';
import { appendRecordHistory } from '../audit/model';
import { visitCost, visitReceived } from '../shared/serviceAddOns';

/**
 * The signed-in guest's own account. Every
 * endpoint derives the guest from the Clerk session (pos/private/guestIdentity.ts); none takes a
 * customer id, contact or booking token. Data endpoints return null until the account is linked.
 * Every response is a purpose-built projection: no staff notes, internal ids of spendable
 * instruments, staff names, provider ids, finance scores or other guests' details.
 */

// ---------------------------------------------------------------- identity

const unlinkedReason = v.union(v.literal('email_unverified'), v.literal('not_claimed'), v.literal('no_match'), v.literal('ambiguous'), v.literal('claimed_elsewhere'), v.literal('contact_changed'), v.literal('archived'));
const accountResult = v.union(
	v.object({ status: v.literal('linked'), name: v.string(), email: v.string(), guestSince: v.number(), linkedAt: v.number() }),
	v.object({ status: v.literal('unlinked'), reason: unlinkedReason, email: v.union(v.string(), v.null()), canClaim: v.boolean() }),
);

function accountView(resolved: GuestResolution): Infer<typeof accountResult> {
	return resolved.status === 'linked'
		? { status: 'linked', name: resolved.customer.name, email: resolved.email, guestSince: resolved.customer.createdAt, linkedAt: resolved.binding.linkedAt }
		: { status: 'unlinked', reason: resolved.reason, email: resolved.email, canClaim: resolved.reason === 'not_claimed' || (resolved.reason === 'contact_changed' && resolved.candidate !== null) };
}

export const account = authenticatedQuery({
	args: {},
	returns: accountResult,
	handler: async ctx => accountView(await resolveGuest(ctx, ctx.identity)),
});

/** Links this sign-in to the one active guest record with the same verified email. Idempotent. */
export const claim = authenticatedMutation({
	args: {},
	returns: accountResult,
	handler: async ctx => accountView(await claimGuest(ctx, ctx.identity)),
});

function today(value: string) {
	if (!isCalendarDate(value)) throw new ConvexError('Invalid date');
	return value;
}

// ---------------------------------------------------------------- bookings

const bookingStatus = v.union(v.literal('pending_payment'), v.literal('upcoming'), v.literal('in_house'), v.literal('in_progress'), v.literal('ended'), v.literal('completed'), v.literal('cancelled'), v.literal('no_show'));
const bookingRow = v.object({
	key: v.string(), kind: v.union(v.literal('stay'), v.literal('service')), title: v.string(), status: bookingStatus,
	from: v.string(), to: v.union(v.string(), v.null()), startAt: v.union(v.number(), v.null()), guests: v.union(v.number(), v.null()), reference: v.union(v.string(), v.null()),
});
type BookingRow = Infer<typeof bookingRow>;
type BookingStatus = Infer<typeof bookingStatus>;

function stayStatus(booking: Doc<'bookings'>, day: string, now: number): BookingStatus {
	if (booking.status === 'cancelled') return 'cancelled';
	if (booking.status === 'pending') return booking.checkOut < day || holdLapsed(booking, now) ? 'ended' : 'pending_payment';
	const state = stayState(booking, day);
	return state === 'completed' ? 'completed' : state === 'in_house' ? 'in_house' : 'upcoming';
}

function serviceStatus(appointment: Doc<'appointments'>, now: number): BookingStatus {
	switch (appointment.status) {
		case 'cancelled': return 'cancelled';
		case 'no_show': return 'no_show';
		case 'completed': return 'completed';
		case 'arrived': case 'in_service': return 'in_progress';
		default:
			if (appointment.paymentStatus === 'unpaid' && appointment.holdExpiresAt !== undefined) return appointment.holdExpiresAt <= now || appointment.end <= now ? 'ended' : 'pending_payment';
			return appointment.end < now ? 'ended' : appointment.start <= now ? 'in_progress' : 'upcoming';
	}
}

function propertyNames(ctx: QueryCtx) {
	const names = new Map<Id<'properties'>, Promise<string>>();
	return (id: Id<'properties'>) => {
		let name = names.get(id);
		if (!name) names.set(id, name = ctx.db.get(id).then(property => property?.name ?? 'Villa'));
		return name;
	};
}

async function stayRow(booking: Doc<'bookings'>, name: (id: Id<'properties'>) => Promise<string>, day: string, now: number): Promise<BookingRow> {
	return {
		key: `stay:${booking._id}`, kind: 'stay', title: await name(booking.propertyId), status: stayStatus(booking, day, now),
		from: booking.checkIn, to: booking.checkOut, startAt: null, guests: booking.guests, reference: booking.confirmationCode ?? null,
	};
}

function serviceRow(appointment: Doc<'appointments'>, now: number): BookingRow {
	return {
		key: `service:${appointment._id}`, kind: 'service', title: appointment.serviceNameSnapshot, status: serviceStatus(appointment, now),
		from: resortTodayIso(appointment.start), to: null, startAt: appointment.start, guests: null, reference: appointment.confirmationCode,
	};
}

const LIST = 50;
const ACTIVE: ReadonlySet<BookingStatus> = new Set(['pending_payment', 'upcoming', 'in_house', 'in_progress']);

async function readBookings(ctx: QueryCtx, guest: Guest, day: string) {
	const now = Date.now();
	const { owners, partial } = await ownerRecords(ctx, guest.customer);
	// Read both sides of today independently. A guest with many future reservations must still see
	// their current stay and nearest arrival before their most distant reservation.
	const midnight = resortMidnight(day);
	const db = streams(ctx.db);
	const [previousStays, nextStays, previousServices, nextServices] = await Promise.all([
		mergedStream(owners.map(owner => db.query('bookings').withIndex('by_customerId_and_checkIn', q =>
			q.eq('customerId', owner._id).lt('checkIn', day)).order('desc')), ['checkIn']).take(LIST + 1),
		mergedStream(owners.map(owner => db.query('bookings').withIndex('by_customerId_and_checkIn', q =>
			q.eq('customerId', owner._id).gte('checkIn', day)).order('asc')), ['checkIn']).take(LIST + 1),
		mergedStream(owners.map(owner => db.query('appointments').withIndex('by_attendeeId_and_start', q =>
			q.eq('attendeeId', owner._id).lt('start', midnight)).order('desc')), ['start']).take(LIST + 1),
		mergedStream(owners.map(owner => db.query('appointments').withIndex('by_attendeeId_and_start', q =>
			q.eq('attendeeId', owner._id).gte('start', midnight)).order('asc')), ['start']).take(LIST + 1),
	]);
	const more = partial || [previousStays, nextStays, previousServices, nextServices].some(group => group.length > LIST);
	const name = propertyNames(ctx);
	const rows = [
		...await Promise.all([...previousStays.slice(0, LIST), ...nextStays.slice(0, LIST)]
			.filter(stay => owners.some(owner => canSeeGuestStay(stay, owner, guest))).map(stay => stayRow(stay, name, day, now))),
		...[...previousServices.slice(0, LIST), ...nextServices.slice(0, LIST)].filter(appointment => !wasUndone(appointment)).map(appointment => serviceRow(appointment, now)),
	];
	const current = rows.filter(row => ACTIVE.has(row.status)).sort((a, b) => (a.startAt ?? Date.parse(a.from)) - (b.startAt ?? Date.parse(b.from)) || a.from.localeCompare(b.from));
	const past = rows.filter(row => !ACTIVE.has(row.status)).sort((a, b) => b.from.localeCompare(a.from) || (b.startAt ?? 0) - (a.startAt ?? 0));
	return { current, past, more };
}

export const bookings = authenticatedQuery({
	args: { today: v.string() },
	returns: v.union(v.null(), v.object({ current: v.array(bookingRow), past: v.array(bookingRow), more: v.boolean() })),
	handler: async (ctx, args) => {
		const guest = await linkedGuest(ctx);
		return guest ? readBookings(ctx, guest, today(args.today)) : null;
	},
});

/** Full date-ordered history beyond the overview window. Cursors never select a customer. */
export const bookingHistory = authenticatedQuery({
	args: { kind: v.union(v.literal('stay'), v.literal('service')), paginationOpts: paginationOptsValidator },
	returns: paginationResultValidator(bookingRow),
	handler: async (ctx, args) => {
		const guest = await requireGuest(ctx);
		const { owners } = await ownerRecords(ctx, guest.customer);
		const db = streams(ctx.db);
		const options = cappedPage(args.paginationOpts, LIST);
		// eslint-disable-next-line convex-queries/no-clock -- booking state: an unpaid hold past its deadline is over
		const now = Date.now();
		if (args.kind === 'service') {
			const page = await mergedStream(owners.map(owner => db.query('appointments').withIndex('by_attendeeId_and_start',
				q => q.eq('attendeeId', owner._id)).order('desc')), ['start']).paginate(options);
			return { ...page, page: page.page.filter(item => !wasUndone(item)).map(item => serviceRow(item, now)) };
		}
		const page = await mergedStream(owners.map(owner => db.query('bookings').withIndex('by_customerId_and_checkIn',
			q => q.eq('customerId', owner._id)).order('desc')), ['checkIn']).paginate(options);
		const name = propertyNames(ctx);
		return { ...page, page: await Promise.all(page.page.filter(stay => owners.some(owner => canSeeGuestStay(stay, owner, guest))).map(item => stayRow(item, name, resortTodayIso(now), now))) };
	},
});

// ---------------------------------------------------------------- points

const pointsEntry = v.object({
	key: v.string(), kind: v.union(v.literal('earned'), v.literal('reversed'), v.literal('expired'), v.literal('redeemed')),
	points: v.number(), at: v.number(), businessDate: v.string(), label: v.string(), bookingKey: v.union(v.string(), v.null()),
});
const pointsSummary = v.object({
	program: v.union(v.literal('on'), v.literal('off'), v.literal('none')),
	earnRule: v.union(v.null(), v.object({ points: v.number(), perAmount: v.number(), currency: v.literal('THB') })),
	balance: v.number(), expiresOn: v.union(v.string(), v.null()),
	earned: v.number(), reversed: v.number(), expired: v.number(), redeemed: v.number(),
});

async function readPointsSummary(ctx: QueryCtx, customerId: Id<'customers'>): Promise<Infer<typeof pointsSummary>> {
	const [program, account] = await Promise.all([readProgram(ctx), pointsAccount(ctx, customerId)]);
	return {
		program: program?.status ?? 'none',
		earnRule: program?.status === 'on' ? { points: program.rule.points, perAmount: program.rule.perAmount, currency: LOYALTY_CURRENCY } : null,
		balance: account?.balance ?? 0, expiresOn: account?.expiresOn ?? null,
		earned: account?.earned ?? 0, reversed: account?.reversed ?? 0, expired: account?.expired ?? 0, redeemed: account?.redeemed ?? 0,
	};
}

async function entryView(ctx: QueryCtx, entry: Doc<'pointsEntries'>, guest: Guest): Promise<Infer<typeof pointsEntry>> {
	const source = await guestPointsSource(ctx, entry, guest);
	return { key: entry._id, kind: entry.kind, points: entry.points, at: entry.at, businessDate: entry.businessDate, ...source };
}

/** The balance (equal to the sum of every entry) and one page of entries, newest first. */
export const points = authenticatedQuery({
	args: { paginationOpts: paginationOptsValidator },
	returns: v.union(v.null(), v.object({ summary: pointsSummary, entries: v.array(pointsEntry), next: v.union(v.string(), v.null()), isDone: v.boolean() })),
	handler: async (ctx, args) => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const page = await ctx.db.query('pointsEntries').withIndex('by_customerId_and_at', q => q.eq('customerId', guest.customer._id)).order('desc')
			.paginate({ numItems: Math.min(Math.max(1, Math.floor(args.paginationOpts.numItems)), 50), cursor: args.paginationOpts.cursor });
		return {
			summary: await readPointsSummary(ctx, guest.customer._id),
			entries: await Promise.all(page.page.map(entry => entryView(ctx, entry, guest))),
			next: page.isDone ? null : page.continueCursor, isDone: page.isDone,
		};
	},
});

// ---------------------------------------------------------------- overview

const membershipView = v.object({ name: v.string(), startsOn: v.string(), endsOn: v.string(), discountPercent: v.number(), categories: v.array(v.string()) });

async function currentMembership(ctx: QueryCtx, customerId: Id<'customers'>, day: string) {
	try {
		const [membership] = (await activeMemberships(ctx, customerId, day)).sort((a, b) => b.endsOn.localeCompare(a.endsOn));
		return { membership: membership ? { name: membership.name, startsOn: membership.startsOn, endsOn: membership.endsOn, discountPercent: membership.discountPercent, categories: [...membership.categories] } : null, partial: false };
	} catch (error) {
		if (error instanceof ConvexError) return { membership: null, partial: true };
		throw error;
	}
}

export const overview = authenticatedQuery({
	args: { today: v.string() },
	returns: v.union(v.null(), v.object({
		name: v.string(), guestSince: v.number(),
		membership: v.union(v.null(), membershipView), membershipUnknown: v.boolean(),
		bookings: v.object({ active: v.number(), current: v.union(v.null(), bookingRow), next: v.union(v.null(), bookingRow), more: v.boolean() }),
		points: pointsSummary,
	})),
	handler: async (ctx, args) => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const day = today(args.today);
		const list = await readBookings(ctx, guest, day);
		const membership = await currentMembership(ctx, guest.customer._id, day);
		return {
			name: guest.customer.name, guestSince: guest.customer.createdAt,
			membership: membership.membership, membershipUnknown: membership.partial,
			bookings: {
				active: list.current.length,
				current: list.current.find(row => row.status === 'in_house' || row.status === 'in_progress') ?? null,
				next: list.current.find(row => row.status === 'upcoming' || row.status === 'pending_payment') ?? null,
				more: list.more,
			},
			points: await readPointsSummary(ctx, guest.customer._id),
		};
	},
});

// ---------------------------------------------------------------- booking detail

const moneyView = v.object({ currency: v.string(), total: v.number(), paid: v.number(), refunded: v.number(), owed: v.number(), paidOn: v.optional(v.string()) });
const bookingDetail = v.object({
	row: bookingRow, nights: v.union(v.number(), v.null()), money: moneyView,
	cancellationPolicy: v.union(v.string(), v.null()), points: v.array(pointsEntry), services: v.array(bookingRow), stayKey: v.union(v.string(), v.null()),
});

/** One booking the guest owns; null for a malformed key, a missing booking or someone else's (the same answer). */
export const booking = authenticatedQuery({
	args: { key: v.string() },
	returns: v.union(v.null(), bookingDetail),
	handler: async (ctx, args) => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const [kind, raw, extra] = args.key.split(':');
		if (!raw || extra !== undefined) return null;
		// eslint-disable-next-line convex-queries/no-clock -- booking state and what is owed: both end with the hold
		const now = Date.now();
		const day = resortTodayIso(now);
		const entriesFor = async (rows: Doc<'pointsEntries'>[]) => Promise.all(rows.filter(entry => entry.customerId === guest.customer._id).sort((a, b) => b.at - a.at).map(entry => entryView(ctx, entry, guest)));
		if (kind === 'stay') {
			const id = ctx.db.normalizeId('bookings', raw ?? '');
			const stay = id ? await ctx.db.get(id) : null;
			if (!stay || !await ownsGuestStay(ctx, stay, guest)) return null;
			const money = stayMoney(stay);
			const services = await ctx.db.query('appointments').withIndex('by_booking', q => q.eq('bookingId', stay._id)).take(LIST);
			const own: BookingRow[] = [];
			for (const appointment of services) if (!wasUndone(appointment) && await ownsGuestCustomer(ctx, appointment.attendeeId, guest)) own.push(serviceRow(appointment, now));
			return {
				row: await stayRow(stay, propertyNames(ctx), day, now), nights: stay.nights,
				money: { currency: money.currency, total: money.total, paid: money.net, refunded: money.refunded, owed: money.owed, ...(paidOnSite(stay) ? { paidOn: bookedThroughName(paidOnSite(stay)!) } : {}) },
				cancellationPolicy: stayPolicy(stay),
				points: await entriesFor(await ctx.db.query('pointsEntries').withIndex('by_bookingId', q => q.eq('bookingId', stay._id)).take(LIST)),
				services: own.sort((a, b) => (a.startAt ?? 0) - (b.startAt ?? 0)), stayKey: null,
			};
		}
		if (kind === 'service') {
			const id = ctx.db.normalizeId('appointments', raw ?? '');
			const appointment = id ? await ctx.db.get(id) : null;
			if (!appointment || !await ownsGuestCustomer(ctx, appointment.attendeeId, guest)) return null;
			const total = visitCost(appointment), { net: paid, refunded } = visitReceived(appointment);
			const stay = appointment.bookingId ? await ctx.db.get(appointment.bookingId) : null;
			return {
				row: serviceRow(appointment, now), nights: null,
				money: { currency: appointment.currency, total, paid, refunded, owed: appointmentMoney(appointment).expected },
				cancellationPolicy: servicePolicy(appointment),
				points: await entriesFor(await ctx.db.query('pointsEntries').withIndex('by_appointmentId', q => q.eq('appointmentId', appointment._id)).take(LIST)),
				services: [], stayKey: stay && await ownsGuestStay(ctx, stay, guest) ? `stay:${stay._id}` : null,
			};
		}
		return null;
	},
});

// ---------------------------------------------------------------- bills

const billView = v.object({ key: v.string(), title: v.string(), due: v.union(v.number(), v.null()), currency: v.string(), state: v.union(v.literal('due'), v.literal('paying'), v.literal('pending_review')), updatedAt: v.number() });

/** What the guest's open bills still owe, as the staff Money card prices them. Totals per currency, never across currencies. */
export const bills = authenticatedQuery({
	args: { today: v.string() },
	returns: v.union(v.null(), v.object({ bills: v.array(billView), totals: v.array(v.object({ currency: v.string(), due: v.number(), count: v.number() })), pendingReview: v.number(), more: v.boolean() })),
	handler: async (ctx, args) => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const { bills: read, more } = await readGuestUnpaid(ctx, guest.customer._id, today(args.today));
		const views = read.map((bill, index) => {
			const priced = bill.state === 'due' || bill.state === 'paying';
			return { key: `bill:${index}`, title: bill.title, due: priced ? bill.due : null, currency: bill.currency, state: priced ? bill.state as 'due' | 'paying' : 'pending_review' as const, updatedAt: bill.updatedAt };
		});
		const totals = new Map<string, { currency: string; due: number; count: number }>();
		for (const bill of views) {
			if (bill.due === null) continue;
			const total = totals.get(bill.currency) ?? { currency: bill.currency, due: 0, count: 0 };
			total.due = roundMoney(total.due + bill.due);
			total.count++;
			totals.set(bill.currency, total);
		}
		return { bills: views, totals: [...totals.values()], pendingReview: views.filter(bill => bill.due === null).length, more };
	},
});

// ---------------------------------------------------------------- wallet

const walletItem = v.object({
	key: v.string(), kind: v.union(v.literal('package'), v.literal('voucher'), v.literal('credit')), label: v.string(), branch: v.union(v.string(), v.null()),
	balance: v.number(), total: v.number(), unit: v.union(v.literal('sessions'), v.literal('satang')), currency: v.union(v.literal('THB'), v.null()),
	state: v.union(v.literal('active'), v.literal('paused'), v.literal('held'), v.literal('expired'), v.literal('used'), v.literal('disabled')),
	expiresAt: v.union(v.number(), v.null()), expiringSoon: v.boolean(), lastUsedAt: v.union(v.number(), v.null()),
});

/** Membership, packages, vouchers and branch-held credit. No codes or instrument ids: those spend at Checkout. */
export const wallet = authenticatedQuery({
	args: { today: v.string() },
	returns: v.union(v.null(), v.object({ membership: v.union(v.null(), membershipView), items: v.array(walletItem), partial: v.boolean() })),
	handler: async ctx => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		// eslint-disable-next-line convex-queries/no-clock -- voucher and package expiry: the server's day decides; `today` only asks again
		const now = Date.now();
		const day = resortTodayIso(now);
		const membership = await currentMembership(ctx, guest.customer._id, day);
		let partial = membership.partial;
		const read = budgetedReads(ctx, () => { partial = true; });
		const { owners, partial: ownersPartial } = await ownerRecords(ctx, guest.customer);
		if (ownersPartial) partial = true;
		const rows: LedgerRow[] = [];
		const owned = ownedList();
		try {
			await ownedBenefits(ctx, owners.map((owner, index): Owner => ({ _id: owner._id, name: owner.name, merged: index > 0 })), read, now, owned);
		} catch (error) {
			if (!(error instanceof ReadBudgetExceeded)) throw error;
			partial = true;
		}
		if (owned.liveCut || owned.historyCut) partial = true;
		if (await ledgerRows(ctx, owned, read, now, rows)) partial = true;
		return {
			membership: membership.membership,
			items: await Promise.all(orderedLedgerRows(rows).map(async row => ({
				// The selected card must follow the same instrument through a reactive reorder.
				key: (await sha256(`guest-wallet:${guest.customer._id}:${row.sourceId}`)).slice(0, 32),
				kind: row.kind, label: row.label, branch: row.branch, balance: row.balance, total: row.total,
				unit: row.kind === 'package' ? 'sessions' as const : 'satang' as const, currency: row.kind === 'package' ? null : 'THB' as const,
				state: row.state, expiresAt: row.expiresAt, expiringSoon: row.expiringSoon, lastUsedAt: row.lastUsedAt,
			}))),
			partial,
		};
	},
});

// ---------------------------------------------------------------- profile

export const profile = authenticatedQuery({
	args: {},
	returns: v.union(v.null(), v.object({
		name: v.string(), email: v.string(), phone: v.union(v.string(), v.null()),
		birthday: v.union(v.string(), v.null()), anniversary: v.union(v.string(), v.null()), revision: v.number(), occasionsRevision: v.number(),
	})),
	handler: async ctx => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const { customer } = guest;
		return {
			name: customer.name, email: guest.email, phone: customer.phone ?? null, birthday: customer.birthday ?? null, anniversary: customer.anniversary ?? null,
			revision: customer.revision ?? 0, occasionsRevision: customer.occasionsRevision ?? 0,
		};
	},
});

const stale = () => new ConvexError({ code: 'STALE', message: 'Your details changed since you opened them. Review them again.' });

/** The guest corrects their name. Receipts and bookings keep the name recorded at the time. */
export const updateName = authenticatedMutation({
	args: { name: v.string(), expectedRevision: v.number() },
	returns: v.object({ revision: v.number() }),
	handler: async (ctx, args) => {
		const guest = await requireGuest(ctx);
		const customer = guest.customer;
		const revision = customer.revision ?? 0;
		if (args.expectedRevision !== revision) throw stale();
		const name = args.name.trim().replace(/\s+/g, ' ');
		if (!name || name.length > NAME_MAX) throw new ConvexError({ code: 'INVALID_NAME', message: `Enter your name (at most ${NAME_MAX} characters).` });
		if (name === customer.name) return { revision };
		await ctx.db.patch(customer._id, { name, revision: revision + 1, updatedAt: Date.now() });
		const normalizedName = bookingName(name);
		const laterNames = guest.binding.laterStayNames ?? [];
		if (!laterNames.some(later => later.name === normalizedName)) {
			await ctx.db.patch(guest.binding._id, { laterStayNames: [
				{ name: normalizedName, recordedAt: Date.now() }, ...laterNames,
			].slice(0, 10) });
		}

		await appendRecordHistory(ctx, { entityType: 'customer', entityId: customer._id, actor: guestActor(guest), kind: 'edited', reason: 'Guest account', before: { name: customer.name }, after: { name } });
		return { revision: revision + 1 };
	},
});

const occasionArg = v.union(v.string(), v.null());
export const setOccasions = authenticatedMutation({
	args: { birthday: occasionArg, anniversary: occasionArg, expectedRevision: v.number() },
	returns: v.object({ revision: v.number() }),
	handler: async (ctx, args) => {
		const guest = await requireGuest(ctx);
		const customer = guest.customer;
		const revision = customer.occasionsRevision ?? 0;
		if (args.expectedRevision !== revision) throw stale();
		for (const value of [args.birthday, args.anniversary]) {
			if (value !== null && !isMonthDay(value)) throw new ConvexError({ code: 'INVALID_OCCASION', message: 'Choose a month and a day that exists.' });
		}
		const before = { birthday: customer.birthday ?? null, anniversary: customer.anniversary ?? null };
		if (before.birthday === args.birthday && before.anniversary === args.anniversary) return { revision };
		await ctx.db.patch(customer._id, { birthday: args.birthday ?? undefined, anniversary: args.anniversary ?? undefined, occasionsRevision: revision + 1 });
		await appendRecordHistory(ctx, { entityType: 'customerOccasions', entityId: customer._id, actor: guestActor(guest), kind: 'edited', reason: 'Guest account', before, after: { birthday: args.birthday, anniversary: args.anniversary } });
		await markChaseStale(ctx, [customer._id]);
		return { revision: revision + 1 };
	},
});

// ---------------------------------------------------------------- consent

export const consent = authenticatedQuery({
	args: {},
	returns: v.union(v.null(), v.object({
		channels: v.array(v.object({ channel: consentChannel, label: v.string(), granted: v.union(v.boolean(), v.null()), at: v.union(v.number(), v.null()), byGuest: v.boolean() })),
		wording: v.object({ version: v.string(), text: v.string() }), withdrawal: v.object({ version: v.string(), text: v.string() }),
	})),
	handler: async ctx => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const state = await consentState(ctx, guest.customer._id);
		return {
			channels: state.map(({ channel, event }) => ({ channel, label: CHANNEL_LABELS[channel], granted: event?.granted ?? null, at: event?.at ?? null, byGuest: event?.source === 'guest_account' })),
			wording: { version: CONSENT_WORDING.version, text: CONSENT_WORDING.text },
			withdrawal: { version: WITHDRAWAL_WORDING.version, text: WITHDRAWAL_WORDING.text },
		};
	},
});

/** The guest turns offers on one channel on (after reading the consent wording) or off. Same append-only log staff see. */
export const setConsent = authenticatedMutation({
	args: { channel: consentChannel, granted: v.boolean(), wording: v.string() },
	returns: v.object({ changed: v.number() }),
	handler: async (ctx, args) => {
		const guest = await requireGuest(ctx);
		const changed = await recordConsent(ctx, { email: guestActor(guest), name: 'Guest (signed in)' }, {
			customerId: guest.customer._id, channels: [args.channel], granted: args.granted, source: 'guest_account', wording: args.wording,
		});
		return { changed };
	},
});

/** Turns off every channel that is on now. */
export const withdrawAll = authenticatedMutation({
	args: { wording: v.string() },
	returns: v.object({ changed: v.number() }),
	handler: async (ctx, args) => {
		const guest = await requireGuest(ctx);
		const on = (await consentState(ctx, guest.customer._id)).filter(entry => entry.event?.granted).map(entry => entry.channel);
		if (!on.length) {
			if (args.wording !== WITHDRAWAL_WORDING.version) throw new ConvexError('The consent wording changed. Reopen it.');
			return { changed: 0 };
		}
		const changed = await recordConsent(ctx, { email: guestActor(guest), name: 'Guest (signed in)' }, {
			customerId: guest.customer._id, channels: on, granted: false, source: 'guest_account', wording: args.wording,
		});
		return { changed };
	},
});

// ---------------------------------------------------------------- staff: the profile's guest-account link

/** Whether a guest account is connected to this customer (company-wide Customers staff). No sign-in details beyond the matched email. */
export const linkStatus = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	returns: v.union(v.null(), v.object({ id: v.id('guestAccounts'), linkedAt: v.number(), email: v.string() })),
	handler: async (ctx, { customerId }) => {
		requireCustomerSection(ctx.staff, 'directory');
		const binding = await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', customerId)).first();
		return binding ? { id: binding._id, linkedAt: binding.linkedAt, email: binding.emailNormalized } : null;
	},
});

/** Disconnects the guest account from this customer (for example a shared email); the guest can claim again only if their verified email still matches exactly one record. */
export const removeLink = staffMutation({
	capability: 'customers',
	args: { customerId: v.id('customers'), expectedBinding: v.id('guestAccounts') },
	returns: v.object({ removed: v.boolean() }),
	handler: async (ctx, { customerId, expectedBinding }) => {
		requireCustomerSection(ctx.staff, 'directory');
		const binding = await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', customerId)).first();
		if (!binding) return { removed: false };
		if (binding._id !== expectedBinding) throw new ConvexError({ code: 'STALE', message: 'The sign-in link changed. Review the current link.' });
		const pending = await ctx.db.query('guestContactChanges').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', binding.tokenIdentifier)).unique();
		if (pending) await ctx.db.delete(pending._id);
		await ctx.db.delete(binding._id);
		await appendRecordHistory(ctx, { entityType: 'customerGuestAccount', entityId: customerId, actor: ctx.staff.email, kind: 'removed', before: { email: binding.emailNormalized, linkedAt: binding.linkedAt }, after: null });
		return { removed: true };
	},
});
