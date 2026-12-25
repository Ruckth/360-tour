import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { changeAppointmentStatus } from '../private/appointmentStatus';
import { loadAppointment } from '../private/administration';
import { calendarGate, recordStart } from '../../visits/model';
import { requireMoveWithinReach } from '../../pos/model';

/** Deliberate correction, separate from the frictionless forward operational buttons. */
export const correctAppointmentStatus = adminMutation({
	args: { appointmentId: v.id('appointments'), expectedRevision: v.number(), status: v.union(v.literal('booked'), v.literal('arrived'), v.literal('in_service'), v.literal('completed'), v.literal('cancelled'), v.literal('no_show')), reason: v.optional(v.string()), effectiveAt: v.number() },
	handler: async (ctx, args) => {
		const appointment = await loadAppointment(ctx, args.appointmentId);
		await requireMoveWithinReach(ctx, ctx.operationsAccess, appointment, { status: args.status });
		// VISIT-GATE: a correction records what happened. A hold or "Must answer" needs a reason and is noted; forms only missing need none.
		const { gate, missing } = await calendarGate(ctx, appointment, args.status);
		await changeAppointmentStatus(ctx, args.appointmentId, {
			mode: 'correction', to: args.status, actor: ctx.admin.email, expectedRevision: args.expectedRevision, reason: args.reason, effectiveAt: args.effectiveAt,
			gate,
		});
		await recordStart(ctx, appointment, { missing, by: ctx.admin.email, at: args.effectiveAt });
	}
});
