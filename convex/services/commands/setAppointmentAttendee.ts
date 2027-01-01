import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { setAttendee } from '../private/attendee';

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
	handler: (ctx, args) => setAttendee(ctx, args),
});
