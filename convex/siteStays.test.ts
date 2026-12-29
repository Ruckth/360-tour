// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { handleIcalExport, writeBooking } from './bookings/model';
import schema from './schema';
import { addDays } from './shared/dates';
import { addTestDateBlock } from './testing/dateBlocks.test-support';
import { airbnb, airbnbClosed, airbnbReserved, bookingClosed, bookingCom, odd } from './testing/siteCalendars.test-support';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const HOUR = 3_600_000;
const start = new Date('2030-01-05T05:00:00Z');
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: start }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const later = (hours: number) => vi.setSystemTime(Date.now() + hours * HOUR);

async function setup() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'garden', name: 'Garden', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40,
		images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
	}));
	/** What each address answers now. */
	const calendars = new Map<string, string>();
	vi.stubGlobal('fetch', vi.fn(async (url: string) => calendars.has(url) ? new Response(calendars.get(url), { status: 200 }) : new Response('', { status: 503 })));
	const url = (site: string) => `https://${site.replace('_', '-')}.example.com/calendar.ics`;
	const connect = (site: 'airbnb' | 'booking_com' | 'agoda' | 'expedia', address = url(site)) =>
		admin.mutation(api.bookings.calendar.ical.addSource, { propertyId, platform: site, icalUrl: address });
	const read = (sourceId: Id<'icalSources'>) => admin.action(api.bookings.calendar.ical.syncSource, { sourceId });
	/** The half-hourly read of every calendar. */
	const readAll = () => t.action(internal.bookings.calendar.ical.syncAll, {});
	const nights = async (sourceId?: Id<'icalSources'>) => (await t.run(ctx => ctx.db.query('availability').collect()))
		.filter(row => row.icalSourceId && (!sourceId || row.icalSourceId === sourceId)).map(row => row.date).sort();
	const today = () => admin.query(api.bookings.calendar.siteStays.today, {});
	/** A site reads our link: `site` null is the link from before there was one for each. */
	const siteReads = async (site: string | null) => {
		const token = (await t.run(ctx => ctx.db.get(propertyId)))!.icalExportToken ?? await admin.mutation(api.bookings.calendar.ical.rotateExportToken, { propertyId });
		const response = await handleIcalExport({ runQuery: t.query as never, runMutation: t.mutation as never }, new Request(`https://own.example/ical/export?token=${token}${site ? `&for=${site}` : ''}`));
		const text = await response.text();
		return [...text.matchAll(/DTSTART;VALUE=DATE:(\d{8})\r\nDTEND;VALUE=DATE:(\d{8})/g)].map(match => `${match[1].slice(4)}-${match[2].slice(4)}`).sort();
	};
	const book = (checkIn: string, checkOut: string, confirmed = true) => admin.mutation(api.bookings.commands.createBooking.createBooking, {
		propertySlug: 'garden', guestName: 'Desk Guest', guestPhone: '66911111111', guests: 2, checkIn, checkOut, confirmed
	});
	return { t, admin, propertyId, calendars, url, connect, read, readAll, nights, today, siteReads, book };
}

describe('nights are never opened by mistake', () => {
	it('keeps them when a calendar is suddenly blank, says so on Today, and opens them after a second blank read six hours later', async () => {
		const { calendars, url, connect, readAll, nights, today } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12')));
		await readAll();
		later(1);
		calendars.set(url('airbnb'), airbnb());
		await readAll();
		expect(await nights(source)).toEqual(['2030-01-10', '2030-01-11']);
		expect((await today()).left).toMatchObject([{ villa: 'Garden', site: 'airbnb', start: '2030-01-10', end: '2030-01-12' }]);
		later(5);
		await readAll();
		expect(await nights(source)).toHaveLength(2);
		later(1.5);
		await readAll();
		expect(await nights(source)).toEqual([]);
		expect(await today()).toMatchObject({ left: [], news: [{ what: 'cancelled', start: '2030-01-10' }] });
	});

	it('forgets the warning when the nights come back, and starts the six hours again the next time', async () => {
		const { calendars, url, connect, readAll, nights, today } = await setup();
		await connect('airbnb');
		const full = airbnb(airbnbReserved('2030-01-10', '2030-01-12'));
		for (const [hours, calendar] of [[0, full], [1, airbnb()], [1, full], [5, airbnb()], [1, airbnb()]] as const) {
			later(hours);
			calendars.set(url('airbnb'), calendar);
			await readAll();
		}
		expect(await nights()).toHaveLength(2);
		expect((await today()).left).toHaveLength(1);
	});

	it('lets staff open them at once, but not when the calendar has them again', async () => {
		const { admin, calendars, url, connect, read, nights, today } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12')));
		await read(source);
		calendars.set(url('airbnb'), airbnb());
		await read(source);
		const stayIds = (await today()).left.map(stay => stay.id);
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12')));
		await read(source);
		expect(await admin.mutation(api.bookings.calendar.siteStays.openStays, { stayIds, onlyLeft: true })).toEqual({ opened: 0 });
		expect(await nights()).toHaveLength(2);
		calendars.set(url('airbnb'), airbnb());
		await read(source);
		expect(await admin.mutation(api.bookings.calendar.siteStays.openStays, { stayIds, onlyLeft: true })).toEqual({ opened: 1 });
		expect(await nights()).toEqual([]);
		expect(await today()).toMatchObject({ left: [], news: [] });
	});

	it('keeps them when several guests vanish from a calendar in one read, though it still lists another', async () => {
		const { calendars, url, connect, read, nights, today } = await setup();
		const source = await connect('airbnb');
		const [first, ...rest] = [10, 13, 16, 19].map(day => airbnbReserved(`2030-01-${day}`, `2030-01-${day + 2}`, `G${day}`));
		calendars.set(url('airbnb'), airbnb(first, ...rest));
		await read(source);
		calendars.set(url('airbnb'), airbnb(first));
		await read(source);
		expect(await nights()).toHaveLength(8);
		expect((await today()).left).toHaveLength(3);
		later(6.5);
		await read(source);
		expect(await nights()).toEqual(['2030-01-10', '2030-01-11']);
	});

	it('opens one cancelled stay at once while others stay listed', async () => {
		const { calendars, url, connect, read, nights } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12', 'A'), airbnbReserved('2030-02-10', '2030-02-11', 'B')));
		await read(source);
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-02-10', '2030-02-11', 'B')));
		await read(source);
		expect(await nights()).toEqual(['2030-02-10']);
	});

	it('imports the rest beside one odd event, names it, and opens nothing on that read alone', async () => {
		const { admin, propertyId, calendars, url, connect, read, nights } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12', 'A')));
		await read(source);
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-02-10', '2030-02-11', 'B'), odd('DTSTART;VALUE=DATE:20300210', 'DTEND;VALUE=DATE:20300201', 'SUMMARY:Odd one', 'UID:odd')));
		expect(await read(source)).toMatchObject({ ok: true });
		expect(await nights()).toEqual(['2030-01-10', '2030-01-11', '2030-02-10']);
		expect(await admin.query(api.bookings.calendar.ical.listSources, { propertyId })).toMatchObject([{ skipped: [{ why: 'bad_dates', date: '2030-02-10', title: 'Odd one' }] }]);
		later(6);
		await read(source);
		expect(await nights()).toEqual(['2030-02-10']);
	});

	it('never touches nights that passed', async () => {
		const { calendars, url, connect, read, nights } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-06', '2030-01-08'), airbnbReserved('2030-02-01', '2030-02-02', 'B')));
		await read(source);
		later(72);
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-02-01', '2030-02-02', 'B')));
		await read(source);
		expect(await nights()).toEqual(['2030-01-06', '2030-01-07', '2030-02-01']);
	});

	it('keeps only tonight closed when the site drops a stay that began, and asks until staff say so', async () => {
		const { admin, calendars, url, connect, read, nights, today } = await setup();
		const source = await connect('booking_com');
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-05', '2030-01-08'), bookingClosed('2030-02-01', '2030-02-02')));
		await read(source);
		later(24);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-02-01', '2030-02-02')));
		await read(source);
		expect(await nights()).toEqual(['2030-01-05', '2030-01-06', '2030-02-01']);
		expect((await today()).left).toMatchObject([{ start: '2030-01-05', end: '2030-01-08', keeps: 'tonight' }]);
		// The next night is only closed once it is tonight.
		later(24);
		await read(source);
		expect(await nights()).toEqual(['2030-01-05', '2030-01-06', '2030-01-07', '2030-02-01']);
		const [stay] = (await today()).left;
		await admin.mutation(api.bookings.calendar.siteStays.openStays, { stayIds: [stay.id], onlyLeft: true });
		expect(await nights()).toEqual(['2030-01-05', '2030-01-06', '2030-02-01']);
		expect((await today()).left).toEqual([]);
	});

	it('blocks all nights until check-out when staff say the guest is there, and tells the site that dropped the stay', async () => {
		const { admin, t, siteReads, calendars, url, connect, read, nights, today } = await setup();
		const source = await connect('booking_com');
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-05', '2030-01-09'), bookingClosed('2030-02-01', '2030-02-02')));
		await read(source);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-02-01', '2030-02-02')));
		await read(source);
		expect(await nights()).toEqual(['2030-01-05', '2030-02-01']);
		await admin.mutation(api.bookings.calendar.siteStays.guestStays, { stayId: (await today()).left[0].id, reason: 'Booking.com guest: Dana' });
		expect(await t.run(ctx => ctx.db.query('dateBlocks').collect())).toMatchObject([{ start: '2030-01-05', end: '2030-01-09', reason: 'Booking.com guest: Dana' }]);
		expect(await siteReads('booking_com')).toEqual(['0105-0106', '0106-0107', '0107-0108', '0108-0109']);
		later(8);
		await read(source);
		expect(await nights()).toEqual(['2030-02-01']);
		expect(await today()).toMatchObject({ left: [], clashes: [] });
	});

	it('refuses the block, and changes nothing, when one of the nights is already booked here', async () => {
		const { admin, calendars, url, connect, read, nights, today, book } = await setup();
		const source = await connect('booking_com');
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-05', '2030-01-09'), bookingClosed('2030-02-01', '2030-02-02')));
		await read(source);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-02-01', '2030-02-02')));
		await read(source);
		await book('2030-01-07', '2030-01-08');
		await expect(admin.mutation(api.bookings.calendar.siteStays.guestStays, { stayId: (await today()).left[0].id, reason: 'Guest' })).rejects.toThrow();
		expect(await nights()).toEqual(['2030-01-05', '2030-02-01']);
		expect((await today()).left).toHaveLength(1);
	});

	it('opens a stay cancelled the evening before arrival after the six hours, but not the first night', async () => {
		const { calendars, url, connect, readAll, nights, today } = await setup();
		await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-06', '2030-01-12')));
		await readAll();
		// 20:00 at the resort.
		vi.setSystemTime(new Date('2030-01-05T13:00:00Z'));
		calendars.set(url('airbnb'), airbnb());
		await readAll();
		expect(await nights()).toHaveLength(6);
		for (let half = 0; half < 14; half++) { later(0.5); await readAll(); }
		expect(await nights()).toEqual(['2030-01-06']);
		expect((await today()).left).toMatchObject([{ keeps: 'tonight' }]);
	});

	it('doubts a read that drops the last two guests, though a closed range is left', async () => {
		const { calendars, url, connect, readAll, nights } = await setup();
		await connect('airbnb');
		const season = airbnbClosed('2030-06-01', '2030-06-03');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-02-10', '2030-02-12', 'A'), airbnbReserved('2030-02-20', '2030-02-22', 'B'), season));
		await readAll();
		later(1);
		calendars.set(url('airbnb'), airbnb(season));
		await readAll();
		expect(await nights()).toHaveLength(6);
		later(6);
		await readAll();
		expect(await nights()).toEqual(['2030-06-01', '2030-06-02']);
	});

	it('opens nights by hand that a calendar still lists, until it lists other dates', async () => {
		const { admin, t, calendars, url, connect, read, nights, today } = await setup();
		const source = await connect('booking_com');
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-01-12'), bookingClosed('2030-02-01', '2030-02-02')));
		await read(source);
		const stay = (await t.run(ctx => ctx.db.query('icalStays').collect())).find(row => row.start === '2030-01-10')!;
		await admin.mutation(api.bookings.calendar.siteStays.openStays, { stayIds: [stay._id], onlyLeft: false });
		later(1);
		await read(source);
		expect(await nights()).toEqual(['2030-02-01']);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-01-13'), bookingClosed('2030-02-01', '2030-02-02')));
		await read(source);
		expect(await nights()).toEqual(['2030-01-10', '2030-01-11', '2030-01-12', '2030-02-01']);
		expect((await today()).left).toEqual([]);
	});

	it('says why a calendar with too many stays changed nothing', async () => {
		const { admin, propertyId, calendars, url, connect, read, nights } = await setup();
		const source = await connect('booking_com'), day = (n: number) => addDays('2030-01-06', n % 390);
		calendars.set(url('booking_com'), bookingCom(...Array.from({ length: 501 }, (_, n) => bookingClosed(day(n), addDays(day(n)), `e${n}`))));
		expect(await read(source)).toMatchObject({ ok: false });
		expect(await nights()).toEqual([]);
		expect((await admin.query(api.bookings.calendar.ical.listSources, { propertyId }))[0].lastSyncError).toContain('more than 500 stays');
	});

	it('keeps the nights of a removed calendar, and opens them only once its new address was read', async () => {
		const { admin, propertyId, calendars, url, connect, read, nights } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12', 'A'), airbnbReserved('2030-02-10', '2030-02-11', 'B')));
		await read(source);
		expect(await admin.mutation(api.bookings.calendar.ical.removeSource, { sourceId: source })).toEqual({ closedNights: 3 });
		expect(await nights()).toHaveLength(3);
		const [before] = await admin.query(api.bookings.calendar.ical.listSources, { propertyId });
		const again = await connect('airbnb', 'https://new.example.com/calendar.ics');
		expect(again).toBe(source);
		expect(await nights()).toHaveLength(3);
		calendars.set('https://new.example.com/calendar.ics', airbnb(airbnbReserved('2030-02-10', '2030-02-11', 'B')));
		await read(source);
		expect(await nights()).toEqual(['2030-02-10']);
		// The link of ours that the site has is still the same one.
		expect((await admin.query(api.bookings.calendar.ical.listSources, { propertyId }))[0].linkKey).toBe(before.linkKey);
	});

	it('doubts a new address that has nothing in common with the old one', async () => {
		const { admin, calendars, url, connect, read, nights } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12', 'A')));
		await read(source);
		calendars.set('https://other.example.com/calendar.ics', airbnb(airbnbReserved('2030-03-10', '2030-03-11', 'C')));
		await admin.mutation(api.bookings.calendar.ical.updateSource, { sourceId: source, platform: 'airbnb', icalUrl: 'https://other.example.com/calendar.ics' });
		await read(source);
		expect(await nights()).toEqual(['2030-01-10', '2030-01-11', '2030-03-10']);
	});

	it('takes over nights imported before stays were kept, also when the first read now is blank', async () => {
		const { t, propertyId, calendars, url, readAll, nights, today } = await setup();
		const source = await t.run(async ctx => {
			const id = await ctx.db.insert('icalSources', { propertyId, platform: 'airbnb', icalUrl: url('airbnb'), lastSyncedAt: Date.now() - HOUR });
			for (const date of ['2030-01-03', '2030-01-10', '2030-01-11']) await ctx.db.insert('availability', { propertyId, date, status: 'blocked', source: 'airbnb', icalSourceId: id });
			return id;
		});
		calendars.set(url('airbnb'), airbnb());
		await readAll();
		expect(await nights(source)).toHaveLength(3);
		expect((await today()).left).toMatchObject([{ start: '2030-01-10', end: '2030-01-12' }]);
		later(7);
		await readAll();
		expect(await nights(source)).toEqual(['2030-01-03']);
	});

	it('counts nights from before this release when the first read now lacks most of them', async () => {
		const { t, propertyId, calendars, url, readAll, nights } = await setup();
		await t.run(async ctx => {
			const icalSourceId = await ctx.db.insert('icalSources', { propertyId, platform: 'airbnb', icalUrl: url('airbnb'), lastSyncedAt: Date.now() - HOUR });
			for (const month of ['02', '03', '04', '05']) for (const day of ['10', '11']) await ctx.db.insert('availability', { propertyId, date: `2030-${month}-${day}`, status: 'blocked', source: 'airbnb', icalSourceId });
		});
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-02-10', '2030-02-12')));
		await readAll();
		expect(await nights()).toHaveLength(8);
		later(6);
		await readAll();
		expect(await nights()).toEqual(['2030-02-10', '2030-02-11']);
	});
});

describe('a link of ours for each site', () => {
	it('lists everything taken except that site\'s own nights; the first link still lists only ours', async () => {
		const { admin, propertyId, calendars, url, connect, read, siteReads, book } = await setup();
		const [a, b] = [await connect('airbnb'), await connect('booking_com')];
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12')));
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-02-10', '2030-02-12')));
		await read(a); await read(b);
		await book('2030-03-01', '2030-03-03');
		await book('2030-03-05', '2030-03-06', false);
		await addTestDateBlock(admin, { propertyId, start: '2030-04-01', end: '2030-04-02', reason: 'Repairs' });
		const ours = ['0301-0303', '0305-0306', '0401-0402'];
		expect(await siteReads('airbnb')).toEqual(['0210-0212', ...ours]);
		expect(await siteReads('booking_com')).toEqual(['0110-0112', ...ours]);
		expect(await siteReads(null)).toEqual(ours);
		expect(await siteReads('unknown')).toEqual(ours);
	});

	it('tells other sites about an online hold only while it still runs', async () => {
		const { t, siteReads, book } = await setup();
		const id = await book('2030-03-05', '2030-03-06', false);
		await t.run(ctx => ctx.db.patch(id, { source: 'web', unpaidHoldExpiresAt: Date.now() + 10 * HOUR }));
		expect(await siteReads('airbnb')).toEqual(['0305-0306']);
		later(9);
		expect(await siteReads('airbnb')).toEqual([]);
	});
});

describe('our own nights, listed back to us', () => {
	it('are no overlap, are told to nobody, and open when our stay is cancelled', async () => {
		const { admin, calendars, url, connect, read, nights, today, siteReads, book } = await setup();
		const [a, b] = [await connect('airbnb'), await connect('booking_com')];
		calendars.set(url('airbnb'), airbnb());
		calendars.set(url('booking_com'), bookingCom());
		await read(a); await read(b);
		const booking = await book('2030-01-10', '2030-01-13');
		expect(await siteReads('booking_com')).toEqual(['0110-0113']);
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-01-13')));
		expect(await read(b)).toMatchObject({ conflicts: 0 });
		expect(await today()).toMatchObject({ clashes: [], news: [] });
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: booking, action: 'cancel' });
		// Airbnb must not close these nights because of the echo: the two would keep each other closed for ever.
		expect(await siteReads('airbnb')).toEqual([]);
		expect(await siteReads('booking_com')).toEqual([]);
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-02-10', '2030-02-13')));
		await read(b);
		expect(await nights()).toEqual(['2030-02-10', '2030-02-11', '2030-02-12']);
	});

	it('open everywhere again when a guest of another site cancels', async () => {
		const { calendars, url, connect, read, nights, today, siteReads } = await setup();
		const [a, b] = [await connect('airbnb'), await connect('booking_com')];
		calendars.set(url('booking_com'), bookingCom());
		await read(b);
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12'), airbnbReserved('2030-03-10', '2030-03-12', 'KEPT')));
		await read(a);
		expect(await siteReads('booking_com')).toEqual(['0110-0112', '0310-0312']);
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-01-12'), bookingClosed('2030-03-10', '2030-03-12')));
		await read(b);
		expect((await today()).clashes).toEqual([]);
		later(1);
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-03-10', '2030-03-12', 'KEPT')));
		await read(a);
		// Booking.com still has it closed, because of us. Airbnb isn't told, and Booking.com hears it is open.
		expect(await siteReads('airbnb')).toEqual([]);
		expect(await siteReads('booking_com')).toEqual(['0310-0312']);
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-03-10', '2030-03-12')));
		await read(b);
		expect([...new Set(await nights())]).toEqual(['2030-03-10', '2030-03-11']);
	});

	it('never stop the desk from confirming, shortening or paying the stay they came from', async () => {
		const { admin, t, propertyId, calendars, url, connect, read, siteReads, book } = await setup();
		const source = await connect('booking_com');
		calendars.set(url('booking_com'), bookingCom());
		await read(source);
		const bookingId = await book('2030-01-10', '2030-01-13', false);
		await siteReads('booking_com');
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-01-13')));
		await read(source);
		expect(await admin.query(api.bookings.calendar.availability.getAdminBlockedDates, { propertyId, startDate: '2030-01-09', endDate: '2030-01-14', excludeBookingId: bookingId })).toEqual([]);
		// Shown once on the calendar: the stay, not the site's copy of it.
		expect((await admin.query(api.bookings.admin.listForAdmin, { from: '2030-01-05', to: '2030-01-20' })).blocks).toEqual([]);
		await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId, guestName: 'Desk Guest', guestPhone: '66911111111', guests: 2, checkIn: '2030-01-10', checkOut: '2030-01-12' });
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'confirm' });
		expect(await t.run(ctx => ctx.db.get(bookingId))).toMatchObject({ status: 'confirmed', checkOut: '2030-01-12' });
		// Somebody else still can't have them.
		await expect(book('2030-01-12', '2030-01-13')).rejects.toThrow();
	});

	it('are told to nobody when a site joins them with a guest of its own', async () => {
		const { admin, calendars, url, connect, read, nights, today, siteReads, book } = await setup();
		const [a, b] = [await connect('airbnb'), await connect('booking_com')];
		calendars.set(url('airbnb'), airbnb());
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-13', '2030-01-15')));
		await read(a); await read(b);
		const bookingId = await book('2030-01-10', '2030-01-13', false);
		await siteReads('booking_com');
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-01-15')));
		await read(b);
		expect((await today()).clashes).toEqual([]);
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'confirm' });
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel' });
		// Only the guest's nights go to the other site.
		expect(await siteReads('airbnb')).toEqual(['0113-0115']);
		await siteReads('booking_com');
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-13', '2030-01-15')));
		await read(b);
		expect(await nights()).toEqual(['2030-01-13', '2030-01-14']);
	});

	it('are never kept or called suddenly gone when they leave a calendar', async () => {
		const { admin, calendars, url, connect, read, nights, today, siteReads, book } = await setup();
		const source = await connect('booking_com');
		calendars.set(url('booking_com'), bookingCom());
		await read(source);
		const bookingId = await book('2030-01-05', '2030-01-13');
		await siteReads('booking_com');
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-05', '2030-01-13')));
		await read(source);
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel' });
		await siteReads('booking_com');
		later(1);
		calendars.set(url('booking_com'), bookingCom());
		await read(source);
		expect(await nights()).toEqual([]);
		expect(await today()).toMatchObject({ left: [], news: [], clashes: [] });
	});

	it('are a guest there when they stay long after the site heard that they are open', async () => {
		const { admin, calendars, url, connect, readAll, today, siteReads, book } = await setup();
		await connect('booking_com'); await connect('airbnb');
		calendars.set(url('airbnb'), airbnb());
		calendars.set(url('booking_com'), bookingCom());
		await readAll();
		const bookingId = await book('2030-01-10', '2030-01-13');
		await siteReads('booking_com');
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-01-13')));
		await readAll();
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel' });
		await siteReads('booking_com');
		later(2);
		await readAll();
		// Told to the other site at once, on Today when it is certain.
		expect(await siteReads('airbnb')).toEqual(['0110-0113']);
		expect((await today()).news).toEqual([]);
		for (let hours = 0; hours < 20; hours++) { later(1); await readAll(); }
		expect((await today()).news).toMatchObject([{ what: 'new', site: 'booking_com', start: '2030-01-10', end: '2030-01-13' }]);
	});

	it('stay ours for a week after staff change all links, though the site has not read its new one', async () => {
		const { admin, propertyId, calendars, url, connect, readAll, today, siteReads, book } = await setup();
		await connect('booking_com');
		calendars.set(url('booking_com'), bookingCom());
		await readAll();
		await book('2030-02-10', '2030-02-13');
		await siteReads('booking_com');
		later(1);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-02-10', '2030-02-13')));
		await readAll();
		await admin.mutation(api.bookings.calendar.ical.rotateExportToken, { propertyId });
		expect((await admin.query(api.bookings.calendar.ical.linkReads, { propertyId })).find(read => read.key === 'booking_com')?.readAt).toBeUndefined();
		for (let days = 0; days < 6; days++) { later(24); await readAll(); }
		expect((await today()).clashes).toEqual([]);
		for (let days = 0; days < 3; days++) { later(24); await readAll(); }
		expect((await today()).clashes).toHaveLength(1);
	});

	it('are a question on Today until the site has read its own link', async () => {
		const { admin, t, propertyId, calendars, url, readAll, read, today, siteReads, book } = await setup();
		await t.run(ctx => ctx.db.patch(propertyId, { icalExportToken: 'old-token' }));
		const bookingId = await book('2030-01-10', '2030-01-13', false);
		await book('2030-02-10', '2030-02-13');
		await t.run(ctx => ctx.db.insert('icalSources', { propertyId, platform: 'booking_com', icalUrl: url('booking_com'), lastSyncedAt: Date.now() - HOUR }));
		await siteReads(null);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-01-13'), bookingClosed('2030-02-10', '2030-02-13')));
		await readAll();
		expect((await today()).clashes).toHaveLength(2);
		// It doesn't stop the desk.
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'confirm' });
		const source = (await t.run(ctx => ctx.db.query('icalSources').collect()))[0]._id;
		const { sources } = await admin.query(api.bookings.calendar.ical.listSources, { propertyId }).then(list => ({ sources: list }));
		expect(sources[0].linkKey ?? 'booking_com').toBe('booking_com');
		later(1);
		await siteReads('booking_com');
		await read(source);
		expect((await today()).clashes).toEqual([]);
	});
});

describe('Today', () => {
	it('shows an overlap with both sides, and stays quiet once staff say it is fine', async () => {
		const { admin, calendars, url, connect, read, today, book } = await setup();
		const [a, b] = [await connect('airbnb'), await connect('booking_com')];
		const bookingId = await book('2030-01-10', '2030-01-13');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-12', '2030-01-15'), airbnbClosed('2030-01-10', '2030-01-11')));
		calendars.set(url('booking_com'), bookingCom());
		expect(await read(a)).toMatchObject({ conflicts: 1 });
		await read(b);
		const { clashes } = await today();
		expect(clashes).toMatchObject([{ villa: 'Garden', site: 'airbnb', start: '2030-01-12', end: '2030-01-15', others: [{ kind: 'booking', bookingId, name: 'Desk Guest', start: '2030-01-10', end: '2030-01-13' }] }]);
		await admin.mutation(api.bookings.calendar.siteStays.allowOverlap, { stayId: clashes[0].id, others: clashes[0].others.map(other => other.key) });
		await read(a);
		expect((await today()).clashes).toEqual([]);
	});

	it('asks again when another guest shares the night, or the dates change', async () => {
		const { admin, calendars, url, connect, read, today, book } = await setup();
		const [a, b] = [await connect('airbnb'), await connect('booking_com')];
		await book('2030-01-10', '2030-01-13');
		calendars.set(url('airbnb'), airbnb());
		calendars.set(url('booking_com'), bookingCom());
		await read(a); await read(b);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-12', '2030-01-14')));
		await read(b);
		const [clash] = (await today()).clashes;
		await admin.mutation(api.bookings.calendar.siteStays.allowOverlap, { stayId: clash.id, others: clash.others.map(other => other.key) });
		later(1);
		await read(b);
		expect((await today()).clashes).toEqual([]);
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-13', '2030-01-15')));
		await read(a);
		// Only the new pair is asked about.
		expect((await today()).clashes).toMatchObject([{ site: 'airbnb', others: [{ kind: 'site', site: 'booking_com' }] }]);
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-11', '2030-01-14')));
		await read(b);
		expect((await today()).clashes.find(item => item.site === 'booking_com')).toMatchObject({ start: '2030-01-11', others: [{ kind: 'booking' }, { kind: 'site' }] });
	});

	it('warns as soon as a stay is confirmed, and when a calendar says nothing new', async () => {
		const { admin, t, calendars, url, connect, readAll, today, book } = await setup();
		await connect('airbnb');
		calendars.set(url('airbnb'), airbnb());
		await readAll();
		const online = async (checkIn: string, checkOut: string) => {
			const id = await book(checkIn, checkOut, false);
			await t.run(ctx => ctx.db.patch(id, { source: 'web', unpaidHoldExpiresAt: Date.now() + HOUR }));
			return id;
		};
		const [first, second] = [await online('2030-02-10', '2030-02-13'), await online('2030-03-10', '2030-03-13')];
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-02-11', '2030-02-14', 'A'), airbnbReserved('2030-03-11', '2030-03-14', 'B')));
		await readAll();
		expect((await today()).clashes).toEqual([]);
		await t.run(async ctx => { await writeBooking(ctx, (await ctx.db.get(first))!, { status: 'confirmed' }, { actor: 'test', kind: 'confirmed' }); });
		expect((await today()).clashes).toMatchObject([{ start: '2030-02-11' }]);
		// Paid some other way: the next read finds it, though the calendar is the same.
		await t.run(ctx => ctx.db.patch(second, { status: 'confirmed' }));
		later(0.5);
		await readAll();
		expect((await today()).clashes).toHaveLength(2);
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: second, action: 'cancel' });
		expect((await today()).clashes).toHaveLength(1);
	});

	it('says that a removed calendar keeps its nights until staff open them', async () => {
		const { admin, propertyId, calendars, url, connect, read, readAll, nights, today } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-02-10', '2030-02-12')));
		await read(source);
		calendars.set(url('airbnb'), airbnb());
		await read(source);
		expect((await today()).left).toMatchObject([{ keeps: 'waits' }]);
		await admin.mutation(api.bookings.calendar.ical.removeSource, { sourceId: source });
		later(48);
		await readAll();
		expect(await nights()).toHaveLength(2);
		expect((await today()).left).toMatchObject([{ keeps: 'all', propertyId }]);
	});

	it('never moves a typed name to another reservation', async () => {
		const { admin, calendars, url, connect, read, today, t } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-02-10', '2030-02-12', 'A'), airbnbReserved('2030-03-10', '2030-03-12', 'K')));
		await read(source);
		const stay = (await t.run(ctx => ctx.db.query('icalStays').collect())).find(row => row.start === '2030-02-10')!;
		await admin.mutation(api.bookings.calendar.siteStays.setName, { stayId: stay._id, name: 'Dana' });
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-02-10', '2030-02-12', 'B'), airbnbReserved('2030-03-10', '2030-03-12', 'K')));
		await read(source);
		expect((await today()).news).toMatchObject([{ what: 'new', start: '2030-02-10' }]);
		expect((await t.run(ctx => ctx.db.query('icalStays').collect())).map(row => row.guestName)).toEqual([undefined, undefined]);
	});

	it('shows two sites that sold the same night as one line', async () => {
		const { calendars, url, connect, read, today } = await setup();
		const [a, b] = [await connect('airbnb'), await connect('booking_com')];
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12')));
		calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-11', '2030-01-13')));
		await read(a); await read(b); await read(a);
		expect((await today()).clashes).toHaveLength(1);
	});

	it('tells what was booked, moved and cancelled there, with a name staff can add', async () => {
		const { admin, calendars, url, connect, read, today } = await setup();
		const source = await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-12', 'A'), airbnbReserved('2030-01-20', '2030-01-22', 'B')));
		await read(source);
		// What was there already is no news.
		expect((await today()).news).toEqual([]);
		later(1);
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-11', '2030-01-13', 'A'), airbnbReserved('2030-02-20', '2030-02-22', 'C'), airbnbClosed('2030-03-01', '2030-03-02')));
		await read(source);
		const { news } = await today();
		expect(news.map(item => [item.what, item.start, item.was?.start]).sort()).toEqual([['cancelled', '2030-01-20', undefined], ['moved', '2030-01-11', '2030-01-10'], ['new', '2030-02-20', undefined]]);
		const fresh = news.find(item => item.what === 'new')!;
		expect(fresh.link).toBe('https://www.airbnb.com/hosting/reservations/details/C');
		await admin.mutation(api.bookings.calendar.siteStays.setName, { stayId: fresh.id, name: ' Dana ' });
		expect((await admin.query(api.bookings.admin.listForAdmin, { from: '2030-02-18', to: '2030-02-25' })).blocks).toMatchObject([{ date: '2030-02-20', name: 'Dana', stay: fresh.id }, { date: '2030-02-21', name: 'Dana' }]);
		await admin.mutation(api.bookings.calendar.siteStays.seen, { stayIds: news.map(item => item.id) });
		expect((await today()).news).toEqual([]);
	});

	it('says when a calendar could not be read for a day', async () => {
		const { calendars, url, connect, readAll, today } = await setup();
		await connect('airbnb');
		calendars.set(url('airbnb'), airbnb());
		await readAll();
		calendars.clear();
		later(12);
		await readAll();
		expect((await today()).silent).toEqual([]);
		later(13);
		await readAll();
		expect((await today()).silent).toMatchObject([{ site: 'airbnb', villa: 'Garden' }]);
	});
});

it('writes nothing but the time when a calendar says the same, and all of it a few times a day', async () => {
	const { t, calendars, url, connect, readAll, read, nights } = await setup();
	const source = await connect('booking_com');
	calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-04-19', 'one')));
	await readAll();
	expect(await nights()).toHaveLength(99);
	// Somebody's change that only a whole read repairs.
	const [lost] = await t.run(ctx => ctx.db.query('availability').collect());
	await t.run(ctx => ctx.db.delete(lost._id));
	later(0.5);
	calendars.set(url('booking_com'), bookingCom(bookingClosed('2030-01-10', '2030-04-19', 'another-id')));
	await readAll();
	expect(await nights()).toHaveLength(98);
	expect((await t.run(ctx => ctx.db.get(source)))?.lastSyncedAt).toBe(Date.now());
	later(6);
	await readAll();
	expect(await nights()).toHaveLength(99);
	const [again] = await t.run(ctx => ctx.db.query('availability').collect());
	await t.run(ctx => ctx.db.delete(again._id));
	await read(source);
	expect(await nights()).toHaveLength(99);
});

it('saves a desk stay for a guest who left no phone, and keeps the rule for guests who book themselves', async () => {
	const { admin, t, propertyId } = await setup();
	const stay = { propertySlug: 'garden', guestName: 'Walk-in', guestPhone: '', guests: 2, checkIn: '2030-01-10', checkOut: '2030-01-12' };
	const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
	await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId, guestName: 'Walk-in Two', guestPhone: '', guests: 1, checkIn: '2030-01-10', checkOut: '2030-01-13' });
	expect(await t.run(ctx => ctx.db.get(bookingId))).toMatchObject({ guestName: 'Walk-in Two', guestPhone: '', checkOut: '2030-01-13' });
	await expect(t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: 'own@example.com', checkIn: '2030-02-10', checkOut: '2030-02-12' })).rejects.toThrow('phone');
	// A wrong phone can be taken off again; a number that was found by its last digits no longer is.
	const known = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestPhone: '66911111111', checkIn: '2030-03-10', checkOut: '2030-03-12', confirmed: true });
	await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: known, propertyId, guestName: 'Walk-in', guestPhone: '', guests: 1, checkIn: '2030-03-10', checkOut: '2030-03-12' });
	expect(await t.run(ctx => ctx.db.get(known))).toMatchObject({ guestPhone: '', guestPhoneDigits: '', guestPhoneLast4: '' });
});
