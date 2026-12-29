// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { handleIcalExport } from './bookings/model';
import schema from './schema';
import { addDays, stayDates } from './shared/dates';
import { nightRuns, type Range } from './shared/siteStays';
import { airbnb, airbnbClosed, airbnbReserved, bookingClosed, bookingCom } from './testing/siteCalendars.test-support';
import { asTestOwner } from './testing/staff.test-support';

/**
 * Weeks of guests who book and cancel in any order, here and on three sites that all read our links and send back what
 * they heard. Some list each closed night range apart, others join neighbours into one ("Not available").
 */
const modules = import.meta.glob('./**/*.ts');
const HOUR = 3_600_000;
/** We read every hour here and sites read us every three: after this a sold night must be closed everywhere. */
const HEARD = 5;
/** Longest a night may stay closed that nobody has: a doubted read waits 6 h, then each site must hear it and show it. */
const FREE_AGAIN = 24;
const SEEDS = 3;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-05T05:00:00Z') }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const nightsOf = (ranges: readonly Range[]) => ranges.flatMap(range => stayDates(range.start, range.end));
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
type SiteName = 'airbnb' | 'booking_com' | 'agoda';

async function setup() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'garden', name: 'Garden', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40,
		images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
	}));
	const calendars = new Map<string, string>();
	vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(calendars.get(url), { status: 200 })));
	const token = await admin.mutation(api.bookings.calendar.ical.rotateExportToken, { propertyId });

	/** `late`: hours until a site shows what it read. */
	async function site(name: SiteName, joins: boolean, late: number) {
		const url = `https://${name.replace('_', '-')}.example.com/calendar.ics`, guests: Range[] = [];
		const read: { shown: number; nights: string[] }[] = [];
		let told: string[] = [];
		const closed = () => new Set([...nightsOf(guests), ...told]);
		const publish = () => {
			while (read.length && read[0].shown <= Date.now()) told = read.shift()!.nights;
			const own = new Set(nightsOf(guests)), rest = nightRuns(told.filter(night => !own.has(night)));
			// Airbnb names its reservations and joins all the rest.
			calendars.set(url, name === 'airbnb'
				? airbnb(...guests.map(stay => airbnbReserved(stay.start, stay.end, `G${stay.start}`)), ...rest.map(stay => airbnbClosed(stay.start, stay.end, `c${stay.start}${stay.end}`)))
				: bookingCom(...(joins ? nightRuns([...closed()]) : [...guests, ...rest]).map(stay => bookingClosed(stay.start, stay.end, `${stay.start}${stay.end}`))));
		};
		const readsUs = async () => {
			const response = await handleIcalExport({ runQuery: t.query as never, runMutation: t.mutation as never }, new Request(`https://own.example/ical/export?token=${token}&for=${name}`));
			const iso = (day: string) => `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;
			read.push({ shown: Date.now() + late * HOUR, nights: nightsOf([...(await response.text()).matchAll(/DTSTART;VALUE=DATE:(\d{8})\r\nDTEND;VALUE=DATE:(\d{8})/g)].map(match => ({ start: iso(match[1]), end: iso(match[2]) }))) });
			publish();
		};
		publish();
		await admin.mutation(api.bookings.calendar.ical.addSource, { propertyId, platform: name, icalUrl: url });
		return { name, guests, closed, publish, readsUs };
	}
	const readAll = () => t.action(internal.bookings.calendar.ical.syncAll, {});
	const website = async () => new Set([
		...(await t.run(ctx => ctx.db.query('availability').collect())).map(row => row.date),
		...(await t.run(ctx => ctx.db.query('bookings').collect())).filter(row => row.status !== 'cancelled').flatMap(row => stayDates(row.checkIn, row.checkOut)),
	]);
	const book = (stay: Range) => admin.mutation(api.bookings.commands.createBooking.createBooking, {
		propertySlug: 'garden', guestName: 'Desk Guest', guestPhone: '66911111111', guests: 2, checkIn: stay.start, checkOut: stay.end, confirmed: true
	});
	const cancel = (bookingId: Id<'bookings'>) => admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel' });
	return { site, readAll, website, book, cancel, admin };
}

it.each([
	['all list guests apart', { booking: false, agoda: false }], ['one joins neighbours', { booking: true, agoda: false }], ['two join them', { booking: true, agoda: true }],
	['a mix that shows news hours late', { booking: true, agoda: false, late: 5 }], ['a mix that sells the same nights twice', { booking: false, agoda: true, twice: true }],
] as [string, { booking: boolean; agoda: boolean; late?: number; twice?: boolean }][])('no sold night is open anywhere, and none stays closed for nobody: %s', async (_name, { booking, agoda, late = 0, twice = false }) => {
	const faults: string[] = [];
	for (let seed = 1; seed <= SEEDS && !faults.length; seed++) {
		vi.setSystemTime(new Date('2030-01-05T05:00:00Z'));
		const next = random(seed * 7919), { site, readAll, website, book, cancel, admin } = await setup();
		const sites = [await site('airbnb', true, late), await site('booking_com', booking, late), await site('agoda', agoda, late)];
		const ours: { id: Id<'bookings'>; stay: Range }[] = [], story: string[] = [];
		/** Two guests for one night: staff must solve that, and open it by hand if both leave. */
		const double = new Set<string>();
		/** Since when a night is sold, or free, without a break. */
		const soldFor = new Map<string, number>(), freeFor = new Map<string, number>();
		const pass = async (hours: number) => {
			for (let hour = 0; hour < hours; hour++) {
				vi.setSystemTime(Date.now() + HOUR);
				for (const one of sites) one.publish();
				await readAll();
				if (Math.floor(Date.now() / HOUR) % 3 === 0) for (const one of sites) await one.readsUs();
				const sold = new Set([...nightsOf(ours.map(item => item.stay)), ...sites.flatMap(one => nightsOf(one.guests))]);
				const here = await website();
				for (const night of new Set([...sold, ...soldFor.keys(), ...freeFor.keys()])) {
					const [now, not] = sold.has(night) ? [soldFor, freeFor] : [freeFor, soldFor];
					not.delete(night);
					now.set(night, (now.get(night) ?? 0) + 1);
					const open = [...(here.has(night) ? [] : ['website']), ...sites.filter(one => !one.closed().has(night)).map(one => one.name)];
					if (sold.has(night) && now.get(night)! >= HEARD + late && open.length) faults.push(`seed ${seed}: ${night} is sold but open on ${open}; ${story.join('; ')}`);
					if (!sold.has(night) && !double.has(night) && now.get(night)! >= FREE_AGAIN + 2 * late && open.length < 4) faults.push(`seed ${seed}: nobody has ${night} but only ${open} open; ${story.join('; ')}`);
				}
				if (faults.length) return;
			}
		};
		await pass(3);
		for (let step = 0; step < 9 && !faults.length; step++) {
			const from = Math.floor(next() * 14), stay = { start: addDays('2030-02-01', from), end: addDays('2030-02-01', from + 1 + Math.floor(next() * 4)) };
			const taken = await website(), who = Math.floor(next() * 4), cancels = next() < 0.4, one = sites[who];
			if (one && cancels && one.guests.length) { story.push(`${one.name} cancels ${one.guests.shift()!.start}`); one.publish(); }
			else if (one && !stayDates(stay.start, stay.end).some(night => one.closed().has(night))) { one.guests.push(stay); one.publish(); story.push(`${one.name} ${stay.start}/${stay.end}`);
				const other = sites[(who + 1) % 3];
				if (twice && next() < 0.4 && !stayDates(stay.start, stay.end).some(night => other.closed().has(night))) {
					other.guests.push(stay); other.publish(); story.push(`${other.name} too`);
					for (const night of stayDates(stay.start, stay.end)) double.add(night);
				}
			}
			else if (!one && cancels && ours.length) { const gone = ours.shift()!; await cancel(gone.id); story.push(`we cancel ${gone.stay.start}`); }
			else if (!one && !stayDates(stay.start, stay.end).some(night => taken.has(night))) { ours.push({ id: await book(stay), stay }); story.push(`we ${stay.start}/${stay.end}`); }
			await pass(8 + Math.floor(next() * 12));
		}
		await pass(40);
		if (!faults.length && !twice) {
			const today = await admin.query(api.bookings.calendar.siteStays.today, {});
			if (today.clashes.length || today.left.length) faults.push(`seed ${seed}: Today asks about ${JSON.stringify([today.clashes, today.left])}; ${story.join('; ')}`);
		}
	}
	expect(faults).toEqual([]);
}, 60_000);
