import { v } from 'convex/values';
import { adminMutation, requireListed } from '../../auth/model';
import { appointmentStay, hasWhatsappYes, saidYes, tookYesAway, whatsappAnswer, whatsappReady, whatsappYes } from '../../notifications/model';
import { refuse } from '../../shared/refuse';
import { loadAppointment } from '../private/administration';
import { recordAppointmentChange } from '../private/appointmentChanges';

/** Staff record that the guest said yes to booking updates on WhatsApp, or take that yes away: also the stay's, for this appointment only. */
export const setAppointmentWhatsapp = adminMutation({
	args: { appointmentId: v.id('appointments'), on: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const appointment = await loadAppointment(ctx, args.appointmentId);
		const answer = await whatsappAnswer(ctx, appointment, await appointmentStay(ctx, appointment));
		if (args.on ? await hasWhatsappYes(ctx, appointment) : answer.is === 'no' || answer.is === 'none') return null;
		if (args.on && !await whatsappReady(ctx)) refuse('refused', 'WhatsApp updates are not set up yet.');
		await recordAppointmentChange(ctx, appointment, args.on ? saidYes(whatsappYes(ctx.admin.email)) : tookYesAway(ctx.admin.email), {
			actor: ctx.admin.email, kind: 'details', details: [{ field: 'whatsappUpdates', from: args.on ? null : 'Yes', to: args.on ? 'Yes' : 'No' }],
		});
		return null;
	}
});
