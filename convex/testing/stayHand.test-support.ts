import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { addDays, stayDates } from '../shared/dates';
import { airbnbReserved, airbnb } from './siteCalendars.test-support';
import { asTestOwner, seedTestBranch } from './staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
export const NOW = Date.parse('2030-01-05T05:00:00Z');
export const TODAY = '2030-01-05';
export const day = (n: number) => addDays(TODAY, n);
export const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const { createBooking } = api.bookings.commands.createBooking, { editBooking } = api.bookings.commands.editBooking, { cancelStay } = api.bookings.commands.cancelStay;
export type Client = Awaited<ReturnType<typeof hotel>>['admin'];

/** A hotel of some villas, `sleeps` guests each, at ฿10,000 a night and ฿1,000 more for each next one. The calls are the calendar's own. */
export async function hotel(sleeps: readonly number[] = [2, 2, 4]) {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'issuer|admin' });
	const villas = await t.run(async ctx => {
		await seedTestBranch(ctx);
		const made: Id<'properties'>[] = [];
		for (const [n, maxGuests] of sleeps.entries()) made.push(await ctx.db.insert('properties', {
			slug: `villa-${n}`, name: `Villa ${n}`, tagline: '', description: '', pricePerNight: 1_000_000 + n * 100_000, currency: 'THB', maxGuests, bedrooms: 1, bathrooms: 1, area: 40,
			images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		}));
		return made;
	});
	let presses = 0;
	const key = () => `calendar-press-${++presses}`;
	const get = (id: Id<'bookings'>) => t.run(ctx => ctx.db.get(id));
	/** What the bar's main button sends. */
	const book = async (n: number, checkIn: string, checkOut: string, fields: Partial<FunctionArgs<typeof createBooking>> = {}, by: Pick<typeof admin, 'mutation'> = admin) => {
		const idempotencyKey = key();
		const id = await by.mutation(createBooking, { propertySlug: `villa-${n}`, guestName: 'Sample Guest', guestPhone: '66911111111', guests: 2, checkIn, checkOut, confirmed: true, idempotencyKey, undo: true, ...fields });
		return { id, key: idempotencyKey };
	};
	const edit = async (id: Id<'bookings'>, change: Partial<FunctionArgs<typeof editBooking>>, by: Pick<typeof admin, 'mutation'> = admin) => {
		const { propertyId, checkIn, checkOut, guests, guestName, guestPhone, guestEmail, revision = 0 } = (await get(id))!, undoKey = key();
		const saved = await by.mutation(editBooking, { bookingId: id, propertyId, checkIn, checkOut, guests, guestName, guestPhone, guestEmail, expectedRevision: revision, undoKey, ...change });
		return { undo: saved?.undo, key: undoKey };
	};
	const cancel = async (id: Id<'bookings'>, change: Partial<FunctionArgs<typeof cancelStay>> = {}, by: Pick<typeof admin, 'mutation'> = admin) => {
		const undoKey = key(), saved = await by.mutation(cancelStay, { bookingId: id, expectedRevision: (await get(id))!.revision ?? 0, undoKey, ...change });
		return { undo: saved.undo, key: undoKey };
	};
	const undo = (press: { key: string }, by: Pick<typeof admin, 'mutation'> = admin) => by.mutation(api.bookings.commands.undoStay.undoStay, { key: press.key });
	const pay = async (id: Id<'bookings'>, amount?: number) => {
		const booking = (await get(id))!, owed = booking.total - (booking.amountPaid ?? 0);
		await admin.mutation(api.bookings.commands.recordPayment.recordPayment, { bookingId: id, expectedRevision: booking.revision ?? 0, expectedAmount: owed, method: 'transfer', idempotencyKey: key(), ...(amount === undefined ? {} : { amount }) });
	};
	const block = async (n: number, start: string, end: string) => (await admin.mutation(api.bookings.calendar.addDateBlocks.addDateBlocks, { propertyIds: [villas[n]], start, end, reason: 'Repairs' }))[0];
	const open = (from: string, to: string, bookingId?: Id<'bookings'>) => admin.query(api.bookings.calendar.openStays.openStays, { from, to, bookingId });
	/** What the calendar says: does a stay of that length fit there. */
	const looksFree = (rows: Awaited<ReturnType<typeof open>>, n: number, checkIn: string, checkOut: string) => {
		const taken = rows.find(row => row.propertyId === villas[n])?.taken;
		return Array.isArray(taken) && !stayDates(checkIn, checkOut).some(night => taken.includes(night));
	};
	/** Everything that says a night is taken, and every record a save may leave. */
	const everything = () => t.run(async ctx => {
		const plain = ({ _id, ...row }: Record<string, unknown>) => Object.fromEntries(Object.entries({ id: _id, ...row }).filter(([, value]) => value !== undefined));
		const [bookings, availability, dateBlocks, bookingPayments, customers, couponRedemptions, coupons, orderLines, stayingGuests, appointments] = await Promise.all([
			ctx.db.query('bookings').collect(), ctx.db.query('availability').collect(), ctx.db.query('dateBlocks').collect(), ctx.db.query('bookingPayments').collect(), ctx.db.query('customers').collect(),
			ctx.db.query('couponRedemptions').collect(), ctx.db.query('coupons').collect(), ctx.db.query('orderLines').collect(), ctx.db.query('stayingGuests').collect(), ctx.db.query('appointments').collect(),
		]);
		return {
			bookings: bookings.map(plain), nights: nightsOf(availability), dateBlocks: dateBlocks.map(plain), bookingPayments: bookingPayments.map(plain), customers: customers.map(plain),
			couponRedemptions: couponRedemptions.map(plain), coupons: coupons.map(plain), orderLines: orderLines.map(plain), stayingGuests: stayingGuests.map(plain), appointments: appointments.map(plain),
		};
	});
	/** Another site's calendar with these stays, read now. */
	const feeds = new Map<string, string>();
	vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(feeds.get(url) ?? '', { status: feeds.has(url) ? 200 : 503 })));
	const site = async (n: number) => {
		const url = `https://site-${n}.example.com/calendar.ics`;
		feeds.set(url, airbnb());
		await admin.mutation(api.bookings.calendar.ical.addSource, { propertyId: villas[n], platform: 'airbnb', icalUrl: url });
		return async (...stays: [string, string][]) => {
			feeds.set(url, airbnb(...stays.map(([from, to], index) => airbnbReserved(from, to, `HMTEST${index}${from.slice(5)}`))));
			await t.action(internal.bookings.calendar.ical.syncAll, {});
		};
	};
	return { t, admin, villas, key, get, book, edit, cancel, undo, pay, block, open, looksFree, everything, site };
}

/** The nights kept, without the ids of the rows: Undo closes them again as new rows. */
export const nightsOf = (rows: readonly Doc<'availability'>[]) => rows.filter(row => row.status !== 'available')
	.map(row => [row.propertyId, row.date, row.status, row.bookingId ?? row.dateBlockId ?? row.icalSourceId].join(' ')).sort();
