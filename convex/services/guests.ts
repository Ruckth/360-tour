import { ConvexError, v, type ObjectType } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { adminQuery, canAccessResortDesk, requireListed, worksAtResort } from '../auth/model';
import { readStayAppointments, staysCovering } from '../bookings/model';
import { PRIMARY_BRANCH, readBranchByKey } from '../branches/model';
import { customerProfiles, findToChoose, reachReader, usableGrants } from '../pos/model';
import { serviceMinutes } from '../shared/appointmentWindow';
import { seenOnArg } from '../shared/customerToday';
import { maskContact } from '../shared/phone';
import { blocksTime } from '../shared/schedule';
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
