import { v } from 'convex/values';
import { adminMutation, requireListed } from '../../auth/model';
import { requireVisitReach } from '../../pos/model';
import { refuse } from '../../shared/refuse';
import { blocksTime } from '../../shared/schedule';
import { loadAppointment } from '../private/administration';
import { assertFresh, recordAppointmentChange } from '../private/appointmentChanges';

/**
 * Which therapist the guest asked for, or that it isn't known (`staffId: null`). Nothing else of the booking changes: they
 * keep whoever they have. The guest isn't told.
 */
export const setAskedFor = adminMutation({
	args: { appointmentId: v.id('appointments'), expectedRevision: v.number(), staffId: v.union(v.id('staff'), v.null()) },
	returns: v.null(),
	handler: async (ctx, { appointmentId, expectedRevision, staffId }) => {
		requireListed(ctx.operationsAccess, 'book');
		const appointment = await loadAppointment(ctx, appointmentId);
		await requireVisitReach(ctx, ctx.operationsAccess, appointment);
		assertFresh(appointment, expectedRevision);
		if (!blocksTime(appointment)) refuse('refused', 'This booking isn’t on any more');
		const asked = staffId && await ctx.db.get(staffId);
		if (staffId && !asked) refuse('refused', 'Staff member not found');
		const before = appointment.askedStaffId && (await ctx.db.get(appointment.askedStaffId))?.name;
		if ((appointment.askedStaffId ?? null) === staffId) return null;
		await recordAppointmentChange(ctx, appointment, { askedStaffId: staffId ?? undefined }, { actor: ctx.admin.email, kind: 'details', details: [{ field: 'askedFor', from: before || null, to: asked ? asked.name : null }] });
		return null;
	},
});
