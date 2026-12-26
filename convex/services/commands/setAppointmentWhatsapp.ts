import { v } from 'convex/values';
import { adminMutation, requireListed } from '../../auth/model';
import { whatsappReady, whatsappYes } from '../../notifications/model';
import { refuse } from '../../shared/refuse';
import { loadAppointment } from '../private/administration';
import { recordAppointmentChange } from '../private/appointmentChanges';

/** Staff record that the guest said yes to booking updates on WhatsApp, or take that yes away. */
export const setAppointmentWhatsapp = adminMutation({
	args: { appointmentId: v.id('appointments'), on: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const appointment = await loadAppointment(ctx, args.appointmentId);
		const had = Boolean(appointment.whatsappUpdates);
		if (args.on === had) return null;
		if (args.on && !await whatsappReady(ctx)) refuse('refused', 'WhatsApp updates are not set up yet.');
		await recordAppointmentChange(ctx, appointment, { whatsappUpdates: args.on ? whatsappYes(ctx.admin.email) : undefined }, {
			actor: ctx.admin.email, kind: 'details', details: [{ field: 'whatsappUpdates', from: had ? 'Yes' : null, to: args.on ? 'Yes' : null }],
		});
		return null;
	}
});
