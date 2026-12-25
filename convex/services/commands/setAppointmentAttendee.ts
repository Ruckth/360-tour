import { v } from 'convex/values';
import { adminMutation, canAccessResortDesk, canCustomer, requireListed } from '../../auth/model';
import { requireReach, requireVisitReach } from '../../pos/model';
import { afterRelink, relinkState, toldRule } from '../../visits/model';
import { loadAppointment } from '../private/administration';
import { linkAppointmentCustomer } from '../private/appointmentCommands';
import { refuse } from '../../shared/refuse';

/**
 * Staff confirm the actual attendee of one visit, including old and desk bookings. While the visit page is
 * on, the answer says the new person's doctor's rule (`hold`, `gentle`; `doctor` without `care`), so it is told at once.
 */
export const setAppointmentAttendee = adminMutation({
	args: {
		appointmentId: v.id('appointments'),
		expectedRevision: v.number(),
		customerId: v.union(v.id('customers'), v.null()),
		reason: v.string(),
	},
	returns: v.union(v.null(), v.literal('hold'), v.literal('gentle'), v.literal('doctor')),
	handler: async (ctx, args) => {
		if (!ctx.operationsAccess.capabilities.checkout || !await canAccessResortDesk(ctx, 'bookings')) refuse('not_authorized', 'Not authorized');
		// Their own list: linking takes `book`, and only a visit and a customer they may already open.
		requireListed(ctx.operationsAccess, 'book');
		await requireVisitReach(ctx, ctx.operationsAccess, await loadAppointment(ctx, args.appointmentId));
		if (args.customerId) await requireReach(ctx, ctx.operationsAccess, args.customerId);
		const appointment = await ctx.db.get(args.appointmentId);
		// The same person again changes nothing and says nothing.
		const changes = appointment?.attendeeId !== (args.customerId ?? undefined);
		const before = await relinkState(ctx, appointment);
		await linkAppointmentCustomer(ctx, args, ctx.admin.email);
		return changes ? toldRule(await afterRelink(ctx, args.appointmentId, before, ctx.admin.email), canCustomer(ctx.operationsAccess, 'care')) : null;
	}
});
