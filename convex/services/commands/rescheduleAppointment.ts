import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { requireMoveWithinReach } from '../../pos/model';
import { loadAppointment } from '../private/administration';
import { moveAppointment } from '../private/appointmentCommands';

export const rescheduleAppointment = adminMutation({
	args: { appointmentId: v.id('appointments'), expectedRevision: v.number(), start: v.number(), staffId: v.id('staff'), historicalReason: v.optional(v.string()), tellGuest: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		await requireMoveWithinReach(ctx, ctx.operationsAccess, await loadAppointment(ctx, args.appointmentId), { start: args.start });
		await moveAppointment(ctx, args, ctx.admin.email);
	}
});
