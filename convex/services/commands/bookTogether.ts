import { v } from 'convex/values';
import { adminMutation, canAccessResortDesk, requireListed } from '../../auth/model';
import { ruleToldFor } from '../private/attendee';
import { bookedFor, requirePeople, withContacts } from '../private/deskGuests';
import { assertPeople, bookPeople, keepSave, loadGroup, markTogether, savedAppointments, savedBefore } from '../private/together';
import { deskAppointmentFields } from '../validators';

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
		await requirePeople(ctx, args.people);
		const joins = args.joins ?? [];
		assertPeople(args.people.length + joins.length);
		const group = await loadGroup(ctx, joins, args.start);
		const people = await withContacts(ctx, args.people, { canAttachStay, group });
		const booked = await bookPeople(ctx, args.start, people, { actor, canAttachStay, past: 'refuse' });
		const rules: Awaited<ReturnType<typeof bookedFor>>[] = [];
		for (const [i, appointmentId] of booked.entries()) rules.push(await bookedFor(ctx, appointmentId, args.people[i]));
		const marked = await markTogether(ctx, booked, group);
		const kept = await keepSave(ctx, save, booked.map(appointmentId => ({ appointmentId })), marked.length ? { marked } : {});
		return (await savedAppointments(ctx, kept)).map((one, i) => ({ ...one, rule: rules[i] }));
	},
});
