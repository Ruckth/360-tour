import { v } from 'convex/values';
import { adminMutation, canAccessResortDesk, requireListed } from '../../auth/model';
import { requireMoveWithinReach } from '../../pos/model';
import { loadAppointment } from '../private/administration';
import { refuse } from '../../shared/refuse';
import { ruleToldFor } from '../private/attendee';
import { bookedFor, requirePeople, withContacts } from '../private/deskGuests';
import { endWaiting } from '../private/waiting';
import { assertPeople, bookPeople, bookWithRoom, keepSave, loadGroup, markTogether, savedAppointments, savedBefore } from '../private/together';
import { deskAppointmentFields, roomValidator } from '../validators';

/**
 * Books one to four people who start together, each their own massage and therapist: all of them or none.
 * The same rights, checks, prices, history and guest messages as createAppointment, for each. `customerId`
 * links the guest, as setAppointmentAttendee does, and `rule` answers their doctor's rule. `pressure` answers the
 * service's own question before the massage. `key`: made once per
 * save; asked again with it after a lost answer, nothing is booked twice. Take it back with undoTogether.
 * `joins`: the bookings these people are added to, at the same start; from then on they belong together.
 * `waitingId`: the guest was on the waiting list, and comes off it with this booking.
 * `chatSessionId`: the chat it was agreed in, for who may answer chats. It is kept with every booking that has a name and a phone,
 * as a chat's booking needs (serviceSlots guestDetails).
 * `makeRoom`: one other booking that goes to another free therapist at its own time first, by the rules of a move: both or neither.
 */
export const bookTogether = adminMutation({
	args: { key: v.string(), start: v.number(), people: v.array(v.object({ ...deskAppointmentFields, customerId: v.optional(v.id('customers')), pressure: v.optional(v.string()) })), joins: v.optional(v.array(v.id('appointments'))), makeRoom: v.optional(roomValidator), waitingId: v.optional(v.id('spaWaiting')), chatSessionId: v.optional(v.id('conversations')) },
	handler: async (ctx, { key, ...args }) => {
		requireListed(ctx.operationsAccess, 'book');
		if (args.chatSessionId && !(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
		const actor = ctx.admin.email;
		const { save, before } = await savedBefore(ctx, key, actor, args);
		if (before) {
			const again = await savedAppointments(ctx, before);
			return await Promise.all(again.slice(0, args.people.length).map(async (one, i) => ({ ...one, rule: args.people[i].customerId && one.status === 'booked' ? await ruleToldFor(ctx, one.appointmentId, {}) : null })));
		}
		// Stays belong to the resort branch: an actor without resort desk access cannot attach one by ID.
		const canAttachStay = args.people.some(person => person.bookingId) && await canAccessResortDesk(ctx, 'bookings');
		await requirePeople(ctx, args.people);
		const joins = args.joins ?? [];
		assertPeople(args.people.length + joins.length);
		const group = await loadGroup(ctx, joins, args.start);
		const people = (await withContacts(ctx, args.people, { canAttachStay, group })).map(person => args.chatSessionId && person.guestName.trim() && person.guestPhone.trim() ? { ...person, chatSessionId: args.chatSessionId } : person);
		if (args.makeRoom) await requireMoveWithinReach(ctx, ctx.operationsAccess, await loadAppointment(ctx, args.makeRoom.appointmentId), {});
		const caller = { actor, canAttachStay, past: 'refuse' } as const;
		const { booked, rows, more } = args.makeRoom ? await bookWithRoom(ctx, args.start, people, caller, args.makeRoom)
			: { booked: await bookPeople(ctx, args.start, people, caller), rows: [], more: {} };
		const rules: Awaited<ReturnType<typeof bookedFor>>[] = [];
		for (const [i, appointmentId] of booked.entries()) rules.push(await bookedFor(ctx, appointmentId, args.people[i]));
		const marked = await markTogether(ctx, booked, group), waiting = args.waitingId && await endWaiting(ctx, args.waitingId, true);
		const kept = await keepSave(ctx, save, [...booked.map(appointmentId => ({ appointmentId })), ...rows], { ...more, ...(marked.length ? { marked } : {}), ...(waiting ? { waiting } : {}) });
		return (await savedAppointments(ctx, kept)).slice(0, booked.length).map((one, i) => ({ ...one, rule: rules[i] }));
	},
});
