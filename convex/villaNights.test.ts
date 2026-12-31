// @vitest-environment edge-runtime
// Villas by nights: nights sold, the same nights last year, and what the read costs with 3 villas and with 40.
import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { ReadBudget } from './lib/readBudget';
import schema from './schema';
import { yearBefore } from './shared/occupancy';
import { insertFixture } from './testing/completeFixture.test-support';
import { addTestDateBlock } from './testing/dateBlocks.test-support';
import { airbnb, airbnbClosed, airbnbReserved } from './testing/siteCalendars.test-support';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-05T05:00:00Z') }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function setup(villas = 1) {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const ids = await t.run(async ctx => {
		const made: Id<'properties'>[] = [];
		for (let n = 0; n < villas; n++) made.push(await ctx.db.insert('properties', {
			slug: `villa-${n}`, name: `Villa ${n}`, tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40,
			images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
		}));
		return made;
	});
	const book = (n: number, checkIn: string, checkOut: string, confirmed = true) => admin.mutation(api.bookings.commands.createBooking.createBooking, {
		propertySlug: `villa-${n}`, guestName: 'Desk Guest', guestPhone: '66911111111', guests: 2, checkIn, checkOut, confirmed
	});
	const list = (args: FunctionArgs<typeof api.bookings.admin.listForAdmin>) => admin.query(api.bookings.admin.listForAdmin, args);
	return { t, admin, ids, book, list };
}

const week = { from: '2030-02-10', to: '2030-02-17' };

describe('the same nights last year', () => {
	it('are said only when asked for, and only for a villa that has any', async () => {
		const { ids, book, list } = await setup(2);
		await book(0, '2030-02-11', '2030-02-13');
		expect(await list(week)).not.toHaveProperty('before');
		vi.setSystemTime(new Date('2031-01-05T05:00:00Z'));
		const next = { from: '2031-02-10', to: '2031-02-17' };
		expect((await list({ ...next, before: yearBefore(next) })).before).toEqual([{ propertyId: ids[0], sold: 2, sellable: 7, blocked: 0 }]);
	});

	it('count stays back to back once a night, a block as neither, and no cancelled or unpaid stay', async () => {
		const { t, admin, ids, book, list } = await setup();
		await book(0, '2030-02-08', '2030-02-11');
		await book(0, '2030-02-11', '2030-02-12');
		await addTestDateBlock(admin, { propertyId: ids[0], start: '2030-02-12', end: '2030-02-14', reason: 'Paint' });
		await book(0, '2030-02-14', '2030-02-15', false);
		await book(0, '2030-02-15', '2030-02-16');
		for (const { _id, checkIn } of await t.run(ctx => ctx.db.query('bookings').collect())) {
			if (checkIn >= '2030-02-14') await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: _id, action: 'cancel' });
		}
		const { before } = await list({ from: '2031-02-10', to: '2031-02-17', before: week });
		expect(before).toEqual([{ propertyId: ids[0], sold: 2, sellable: 5, blocked: 2 }]);
	});

	it('count another site’s guest as sold and what it only closed as blocked', async () => {
		const { admin, ids, list } = await setup();
		vi.stubGlobal('fetch', vi.fn(async () => new Response(airbnb(airbnbReserved('2030-02-10', '2030-02-12'), airbnbClosed('2030-02-14', '2030-02-15')), { status: 200 })));
		const sourceId = await admin.mutation(api.bookings.calendar.ical.addSource, { propertyId: ids[0], platform: 'airbnb', icalUrl: 'https://airbnb.example.com/calendar.ics' });
		await admin.action(api.bookings.calendar.ical.syncSource, { sourceId });
		const now = await list(week);
		expect(now.blocks.map(({ date, closed }) => [date.slice(8), Boolean(closed)])).toEqual([['10', false], ['11', false], ['14', true]]);
		expect((await list({ from: '2031-02-10', to: '2031-02-17', before: week })).before).toEqual([{ propertyId: ids[0], sold: 2, sellable: 6, blocked: 1 }]);
	});

	it('refuse a range that is wrong or too long', async () => {
		const { list } = await setup();
		await expect(list({ ...week, before: { from: '2029-13-01', to: '2029-02-01' } })).rejects.toThrow();
		await expect(list({ ...week, before: { from: '2027-01-01', to: '2030-01-01' } })).rejects.toThrow('Show at most');
	});
});

describe('what the villa view reads', () => {
	/** Fourteen nights with two stays, a block and as many nights a year ago in each villa, and a year of stays outside them. */
	async function measured(villas: number) {
		const { t, admin, ids } = await setup(villas);
		await t.run(async ctx => {
			for (const propertyId of ids) {
				for (const [checkIn, checkOut] of [['2030-02-09', '2030-02-12'], ['2030-02-14', '2030-02-17'], ['2029-02-11', '2029-02-14'], ...Array.from({ length: 12 }, (_, m) => [`2028-${String(m + 1).padStart(2, '0')}-03`, `2028-${String(m + 1).padStart(2, '0')}-06`])]) {
					const bookingId = await insertFixture(ctx, 'bookings', {
						propertyId, guestName: 'Guest', guestPhone: '0800000000', checkIn, checkOut, guests: 2, nights: 3, subtotal: 30000, discountAmount: 0, total: 30000,
						currency: 'THB', paymentStatus: 'paid', status: 'confirmed', stayStatus: 'checked_out', createdAt: 1
					});
					for (let n = 0; n < 3; n++) await ctx.db.insert('availability', { propertyId, date: new Date(Date.parse(checkIn) + n * 86_400_000).toISOString().slice(0, 10), status: 'booked', source: 'direct', bookingId });
				}
				await ctx.db.insert('dateBlocks', { propertyId, start: '2030-02-18', end: '2030-02-20', reason: 'Paint', createdAt: 1 });
			}
		});
		const days = { from: '2030-02-10', to: '2030-02-24' };
		const cost = async (args: FunctionArgs<typeof api.bookings.admin.listForAdmin>) => {
			const documents = vi.spyOn(ReadBudget.prototype, 'document'), ranges = vi.spyOn(ReadBudget.prototype, 'range');
			const answer = await admin.query(api.bookings.admin.listForAdmin, args);
			const read = { documents: documents.mock.calls.length, ranges: ranges.mock.calls.length };
			documents.mockRestore(); ranges.mockRestore();
			return { answer, read };
		};
		const plain = await cost(days), withYear = await cost({ ...days, before: yearBefore(days) });
		expect(withYear.answer.complete).toBe(true);
		expect(withYear.answer.before).toHaveLength(villas);
		return { plain: plain.read, withYear: withYear.read };
	}

	it('grows with the villas shown, not with their history, and last year adds one range a villa', async () => {
		const three = await measured(3), forty = await measured(40);
		expect(three.withYear).toEqual({ documents: 36, ranges: 37 });
		expect(forty.withYear).toEqual({ documents: 480, ranges: 481 });
		for (const [villas, { plain, withYear }] of [[3, three], [40, forty]] as const) {
			expect(withYear.ranges - plain.ranges).toBe(villas);
			expect(withYear.documents - plain.documents).toBe(3 * villas);
		}
	});
});
