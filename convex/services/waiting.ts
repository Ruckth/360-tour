import { v } from 'convex/values';
import { adminMutation, adminQuery, canAccessResortDesk, requireListed, worksAtResort } from '../auth/model';
import { assertCustomerCanLink, keptProfile, reachReader, withoutErasing } from '../pos/model';
import { seenOnArg } from '../shared/customerToday';
import { messageLanguage } from '../shared/guestProfileOptions';
import { refuse } from '../shared/refuse';
import { timeWishValidator } from '../shared/timeWish';
import { assertValidIsoDate } from '../shared/validation';
import { requirePeople } from './private/deskGuests';
import { keepSave, savedBefore } from './private/together';
import { asVisit, endWaiting, keepWaiting, stillWaiting, whoFits } from './private/waiting';

/**
 * Who waits for a place from `today` on. A wished day that has passed isn't asked for, so nothing is counted again at
 * night. `phone` and `notes` are for whoever may see them on a booking of that day, and `mayBook` is false for a
 * guest this person can't open.
 */
export const waitingList = adminQuery({
	args: { today: v.string(), ...seenOnArg },
	handler: async (ctx, { today }) => {
		requireListed(ctx.operationsAccess, 'book');
		assertValidIsoDate(today, 'Day');
		if (!await worksAtResort(ctx, ctx.operationsAccess)) return [];
		const waiting = await withoutErasing(ctx, await stillWaiting(ctx, today), row => row.customerId), reach = reachReader(ctx, ctx.operationsAccess), desk = await canAccessResortDesk(ctx, 'bookings');
		return await Promise.all(waiting.map(async row => {
			const service = await ctx.db.get(row.serviceId), visit = asVisit(row);
			const [contact, mayBook] = await Promise.all([reach.guestContact(visit), reach.visit(visit)]);
			const profile = contact && !row.guestPhone && row.customerId && await reach.customer(row.customerId) ? await keptProfile(ctx, row.customerId) : null, stay = !row.guestPhone && !profile?.phone && desk && row.bookingId ? await ctx.db.get(row.bookingId) : null;
			return {
				_id: row._id, guestName: row.guestName, serviceId: row.serviceId, service: service?.name ?? 'Massage', offered: service?.status === 'active', minutes: row.durationMin, people: row.people,
				date: row.date, time: row.time, staffId: row.staffId, createdBy: row.createdBy, createdAt: row.createdAt, mayBook,
				phone: contact ? row.guestPhone ?? profile?.phone ?? (stay && await reach.guestContact(stay) ? stay.guestPhone : undefined) : undefined, notes: contact ? row.notes : undefined,
			};
		}));
	},
});

/** Who on the list fits in time that just came free on the calendar: asked right after a cancellation, a move or time off taken away. */
export const fitsNow = adminQuery({
	args: { freed: v.array(v.object({ staffId: v.id('staff'), from: v.number(), to: v.number() })) },
	handler: async (ctx, { freed }) => {
		requireListed(ctx.operationsAccess, 'book');
		if (freed.length > 20) refuse('refused', 'Look at 20 times at most');
		if (!await worksAtResort(ctx, ctx.operationsAccess)) return [];
		// eslint-disable-next-line convex-queries/no-clock -- availability: a place that is over is none
		return await whoFits(ctx, freed.filter(one => one.from < one.to), Date.now());
	},
});

/**
 * Puts a guest on the waiting list, with the rights of a booking: a profile or a stay can only be linked by who may open it.
 * `key` as in bookTogether; take it back with undoTogether.
 */
export const keepOnList = adminMutation({
	args: {
		key: v.string(), guestName: v.string(), guestPhone: v.optional(v.string()), guestEmail: v.optional(v.string()), guestLocale: v.optional(messageLanguage),
		customerId: v.optional(v.id('customers')), bookingId: v.optional(v.id('bookings')),
		serviceId: v.id('services'), durationMin: v.number(), people: v.number(), date: v.string(), time: v.optional(timeWishValidator),
		staffId: v.optional(v.id('staff')), notes: v.optional(v.string()),
	},
	returns: v.null(),
	handler: async (ctx, { key, ...args }) => {
		requireListed(ctx.operationsAccess, 'book');
		const actor = ctx.admin.email;
		const { save, before } = await savedBefore(ctx, key, actor, args);
		if (before) return null;
		if (!await worksAtResort(ctx, ctx.operationsAccess)) refuse('not_authorized', 'Not authorized');
		await requirePeople(ctx, [args]);
		if (args.customerId) assertCustomerCanLink(await ctx.db.get(args.customerId));
		const stay = args.bookingId && await canAccessResortDesk(ctx, 'bookings') ? await ctx.db.get(args.bookingId) : null;
		if (args.bookingId && (!stay || stay.status === 'cancelled')) refuse('refused', 'Stay not found');
		await keepSave(ctx, save, [], { waiting: await keepWaiting(ctx, args, actor) });
		return null;
	},
});

/** Takes a guest off the waiting list, who wants no place any more. `key` as there. */
export const takeOffList = adminMutation({
	args: { key: v.string(), waitingId: v.id('spaWaiting') },
	returns: v.null(),
	handler: async (ctx, { key, ...args }) => {
		requireListed(ctx.operationsAccess, 'book');
		const { save, before } = await savedBefore(ctx, key, ctx.admin.email, args);
		if (before) return null;
		if (!await worksAtResort(ctx, ctx.operationsAccess)) refuse('not_authorized', 'Not authorized');
		await keepSave(ctx, save, [], { waiting: await endWaiting(ctx, args.waitingId, false) });
		return null;
	},
});
