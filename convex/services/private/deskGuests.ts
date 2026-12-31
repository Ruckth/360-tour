import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { worksAtResort } from '../../auth/model';
import { reachReader, readPreferences, requireReach, requireVisitReach } from '../../pos/model';
import { refuse } from '../../shared/refuse';
import { keepBookingChoices } from '../../visits/model';
import { setAttendee, type StaffCtx } from './attendee';
import { answerPressure, readsIntake } from './intake';

/** Who a booking made at the desk is for: their contact, their profile and what they want before the massage. */

type Contact = { guestPhone: string; guestEmail?: string; guestLocale?: Doc<'appointments'>['guestLocale'] };
type Person = Contact & { guestName: string; bookingId?: Id<'bookings'>; customerId?: Id<'customers'> };
const contactOf = ({ guestPhone, guestEmail, guestLocale }: Contact): Contact => ({ guestPhone, guestEmail, ...(guestLocale ? { guestLocale } : {}) });

/**
 * A guest who was found instead of typed brings their own phone, email and language: from the stay in their name,
 * else from their profile. Whoever comes along without one has that of the first person, or of the bookings they are
 * added to (`group`): one message tells all of them. Only what this person may read is copied: what is on a booking
 * of their own they can open later. A language chosen now stays.
 */
export async function withContacts<T extends Person>(ctx: QueryCtx & Pick<StaffCtx, 'operationsAccess'>, people: readonly T[], { canAttachStay, group = [] }: { canAttachStay: boolean; group?: readonly Doc<'appointments'>[] }): Promise<T[]> {
	const staff = ctx.operationsAccess, reach = reachReader(ctx, staff);
	for (const one of group) await requireVisitReach(ctx, staff, one);
	const own = await Promise.all(people.map(async person => {
		if (person.guestPhone.trim() || person.guestEmail?.trim()) return contactOf(person);
		const customer = person.customerId && await reach.billContact(person.customerId) ? await ctx.db.get(person.customerId) : null;
		const guestLocale = customer ? (await readPreferences(ctx, customer._id)).preferences.messageLanguage ?? undefined : undefined;
		const stay = person.bookingId && canAttachStay ? await ctx.db.get(person.bookingId) : null;
		if (stay && stay.guestName.trim() === person.guestName.trim() && await reach.guestContact(stay)) return { guestLocale, ...contactOf(stay) };
		return customer && { guestPhone: customer.phone ?? '', guestEmail: customer.email, guestLocale };
	}));
	const [first] = group, shared = !first ? own[0] : await reach.guestContact(first) ? contactOf(first) : null;
	return people.map((person, i) => ({ ...person, ...own[i] ?? shared, ...(person.guestLocale && { guestLocale: person.guestLocale }) }));
}

/** Before anything else is said about the booking: a profile this person may not open answers like none, and a pressure takes the right to read what guests answer. */
export async function requirePeople(ctx: StaffCtx, people: readonly { customerId?: Id<'customers'>; pressure?: string }[]): Promise<void> {
	for (const { customerId } of people) if (customerId) await requireReach(ctx, ctx.operationsAccess, customerId);
	if (people.some(person => person.pressure) && !(readsIntake(ctx.operationsAccess) && await worksAtResort(ctx, ctx.operationsAccess))) refuse('not_authorized', 'Not authorized');
}

/** Links the guest of a booking made just now, as setAppointmentAttendee does, and answers the massage's question about pressure. The answer: their doctor's rule. */
export async function bookedFor(ctx: StaffCtx, appointmentId: Id<'appointments'>, { customerId, pressure }: { customerId?: Id<'customers'>; pressure?: string }): Promise<Awaited<ReturnType<typeof setAttendee>>> {
	const rule = customerId ? await setAttendee(ctx, { appointmentId, expectedRevision: 0, customerId, reason: 'Chosen when booking' }) : null;
	if (pressure) await keepBookingChoices(ctx, { _id: appointmentId }, { before: {}, by: ctx.admin.email, ...await answerPressure(ctx, appointmentId, pressure) });
	return rule;
}
