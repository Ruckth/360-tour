import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { undoStep } from '../private/statusStep';
import { calendarGate } from '../../visits/model';
import { requireMoveWithinReach } from '../../pos/model';

export const undoAppointmentStep = adminMutation({
	args: { appointmentId: v.id('appointments'), expectedRevision: v.number() },
	returns: v.null(),
	handler: async (ctx, { appointmentId, expectedRevision }) => {
		const actor = (await ctx.auth.getUserIdentity())!.tokenIdentifier;
		await undoStep(ctx, appointmentId, {
			expectedRevision, actor, email: ctx.admin.email,
			gate: async (appointment, to) => {
				await requireMoveWithinReach(ctx, ctx.operationsAccess, appointment, { status: to });
				return (await calendarGate(ctx, appointment, to)).gate; // VISIT-GATE
			},
		});
		return null;
	}
});
