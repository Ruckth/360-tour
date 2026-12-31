// @vitest-environment edge-runtime
// The calendar's empty places: they are the nights a save takes, for each length, party and villa, and what the read costs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { assertCapacity, assertStayFree } from './bookings/private/bookingWrites';
import { ReadBudget } from './lib/readBudget';
import { addDays, MAX_STAY_NIGHTS } from './shared/dates';
import { capacityFor } from './shared/guestCapacity';
import { insertFixture } from './testing/completeFixture.test-support';
import { day, hotel, NOW, random } from './testing/stayHand.test-support';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/** What stands in a villa, written down by the test as it puts it there: from the first night to the day it ends. */
type Stands = { n: number; from: string; to: string };
/** The second rule, in one line and without the database: two stays share a night when each starts before the other ends. */
const plain = (stands: readonly Stands[], sleeps: number, n: number, guests: number, checkIn: string, checkOut: string) =>
	guests <= sleeps && !stands.some(one => one.n === n && one.from < checkOut && checkIn < one.to);

/** A random month: stays confirmed, unpaid, held, with a deposit and cancelled, closed nights and another site's guests. */
async function month(seed: number) {
	const world = await hotel([2, 3, 6]), next = random(seed), pick = (most: number) => Math.floor(next() * most), stands: Stands[] = [], asks: Stands[] = [];
	const sites = [await world.site(0), await world.site(2)], theirs: [string, string][][] = [[], []];
	const free = (one: Stands) => !stands.some(other => other.n === one.n && other.from < one.to && one.from < other.to);
	for (let tries = 0; tries < 26; tries++) {
		const from = day(pick(22) - 3), one = { n: pick(3), from, to: addDays(from, 1 + pick(5)) }, kind = pick(7);
		if (!free(one)) continue;
		if (kind === 0) { if (one.n === 1) continue; theirs[one.n / 2].push([one.from, one.to]); stands.push(one); continue; }
		if (kind === 1) { expect(await world.block(one.n, one.from, one.to)).toMatchObject({ error: null }); stands.push(one); continue; }
		const { id } = await world.book(one.n, one.from, one.to, kind === 2 ? { confirmed: false } : kind === 3 ? { confirmed: false, holdUntilPaid: true } : kind === 4 ? { confirmed: false } : {});
		if (kind === 4) await world.pay(id, 100_000);
		if (kind === 5) { await world.cancel(id); continue; }
		(kind === 2 ? asks : stands).push(one);
	}
	for (const [index, read] of sites.entries()) await read(...theirs[index]);
	return { ...world, stands, asks };
}

describe('what looks empty', () => {
	it.each([1, 2, 3])('is what a save takes and what a plain second rule says, for every day, length, party and villa (month %i)', async seed => {
		const { t, villas, stands, asks, open } = await month(seed * 7919);
		const rows = await open(day(-3), day(28)), faults: string[] = [];
		expect(stands.length).toBeGreaterThan(8);
		await t.run(async ctx => {
			const all = await Promise.all(villas.map(async id => (await ctx.db.get(id))!));
			for (const [n, villa] of all.entries()) for (let first = 0; first < 22; first++) for (let nights = 1; nights <= 6; nights++) {
				const checkIn = day(first), checkOut = addDays(checkIn, nights), taken = rows.find(row => row.propertyId === villa._id)!.taken!;
				const saves = await assertStayFree(ctx, villa._id, checkIn, checkOut).then(() => true, () => false), looks = !taken.some(night => night >= checkIn && night < checkOut);
				for (let guests = 1; guests <= 7; guests++) {
					const fits = (() => { try { assertCapacity(villa, guests, { staff: true }); return true; } catch { return false; } })();
					const answers = [looks && guests <= capacityFor(villa, { staff: true }), saves && fits, plain(stands, [2, 3, 6][n], n, guests, checkIn, checkOut)];
					if (new Set(answers).size > 1) faults.push(`${villa.name} ${checkIn} ${nights} nights ${guests} guests: ${answers.join(' ')}`);
				}
			}
		});
		expect(faults).toEqual([]);
		// Stays somebody only wrote down are said beside the nights they stand on.
		expect(rows.flatMap(row => row.asks.map(ask => `${villas.indexOf(row.propertyId)} ${ask.from} ${ask.to}`)).sort()).toEqual(asks.filter(ask => ask.to > day(-3) && ask.from < day(28)).map(ask => `${ask.n} ${ask.from} ${ask.to}`).sort());
	});

	it('is what the real save of a new stay takes, and Undo leaves the calendar as it was', async () => {
		const { stands, villas, open, book, undo, looksFree, everything } = await month(4242);
		const rows = await open(day(0), day(28)), before = await everything(), faults: string[] = [];
		for (let n = 0; n < villas.length; n++) for (let first = 0; first < 20; first += 2) for (const nights of [1, 3]) {
			const checkIn = day(first), checkOut = addDays(checkIn, nights), looks = looksFree(rows, n, checkIn, checkOut);
			const saved = await book(n, checkIn, checkOut, { confirmed: first % 4 === 0, holdUntilPaid: first % 4 !== 0 }).catch(() => null);
			if (looks !== Boolean(saved) || looks !== plain(stands, 9, n, 2, checkIn, checkOut)) faults.push(`${n} ${checkIn} ${nights}: looks ${looks}, saves ${Boolean(saved)}`);
			if (saved) { await undo(saved); expect(await everything()).toEqual(before); }
		}
		expect(faults).toEqual([]);
	});

	it('counts the own nights of a stay that moves as free for it, also where the other site it came from closes them, and nobody else’s', async () => {
		const { t, admin, book, open, looksFree, site } = await hotel();
		const read = await site(0);
		await read([day(3), day(6)]);
		const stay = (await t.run(ctx => ctx.db.query('icalStays').first()))!;
		await admin.mutation(api.bookings.calendar.siteGuests.addGuest, { stayId: stay._id, checkIn: day(3), checkOut: day(6), guestName: 'Sample Guest', guests: 2, idempotencyKey: 'add-the-guest-1' });
		const theirs = (await t.run(ctx => ctx.db.query('bookings').first()))!._id;
		await book(0, day(8), day(10));
		expect(looksFree(await open(day(0), day(12)), 0, day(4), day(7))).toBe(false);
		const mine = await open(day(0), day(12), theirs);
		expect(looksFree(mine, 0, day(4), day(8))).toBe(true);
		expect(looksFree(mine, 0, day(4), day(9))).toBe(false);
	});

	it('shows no villa that is not sold any more, answers nobody without the hotel, and only for so many days', async () => {
		const { t, villas, open } = await hotel();
		await t.run(ctx => ctx.db.patch(villas[1], { status: 'archived' }));
		expect((await open(day(0), day(7))).map(row => row.propertyId)).toEqual([villas[0], villas[2]]);
		await expect(open(day(0), day(151))).rejects.toThrow('at most 150 days');
		await expect(open(day(7), day(7))).rejects.toThrow('To date must be after from date');
		const stranger = t.withIdentity({ email: 'nobody@example.com', emailVerified: true, tokenIdentifier: 'issuer|nobody' });
		await expect(stranger.query(api.bookings.calendar.openStays.openStays, { from: day(0), to: day(7) })).rejects.toThrow();
	});

	it.each([[3, 21], [40, 45], [40, 150]])('is read by index: %i villas for %i days', async (count, days) => {
		const { t, villas, open } = await hotel(Array.from({ length: count }, () => 2));
		await t.run(async ctx => {
			for (const propertyId of villas) for (let n = -200; n < 120; n += 4) {
				const bookingId = await insertFixture(ctx, 'bookings', {
					propertyId, guestName: 'Sample Guest', guestPhone: '66911111111', guests: 2, checkIn: day(n), checkOut: day(n + 3), nights: 3, subtotal: 1, discountAmount: 0, total: 1, currency: 'THB',
					paymentStatus: 'pending', status: 'confirmed', createdAt: NOW, source: 'admin',
				} as never) as Id<'bookings'>;
				for (let night = n; night < n + 3; night++) await ctx.db.insert('availability', { propertyId, date: day(night), status: 'booked', source: 'direct', bookingId });
			}
		});
		const spent: { ranges: number; documents: number; bytes: number }[] = [], ranges = vi.spyOn(ReadBudget.prototype, 'range'), documents = vi.spyOn(ReadBudget.prototype, 'document');
		const started = performance.now(), rows = await open(day(0), day(days)), took = performance.now() - started;
		const budget = documents.mock.contexts[0] as ReadBudget;
		spent.push({ ranges: ranges.mock.calls.length, documents: documents.mock.calls.length, bytes: budget.bytes });
		console.info(`openStays, ${count} villas × ${days} days: ${spent[0].ranges} index reads, ${spent[0].documents} rows, ${Math.round(budget.bytes / 1024)} KB, answer ${Math.round(JSON.stringify(rows).length / 1024)} KB, ${Math.round(took)} ms here`);
		vi.restoreAllMocks();
		expect(rows.every(row => row.taken?.length)).toBe(true);
		// Two index reads a villa: the nights asked for, and the stays that may reach into them (the longest stay back).
		expect(spent[0].ranges).toBeLessThanOrEqual(1 + count * 2);
		expect(spent[0].documents).toBeLessThanOrEqual(count * (days + (days + MAX_STAY_NIGHTS) / 4 + 2) + 5);
	});
});
