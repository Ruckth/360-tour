import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { changeAppointmentStatus } from '../private/appointmentStatus';
import { billBefore, keepStep } from '../private/statusStep';
import { appointmentStatus, loadAppointment } from '../private/administration';
import { calendarGate, recordStart } from '../../visits/model';
import { requireMoveWithinReach } from '../../pos/model';

export const updateAppointmentStatus = adminMutation({
	args: { appointmentId: v.id('appointments'), status: appointmentStatus, expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const appointment = await loadAppointment(ctx, args.appointmentId);
		await requireMoveWithinReach(ctx, ctx.operationsAccess, appointment, { status: args.status });
		const { gate, missing } = await calendarGate(ctx, appointment, args.status); // VISIT-GATE
		const bill = await billBefore(ctx, args.appointmentId, args.status);
		await changeAppointmentStatus(ctx, args.appointmentId, {
			mode: 'forward', to: args.status, actor: ctx.admin.email, expectedRevision: args.expectedRevision ?? 'admin-unchecked',
			gate,
		});
		// Starting a treatment with the visit page on opens its visit, which can't be taken back: no Undo then.
		const started = await recordStart(ctx, appointment, { missing, by: ctx.admin.email });
		const actor = (await ctx.auth.getUserIdentity())!.tokenIdentifier;
		/** Whether undoAppointmentStep takes this tap back in full. */
		return { undo: !started && await keepStep(ctx, appointment, { actor, bill }) };
	}
});
