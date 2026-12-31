// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { stayRows } from './marketing/private/saleRows';
import { airbnb, airbnbClosed, airbnbReserved, bookingClosed, bookingCom } from './testing/siteCalendars.test-support';
import { later, setupSites } from './testing/siteStays.test-support';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-05T05:00:00Z') }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const guest = { guestName: 'Dana', guests: 2 };

async function setup() {
	const sites = await setupSites(), { t, admin, propertyId } = sites;
	const stays = () => t.run(ctx => ctx.db.query('icalStays').collect());
	const stayOn = async (start: string) => (await stays()).find(stay => stay.start === start && !stay.goneAt)!;
	let key = 0;
	const add = async (start: string, end: string, more: { on?: string; guestName?: string; guestPhone?: string; idempotencyKey?: string } = {}) => {
		const { on = start, ...rest } = more;
		return await admin.mutation(api.bookings.calendar.siteGuests.addGuest, { ...guest, stayId: (await stayOn(on))._id, checkIn: start, checkOut: end, idempotencyKey: `add-guest-${++key}`, ...rest });
	};
	const answer = async (bookingId: Id<'bookings'>, said: 'move' | 'keep' | 'cancel') =>
		await admin.mutation(api.bookings.calendar.siteGuests.answer, { bookingId, answer: said, expectedRevision: (await booking(bookingId)).revision! });
	const booking = async (bookingId: Id<'bookings'>) => (await t.run(ctx => ctx.db.get(bookingId)))!;
	const calendar = (from = '2030-01-01', to = '2030-02-20') => admin.query(api.bookings.admin.listForAdmin, { from, to });
	const asked = async () => (await sites.today()).asked;
	/** Every row but those that only say who did what when. */
	const everything = () => t.run(async ctx => ({
		stays: (await ctx.db.query('icalStays').collect()), nights: (await ctx.db.query('availability').collect()), bookings: await ctx.db.query('bookings').collect(), orders: await ctx.db.query('orders').collect()
	}));
	return { ...sites, propertyId, stays, stayOn, add, answer, booking, calendar, asked, everything };
}

/** Both sites connected; Airbnb has a guest on 10–13 January. */
async function withGuest() {
	const all = await setup(), { calendars, url, connect, readAll } = all;
	await connect('airbnb'); await connect('booking_com');
	calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-13', 'A')));
	calendars.set(url('booking_com'), bookingCom());
	await readAll();
	return all;
}

describe('adding a guest to a stay of another site', () => {
	it('makes a confirmed booking on those nights that owes nothing, and takes the stay’s place on the calendar', async () => {
		const { add, booking, calendar, admin } = await withGuest();
		expect((await calendar()).blocks).toHaveLength(3);
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		expect(await booking(bookingId)).toMatchObject({
			guestName: 'Dana', guestPhone: '', checkIn: '2030-01-10', checkOut: '2030-01-13', nights: 3, status: 'confirmed', paymentStatus: 'paid', total: 0, amountPaid: 0,
			bookedThrough: 'airbnb', guestEmailsOff: true, siteStay: { site: 'airbnb', start: '2030-01-10', end: '2030-01-13' }
		});
		expect(await calendar()).toMatchObject({ blocks: [], bookings: [{ _id: bookingId, paidOn: 'airbnb', owed: 0, villaDue: 0 }] });
		expect(await admin.query(api.bookings.admin.getForAdmin, { bookingId })).toMatchObject({ paidOn: 'airbnb', bookedThrough: 'airbnb', money: { owed: 0, net: 0 } });
	});

	it('changes nothing in what the sites are told, and never tells a site its own stay', async () => {
		const { add, siteReads, readAll, today } = await withGuest();
		const before = [await siteReads('airbnb'), await siteReads('booking_com'), await siteReads(null)];
		expect(before).toEqual([[], ['0110-0113'], []]);
		await add('2030-01-10', '2030-01-13');
		expect([await siteReads('airbnb'), await siteReads('booking_com'), await siteReads(null)]).toEqual(before);
		later(3);
		await readAll();
		expect([await siteReads('airbnb'), await siteReads('booking_com'), await siteReads(null)]).toEqual(before);
		expect(await today()).toMatchObject({ clashes: [], asked: [], left: [], news: [] });
	});

	it('is taken back by Undo as if nothing was done, and not once somebody worked with it', async () => {
		const { add, admin, everything, booking, readAll, today } = await withGuest();
		const before = await everything();
		const { bookingId, revision } = await add('2030-01-10', '2030-01-13');
		await admin.mutation(api.bookings.calendar.siteGuests.undoGuest, { bookingId, expectedRevision: revision });
		expect(await everything()).toEqual({ ...before, stays: before.stays.map(({ news, newsAt, ...stay }) => { void news; void newsAt; return stay; }) });
		await readAll();
		expect((await today()).asked).toEqual([]);

		const again = await add('2030-01-10', '2030-01-13');
		await admin.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId: again.bookingId, expectedRevision: again.revision, status: 'checked_in' }).catch(() => undefined);
		await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: again.bookingId, propertyId: (await booking(again.bookingId)).propertyId, checkIn: '2030-01-10', checkOut: '2030-01-13', guests: 1, guestName: 'Dana Lee', guestPhone: '' });
		await expect(admin.mutation(api.bookings.calendar.siteGuests.undoGuest, { bookingId: again.bookingId, expectedRevision: again.revision })).rejects.toThrow('used since');
	});

	it('is made once for one press, and once for one stay', async () => {
		const { add, t, admin, booking } = await withGuest();
		const [one, two] = [await add('2030-01-10', '2030-01-13', { idempotencyKey: 'same-press' }), await add('2030-01-10', '2030-01-13', { idempotencyKey: 'same-press' })];
		expect(two).toEqual(one);
		await expect(add('2030-01-10', '2030-01-13', { guestName: 'Robin' })).rejects.toThrow('Dana was already added');
		expect(await t.run(ctx => ctx.db.query('bookings').collect())).toHaveLength(1);
		// Pressed again after a colleague changed it (the first answer never arrived), its Undo leaves their change alone.
		await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: one.bookingId, propertyId: (await booking(one.bookingId)).propertyId, checkIn: '2030-01-10', checkOut: '2030-01-13', guests: 1, guestName: 'Dana Lee', guestPhone: '' });
		const late = await add('2030-01-10', '2030-01-13', { idempotencyKey: 'same-press' });
		expect(late).toEqual(one);
		await expect(admin.mutation(api.bookings.calendar.siteGuests.undoGuest, { bookingId: late.bookingId, expectedRevision: late.revision })).rejects.toThrow('used since');
	});

	it('needs a name, the dates the site has now, and a stay that is a guest’s', async () => {
		const { add, calendars, url, readAll, stayOn, admin } = await withGuest();
		await expect(add('2030-01-10', '2030-01-13', { guestName: ' ' })).rejects.toThrow('Guest name is required');
		await expect(add('2030-01-10', '2030-01-12')).rejects.toThrow('The dates changed on Airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-13', 'A'), airbnbClosed('2030-01-20', '2030-01-22')));
		await readAll();
		await expect(add('2030-01-20', '2030-01-22')).rejects.toThrow('only closed there');
		expect(await admin.query(api.bookings.calendar.siteStays.get, { stayId: (await stayOn('2030-01-20'))._id })).toMatchObject({ free: null, guests: [] });
		expect(await admin.query(api.bookings.calendar.siteStays.get, { stayId: (await stayOn('2030-01-10'))._id })).toMatchObject({ free: { start: '2030-01-10', end: '2030-01-13' }, guests: [] });
	});

	it('is refused on nights a booking of ours has', async () => {
		const { add, t, book } = await withGuest();
		const mine = await book('2030-01-20', '2030-01-22');
		await t.run(ctx => ctx.db.patch(mine, { checkIn: '2030-01-12', checkOut: '2030-01-14' }));
		await expect(add('2030-01-10', '2030-01-13')).rejects.toThrow();
		expect(await t.run(ctx => ctx.db.query('bookings').collect())).toHaveLength(1);
	});

	it('adds two guests a site lists as one range one after the other', async () => {
		const { add, calendars, url, readAll, admin, stayOn, calendar, siteReads, asked, today } = await withGuest();
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-20', '2030-01-26')));
		await readAll();
		await add('2030-01-20', '2030-01-23');
		const { _id: stayId } = await stayOn('2030-01-20');
		expect(await admin.query(api.bookings.calendar.siteStays.get, { stayId })).toMatchObject({ free: { start: '2030-01-23', end: '2030-01-26' }, guests: [{ name: 'Dana' }] });
		expect((await calendar()).blocks.map(block => block.date).filter(date => date > '2030-01-15')).toEqual(['2030-01-23', '2030-01-24', '2030-01-25']);
		await add('2030-01-23', '2030-01-26', { on: '2030-01-20', guestName: 'Robin' });
		expect((await calendar()).blocks.filter(block => block.date > '2030-01-15')).toEqual([]);
		later(7); await readAll();
		expect(await asked()).toEqual([]);
		expect((await today()).clashes).toEqual([]);
		expect(await siteReads('booking_com')).toEqual(['0110-0113']);
		// One of them leaves the range: only that guest is asked about.
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-23', '2030-01-26', 'new')));
		later(1); await readAll();
		expect(await asked()).toMatchObject([{ name: 'Dana', ask: 'gone' }]);
	});
});

describe('what the site changes afterwards', () => {
	it('dropped: the booking stays and its nights stay closed everywhere until staff answer', async () => {
		const { add, calendars, url, readAll, asked, today, siteReads, booking, answer, nights, calendar } = await withGuest();
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-03-01', '2030-03-03', 'B')));
		later(1); await readAll();
		expect(await asked()).toMatchObject([{ bookingId, name: 'Dana', villa: 'Garden', site: 'airbnb', ask: 'gone', start: '2030-01-10', end: '2030-01-13', open: false }]);
		expect(await today()).toMatchObject({ clashes: [], left: [], news: [{ what: 'new', start: '2030-03-01' }] });
		expect(await booking(bookingId)).toMatchObject({ status: 'confirmed', checkIn: '2030-01-10' });
		// Ours to tell now, to Airbnb too.
		expect(await siteReads('airbnb')).toEqual(['0110-0113']);
		expect(await siteReads('booking_com')).toEqual(['0110-0113', '0301-0303']);
		await answer(bookingId, 'cancel');
		expect(await booking(bookingId)).toMatchObject({ status: 'cancelled', cancelReason: 'Cancelled on Airbnb' });
		expect(await nights()).toEqual(['2030-03-01', '2030-03-02']);
		expect((await calendar()).blocks).toEqual([]);
		expect(await asked()).toEqual([]);
		expect(await siteReads('airbnb')).toEqual([]);
	});

	it('dropped, and kept: a guest of ours from then on, who owes what staff say', async () => {
		const { add, calendars, url, readAll, asked, booking, answer, admin, propertyId, siteReads } = await withGuest();
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-03-01', '2030-03-03', 'B')));
		later(1); await readAll();
		await answer(bookingId, 'keep');
		expect(await asked()).toEqual([]);
		expect(await booking(bookingId)).toMatchObject({ status: 'confirmed', paymentStatus: 'pending', siteStay: { kept: true } });
		later(1); await readAll();
		expect(await asked()).toEqual([]);
		expect(await siteReads('airbnb')).toEqual(['0110-0113']);
		const row = await booking(bookingId);
		await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId, checkIn: '2030-01-10', checkOut: '2030-01-13', guests: 2, guestName: 'Dana', guestPhone: '', expectedRevision: row.revision, priceOverride: { total: 25_000, reason: 'Pays here now' } });
		expect(await admin.query(api.bookings.admin.getForAdmin, { bookingId })).toMatchObject({ money: { owed: 25_000 } });
		expect((await admin.query(api.bookings.admin.getForAdmin, { bookingId }))!.paidOn).toBeUndefined();
	});

	it('sold again there after it was dropped: another guest, never taken for ours', async () => {
		const { add, calendars, url, readAll, asked, today, admin, booking } = await withGuest();
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-20', '2030-01-23', 'one'), bookingClosed('2030-02-20', '2030-02-23')));
		await readAll();
		const { bookingId } = await add('2030-01-20', '2030-01-23');
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-02-20', '2030-02-23')));
		later(1); await readAll();
		expect(await asked()).toMatchObject([{ bookingId, ask: 'gone' }]);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-20', '2030-01-23', 'two'), bookingClosed('2030-02-20', '2030-02-23')));
		later(1); await readAll();
		const { clashes } = await today();
		expect(clashes).toMatchObject([{ site: 'booking_com', others: [{ kind: 'booking', bookingId }] }]);
		expect(await asked()).toMatchObject([{ bookingId, ask: 'gone' }]);
		// Staff know it is the same guest after all.
		await admin.mutation(api.bookings.calendar.siteStays.allowOverlap, { stayId: clashes[0].id, others: clashes[0].others.map(other => other.key) });
		expect(await asked()).toEqual([]);
		expect((await booking(bookingId)).siteStay).toMatchObject({ start: '2030-01-20', end: '2030-01-23' });
		later(1); await readAll();
		expect(await today()).toMatchObject({ clashes: [], asked: [] });
	});

	it('moved: asked with both dates, and the booking follows in one press', async () => {
		const { add, calendars, url, readAll, asked, today, booking, answer, calendar, siteReads } = await withGuest();
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-11', '2030-01-15', 'A')));
		later(1); await readAll();
		expect(await asked()).toMatchObject([{ bookingId, ask: 'moved', start: '2030-01-10', end: '2030-01-13', to: { start: '2030-01-11', end: '2030-01-15' }, becomes: { start: '2030-01-11', end: '2030-01-15' } }]);
		expect(await today()).toMatchObject({ clashes: [], news: [] });
		// Nothing moved by itself: the 10th is still held, and only that night is ours to tell Airbnb.
		expect(await booking(bookingId)).toMatchObject({ checkIn: '2030-01-10', checkOut: '2030-01-13' });
		expect(await siteReads('airbnb')).toEqual(['0110-0111']);
		expect((await siteReads('booking_com'))).toEqual(['0110-0111', '0111-0115']);
		await answer(bookingId, 'move');
		expect(await booking(bookingId)).toMatchObject({ checkIn: '2030-01-11', checkOut: '2030-01-15', nights: 4, total: 0, paymentStatus: 'paid', status: 'confirmed' });
		expect((await calendar()).blocks).toEqual([]);
		later(1); await readAll();
		expect(await today()).toMatchObject({ clashes: [], asked: [], news: [] });
		expect(await siteReads('airbnb')).toEqual([]);
	});

	it('moved, and the booking keeps its dates: not asked again', async () => {
		const { add, calendars, url, readAll, asked, booking, answer, siteReads } = await withGuest();
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-11', '2030-01-15', 'A')));
		later(1); await readAll();
		await answer(bookingId, 'keep');
		later(1); await readAll();
		expect(await asked()).toEqual([]);
		expect(await booking(bookingId)).toMatchObject({ checkIn: '2030-01-10', checkOut: '2030-01-13' });
		expect(await siteReads('airbnb')).toEqual(['0110-0111']);
	});

	it('moved onto a booking of ours: refused, and both stay as they are', async () => {
		const { add, calendars, url, readAll, answer, booking, book } = await withGuest();
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		await book('2030-01-14', '2030-01-16');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-11', '2030-01-15', 'A')));
		later(1); await readAll();
		await expect(answer(bookingId, 'move')).rejects.toThrow();
		expect(await booking(bookingId)).toMatchObject({ checkIn: '2030-01-10', checkOut: '2030-01-13', siteStay: { ask: 'moved' } });
	});

	it('blank for a while: waited for, not asked', async () => {
		const { add, calendars, url, readAll, asked, siteReads } = await withGuest();
		await add('2030-01-10', '2030-01-13');
		const full = calendars.get(url('airbnb'))!;
		calendars.set(url('airbnb'), airbnb());
		later(1); await readAll();
		expect(await asked()).toEqual([]);
		expect(await siteReads('airbnb')).toEqual([]);
		calendars.set(url('airbnb'), full);
		later(1); await readAll();
		expect(await asked()).toEqual([]);
		calendars.set(url('airbnb'), airbnb());
		later(1); await readAll();
		later(7); await readAll();
		expect(await asked()).toMatchObject([{ ask: 'gone' }]);
	});

	it('cancelled here: the stay stands alone again, and opens again only for the same guest', async () => {
		const { add, admin, calendars, url, readAll, calendar, booking } = await withGuest();
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel' });
		expect((await calendar()).blocks).toHaveLength(3);
		const reopen = async () => admin.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId, expectedRevision: (await booking(bookingId)).revision!, confirmed: true, reason: 'By mistake' });
		later(1);
		await reopen();
		expect(await booking(bookingId)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel' });
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-13', 'C')));
		later(1); await readAll();
		await expect(reopen()).rejects.toThrow('Airbnb has another guest');
	});
});

describe('two guests on one night', () => {
	it('says once that another site sold it too', async () => {
		const { add, calendars, url, readAll, today } = await withGuest();
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-12', '2030-01-14')));
		await readAll();
		expect((await today()).clashes).toHaveLength(1);
		await add('2030-01-10', '2030-01-13');
		const { clashes } = await today();
		expect(clashes).toHaveLength(1);
		expect(clashes[0]).toMatchObject({ site: 'booking_com', others: [{ kind: 'booking', name: 'Dana' }] });
	});

	it('stays quiet about a pair staff said yes to before the guest was added', async () => {
		const { add, admin, calendars, url, readAll, today } = await withGuest();
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-12', '2030-01-14')));
		await readAll();
		const [clash] = (await today()).clashes;
		await admin.mutation(api.bookings.calendar.siteStays.allowOverlap, { stayId: clash.id, others: clash.others.map(other => other.key) });
		await add('2030-01-10', '2030-01-13');
		expect((await today()).clashes).toEqual([]);
		later(1); await readAll();
		expect((await today()).clashes).toEqual([]);
	});
});

describe('money', () => {
	it('adds nothing to any money report, asks for no payment, and what the guest buys here counts as for anybody', async () => {
		const { add, admin, t, booking } = await withGuest();
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		expect(await t.run(ctx => stayRows(ctx, bookingId))).toEqual([]);
		const pay = async (expectedAmount: number) => admin.mutation(api.bookings.commands.recordPayment.recordPayment, { bookingId, method: 'cash', idempotencyKey: 'site-guest-pay', expectedAmount, expectedRevision: (await booking(bookingId)).revision! });
		await expect(pay(0)).rejects.toThrow('Nothing is owed');
		// Two nights longer with us: those are owed, and paid as any stay.
		const row = await booking(bookingId);
		await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId: row.propertyId, checkIn: '2030-01-10', checkOut: '2030-01-15', guests: 2, guestName: 'Dana', guestPhone: '', expectedRevision: row.revision });
		expect(await admin.query(api.bookings.admin.getForAdmin, { bookingId })).toMatchObject({ money: { owed: 20_000 }, villaDue: 20_000 });
		await pay(20_000);
		expect(await booking(bookingId)).toMatchObject({ amountPaid: 20_000, paymentStatus: 'paid' });
		expect(await t.run(ctx => stayRows(ctx, bookingId))).toMatchObject([{ sale: { kind: 'stay', collected: 20_000 } }]);
	});

	it('costs nothing in another villa or on other dates, and only the nights beyond the site’s are ours to sell', async () => {
		const { add, admin, t, booking } = await withGuest();
		const other = await t.run(async ctx => { const { _id, _creationTime, ...villa } = (await ctx.db.query('properties').first())!; void _id; void _creationTime; return await ctx.db.insert('properties', { ...villa, slug: 'river', name: 'River', pricePerNight: 30_000 }); });
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		const edit = async (propertyId: Id<'properties'>, checkIn: string, checkOut: string, priceOverride?: null | { total: number; reason: string }) => {
			const row = await booking(bookingId);
			await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId, checkIn, checkOut, guests: 2, guestName: 'Dana', guestPhone: '', expectedRevision: row.revision, ...(priceOverride === undefined ? {} : { priceOverride }) });
			return await booking(bookingId);
		};
		expect(await edit(other, '2030-01-10', '2030-01-13')).toMatchObject({ total: 0, paymentStatus: 'paid' });
		expect(await edit(other, '2030-01-10', '2030-01-15')).toMatchObject({ total: 60_000 });
		expect(await edit(other, '2030-01-10', '2030-01-15', { total: 40_000, reason: 'Agreed' })).toMatchObject({ total: 40_000 });
		expect(await edit(other, '2030-01-10', '2030-01-15', null)).toMatchObject({ total: 60_000 });
		expect((await booking(bookingId)).priceOverride).toBeUndefined();
		expect(await edit(other, '2030-01-10', '2030-01-13', undefined)).toMatchObject({ total: 0 });
	});

	it('in another villa its site still closes the first one, and still asks', async () => {
		const { add, admin, t, booking, calendars, url, readAll, asked, calendar, stayOn, propertyId } = await withGuest();
		const other = await t.run(async ctx => { const { _id, _creationTime, ...villa } = (await ctx.db.query('properties').first())!; void _id; void _creationTime; return await ctx.db.insert('properties', { ...villa, slug: 'river', name: 'River' }); });
		const { bookingId } = await add('2030-01-10', '2030-01-13');
		await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId: other, checkIn: '2030-01-10', checkOut: '2030-01-13', guests: 2, guestName: 'Dana', guestPhone: '', expectedRevision: (await booking(bookingId)).revision });
		expect((await calendar()).blocks).toMatchObject([{ propertyId }, { propertyId }, { propertyId }]);
		expect(await admin.query(api.bookings.calendar.siteStays.get, { stayId: (await stayOn('2030-01-10'))._id })).toMatchObject({ free: null, guests: [{ name: 'Dana', villa: 'River' }] });
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-03-01', '2030-03-03', 'B')));
		later(1); await readAll();
		expect(await asked()).toMatchObject([{ villa: 'River', ask: 'gone' }]);
	});
});
