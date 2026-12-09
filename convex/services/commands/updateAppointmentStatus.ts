import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { assertAppointmentStatusPayment, assertFresh, recordAppointmentChange } from '../private/appointmentChanges';
import { appointmentStatus, loadAppointment, transitions } from '../private/administration';
import { refuse } from '../../shared/refuse';

export const updateAppointmentStatus = adminMutation({
	args: { appointmentId: v.id('appointments'), status: appointmentStatus, expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const appointment = await loadAppointment(ctx, args.appointmentId);
		if (args.expectedRevision !== undefined) assertFresh(appointment, args.expectedRevision);
		if (!transitions[appointment.status].includes(args.status)) refuse('refused', 'Invalid appointment status transition');
		if (args.status === 'no_show' && appointment.start > Date.now()) refuse('refused', 'No-show can only be marked after the start time');
		assertAppointmentStatusPayment(appointment, args.status);
		await recordAppointmentChange(ctx, appointment, { status: args.status }, { actor: admin.email, kind: 'status' });
	}
});
