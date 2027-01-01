import { asTestOwner } from './testing/staff.test-support';
import { addTestDateBlock } from './testing/dateBlocks.test-support';
import { listSessions } from './messaging/adminChat';
import { inboxProjection } from './messaging/inboxProjection';
import { insertFixture } from './testing/completeFixture.test-support';
// @vitest-environment edge-runtime
// Regressions for reads that used to stop at a fixed row count.

import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { QueryCtx } from './_generated/server';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import { markBookingPaid, scanOverlappingBookings } from './bookings/model';
import { addDays } from './shared/dates';
import { listForAdmin } from './bookings/admin';
import { READ_BUDGET_ERROR, readBudget, ReadBudget, ReadBudgetExceeded, reserveWrites } from './lib/readBudget';
import { nightRuns } from './shared/siteStays';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
const adminEmail = 'admin@example.com';
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.UTC(2030, 0, 1)); });
afterEach(() => vi.useRealTimers());

type Tester = ReturnType<typeof convexTest>;

const villa = {
	tagline: '',
	description: '',
	pricePerNight: 10000,
	currency: 'THB',
	maxGuests: 4,
	bedrooms: 1,
	bathrooms: 1,
	area: 40,
	images: [],
	amenities: [],
	tourRoomIds: [],
	directDiscountPercent: 0,
	status: 'active' as const
};

async function setup() {
	const t = convexTest(schema, modules);
	const propertyId = await t.run((ctx) => ctx.db.insert('properties', { ...villa, slug: 'villa', name: 'Villa' }));
	const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: 'admin' });
	return { t, admin, propertyId };
}

function booking(
	propertyId: Id<'properties'>,
	checkIn: string,
	checkOut: string,
	status: Doc<'bookings'>['status'] = 'confirmed'
) {
	return {
		propertyId,
		guestName: 'Guest',
		guestPhone: '0800000000',
		checkIn,
		checkOut,
		guests: 2,
		nights: 1,
		subtotal: 10000,
		discountAmount: 0,
		total: 10000,
		currency: 'THB',
		paymentStatus: status === 'confirmed' ? ('paid' as const) : ('pending' as const),
		status,
		createdAt: Date.now()
	};
}

async function insertMany(t: Tester, count: number, row: (index: number) => Parameters<typeof booking>) {
	await t.run(async (ctx) => {
		for (let i = 0; i < count; i++) await insertFixture(ctx, 'bookings', booking(...row(i)));
	});
}

/** Starts a sync (takes its ticket) and applies `dates`, as the sync action does after fetching. */
async function applyFeed(t: Tester, sourceId: Id<'icalSources'>, dates: string[]) {
	const started = await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId });
	if (!started) throw new Error('Calendar not found');
	return await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: started.ticket, stays: nightRuns(dates) });
}

const guest = { guestName: 'New Guest', guestEmail: 'new@example.com', guestPhone: '0811111111', guests: 2 };

afterEach(() => {
	vi.useRealTimers();
});

describe('booking overlap reads every relevant booking', () => {
	it('rejects a stay that conflicts with a mirror-less confirmed booking behind 500 old ones', async () => {
		const { t, admin, propertyId } = await setup();
		await insertMany(t, 500, () => [propertyId, '2020-01-01', '2020-01-03']);
		// Legacy booking: confirmed, but its nights were never mirrored into availability.
		await t.run((ctx) => insertFixture(ctx, 'bookings', booking(propertyId, '2030-01-01', '2030-01-05')));

		expect(await t.query(api.bookings.calendar.availability.isAvailable, { propertyId, checkIn: '2030-01-02', checkOut: '2030-01-03' })).toBe(false);
		await expect(
			t.mutation(api.bookings.bookings.create, { ...guest, propertySlug: 'villa', checkIn: '2030-01-02', checkOut: '2030-01-03' })
		).rejects.toThrow('no longer available');
		await expect(
			admin.mutation(api.bookings.commands.createBooking.createBooking, { ...guest, propertySlug: 'villa', checkIn: '2030-01-04', checkOut: '2030-01-06' })
		).rejects.toThrow('no longer available');

		// Checkout day is free, and the old history does not block unrelated nights.
		expect(await t.query(api.bookings.calendar.availability.isAvailable, { propertyId, checkIn: '2030-01-05', checkOut: '2030-01-07' })).toBe(true);
		await t.mutation(api.bookings.bookings.create, { ...guest, propertySlug: 'villa', checkIn: '2030-01-05', checkOut: '2030-01-07' });
	});

	it('does not let admin confirm or payment hold nights of a mirror-less confirmed booking', async () => {
		const { t, admin, propertyId } = await setup();
		const pending = await t.mutation(api.bookings.bookings.create, { ...guest, propertySlug: 'villa', checkIn: '2030-03-01', checkOut: '2030-03-04' });
		await t.run((ctx) => insertFixture(ctx, 'bookings', booking(propertyId, '2030-03-02', '2030-03-03')));

		await expect(
			admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: pending.bookingId, action: 'confirm' })
		).rejects.toThrow('no longer available');
		await expect(
			t.run(ctx => markBookingPaid(ctx, pending.bookingId, 'test'))
		).rejects.toThrow('no longer available');
		const after = await t.run((ctx) => ctx.db.get(pending.bookingId));
		expect(after).toMatchObject({ status: 'pending', paymentStatus: 'pending' });
	});

	it('checks every availability row of a night, not only the first', async () => {
		const { t, propertyId } = await setup();
		const pending = await t.mutation(api.bookings.bookings.create, { ...guest, propertySlug: 'villa', checkIn: '2030-05-01', checkOut: '2030-05-02' });
		const sourceId = await t.run((ctx) =>
			ctx.db.insert('icalSources', { propertyId, platform: 'airbnb', icalUrl: 'https://example.com/a.ics' })
		);
		await t.run(async (ctx) => {
			// Model a legacy pending booking without a hold; an existing hold may keep an OTA overlap.
			for (const row of await ctx.db.query('availability').withIndex('by_property_date', q => q.eq('propertyId', propertyId).eq('date', '2030-05-01')).take(10)) {
				if (row.bookingId === pending.bookingId) await ctx.db.delete(row._id);
			}
			// A free row first, then an OTA block on the same night.
			await ctx.db.insert('availability', { propertyId, date: '2030-05-01', status: 'available', source: 'direct' });
			await ctx.db.insert('availability', { propertyId, date: '2030-05-01', status: 'blocked', source: 'airbnb', icalSourceId: sourceId });
		});

		expect(await t.query(api.bookings.calendar.availability.isAvailable, { propertyId, checkIn: '2030-05-01', checkOut: '2030-05-02' })).toBe(false);
		expect(await t.query(api.bookings.calendar.availability.getBlockedDates, { propertyId, startDate: '2030-05-01', endDate: '2030-05-01' })).toEqual(['2030-05-01']);
		// Payment validates through the hold itself: an OTA night is reported as blocked.
		await expect(
			t.run(ctx => markBookingPaid(ctx, pending.bookingId, 'test'))
		).rejects.toThrow('blocked');
	});

	/** Repeatable invented stays: short and very long ones, cancelled ones, and enough later than any window to need both sides. */
	const anyStays = (count: number, spread: number, seed: number) => {
		const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
		return Array.from({ length: count }, () => {
			const nights = [1, 2, 3, 7, 30, 120, 365][next(7)], checkIn = addDays('2030-03-01', next(2 * spread) - spread - (nights > 30 ? next(nights) : 0));
			return { checkIn, checkOut: addDays(checkIn, nights), status: (['confirmed', 'confirmed', 'pending', 'cancelled'] as const)[next(4)] };
		});
	};

	it.each([[25, 40], [60, 200], [150, 500]])('finds the same stays as looking at all %i of them, in any month or night', async (count, spread) => {
		const { t, propertyId } = await setup();
		const stays = anyStays(count, spread, count);
		await insertMany(t, count, (i) => [propertyId, stays[i].checkIn, stays[i].checkOut, stays[i].status]);
		const windows = [['2030-03-01', '2030-04-12'], ['2030-03-10', '2030-03-11'], ['2029-06-01', '2029-07-10'], ['2031-01-01', '2031-02-10'], ['2030-02-20', '2030-02-28'], ['2027-01-01', '2027-02-01'], ['2033-01-01', '2033-02-01']];
		await t.run(async (ctx) => {
			const all = await ctx.db.query('bookings').collect();
			for (const [from, to] of windows) {
				const found = await scanOverlappingBookings({ db: ctx.db }, propertyId, from, to);
				expect(found.complete).toBe(true);
				expect(new Set(found.bookings.map(row => row._id)), `${from} to ${to}`).toEqual(new Set(all.filter(row => row.checkIn < to && row.checkOut > from).map(row => row._id)));
				expect(new Set(found.bookings).size).toBe(found.bookings.length);
			}
		});
	});

	it('reads each stay of a month once, not from both of its dates', async () => {
		const { t, propertyId } = await setup();
		// A year behind, ten stays in the month and ten to come.
		await insertMany(t, 100, (i) => [propertyId, addDays('2029-03-01', 3 * i), addDays('2029-03-01', 3 * i + 2)]);
		await insertMany(t, 20, (i) => [propertyId, addDays('2030-03-01', 4 * i), addDays('2030-03-01', 4 * i + 3)]);
		await t.run(async (ctx) => {
			const budgeted = { db: ctx.db };
			expect((await scanOverlappingBookings(budgeted, propertyId, '2030-03-01', '2030-04-10')).bookings).toHaveLength(10);
			expect(readBudget(budgeted)).toMatchObject({ documents: 20, ranges: 1 });
		});
	});

	it('refuses to answer when neither side of the scan ends within the limit', async () => {
		const { t, propertyId } = await setup();
		await insertMany(t, 2001, () => [propertyId, '2020-01-01', '2020-01-02', 'cancelled']);
		await insertMany(t, 2001, () => [propertyId, '2035-01-01', '2035-01-02', 'cancelled']);
		await expect(
			t.query(api.bookings.calendar.availability.isAvailable, { propertyId, checkIn: '2030-01-01', checkOut: '2030-01-02' })
		).rejects.toThrow('Too many bookings');
	});
});

describe('admin calendar', () => {
	it('scopes a selected villa to five date ranges plus the owner lookup while preserving its calendar events', async () => {
		const { t, admin, propertyId } = await setup();
		const args = { from: '2030-03-01', to: '2030-03-08' };
		await t.run(async ctx => {
			await ctx.db.patch(propertyId, { status: 'archived' });
			for (let i = 0; i < 19; i++) {
				const other = await ctx.db.insert('properties', { ...villa, slug: `villa-${i}`, name: `Villa ${i}` });
				await insertFixture(ctx, 'bookings', booking(other, '2030-03-02', '2030-03-03'));
			}
			await insertFixture(ctx, 'bookings', booking(propertyId, '2030-02-15', '2030-03-04'));
			await insertFixture(ctx, 'bookings', booking(propertyId, '2030-03-04', '2030-03-05', 'cancelled'));
			await ctx.db.insert('dateBlocks', { propertyId, start: '2030-02-28', end: '2030-03-02', reason: 'Repairs', createdAt: 1 });
			await ctx.db.insert('availability', { propertyId, date: '2030-03-06', status: 'blocked', source: 'airbnb' });
		});

		const measure = (params: FunctionArgs<typeof api.bookings.admin.listForAdmin>) => admin.run(async ctx => {
			const queries = vi.spyOn(ctx.db, 'query');
			const gets = vi.spyOn(ctx.db, 'get');
			const invoke: (ctx: QueryCtx, args: typeof params) => Promise<FunctionReturnType<typeof api.bookings.admin.listForAdmin>> = Reflect.get(listForAdmin, '_handler');
			const data = await invoke(ctx, params);
			const tables = queries.mock.calls.map(([table]) => table);
			const ids = gets.mock.calls.map(call => call[call.length - 1]);
			queries.mockRestore();
			gets.mockRestore();
			return { data, tables, ids };
		});

		const all = await measure(args);
		const selected = await measure({ ...args, propertyId });
		const bookingsOnly = await measure({ ...args, bookingsOnly: true });
		// For each stay that can owe something its spa, its own bills, those that name it and those charging its villa, so a balance due leaves nothing out.
		const owedFor = (stays: number) => Array.from({ length: stays }, () => ['appointments', 'orders', 'orders', 'orderLines']).flat();
		expect(all.tables).toHaveLength(1 + 101 + 4 * 20);
		expect(bookingsOnly.tables).toEqual(['staffGrants', 'properties', ...Array<string>(40).fill('bookings'), ...owedFor(20)]);
		expect(bookingsOnly.data).toEqual({ properties: [], bookings: all.data.bookings, dateBlocks: [], blocks: [], complete: true });

		const overdue = await t.run(ctx => insertFixture(ctx, 'bookings', {
			...booking(propertyId, '2030-02-27', args.from), stayStatus: 'checked_in',
		}));
		const today = await measure({ ...args, bookingsOnly: true, includeRecordedStays: true });
		// Four ranges a villa and today's money; only then the departures nobody recorded that may still owe.
		// Somebody still to arrive has their extras listed too, so also the paid bills of the stay and those naming it.
		const owed = [...owedFor(21), ...Array<string>(2 * 20).fill('orders')], money = today.tables.slice(82, 82 + owed.length);
		expect(today.tables).toEqual(['staffGrants', 'properties', ...Array<string>(80).fill('bookings'), ...money, ...Array<string>(20).fill('bookings')]);
		expect(money.sort()).toEqual(owed.sort());
		expect(today.data).toMatchObject({ properties: [], dateBlocks: [], blocks: [], complete: true });
		// Today names its villas from this one answer: the rows were read anyway, so nothing more is.
		expect(today.data.villas).toEqual(all.data.properties.map(({ _id, name, status }) => ({ _id, name, status })));
		expect(today.data.villas).toContainEqual({ _id: propertyId, name: 'Villa', status: 'archived' });
		expect(today.data.bookings.map(row => row._id).sort()).toEqual([...all.data.bookings.map(row => row._id), overdue].sort());
		expect(selected.tables).toEqual(['staffGrants', 'bookings', 'bookings', 'dateBlocks', 'dateBlocks', 'availability', ...owedFor(1)]);
		expect(selected.ids.filter(id => id === propertyId)).toHaveLength(1);
		expect(selected.data).toEqual({
			properties: all.data.properties.filter(row => row._id === propertyId),
			bookings: all.data.bookings.filter(row => row.propertyId === propertyId),
			dateBlocks: all.data.dateBlocks.filter(row => row.propertyId === propertyId),
			blocks: all.data.blocks.filter(row => row.propertyId === propertyId),
			complete: true
		});
		expect(selected.data.properties[0]?.status).toBe('archived');
		expect(selected.data.bookings.map(row => row.status).sort()).toEqual(['cancelled', 'confirmed']);
		expect(await admin.query(api.bookings.admin.listCalendarProperties, {})).toEqual(all.data.properties);
		await expect(t.query(api.bookings.admin.listCalendarProperties, {})).rejects.toThrow('Not authenticated');
		await t.run(ctx => ctx.db.delete(propertyId));
		expect(await admin.query(api.bookings.admin.listForAdmin, { ...args, propertyId })).toEqual({
			properties: [], bookings: [], dateBlocks: [], blocks: [], complete: true
		});
	});

	it('shows a long stay that started before 500 cancelled check-ins', async () => {
		const { t, admin, propertyId } = await setup();
		const longStay = await t.run((ctx) => insertFixture(ctx, 'bookings', booking(propertyId, '2030-01-01', '2030-04-01')));
		await insertMany(t, 500, () => [propertyId, '2030-02-01', '2030-02-03', 'cancelled']);

		const data = await admin.query(api.bookings.admin.listForAdmin, { from: '2030-03-01', to: '2030-03-08' });
		expect(data.complete).toBe(true);
		expect(data.bookings.map((b) => b._id)).toEqual([longStay]);
	});

	it('lists every OTA row of a night and host blocks that began before the range', async () => {
		const { t, admin, propertyId } = await setup();
		await addTestDateBlock(admin, { propertyId, start: '2030-06-01', end: '2030-06-20', reason: 'Repairs' });
		const [a, b] = await t.run(async (ctx) => [
			await ctx.db.insert('icalSources', { propertyId, platform: 'airbnb', icalUrl: 'https://example.com/a.ics' }),
			await ctx.db.insert('icalSources', { propertyId, platform: 'agoda', icalUrl: 'https://example.com/b.ics' })
		]);
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-06-01T05:00:00Z') });
		await applyFeed(t, a, ['2030-06-25']);
		await applyFeed(t, b, ['2030-06-25']);

		const data = await admin.query(api.bookings.admin.listForAdmin, { from: '2030-06-15', to: '2030-06-30' });
		expect(data.dateBlocks.map((block) => block.start)).toEqual(['2030-06-01']);
		expect(data.blocks.map((block) => block.source).sort()).toEqual(['agoda', 'airbnb']);
	});

	it('validates the requested range', async () => {
		const { admin } = await setup();
		await expect(admin.query(api.bookings.admin.listForAdmin, { from: '2030-03-08', to: '2030-03-01' })).rejects.toThrow();
		await expect(admin.query(api.bookings.admin.listForAdmin, { from: '2030-01-01', to: '2030-12-31' })).rejects.toThrow('at most');
	});
});

describe('iCal feeds larger than one batch', () => {
	async function feedWithRows(count: number) {
		const ctx = await setup();
		const sourceId = await ctx.admin.mutation(api.bookings.calendar.ical.addSource, {
			propertyId: ctx.propertyId,
			platform: 'airbnb',
			icalUrl: 'https://example.com/a.ics'
		});
		await ctx.t.run(async (db) => {
			const start = Date.UTC(2031, 0, 1);
			for (let i = 0; i < count; i++) {
				const date = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
				await db.db.insert('availability', { propertyId: ctx.propertyId, date, status: 'blocked', source: 'airbnb', icalSourceId: sourceId });
			}
		});
		return { ...ctx, sourceId };
	}

	const rowsOf = async (t: Tester, sourceId: Id<'icalSources'>) =>
		(await t.run((ctx) => ctx.db.query('availability').collect())).filter((row) => row.icalSourceId === sourceId);

	// The seeded nights start on 1 January 2031.
	beforeEach(() => { vi.useFakeTimers({ now: new Date('2030-12-30T05:00:00Z') }); });

	it('keeps every night of a removed 501-row feed until staff open them, and ignores syncs meanwhile', async () => {
		const { t, admin, sourceId, propertyId } = await feedWithRows(501);
		const inFlight = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
		await admin.mutation(api.bookings.calendar.ical.removeSource, { sourceId });

		// No longer read at once: a sync that lands meanwhile writes nothing.
		expect(await admin.query(api.bookings.calendar.ical.listSources, { propertyId })).toMatchObject([{ removedAt: Date.now(), closedNights: 501 }]);
		expect(await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: inFlight.ticket, stays: [] })).toBeNull();
		await expect(admin.mutation(api.bookings.calendar.ical.updateSource, { sourceId, platform: 'agoda', icalUrl: 'https://example.com/a.ics' })).rejects.toThrow('not found');
		expect(await rowsOf(t, sourceId)).toHaveLength(501);

		await admin.mutation(api.bookings.calendar.siteStays.openRemoved, { sourceId });
		expect(await rowsOf(t, sourceId)).toHaveLength(0);
		expect(await t.run((ctx) => ctx.db.get(sourceId))).toBeNull();
	});

	it('relabels every night of a 501-row feed when its platform changes', async () => {
		const { t, admin, sourceId } = await feedWithRows(501);
		await admin.mutation(api.bookings.calendar.ical.updateSource, { sourceId, platform: 'agoda', icalUrl: 'https://example.com/a.ics' });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const rows = await rowsOf(t, sourceId);
		expect(rows).toHaveLength(501);
		expect(rows.every((row) => row.source === 'agoda')).toBe(true);
	});

	it('opens every night of a 501-row feed that is no longer listed in one sync, and no night that passed', async () => {
		const { t, propertyId, sourceId } = await feedWithRows(501);
		const past = await t.run((ctx) => ctx.db.insert('availability', { propertyId, date: '2030-12-29', status: 'blocked', source: 'airbnb', icalSourceId: sourceId }));
		await t.run((ctx) => ctx.db.patch(sourceId, { lastSyncedAt: Date.now() }));
		await applyFeed(t, sourceId, ['2031-01-01']);
		expect((await rowsOf(t, sourceId)).map((row) => row.date).sort()).toEqual(['2030-12-29', '2031-01-01']);
		expect(await t.run((ctx) => ctx.db.get(past))).not.toBeNull();
	});

	it('rejects a feed far larger than one villa can have', async () => {
		const { t, sourceId } = await feedWithRows(0);
		const started = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
		const stays = Array.from({ length: 501 }, () => ({ start: '2031-01-01', end: '2031-01-02' }));
		await expect(t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: started.ticket, stays })).rejects.toThrow('more than');
	});
});

describe('availability for the booking UI', () => {
	it('returns each blocked night once, for just the villas asked for', async () => {
		const { t, propertyId } = await setup();
		const other = await t.run((ctx) => ctx.db.insert('properties', { ...villa, slug: 'other', name: 'Other' }));
		const draft = await t.run((ctx) => ctx.db.insert('properties', { ...villa, slug: 'draft', name: 'Draft', status: 'draft' }));
		await t.run(async (ctx) => {
			for (const id of [propertyId, other, draft]) {
				await ctx.db.insert('availability', { propertyId: id, date: '2030-07-02', status: 'blocked', source: 'airbnb' });
				await ctx.db.insert('availability', { propertyId: id, date: '2030-07-02', status: 'blocked', source: 'agoda' });
			}
		});

		const blocked = await t.query(api.bookings.calendar.availability.getBlockedDatesByProperty, {
			startDate: '2030-07-01',
			endDate: '2030-07-31',
			propertyIds: [propertyId, draft]
		});
		expect(blocked).toEqual({ [propertyId]: ['2030-07-02'] });
		// A year for many villas at once is refused; the UI asks for the chosen stay only.
		const many = await t.run(async (ctx) =>
			Promise.all(Array.from({ length: 9 }, (_, i) => ctx.db.insert('properties', { ...villa, slug: `v${i}`, name: `V${i}` })))
		);
		await expect(
			t.query(api.bookings.calendar.availability.getBlockedDatesByProperty, { startDate: '2030-01-01', endDate: '2030-12-31', propertyIds: many })
		).rejects.toThrow('Too many villa nights');
		await expect(
			t.query(api.bookings.calendar.availability.getBlockedDates, { propertyId, startDate: '2030-01-01', endDate: '2031-06-01' })
		).rejects.toThrow('at most');
	});

});

describe('booking search and guest lookup', () => {
	it('finds an old booking by exact phone, email or code behind 1,000 newer ones', async () => {
		const { t, admin, propertyId } = await setup();
		const old = await t.mutation(api.bookings.bookings.create, {
			...guest,
			guestName: 'Old Guest',
			guestEmail: 'Old.Guest@Example.com',
			guestPhone: '+66 81 234 5678',
			propertySlug: 'villa',
			checkIn: '2030-01-01',
			checkOut: '2030-01-02'
		});
		await t.run((ctx) => ctx.db.patch(old.bookingId, { confirmationCode: 'CONF-2026-OLD123' }));
		await insertMany(t, 1000, () => [propertyId, '2029-01-01', '2029-01-02', 'cancelled']);

		for (const query of ['66812345678', 'old.guest@example.com', 'conf-2026-old123', 'Old']) {
			const { stays: results } = await admin.query(api.bookings.admin.findStays, { query });
			expect(results.map((b) => b._id), query).toContain(old.bookingId);
		}
		// Typed differently from how it was stored: only the digits index can match it.
		const guests = await admin.query(api.bookings.admin.findGuests, { phone: '66-81-234-5678' });
		expect(guests.map((g) => g.guestName)).toContain('Old Guest');
	});
});

describe('booking search by part of a number', () => {
	async function book(t: Tester, propertyId: Id<'properties'>, fields: Partial<Doc<'bookings'>>) {
		return await t.run((ctx) => insertFixture(ctx, 'bookings', { ...booking(propertyId, '2030-01-01', '2030-01-02'), ...fields }));
	}
	const found = async (admin: Awaited<ReturnType<typeof setup>>['admin'], query: string) =>
		(await admin.query(api.bookings.admin.findStays, { query })).stays.map((row) => row._id);

	it('finds a stay by the last digits or local number behind 1,000 newer ones', { timeout: 30_000 }, async () => {
		const { t, admin, propertyId } = await setup();
		const old = await t.mutation(api.bookings.bookings.create, {
			...guest, guestName: 'Ronald Sample', guestPhone: '+66 81 234 4821', propertySlug: 'villa', checkIn: '2030-01-03', checkOut: '2030-01-04'
		});
		await insertMany(t, 1000, () => [propertyId, '2029-01-01', '2029-01-02', 'cancelled']);
		await t.mutation(internal.bookings.maintenance.fillGuestPhoneEndings, {});
		for (const query of ['4821', '44821', '2344821', '0812344821', '081 234 4821', '+66812344821', '66 81 234']) {
			expect(await found(admin, query), query).toContain(old.bookingId);
		}
		// Its middle of a name is beyond the newest 1,000, and the search says so.
		expect(await admin.query(api.bookings.admin.findStays, { query: 'onald' })).toEqual({ stays: [], more: false, older: true });
	});

	it('still finds stays saved before the change the old way, until they are filled', async () => {
		vi.useFakeTimers();
		const { t, admin, propertyId } = await setup();
		// Saved before: no last four.
		const id = await book(t, propertyId, { guestName: 'Old Guest', guestPhone: '+66812344821' });
		expect(await found(admin, '4821')).toEqual([id]);
		expect(await found(admin, 'ues')).toEqual([id]);
		await t.mutation(internal.bookings.maintenance.fillGuestPhoneEndings, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await t.run((ctx) => ctx.db.get(id)))?.guestPhoneLast4).toBe('4821');
		expect(await found(admin, '4821')).toEqual([id]);
		// Filled or not, any part of a name finds a recent stay.
		expect(await found(admin, 'ues')).toEqual([id]);
		expect(await found(admin, 'Old Gu')).toEqual([id]);
		expect(await t.mutation(internal.bookings.maintenance.fillGuestPhoneEndings, {})).toMatchObject({ written: 0 });
	});

	it('finds a stay by the start of its email or code', async () => {
		const { t, admin, propertyId } = await setup();
		const id = await book(t, propertyId, { guestEmail: 'somchai.old@example.com', guestPhoneLast4: '0000', confirmationCode: 'CONF-2026-OLD123' });
		expect(await found(admin, 'somchai.old')).toEqual([id]);
		expect(await found(admin, 'conf-2026-old')).toEqual([id]);
	});

	it('shows twenty and says when there are more', async () => {
		const { t, admin, propertyId } = await setup();
		for (let index = 0; index < 25; index++) await book(t, propertyId, { guestPhone: '+66812344821', guestPhoneLast4: '4821' });
		const result = await admin.query(api.bookings.admin.findStays, { query: '4821' });
		expect([result.stays.length, result.more, result.older]).toEqual([20, true, false]);
	});

	it('keeps the last four of a new or corrected booking', async () => {
		const { t } = await setup();
		const made = await t.mutation(api.bookings.bookings.create, { ...guest, guestPhone: '+66 81 234 4821', propertySlug: 'villa', checkIn: '2030-01-03', checkOut: '2030-01-04' });
		expect((await t.run((ctx) => ctx.db.get(made.bookingId)))?.guestPhoneLast4).toBe('4821');
	});
});

describe('lead dedup', () => {
	it('recognises a repeat sign-up behind more than 50 rows for the same email', async () => {
		const { t, propertyId } = await setup();
		await t.run(async (ctx) => {
			for (let i = 0; i < 60; i++) await ctx.db.insert('leads', { email: 'fan@example.com', source: 'tour_completion', createdAt: i });
		});
		const first = await t.mutation(api.messaging.leads.save, { email: 'fan@example.com', source: 'chat', propertyId });
		const again = await t.mutation(api.messaging.leads.save, { email: 'fan@example.com', source: 'chat', propertyId });
		expect(again).toBe(first);
		const chatLeads = (await t.run((ctx) => ctx.db.query('leads').collect())).filter((lead) => lead.source === 'chat');
		expect(chatLeads).toHaveLength(1);
	});
});


describe('calendar host blocks and villa count', () => {
	it('shows a mirror-less long host block behind 101 expired blocks', async () => {
		const { t, admin, propertyId } = await setup();
		const long = await t.run(async (ctx) => {
			const id = await ctx.db.insert('dateBlocks', { propertyId, start: '2020-01-01', end: '2031-01-01', reason: 'Renovation', createdAt: 1 });
			for (let i = 0; i < 101; i++) {
				await ctx.db.insert('dateBlocks', { propertyId, start: '2029-01-01', end: '2029-01-02', reason: `Old ${i}`, createdAt: 2 });
			}
			return id;
		});
		const data = await admin.query(api.bookings.admin.listForAdmin, { from: '2030-03-01', to: '2030-03-08' });
		expect(data.dateBlocks.map((block) => block._id)).toEqual([long]);
		expect(data.complete).toBe(true);
	});

	it('says the view is incomplete when there are more villas than it shows', async () => {
		const { t, admin } = await setup();
		await t.run(async (ctx) => {
			for (let i = 0; i < 100; i++) await ctx.db.insert('properties', { ...villa, slug: `extra-${i}`, name: `Extra ${i}` });
		});
		const data = await admin.query(api.bookings.admin.listForAdmin, { from: '2030-03-01', to: '2030-03-08' });
		expect(data.properties).toHaveLength(100);
		expect(data.complete).toBe(false);
	});
});

describe('shared read budget', () => {
	it('counts documents, bytes and ranges, and is shared by everything one invocation reads', async () => {
		const budget = new ReadBudget(3, 2, 1000);
		expect(budget.range()).toBe(true);
		expect(budget.document({ a: 'x'.repeat(10) })).toBe(true);
		expect(budget.document({ b: 'ไ'.repeat(100) })).toBe(true); // 300 UTF-8 bytes
		expect(budget.bytes).toBeGreaterThan(300);
		expect(budget.document({})).toBe(true);
		expect(budget.document({})).toBe(false);
		expect(() => budget.assert()).toThrow(ReadBudgetExceeded);
		expect(new ReadBudget(10, 10, 100).document({ big: 'x'.repeat(200) })).toBe(false);

		const ctxA = {};
		readBudget(ctxA).range();
		expect(readBudget(ctxA).ranges).toBe(1);
		expect(readBudget({}).ranges).toBe(0);
		reserveWrites(ctxA, 11_000);
		expect(() => reserveWrites(ctxA, 1_001)).toThrow('too many documents');
	});

	it('refuses availability and marks the calendar incomplete once reads pass the byte budget', async () => {
		const { t, admin, propertyId } = await setup();
		// 20 bookings of ~500 KB: one overlap scan alone would read more than the 8 MiB budget.
		await t.run(async (ctx) => {
			for (let i = 0; i < 20; i++) {
				await insertFixture(ctx, 'bookings', { ...booking(propertyId, '2029-01-01', '2029-01-02', 'cancelled'), adminNotes: 'x'.repeat(500_000) });
				await insertFixture(ctx, 'bookings', { ...booking(propertyId, '2031-01-01', '2031-01-02', 'cancelled'), adminNotes: 'x'.repeat(500_000) });
			}
		});
		await expect(
			t.query(api.bookings.calendar.availability.isAvailable, { propertyId, checkIn: '2030-01-01', checkOut: '2030-01-02' })
		).rejects.toThrow(READ_BUDGET_ERROR);
		await expect(
			t.mutation(api.bookings.bookings.create, { ...guest, propertySlug: 'villa', checkIn: '2030-01-01', checkOut: '2030-01-02' })
		).rejects.toThrow(READ_BUDGET_ERROR);
		const data = await admin.query(api.bookings.admin.listForAdmin, { from: '2030-01-01', to: '2030-01-08' });
		expect(data.complete).toBe(false);
	});

	it('keeps earlier Today stays and refuses whole-catalog availability when the villa scan exceeds its budget', async () => {
		const { t, admin, propertyId } = await setup();
		const firstStay = await t.run(ctx => insertFixture(ctx, 'bookings', booking(propertyId, '2030-01-01', '2030-01-02')));
		await t.run(async (ctx) => {
			for (let i = 0; i < 90; i++) {
				await ctx.db.insert('properties', { ...villa, slug: `big-${i}`, name: `Big ${i}`, description: 'x'.repeat(100_000) });
			}
		});
		const today = await admin.query(api.bookings.admin.listForAdmin, {
			from: '2030-01-01', to: '2030-01-03', bookingsOnly: true, includeRecordedStays: true,
		});
		expect(today.complete).toBe(false);
		expect(today.bookings.map(row => row._id)).toEqual([firstStay]);
		await expect(
			t.query(api.bookings.calendar.availability.getBlockedDatesByProperty, { startDate: '2030-01-01', endDate: '2030-01-31' })
		).rejects.toThrow(READ_BUDGET_ERROR);
		await t.run(async (ctx) => {
			for (let i = 0; i < 20; i++) await ctx.db.insert('properties', { ...villa, slug: `more-${i}`, name: `More ${i}` });
		});
		await expect(
			t.query(api.bookings.calendar.availability.getBlockedDatesByProperty, { startDate: '2030-01-01', endDate: '2030-01-31' })
		).rejects.toThrow();
	});

	it('checks a payment with one overlap scan and one read per night', async () => {
		const { t } = await setup();
		const pending = await t.mutation(api.bookings.bookings.create, { ...guest, propertySlug: 'villa', checkIn: '2030-08-01', checkOut: '2030-08-04' });
		const ranges = await t.run(async (ctx) => {
			await markBookingPaid(ctx, pending.bookingId, 'test');
			return readBudget(ctx).ranges;
		});
		// One overlap range (what ends after the stay starts, all of it) plus one per night; nothing checked twice.
		expect(ranges).toBe(1 + 3);
		expect(await t.run((ctx) => ctx.db.get(pending.bookingId))).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
	});
});

describe('inbox read amplification', () => {
  it('lists the inbox within the read budget', async () => {
    const { t, admin } = await setup();
    await t.run(async ctx => {
      for (let i = 0; i < 10; i++) {
        const propertyId = await ctx.db.insert('properties', { ...villa, slug: `inbox-${i}`, name: `Villa ${i}` });
        const sessionId = await ctx.db.insert('conversations', { channel: 'line', propertyId, createdAt: i, messageCount: 1, latestMessageAt: i, adminSortAt: i, inboxState: 'needs_staff' });
        await ctx.db.insert('messages', { sessionId, role: 'user', content: `Question ${i}`, timestamp: i });
        await ctx.db.insert('channelEvents', { channel: 'line', sessionId, eventKey: `inbox-${i}`, eventType: 'message', status: 'received', processingStartedAt: i, createdAt: i, updatedAt: i });
      }
    });
    const measure = () => admin.run(async ctx => {
      const start = await ctx.meta.getTransactionMetrics();
      {
        const result = await Reflect.get(listSessions, '_handler')(ctx, { status: 'needs_reply', empty: 'non_empty' });
        return { reads: (await ctx.meta.getTransactionMetrics()).documentsRead.used - start.documentsRead.used, rows: result.sessions.length, sessions: result.sessions };
      }
    });
    // Every writer stores the read projection (initialInboxProjection / inboxProjection).
    await t.run(async ctx => { for (const row of await ctx.db.query('conversations').collect()) await ctx.db.patch(row._id, await inboxProjection(ctx, row)); });
    const after = await measure();
    expect(after.rows).toBe(10);
    expect(after.reads).toBe(1 + 20);
    expect(after.reads).toBeLessThanOrEqual(1 + after.rows * 2);
    // The sparse index skips unrelated processing rows and preserves the same ten results.
    await t.run(async ctx => {
      for (let i = 0; i < 60; i++) await ctx.db.insert('conversations', { channel: 'web', createdAt: i + 100, messageCount: 0, adminSortAt: i + 100, lastActivityAt: i + 100, inboxState: 'processing', lastMessagePreview: null, lastDeliveryStatus: null });
    });
    expect((await measure()).reads).toBe(1 + 20);
  });
});

