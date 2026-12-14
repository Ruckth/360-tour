import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { rangedPriceValidator } from '../../shared/rangedPrice';
import { assertFresh, recordAppointmentChange, type AppointmentPatch } from '../private/appointmentChanges';
import { guestDetails } from '../private/serviceSlots';
import { resolveAppointmentIntake } from '../../settings/model';
import { appointmentIntake } from '../private/intake';
import { addOnsChange, loadAppointment, serviceChange } from '../private/administration';
import { serviceMinutes } from '../../shared/appointmentWindow';
import { addOnsChanges, sameAddOnIds } from '../../shared/serviceAddOns';
import { refuse } from '../../shared/refuse';

/**
 * Guest details, notes and optionally the service or its add-ons, validated together and saved in one write.
 * `addOnIds` is the whole new list; leaving it out keeps the booked add-ons.
 */
export const updateAppointmentDetails = adminMutation({
	args: {
		appointmentId: v.id('appointments'), expectedRevision: v.number(), guestName: v.string(), guestPhone: v.string(),
		guestEmail: v.optional(v.string()), notes: v.optional(v.string()), serviceId: v.optional(v.id('services')), durationMin: v.optional(v.number()),
		addOnIds: v.optional(v.array(v.id('serviceAddOns'))),
		/** The add-ons' minutes and money staff reviewed; refused when they changed since. */
		expectedAddOns: v.optional(v.object({ minutes: v.number(), price: v.number() })),
		expectedService: v.optional(v.object({ durationMin: v.number(), bufferMin: v.number(), price: v.number(), currency: v.string(), rangedPrice: v.optional(rangedPriceValidator) }))
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const appointment = await loadAppointment(ctx, args.appointmentId);
		assertFresh(appointment, args.expectedRevision);
		const details = guestDetails(args, { requireContact: appointment.source !== 'admin' || Boolean(appointment.chatSessionId) });
		const serviceId = args.serviceId ?? appointment.serviceId;
		const changingService = serviceId !== appointment.serviceId
			|| (args.durationMin !== undefined && args.durationMin !== serviceMinutes(appointment));
		let intakePatch: { intakeRevision?: string } = {};
		if (serviceId !== appointment.serviceId) {
			const target = await ctx.db.get(serviceId);
			const intake = target ? await resolveAppointmentIntake(ctx, target) : null;
			if (intake?.fields.length || await appointmentIntake(ctx, appointment._id)) {
				refuse('refused', 'This service requires its own intake details. Cancel this appointment and book the new service.');
			}
			// A contact-only service change has no answers to migrate.
			intakePatch = { intakeRevision: appointment.intakeRevision ? intake?.revision : undefined };
		}
		const booked = (appointment.addOns ?? []).map(addOn => addOn.addOnId);
		const addOnIds = args.addOnIds && [...new Set(args.addOnIds)];
		const changingAddOns = addOnIds !== undefined && !sameAddOnIds(addOnIds, booked);
		const terms: AppointmentPatch = changingService
			? await serviceChange(ctx, appointment, serviceId, { expected: args.expectedService, durationMin: args.durationMin, addOnIds, expectedAddOns: args.expectedAddOns })
			: changingAddOns ? await addOnsChange(ctx, appointment, addOnIds, args.expectedAddOns) : {};
		const addOnRows = 'addOns' in terms ? addOnsChanges(appointment.addOns ?? [], terms.addOns ?? []) : [];
		await recordAppointmentChange(ctx, appointment, { ...details, ...terms, ...intakePatch }, {
			actor: admin.email, kind: changingService ? 'service' : changingAddOns ? 'addons' : 'details', details: addOnRows,
		});
	}
});
