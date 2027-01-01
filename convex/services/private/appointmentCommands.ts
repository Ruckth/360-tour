import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { stayAttachProblem } from '../../bookings/model';
import { assertCustomerCanLink, isOpenOrder } from '../../pos/model';
import { canBookAgain, canCorrectAppointmentTime, movedWindow } from '../../shared/appointmentWindow';
import { refuse } from '../../shared/refuse';
import { blocksTime } from '../../shared/schedule';
import { serviceCheckoutExpiresAt } from '../../shared/serviceRange';
import { resortLocalParts } from '../../shared/time';
import { phoneChanged } from '../../shared/notifications/details';
import { loadAppointment } from './administration';
import { assertFresh, cleanReason, recordAppointmentChange, recordRebooked, type AppointmentPatch } from './appointmentChanges';
import { assertBedsFreeFor } from './beds';
import { setAnswersAside } from './intake';
import { assertAppointmentStart, assertStaffFree, createAppointmentRecord, heldTime, historicalWarnings, pastShiftEnd, type AppointmentInput } from './serviceSlots';

const ORDER_LINE_LIMIT = 50;

export type DeskAppointmentInput = Omit<AppointmentInput, 'source' | 'actor' | 'attendeeId' | 'contactOnlyChatQuote'> & { historicalReason?: string };

export type DeskAppointmentCaller = {
	actor: string;
	canAttachStay: boolean;
	/** For a time that has already ended: 'record' enters it as completed, without deposit or intake checks. */
	past: 'record' | 'refuse';
};

/**
 * A booking made by staff, including past ones. The caller must have checked that the actor may create
 * appointments, and say whether they may read stays (`canAttachStay`, resort desk bookings access).
 * A customer is never set here: link one with `linkAppointmentCustomer`.
 */
export async function createDeskAppointment(ctx: MutationCtx, args: DeskAppointmentInput, { actor, canAttachStay, past }: DeskAppointmentCaller) {
	const original = args.rebookedFromId ? await ctx.db.get(args.rebookedFromId) : null;
	if (args.rebookedFromId && (!original || !canBookAgain(original))) refuse('refused', 'Only cancelled or no-show appointments can be booked again');
	// D19: an attached stay is checked in this transaction (exists, not cancelled, covers the appointment date).
	// Without access the actor gets the same answer as for a missing stay.
	if (args.bookingId) {
		const booking = canAttachStay ? await ctx.db.get(args.bookingId) : null;
		const problem = stayAttachProblem(booking, resortLocalParts(args.start).date);
		if (problem) refuse('refused', problem);
	}
	// Field by field: an extra property on `args` (a customer id) must not reach the record.
	const created = await createAppointmentRecord(ctx, {
		source: 'admin',
		serviceId: args.serviceId, durationMin: args.durationMin, addOnIds: args.addOnIds, expectedAddOns: args.expectedAddOns,
		expectedPrice: args.expectedPrice, expectedRange: args.expectedRange, intakeRevision: args.intakeRevision, intakeAnswers: args.intakeAnswers,
		start: args.start, staffId: args.staffId, askedStaffId: args.askedStaffId, guestName: args.guestName, guestPhone: args.guestPhone, guestEmail: args.guestEmail, notes: args.notes,
		bookingId: args.bookingId, payPlan: args.payPlan, chatSessionId: args.chatSessionId, rebookedFromId: args.rebookedFromId,
		// Booked again: what the guest said before stays, unless staff chose another language. A yes, or one taken away, only goes with the same number.
		guestLocale: args.guestLocale ?? original?.guestLocale, noticedLocale: original?.noticedLocale, guestTimeZone: original?.guestTimeZone,
		...(original && !phoneChanged(original.guestPhone, args.guestPhone) ? { whatsappUpdates: original.whatsappUpdates, whatsappRefused: original.whatsappRefused } : {}),
	}, { kind: 'admin_historical', reason: args.historicalReason, checkedActor: actor, ended: past });
	if (original) await recordRebooked(ctx, original, created.confirmationCode, actor);
	return created;
}

/**
 * Staff confirm the actual attendee of one visit, including old and desk bookings. The caller must have
 * checked that the actor may link customers (today: Checkout and resort desk bookings access).
 */
export async function linkAppointmentCustomer(ctx: MutationCtx, args: {
	appointmentId: Id<'appointments'>; expectedRevision: number; customerId: Id<'customers'> | null; reason: string;
}, actor: string): Promise<null> {
	const appointment = await loadAppointment(ctx, args.appointmentId);
	assertFresh(appointment, args.expectedRevision);
	const attendeeId = args.customerId ?? undefined;
	if (appointment.attendeeId === attendeeId) return null;
	const reason = cleanReason(args.reason);
	if (!reason) refuse('refused', 'Record how you verified the attendee or why the link should be removed.');
	const lines = await ctx.db.query('orderLines')
		.withIndex('by_appointmentId', q => q.eq('appointmentId', appointment._id))
		.take(ORDER_LINE_LIMIT + 1);
	if (lines.length > ORDER_LINE_LIMIT) refuse('refused', 'This appointment has too much order history to safely change the attendee.');
	// A session staff chose on a bill that was then discarded was never used.
	const chosen = lines.filter(line => line.coverage);
	const held = (await Promise.all(chosen.map(async line => {
		const bill = await ctx.db.get(line.orderId);
		return line.coverage!.useId || bill && isOpenOrder(bill);
	}))).some(Boolean);
	if (appointment.coverage || appointment.restoredCoverageAt !== undefined || held ||
		await ctx.db.query('sessionUses').withIndex('by_activeAppointmentId', q => q.eq('activeAppointmentId', appointment._id)).first()) {
		refuse('refused', 'Review this appointment’s package session in Checkout before changing the attendee.');
	}
	if (attendeeId) assertCustomerCanLink(await ctx.db.get(attendeeId));
	await setAnswersAside(ctx, appointment);
	await recordAppointmentChange(ctx, appointment, { attendeeId }, { actor, kind: 'details', reason });
	return null;
}

type MoveTo = {
	start: number; staffId: Id<'staff'>; historicalReason?: string;
	/** Everything that moves in the same save: none of it is in another's way. */
	moving?: readonly Id<'appointments'>[];
};

/** A checked move, ready to record (`recordMove`). Beds are counted by the caller, for all that move together. */
export type CheckedMove = {
	appointment: Doc<'appointments'>; staff: Doc<'staff'>; service: Doc<'services'>; window: ReturnType<typeof movedWindow>; reason?: string; warnings: string[];
	/** What changes with the move: another length of the same massage, with its price. Never its status (changeAppointmentStatus). */
	terms?: Omit<AppointmentPatch, 'start' | 'end' | 'blockedUntil' | 'staffId' | 'status'>;
};

/** Refuses a move that can't be: the one set of rules, for one booking and for people who move together. */
export async function checkMove(ctx: MutationCtx, appointment: Doc<'appointments'>, to: MoveTo): Promise<CheckedMove> {
	if (!canCorrectAppointmentTime(appointment, Date.now())) refuse('refused', 'This appointment cannot be rescheduled');
	if (appointment.rangeOffer && to.start !== appointment.start && serviceCheckoutExpiresAt(appointment) > Date.now()) {
		throw new ConvexError('Online checkout is in progress. Wait for it to finish or expire before changing the start time.');
	}
	assertAppointmentStart(to.start, { kind: 'admin_historical' });
	const service = await ctx.db.get(appointment.serviceId);
	if (!service) refuse('refused', 'Service unavailable');
	const staff = await ctx.db.get(to.staffId);
	if (!staff) refuse('not_found', 'Staff member not found');
	const window = movedWindow(appointment, to.start);
	const historical = window.blockedUntil <= Date.now();
	const reason = cleanReason(to.historicalReason);
	let warnings: string[] = [];
	if (historical) {
		const review = await historicalWarnings(ctx, staff, service, window.start, window.blockedUntil, appointment._id);
		warnings = review.warnings;
		if (review.needsReason && !reason) refuse('refused', 'Explain the historical appointment overlap before saving');
	} else {
		// The existing assignment is booked truth even when the template was later archived/reassigned.
		if (to.staffId !== appointment.staffId && (!service.staffIds.includes(to.staffId) || service.status !== 'active')) refuse('refused', `${staff.name} doesn't perform ${service.name}`);
		if (blocksTime(appointment)) {
			const past = await pastShiftEnd(ctx, staff, window.start, window.end, window.blockedUntil);
			if (past) refuse('refused', past.problem);
			// Somebody who keeps their time and therapist while the others of their group change is there already.
			const stays = to.staffId === appointment.staffId && to.start === appointment.start;
			await assertStaffFree(ctx, staff, window.start, window.blockedUntil, to.moving ?? appointment._id, stays ? heldTime(appointment) : undefined);
		}
	}
	return { appointment, staff, service, window, reason, warnings };
}

/** `tellGuest` false: staff moved it to put a mistake right, or told nobody, and the guest gets no message about it. */
export async function recordMove(ctx: MutationCtx, { appointment, staff, window, reason, warnings, terms }: Omit<CheckedMove, 'service'>, actor: string, tellGuest?: boolean): Promise<void> {
	const staffNameSnapshot = staff._id === appointment.staffId ? appointment.staffNameSnapshot ?? staff.name : staff.name;
	await recordAppointmentChange(ctx, appointment, { ...terms, staffId: staff._id, staffNameSnapshot, ...window }, { actor, kind: 'rescheduled', reason, effectiveAt: window.start, warnings, tellGuest });
}

export const NOTHING_MOVED = 'Nothing to change: choose another time or staff member';

/**
 * Corrects an appointment's time/staff in any status. Financial terms stay as booked. Past roster gaps
 * are logged; historical overlaps need a reason; current/future occupancy is strict. The caller must have
 * checked that the actor may change appointments (today: an operations admin account).
 */
export async function moveAppointment(ctx: MutationCtx, args: MoveTo & {
	appointmentId: Id<'appointments'>; expectedRevision: number;
	/** False: staff moved it to put a mistake right, and the guest gets no message about it. */
	tellGuest?: boolean;
}, actor: string): Promise<void> {
	const appointment = await loadAppointment(ctx, args.appointmentId);
	assertFresh(appointment, args.expectedRevision);
	if (canCorrectAppointmentTime(appointment, Date.now()) && args.start === appointment.start && args.staffId === appointment.staffId) refuse('refused', NOTHING_MOVED);
	const move = await checkMove(ctx, appointment, { start: args.start, staffId: args.staffId, historicalReason: args.historicalReason });
	if (blocksTime(appointment)) await assertBedsFreeFor(ctx, appointment, move.window);
	await recordMove(ctx, move, actor, args.tellGuest);
}
