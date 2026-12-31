import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { VisitGate } from '../../shared/visitGate';
import { refuse } from '../../shared/refuse';
import { assertAppointmentStatusPayment, assertFresh, cleanReason, recordAppointmentChange } from './appointmentChanges';
import { loadAppointment, transitions } from './administration';
import { assertBedsFreeFor } from './beds';
import { assertStaffFree, heldTime, historicalWarnings } from './serviceSlots';

export type AppointmentStatusChange = {
	to: Doc<'appointments'>['status'];
	actor: string;
	/** Required, so no caller can forget the visit page's holds. */
	gate: VisitGate;
} & (
	/**
	 * The frictionless forward step. Send the revision the actor saw; 'admin-unchecked' is only for the admin
	 * calendar command, whose revision argument is optional.
	 */
	| { mode: 'forward'; expectedRevision: number | 'admin-unchecked' }
	/** Deliberate correction of a mistaken status; any status to any other. It records what happened, so a blocked gate
	 * doesn't stop it: it then needs a reason and is noted in the history. */
	| { mode: 'correction'; expectedRevision: number; reason?: string; effectiveAt: number }
);

/**
 * The one way to change an appointment's status. The caller must have checked the actor's permission
 * (today: an operations admin account).
 */
export async function changeAppointmentStatus(ctx: MutationCtx, appointmentId: Id<'appointments'>, change: AppointmentStatusChange): Promise<void> {
	const appointment = await loadAppointment(ctx, appointmentId);
	const { to, actor, gate } = change;
	if (change.mode === 'forward') {
		if (change.expectedRevision !== 'admin-unchecked') assertFresh(appointment, change.expectedRevision);
		if (!transitions[appointment.status].includes(to)) refuse('refused', 'That step no longer fits this appointment. Reload it and choose again.');
		if (to === 'no_show' && appointment.start > Date.now()) refuse('refused', 'No-show can only be marked after the start time');
		assertAppointmentStatusPayment(appointment, to);
		if (gate.kind === 'blocked') refuse(gate.code, gate.message);
		await recordAppointmentChange(ctx, appointment, { status: to }, { actor, kind: 'status' });
		return;
	}
	const { effectiveAt } = change;
	assertFresh(appointment, change.expectedRevision);
	if (appointment.status === to) refuse('refused', 'Choose a different status');
	const reason = cleanReason(change.reason);
	if (['completed', 'cancelled', 'no_show', 'in_service'].includes(appointment.status) && !reason) refuse('refused', 'Explain why the recorded status was mistaken');
	if (!Number.isSafeInteger(effectiveAt) || effectiveAt > Date.now()) refuse('refused', 'Effective time must be an actual past or current time');
	if (to === 'no_show' && appointment.start > effectiveAt) refuse('refused', 'No-show can only be marked after the start time');
	assertAppointmentStatusPayment(appointment, to);
	const nextBlocks = to !== 'cancelled' && to !== 'no_show';
	let warnings: string[] = [];
	if (nextBlocks) {
		const person = await ctx.db.get(appointment.staffId);
		if (!person) refuse('not_found', 'Staff member not found');
		if (appointment.blockedUntil > Date.now()) {
			// Real current/future occupancy is never overridable.
			await assertStaffFree(ctx, person, appointment.start, appointment.blockedUntil, appointment._id, heldTime(appointment));
			await assertBedsFreeFor(ctx, appointment, appointment);
		} else {
			const service = await ctx.db.get(appointment.serviceId);
			if (!service) refuse('not_found', 'Service not found');
			const review = await historicalWarnings(ctx, person, service, appointment.start, appointment.blockedUntil, appointment._id);
			warnings = review.warnings;
			if (review.needsReason && !reason) refuse('refused', 'Explain the historical appointment overlap before saving');
		}
	}
	if (gate.kind === 'blocked') {
		if (!reason) refuse(gate.code, 'This change goes against a rule for this visit. Explain why it is recorded.');
		// Not which rule: everyone who reads history would learn of a doctor's hold.
		warnings = [...warnings, 'Recorded against a rule of the visit page'];
	}
	await recordAppointmentChange(ctx, appointment, { status: to,
		cancelledAt: to === 'cancelled' ? effectiveAt : undefined,
		cancelledBy: to === 'cancelled' ? actor : undefined,
		cancellationReason: to === 'cancelled' ? reason : undefined
	}, { actor, kind: 'status', reason, effectiveAt, warnings });
}
