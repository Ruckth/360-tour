import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { billPlaces, liveFees, putBackOnBill } from '../../pos/model';
import { appointmentRevision } from '../../shared/appointmentWindow';
import { refuse } from '../../shared/refuse';
import { STEP_UNDO_MS, UNDO_GONE } from '../../shared/stepUndo';
import type { VisitGate } from '../../shared/visitGate';
import { loadAppointment } from './administration';
import { changeAppointmentStatus } from './appointmentStatus';
import { assertStayStillTakes } from './together';

/**
 * The short Undo of an arrived, in service or no-show tap. A no-show takes the visit off its unpaid bill
 * (dropSourceRow), so where it stood is read before the tap and it goes back there with the status, or nothing does.
 */
export async function billBefore(ctx: MutationCtx, appointmentId: Id<'appointments'>, to: Doc<'appointments'>['status']) {
	return to === 'no_show' ? (await billPlaces(ctx, [appointmentId])).get(appointmentId) : undefined;
}

export async function keepStep(ctx: MutationCtx, before: Doc<'appointments'>, { actor, bill }: { actor: string; bill: Awaited<ReturnType<typeof billBefore>> }): Promise<boolean> {
	const after = await loadAppointment(ctx, before._id);
	if ((before.status !== 'booked' && before.status !== 'arrived') || after.status === 'completed') return false;
	await ctx.db.patch(before._id, { statusStep: { from: before.status, actor, at: Date.now(), revision: appointmentRevision(after), ...(bill ? { bill } : {}) } });
	return true;
}

export async function undoStep(ctx: MutationCtx, appointmentId: Id<'appointments'>, input: { expectedRevision: number; actor: string; email: string; gate: (appointment: Doc<'appointments'>, to: 'booked' | 'arrived') => Promise<VisitGate> }): Promise<void> {
	const appointment = await loadAppointment(ctx, appointmentId), step = appointment.statusStep;
	if (!step || step.actor !== input.actor || step.revision !== input.expectedRevision
		|| appointmentRevision(appointment) !== input.expectedRevision || Date.now() - step.at > STEP_UNDO_MS) refuse('refused', UNDO_GONE);
	// A fee asked for or paid since the tap belongs to the no-show: the visit can't be booked again under it.
	if (appointment.status === 'no_show' && (await liveFees(ctx, appointmentId)).length) refuse('refused', 'Can’t undo: a no-show fee was added. Take the fee off its bill first, then change the status by hand.');
	if (appointment.status === 'no_show') await assertStayStillTakes(ctx, appointment, step.at);
	// As a correction, so a therapist or bed somebody else took meanwhile still refuses it.
	await changeAppointmentStatus(ctx, appointmentId, {
		mode: 'correction', to: step.from, actor: input.email, reason: 'Undone right after the tap', effectiveAt: Date.now(),
		expectedRevision: input.expectedRevision, gate: await input.gate(appointment, step.from),
	});
	if (step.bill && !await putBackOnBill(ctx, { appointmentId, together: [appointmentId], place: step.bill, actor: input.email })) {
		refuse('refused', 'Can’t undo: the bill it was on has changed. Change the status by hand.');
	}
	await ctx.db.patch(appointmentId, { statusStep: undefined });
}
