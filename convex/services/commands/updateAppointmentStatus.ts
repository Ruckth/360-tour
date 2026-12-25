import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { changeAppointmentStatus } from '../private/appointmentStatus';
import { appointmentStatus, loadAppointment } from '../private/administration';
import { calendarGate, recordStart } from '../../visits/model';
import { requireMoveWithinReach } from '../../pos/model';

export const updateAppointmentStatus = adminMutation({
	args: { appointmentId: v.id('appointments'), status: appointmentStatus, expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const appointment = await loadAppointment(ctx, args.appointmentId);
		await requireMoveWithinReach(ctx, ctx.operationsAccess, appointment, { status: args.status });
		const { gate, missing } = await calendarGate(ctx, appointment, args.status); // VISIT-GATE
		await changeAppointmentStatus(ctx, args.appointmentId, {
			mode: 'forward', to: args.status, actor: ctx.admin.email, expectedRevision: args.expectedRevision ?? 'admin-unchecked',
			gate,
		});
		await recordStart(ctx, appointment, { missing, by: ctx.admin.email });
	}
});
