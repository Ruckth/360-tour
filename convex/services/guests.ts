import { ConvexError, v, type ObjectType } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { adminQuery, canAccessResortDesk, requireListed, worksAtResort } from '../auth/model';
import { readStayAppointments, staysCovering } from '../bookings/model';
import { PRIMARY_BRANCH, readBranchByKey } from '../branches/model';
import { withContacts } from './private/deskGuests';
import { customerProfiles, erasingProfiles, findToChoose, reachReader, staysWithoutErasing, usableGrants } from '../pos/model';
import { serviceMinutes } from '../shared/appointmentWindow';
import { seenOnArg } from '../shared/customerToday';
import { messageLanguage } from '../shared/guestProfileOptions';
import { maskContact } from '../shared/phone';
import { blocksTime } from '../shared/schedule';
import { asVisit } from './private/waiting';
import { assertValidIsoDate } from '../shared/validation';

/** Guests who have been here before, for one search. */
const BEFORE = 8;
/** Their latest visits looked at for the last massage: cancelled ones and no-shows are passed over. */
const LATEST = 5;

const lastMassage = v.object({
	serviceId: v.id('services'), service: v.string(), minutes: v.number(), addOnIds: v.array(v.id('serviceAddOns')),
	staffId: v.id('staff'), therapist: v.string(), start: v.number(),
});
const known = {
	/** Only when this person may say the massage is for them: goes into the booking with it. */
	customerId: v.union(v.id('customers'), v.null()), last: v.union(lastMassage, v.null()),
	/** Sessions of their packages that can be used here now. `minutes`: null is any length. */
	sessions: v.array(v.object({ serviceIds: v.array(v.id('services')), minutes: v.union(v.null(), v.array(v.number())), left: v.number() })),
};
type Known = ObjectType<typeof known>;
const contact = v.union(
	v.object({ kind: v.literal('phone'), last4: v.string() }), v.object({ kind: v.literal('email'), masked: v.string() }),
	v.object({ kind: v.literal('phoneOnFile') }), v.object({ kind: v.literal('none') }),
);

/** The last massage and the sessions left of one guest: by their profiles, else by their name on this stay. */
function guestReader(ctx: QueryCtx, now: number) {
	let branch: Promise<Doc<'branches'> | null> | undefined;
	const resort = () => branch ??= readBranchByKey(ctx, PRIMARY_BRANCH.key);
	return async (profiles: readonly Doc<'customers'>[], stay?: Doc<'bookings'>): Promise<Known> => {
		const ids = profiles.map(profile => profile._id);
		const visits = (await Promise.all(ids.map(id => ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', id).lte('start', now)).order('desc').take(LATEST)))).flat();
		// Many bookings made from a stay carry only its link and the guest's name.
		if (stay) visits.push(...(await readStayAppointments(ctx, stay._id)).filter(one => one.guestName.trim().toLowerCase() === stay.guestName.trim().toLowerCase()));
		const [last] = visits.filter(one => blocksTime(one) && one.start <= now).sort((a, b) => b.start - a.start);
		const grants = ids.length ? (await usableGrants(ctx, ids, now)).filter(grant => grant.paidUnits + grant.goodwillUnits > 0) : [], here = grants.length ? await resort() : null;
		return {
			// An archived profile takes no new visit.
			customerId: profiles[0]?.archivedAt === undefined ? ids[0] ?? null : null,
			last: last ? {
				serviceId: last.serviceId, service: last.serviceNameSnapshot, minutes: serviceMinutes(last), addOnIds: (last.addOns ?? []).map(addOn => addOn.addOnId),
				staffId: last.staffId, therapist: last.staffNameSnapshot, start: last.start,
			} : null,
			sessions: grants.filter(grant => grant.branchId === here?._id).map(({ issuedTerms, paidUnits, goodwillUnits }) => ({ serviceIds: issuedTerms.serviceIds, minutes: issuedTerms.durationMins ?? null, left: paidUnits + goodwillUnits })),
		};
	};
}

/** One guest with more merged profiles than can be read must not close the list for everybody else. */
async function profilesOf(ctx: QueryCtx, id: Id<'customers'>): Promise<Doc<'customers'>[]> {
	try { return await customerProfiles(ctx, id); } catch (error) {
		if (error instanceof ConvexError) return [];
		throw error;
	}
}

/**
 * Who a massage on `date` is for. Guests staying here that day, without a word typed; then, for a search by name,
 * phone or villa, those who have been here before. Each with their last massage and the sessions they have left, so
 * it can be the same as last time. Contacts are never whole here. `more`: narrow the search to see the others.
 */
export const guestsToBook = adminQuery({
	args: { query: v.string(), date: v.string(), ...seenOnArg },
	returns: v.object({
		stays: v.array(v.object({ ...known, name: v.string(), bookingId: v.id('bookings'), villaName: v.string(), checkIn: v.string(), checkOut: v.string() })),
		before: v.array(v.object({ ...known, name: v.string(), contact })),
		more: v.boolean(),
	}),
	handler: async (ctx, { query, date }) => {
		const staff = ctx.operationsAccess;
		requireListed(staff, 'book');
		assertValidIsoDate(date, 'Date');
		const text = query.trim();
		if (text.length > 100 || !await worksAtResort(ctx, staff)) return { stays: [], before: [], more: false };
		// eslint-disable-next-line convex-queries/no-clock -- which prepaid sessions can still be used; asked again each day (seenOn), and the save checks again
		const now = Date.now();
		const reach = reachReader(ctx, staff), about = guestReader(ctx, now);
		const [staying, before] = await Promise.all([
			await canAccessResortDesk(ctx, 'bookings') ? staysCovering(ctx, staff, { query: text, date }) : { stays: [], limited: false },
			text.length >= 2 ? findToChoose(ctx, staff, text, BEFORE) : { customers: [], more: false },
		]);
		const stays = await Promise.all(staying.stays.map(async ({ booking, villaName }) => {
			const profiles = booking.customerId && await reach.customer(booking.customerId) ? await profilesOf(ctx, booking.customerId) : [];
			return { profiles, row: { ...await about(profiles, booking), name: booking.guestName, bookingId: booking._id, villaName, checkIn: booking.checkIn, checkOut: booking.checkOut } };
		}));
		// By villa; a guest called what was typed comes before them.
		const named = (name: string) => text && name.toLowerCase().includes(text.toLowerCase()) ? 0 : 1;
		const here = new Set(stays.flatMap(stay => stay.profiles.map(profile => profile._id)));
		return {
			stays: stays.map(stay => stay.row).sort((a, b) => named(a.name) - named(b.name) || a.villaName.localeCompare(b.villaName, 'en', { numeric: true })),
			before: await Promise.all(before.customers.filter(one => !here.has(one._id)).map(async one => ({ ...await about(await profilesOf(ctx, one._id)), name: one.name, contact: maskContact(one.phone, one.email) }))),
			more: staying.limited || before.more,
		};
	},
});

/**
 * The phone, email and language of one guest who was picked, for a form that shows them: exactly what a booking
 * made for them would copy (`withContacts`), so nobody is told what they could not read on their own booking.
 * `bookingId`: a guest of that stay, under the name on it. Its profile comes back too, to link the booking to.
 */
export const guestContact = adminQuery({
	args: { name: v.string(), customerId: v.optional(v.id('customers')), bookingId: v.optional(v.id('bookings')), ...seenOnArg },
	returns: v.object({ phone: v.string(), email: v.string(), language: v.optional(messageLanguage), customerId: v.optional(v.id('customers')) }),
	handler: async (ctx, { name, customerId, bookingId }) => {
		const staff = ctx.operationsAccess;
		requireListed(staff, 'book');
		// Nothing, not an error: the form is already open when this is asked.
		if (!await worksAtResort(ctx, staff) || (await erasingProfiles(ctx, [customerId])).size) return { phone: '', email: '' };
		const canAttachStay = bookingId !== undefined && await canAccessResortDesk(ctx, 'bookings');
		// A stay's own profile, when this person may open it and it can still take a visit.
		const stay = !customerId && canAttachStay ? await ctx.db.get(bookingId) : null;
		// A stay is offered by name, so it goes by the rule for suggestions: nothing of someone being erased.
		if (stay && !(await staysWithoutErasing(ctx, [stay])).length) return { phone: '', email: '' };
		const own = stay?.customerId && stay.guestName.trim() === name.trim() && await reachReader(ctx, staff).customer(stay.customerId) ? (await profilesOf(ctx, stay.customerId))[0] : undefined;
		const linked = own && own.archivedAt === undefined && own.erasingAt === undefined ? own._id : undefined;
		const asked = { guestName: name, guestPhone: '', guestEmail: '', guestLocale: undefined as Doc<'appointments'>['guestLocale'], customerId: customerId ?? linked, bookingId };
		const [person] = await withContacts(ctx, [asked], { canAttachStay });
		return { phone: person.guestPhone ?? '', email: person.guestEmail ?? '', ...(person.guestLocale ? { language: person.guestLocale } : {}), ...(linked ? { customerId: linked } : {}) };
	},
});

/**
 * A guest of the waiting list as the booking bar takes them: with what guestsToBook says of somebody who was found, or as
 * they were typed. Null: not on it any more, or not for this person to open (then nothing says which).
 */
export const waitingGuest = adminQuery({
	args: { waitingId: v.id('spaWaiting'), ...seenOnArg },
	returns: v.union(v.null(), v.object({
		...known, name: v.string(), contact, phone: v.string(), email: v.string(), language: v.optional(messageLanguage),
		stay: v.union(v.null(), v.object({ bookingId: v.id('bookings'), villaName: v.string(), checkIn: v.string(), checkOut: v.string() })),
	})),
	handler: async (ctx, { waitingId }) => {
		const staff = ctx.operationsAccess;
		requireListed(staff, 'book');
		const row = await ctx.db.get(waitingId), reach = reachReader(ctx, staff);
		if (!row || row.goneAt !== undefined || !await worksAtResort(ctx, staff) || (await erasingProfiles(ctx, [row.customerId])).size || !await reach.visit(asVisit(row))) return null;
		// eslint-disable-next-line convex-queries/no-clock -- which prepaid sessions can still be used: read once, as the bar opens
		const now = Date.now(), booking = row.bookingId && await canAccessResortDesk(ctx, 'bookings') ? await ctx.db.get(row.bookingId) : null;
		const stay = booking && booking.status !== 'cancelled' ? booking : null, id = row.customerId ?? stay?.customerId;
		const profiles = id && await reach.customer(id) ? await profilesOf(ctx, id) : [], typed = await reach.guestContact(asVisit(row));
		return {
			...await guestReader(ctx, now)(profiles, stay ?? undefined), name: row.guestName, contact: maskContact(row.guestPhone ?? profiles[0]?.phone, row.guestEmail ?? profiles[0]?.email),
			phone: typed ? row.guestPhone ?? '' : '', email: typed ? row.guestEmail ?? '' : '', ...(row.guestLocale ? { language: row.guestLocale } : {}),
			stay: stay ? { bookingId: stay._id, villaName: (await ctx.db.get(stay.propertyId))?.name ?? 'Villa', checkIn: stay.checkIn, checkOut: stay.checkOut } : null,
		};
	},
});

/** One customer as the booking bar takes them, opened from their own page: what guestsToBook says of somebody who was found. Null: not for this person to open, or they take no new visit. */
export const savedGuest = adminQuery({
	args: { customerId: v.id('customers'), ...seenOnArg },
	returns: v.union(v.null(), v.object({ ...known, name: v.string(), contact })),
	handler: async (ctx, { customerId }) => {
		const staff = ctx.operationsAccess;
		requireListed(staff, 'book');
		if (!await worksAtResort(ctx, staff) || !await reachReader(ctx, staff).customer(customerId)) return null;
		const profiles = await profilesOf(ctx, customerId), [profile] = profiles;
		if (!profile || profile.archivedAt !== undefined || (await erasingProfiles(ctx, profiles.map(one => one._id))).size) return null;
		// eslint-disable-next-line convex-queries/no-clock -- which prepaid sessions can still be used: read once, as the bar opens
		return { ...await guestReader(ctx, Date.now())(profiles), name: profile.name, contact: maskContact(profile.phone, profile.email) };
	},
});
