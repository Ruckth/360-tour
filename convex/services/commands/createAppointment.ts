import { intakeAnswersValidator } from '../../shared/intakeRules';
import { rangedPriceValidator } from '../../shared/rangedPrice';
import { v } from 'convex/values';
import { adminMutation, canAccessResortDesk, requireListed } from '../../auth/model';
import { createDeskAppointment } from '../private/appointmentCommands';
import { messageLanguage } from '../../shared/guestProfileOptions';

export const createAppointment = adminMutation({
	args: {
		serviceId: v.id('services'), durationMin: v.optional(v.number()), start: v.number(),
		addOnIds: v.optional(v.array(v.id('serviceAddOns'))), expectedAddOns: v.optional(v.object({ minutes: v.number(), price: v.number() })), staffId: v.optional(v.id('staff')), guestName: v.string(), guestPhone: v.string(),
		expectedPrice: v.optional(v.number()), expectedRange: v.optional(v.union(rangedPriceValidator, v.null())), intakeRevision: v.optional(v.string()), intakeAnswers: v.optional(intakeAnswersValidator),
		guestEmail: v.optional(v.string()), bookingId: v.optional(v.id('bookings')), chatSessionId: v.optional(v.id('conversations')),
		rebookedFromId: v.optional(v.id('appointments')), historicalReason: v.optional(v.string()),
		/** The language to write to the guest in. */
		guestLocale: v.optional(messageLanguage)
	},
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		// Stays belong to the resort branch: an actor without resort desk access cannot attach one by ID.
		const canAttachStay = Boolean(args.bookingId) && await canAccessResortDesk(ctx, 'bookings');
		return await createDeskAppointment(ctx, args, { actor: ctx.admin.email, canAttachStay, past: 'record' });
	}
});
