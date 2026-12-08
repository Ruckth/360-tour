import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { authenticatedMutation, authenticatedQuery } from '../auth/model';
import { queueCancellationEmail, releaseBookingDates, writeBooking } from '../bookings/model';
import { cancelAppointmentRecord } from '../services/model';
import { appendRecordHistory } from '../settings/model';
import { appointmentRevision } from '../shared/appointmentWindow';
import { bookingRevision } from '../shared/bookingMoney';
import { addDays, isCalendarDate } from '../shared/dates';
import { resortLocalParts, resortTodayIso } from '../shared/time';
import { closeTask, MAX_FOLLOW_UPS, syncChase } from './private/followUpModel';
import { serviceEligibility, servicePolicy, stayEligibility, stayPolicy, type Eligibility } from './private/guestBookingPolicy';
import {
	guestActor as actor, linkedGuest, ownsGuestCustomer, ownsGuestStay, requireLinkedGuest as requireGuest, type LinkedGuest as Guest,
} from './private/guestSession';
import { openOrderCharging } from './private/orderLinks';

/**
 * Self-service change and cancel for the signed-in guest's own bookings (guest account, My bookings).
 * The guest is derived from the Clerk session through the same binding as pos/guestAccount.ts; a
 * booking is addressed only by its opaque account key (`stay:<id>` / `service:<id>`) and answered only
 * when it belongs to the guest's record (or a record merged into it). Someone else's booking, a
 * malformed key and a missing booking get the same answer.
 *
 * Live: cancelling an unpaid, unconfirmed, future booking with nothing attached (pos/private/
 * guestBookingPolicy.ts), through the same writes the resort's own guest cancel uses (history,
 * dates released, coupon/affiliate sync, cancellation email). Everything else (refunds, paid or
 * confirmed bookings, changes of date or time) is a request: a follow-up due today on the guest's
 * customer record, in the staff To chase queue, with the guest's message in its history. Nothing is
 * refunded, moved or promised by these endpoints.
 */

// ---------------------------------------------------------------- shared

const notFound = () => new ConvexError({ code: 'NOT_FOUND', message: 'This booking is no longer in your account.' });
const stale = () => new ConvexError({ code: 'STALE', message: 'This booking changed since you opened it. Review it again.' });

type Target =
	| { kind: 'stay'; key: string; doc: Doc<'bookings'>; title: string; revision: number; eligibility: Eligibility; policy: string | null; reference: string | null; when: string }
	| { kind: 'service'; key: string; doc: Doc<'appointments'>; title: string; revision: number; eligibility: Eligibility; policy: string | null; reference: string | null; when: string };

/** Stays with more booked services than this are treated as having some (a request), never read further. */
const STAY_SERVICES = 20;

/** One of the guest's own bookings with what they may do now; null when it is not theirs (or not a booking). */
async function ownTarget(ctx: QueryCtx, guest: Guest, key: string): Promise<Target | null> {
	const [kind, raw, extra] = key.split(':');
	if (extra !== undefined || !raw) return null;
	const now = Date.now();
	if (kind === 'stay') {
		const id = ctx.db.normalizeId('bookings', raw);
		const stay = id ? await ctx.db.get(id) : null;
		if (!stay || !await ownsGuestStay(ctx, stay, guest)) return null;
		const services = await ctx.db.query('appointments').withIndex('by_booking', q => q.eq('bookingId', stay._id)).take(STAY_SERVICES + 1);
		const activeServices = services.filter(row => row.status !== 'cancelled' && row.status !== 'no_show').length;
		const onResortBill = stay.status !== 'cancelled' && (await openOrderCharging(ctx, { bookingId: stay._id })) !== null;
		const property = await ctx.db.get(stay.propertyId);
		return {
			kind, key: `stay:${stay._id}`, doc: stay, title: property?.name ?? 'Villa', revision: bookingRevision(stay),
			eligibility: stayEligibility(stay, { today: resortTodayIso(now), now, activeServices, onResortBill }),
			policy: stayPolicy(stay), reference: stay.confirmationCode ?? null, when: `${stay.checkIn} to ${stay.checkOut}`,
		};
	}
	if (kind === 'service') {
		const id = ctx.db.normalizeId('appointments', raw);
		const appointment = id ? await ctx.db.get(id) : null;
		if (!appointment || !await ownsGuestCustomer(ctx, appointment.attendeeId, guest)) return null;
		const onResortBill = appointment.status !== 'cancelled' && (await openOrderCharging(ctx, { appointmentId: appointment._id })) !== null;
		const local = resortLocalParts(appointment.start);
		return {
			kind, key: `service:${appointment._id}`, doc: appointment, title: appointment.serviceNameSnapshot, revision: appointmentRevision(appointment),
			eligibility: serviceEligibility(appointment, { now, onResortBill }),
			policy: servicePolicy(appointment), reference: appointment.confirmationCode, when: `${local.date} ${local.time}`,
		};
	}
	return null;
}

const requestKind = v.union(v.literal('cancel'), v.literal('change'));
type RequestKind = Infer<typeof requestKind>;
const requestKey = (kind: RequestKind, target: Pick<Target, 'key'>) => `guest-request:${kind}:${target.key}`;

/** The guest's open (or snoozed) request of this kind for this booking, if staff have not closed it. */
async function openRequest(ctx: QueryCtx, guest: Guest, kind: RequestKind, target: Pick<Target, 'key'>) {
	const rows = await ctx.db.query('followUps')
		.withIndex('by_sourceKey_and_customerId', q => q.eq('sourceKey', requestKey(kind, target)).eq('customerId', guest.customer._id))
		.take(10);
	return rows.find(row => row.status !== 'done') ?? null;
}

// ---------------------------------------------------------------- query

const mode = v.union(v.literal('self'), v.literal('request'), v.literal('unavailable'), v.literal('wait'));
const blocker = v.union(
	v.literal('cancelled'), v.literal('finished'), v.literal('started'), v.literal('money'), v.literal('confirmed'),
	v.literal('benefit'), v.literal('resort_bill'), v.literal('linked_services'), v.literal('payment_open'),
);
const requestView = v.union(v.null(), v.object({ at: v.number(), state: v.union(v.literal('open'), v.literal('in_progress')) }));
const actionsView = v.object({
	key: v.string(), kind: v.union(v.literal('stay'), v.literal('service')), revision: v.number(),
	cancel: mode, change: mode, blocker: v.union(v.null(), blocker),
	/** The cancellation policy text recorded with the booking ('': a blank policy was saved; null: none recorded; the resort's general terms apply). */
	policy: v.union(v.string(), v.null()),
	requests: v.object({ cancel: requestView, change: requestView }),
});

function requestState(row: Doc<'followUps'> | null): Infer<typeof requestView> {
	return row ? { at: row.createdAt, state: row.ownerEmail || row.lastOutcome ? 'in_progress' : 'open' } : null;
}

/** What the guest may do with one of their bookings now; null for anything that is not theirs. */
export const bookingActions = authenticatedQuery({
	args: { key: v.string() },
	returns: v.union(v.null(), actionsView),
	handler: async (ctx, args) => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const target = await ownTarget(ctx, guest, args.key);
		if (!target) return null;
		const [cancel, change] = await Promise.all([openRequest(ctx, guest, 'cancel', target), openRequest(ctx, guest, 'change', target)]);
		return {
			key: target.key, kind: target.kind, revision: target.revision,
			cancel: target.eligibility.cancel, change: target.eligibility.change, blocker: target.eligibility.blocker,
			policy: target.policy, requests: { cancel: requestState(cancel), change: requestState(change) },
		};
	},
});

// ---------------------------------------------------------------- cancel (self-service)

/**
 * Cancels the guest's own booking when the rules allow it now (`bookingActions.cancel === 'self'`),
 * checked again here against the revision the guest saw. A concurrent payment, staff edit or second
 * tab makes this refuse (STALE / NOT_ELIGIBLE) rather than act on what the guest did not see. Repeating
 * a cancel that already went through answers `already_cancelled`.
 */
export const cancelBooking = authenticatedMutation({
	args: { key: v.string(), expectedRevision: v.number() },
	returns: v.object({ state: v.union(v.literal('cancelled'), v.literal('already_cancelled')) }),
	handler: async (ctx, args) => {
		const guest = await requireGuest(ctx);
		const target = await ownTarget(ctx, guest, args.key);
		if (!target) throw notFound();
		if (target.doc.status === 'cancelled') return { state: 'already_cancelled' as const };
		if (target.revision !== args.expectedRevision) throw stale();
		if (target.eligibility.cancel !== 'self') {
			throw new ConvexError({ code: 'NOT_ELIGIBLE', blocker: target.eligibility.blocker, message: 'This booking can no longer be cancelled here. Send the resort a request instead.' });
		}
		const by = actor(guest);
		if (target.kind === 'stay') {
			const stay = target.doc;
			await writeBooking(ctx, stay, { status: 'cancelled', cancelledAt: Date.now(), cancelledBy: by, cancelReason: 'Cancelled by the guest in their account' }, { actor: by, kind: 'cancelled', reason: 'Guest account' }, { guestAccountCancellation: true });
			await queueCancellationEmail(ctx, stay);
			await releaseBookingDates(ctx, stay);
		} else {
			await cancelAppointmentRecord(ctx, target.doc, { actor: by, reason: 'Cancelled by the guest in their account' });
		}
		// Requests about this booking are answered by the cancellation itself.
		for (const kind of ['cancel', 'change'] as const) {
			const open = await openRequest(ctx, guest, kind, target);
			if (open) await closeTask(ctx, open, 'cleared');
		}
		await syncChase(ctx, guest.customer._id);
		return { state: 'cancelled' as const };
	},
});

// ---------------------------------------------------------------- request (resort-handled)

const MESSAGE_MAX = 500;
const TITLE_MAX = 200;

function dayLabel(date: string) {
	return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function requestTitle(kind: RequestKind, target: Target, preferred: string | null, message: string) {
	const what = kind === 'cancel' ? 'Guest asks to cancel' : target.kind === 'stay' ? 'Guest asks to change dates' : 'Guest asks to change date or time';
	const ref = target.reference ? ` (${target.reference})` : '';
	const head = `${what}: ${target.title}, ${target.when}${ref}${preferred ? ` → ${preferred}` : ''}`;
	const full = message ? `${head}. “${message}”` : head;
	return full.length <= TITLE_MAX ? full : `${full.slice(0, TITLE_MAX - 1)}…`;
}

function preferredText(target: Target, from: string | null, to: string | null, today: string) {
	if (from === null && to === null) return null;
	if (from === null || !isCalendarDate(from) || (to !== null && !isCalendarDate(to))) throw new ConvexError({ code: 'INVALID_DATES', message: 'Choose dates that exist.' });
	if (from < today) throw new ConvexError({ code: 'INVALID_DATES', message: 'Choose today or a later date.' });
	if (from > addDays(today, 730)) throw new ConvexError({ code: 'INVALID_DATES', message: 'Choose a date within the next two years.' });
	if (target.kind === 'stay') {
		if (to === null || to <= from) throw new ConvexError({ code: 'INVALID_DATES', message: 'Choose a check-out after the check-in.' });
		if (to > addDays(from, 60)) throw new ConvexError({ code: 'INVALID_DATES', message: 'Ask for at most 60 nights. The resort can arrange longer stays with you.' });
		return `${dayLabel(from)} to ${dayLabel(to)}`;
	}
	if (to !== null) throw new ConvexError({ code: 'INVALID_DATES', message: 'Choose one date for a service.' });
	return dayLabel(from);
}

/**
 * The guest asks the resort to cancel (with whatever refund their policy allows) or change one of
 * their bookings. Writes a follow-up due today on their customer record, in the staff To chase queue;
 * the full message and preferred dates stay in its history. One open request of each kind per
 * booking: sending again while it is open answers `already_requested`.
 */
export const requestBookingChange = authenticatedMutation({
	args: {
		key: v.string(), kind: requestKind, message: v.string(),
		/** A change: the dates the guest would like (stay: check-in and check-out; service: one date, `to` null). */
		preferredFrom: v.union(v.string(), v.null()), preferredTo: v.union(v.string(), v.null()),
	},
	returns: v.object({ state: v.union(v.literal('requested'), v.literal('already_requested')), at: v.number() }),
	handler: async (ctx, args) => {
		const guest = await requireGuest(ctx);
		const target = await ownTarget(ctx, guest, args.key);
		if (!target) throw notFound();
		const allowed = args.kind === 'cancel' ? target.eligibility.cancel !== 'unavailable' : target.eligibility.change === 'request';
		if (!allowed) throw new ConvexError({ code: 'NOT_ELIGIBLE', blocker: target.eligibility.blocker, message: target.doc.status === 'cancelled' ? 'This booking is already cancelled.' : 'This booking has finished. Message the resort if you need help with it.' });
		const message = args.message.trim().replace(/\s+/g, ' ');
		if (message.length > MESSAGE_MAX) throw new ConvexError({ code: 'INVALID_MESSAGE', message: `Keep your message under ${MESSAGE_MAX} characters.` });
		if (args.kind === 'change' && message.length < 3 && args.preferredFrom === null) throw new ConvexError({ code: 'INVALID_MESSAGE', message: 'Tell the resort what you would like to change.' });
		if (args.kind === 'cancel' && (args.preferredFrom !== null || args.preferredTo !== null)) throw new ConvexError({ code: 'INVALID_DATES', message: 'A cancellation has no new dates.' });
		const today = resortTodayIso();
		const preferred = args.kind === 'change' ? preferredText(target, args.preferredFrom, args.preferredTo, today) : null;

		const existing = await openRequest(ctx, guest, args.kind, target);
		if (existing) return { state: 'already_requested' as const, at: existing.createdAt };
		const manual = await ctx.db.query('followUps')
			.withIndex('by_customerId_and_kind_and_openDue', q => q.eq('customerId', guest.customer._id).eq('kind', 'manual').gte('openDue', '0'))
			.take(MAX_FOLLOW_UPS);
		if (manual.length >= MAX_FOLLOW_UPS) throw new ConvexError({ code: 'TOO_MANY_REQUESTS', message: 'The resort has several open requests from you. Message the concierge instead.' });

		const at = Date.now();
		const by = actor(guest);
		const title = requestTitle(args.kind, target, preferred, message);
		const id = await ctx.db.insert('followUps', {
			customerId: guest.customer._id, kind: 'manual', title, sourceKey: requestKey(args.kind, target),
			status: 'open', due: today, openDue: today, revision: 0, createdAt: at, createdBy: by,
		});
		await appendRecordHistory(ctx, {
			entityType: 'customerFollowUp', entityId: id, actor: by, kind: 'created', reason: 'Guest account request',
			after: {
				title, due: today, ownerEmail: null, customerId: guest.customer._id,
				request: args.kind, booking: target.key, reference: target.reference, revision: target.revision,
				message: message || null, preferredFrom: args.preferredFrom, preferredTo: args.preferredTo,
				blocker: target.eligibility.blocker,
			},
		});
		await syncChase(ctx, guest.customer._id);
		return { state: 'requested' as const, at };
	},
});
