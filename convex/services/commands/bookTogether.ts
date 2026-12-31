import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { adminMutation, canAccessResortDesk, requireListed, worksAtResort } from '../../auth/model';
import { refuse } from '../../shared/refuse';
import { keepBookingChoices } from '../../visits/model';
import { ruleToldFor, setAttendee } from '../private/attendee';
import { answerPressure, readsIntake } from '../private/intake';
import { assertPeople, bookPeople, keepSave, loadGroup, markTogether, savedAppointments, savedBefore } from '../private/together';
import { deskAppointmentFields } from '../validators';

type Person = { guestName: string; guestPhone: string; guestEmail?: string; bookingId?: Id<'bookings'>; customerId?: Id<'customers'> };

/**
 * A guest who was found instead of typed brings their own phone, email and language: from the stay in their name,
 * else from their profile. Messages go there. setAttendee refuses a customer this person may not open.
 */
async function ownContact(ctx: MutationCtx, person: Person, canAttachStay: boolean) {
	if (person.guestPhone.trim() || person.guestEmail?.trim()) return {};
	const stay = person.bookingId && canAttachStay ? await ctx.db.get(person.bookingId) : null;
	if (stay && stay.guestName.trim() === person.guestName.trim()) return { guestPhone: stay.guestPhone, guestEmail: stay.guestEmail, ...(stay.guestLocale ? { guestLocale: stay.guestLocale } : {}) };
	const customer = person.customerId ? await ctx.db.get(person.customerId) : null;
	return customer ? { guestPhone: customer.phone ?? '', guestEmail: customer.email } : {};
}

/**
 * Books one to four people who start together, each their own massage and therapist: all of them or none.
 * The same rights, checks, prices, history and guest messages as createAppointment, for each. `customerId`
 * links the guest, as setAppointmentAttendee does, and `rule` answers their doctor's rule. `pressure` answers the
 * service's own question before the massage. `key`: made once per
 * save; asked again with it after a lost answer, nothing is booked twice. Take it back with undoTogether.
 * `joins`: the bookings these people are added to, at the same start; from then on they belong together.
 */
export const bookTogether = adminMutation({
	args: { key: v.string(), start: v.number(), people: v.array(v.object({ ...deskAppointmentFields, customerId: v.optional(v.id('customers')), pressure: v.optional(v.string()) })), joins: v.optional(v.array(v.id('appointments'))) },
	handler: async (ctx, { key, ...args }) => {
		requireListed(ctx.operationsAccess, 'book');
		const actor = ctx.admin.email;
		const { save, before } = await savedBefore(ctx, key, actor, args);
		if (before) {
			const again = await savedAppointments(ctx, before);
			return await Promise.all(again.map(async (one, i) => ({ ...one, rule: args.people[i].customerId && one.status === 'booked' ? await ruleToldFor(ctx, one.appointmentId, {}) : null })));
		}
		// Stays belong to the resort branch: an actor without resort desk access cannot attach one by ID.
		const canAttachStay = args.people.some(person => person.bookingId) && await canAccessResortDesk(ctx, 'bookings');
		if (args.people.some(person => person.pressure) && !(readsIntake(ctx.operationsAccess) && await worksAtResort(ctx, ctx.operationsAccess))) refuse('not_authorized', 'Not authorized');
		const joins = args.joins ?? [];
		assertPeople(args.people.length + joins.length);
		const group = await loadGroup(ctx, joins, args.start);
		const people = await Promise.all(args.people.map(async person => ({ ...person, ...await ownContact(ctx, person, canAttachStay) })));
		const booked = await bookPeople(ctx, args.start, people, { actor, canAttachStay, past: 'refuse' });
		const rules: Awaited<ReturnType<typeof setAttendee>>[] = [];
		for (const [i, appointmentId] of booked.entries()) {
			const { customerId, pressure } = args.people[i];
			rules.push(customerId ? await setAttendee(ctx, { appointmentId, expectedRevision: 0, customerId, reason: 'Chosen when booking' }) : null);
			if (pressure) await keepBookingChoices(ctx, { _id: appointmentId }, { before: {}, by: actor, ...await answerPressure(ctx, appointmentId, pressure) });
		}
		const marked = await markTogether(ctx, booked, group);
		const kept = await keepSave(ctx, save, booked.map(appointmentId => ({ appointmentId })), marked.length ? { marked } : {});
		return (await savedAppointments(ctx, kept)).map((one, i) => ({ ...one, rule: rules[i] }));
	},
});
