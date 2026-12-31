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
/** A site that drops its own guest opens the nights there at once. When the guest has a booking here, it hears that from us after a doubted read (6 h). */
const DROPPED = 7;
const SEEDS = 3;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-05T05:00:00Z') }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const nightsOf = (ranges: readonly Range[]) => ranges.flatMap(range => stayDates(range.start, range.end));
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
/** `id`: its reservation, which stays the same when the site moves it. */
type SiteGuest = Range & { id?: string };
type SiteName = 'airbnb' | 'booking_com' | 'agoda';

/** `before`: the calendars and nights are as the version before this release stored them, and all sites read the first link. */
async function setup(before = false) {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'garden', name: 'Garden', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40,
		images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
	}));
	const calendars = new Map<string, string>();
	vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(calendars.get(url), { status: 200 })));
	const firstLink = new Set<SiteName>(), stored: (() => Promise<void>)[] = [];
	const token = await admin.mutation(api.bookings.calendar.ical.rotateExportToken, { propertyId });

	/** `late`: hours until a site shows what it read. */
	async function site(name: SiteName, joins: boolean, late: number) {
		const url = `https://${name.replace('_', '-')}.example.com/calendar.ics`, guests: SiteGuest[] = [], toldOwn: string[] = [];
		/** Its guests' nights when we last read its calendar. */
		let seen = new Set<string>();
		const read: { shown: number; told: Range[] }[] = [];
		let told: Range[] = [];
		const closed = () => new Set(nightsOf([...guests, ...told]));
		const publish = () => {
			while (read.length && read[0].shown <= Date.now()) told = read.shift()!.told;
			const own = new Set(nightsOf(guests)), free = (range: Range) => stayDates(range.start, range.end).filter(night => !own.has(night));
			// Each entry it heard apart, or all of it joined.
			const rest = joins ? nightRuns(told.flatMap(free)) : told.flatMap(range => nightRuns(free(range)));
			// Airbnb names its reservations.
			calendars.set(url, name === 'airbnb'
				? airbnb(...guests.map(stay => airbnbReserved(stay.start, stay.end, stay.id ?? `G${stay.start}`)), ...rest.map(stay => airbnbClosed(stay.start, stay.end, `c${stay.start}${stay.end}`)))
				: bookingCom(...(joins ? nightRuns([...closed()]) : [...guests, ...rest]).map(stay => bookingClosed(stay.start, stay.end, `${stay.start}${stay.end}`))));
		};
		const readsUs = async () => {
			const response = await handleIcalExport({ runQuery: t.query as never, runMutation: t.mutation as never }, new Request(`https://own.example/ical/export?token=${token}${firstLink.has(name) ? '' : `&for=${name}`}`));
			const iso = (day: string) => `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;
			const now = { shown: Date.now() + late * HOUR, told: [...(await response.text()).matchAll(/DTSTART;VALUE=DATE:(\d{8})\r\nDTEND;VALUE=DATE:(\d{8})/g)].map(match => ({ start: iso(match[1]), end: iso(match[2]) })) };
			read.push(now);
			const heard = new Set(nightsOf(now.told));
			toldOwn.push(...nightsOf(guests).filter(night => seen.has(night) && heard.has(night)));
			publish();
		};
		publish();
		if (before) {
			firstLink.add(name);
			stored.push(async () => { await readsUs(); await t.run(async ctx => {
				const icalSourceId = await ctx.db.insert('icalSources', { propertyId, platform: name, icalUrl: url, lastSyncedAt: Date.now() - HOUR });
				for (const date of closed()) await ctx.db.insert('availability', { propertyId, date, status: 'blocked', source: name, icalSourceId });
				for (const read of await ctx.db.query('icalLinkReads').collect()) await ctx.db.delete(read._id);
			}); });
		} else await admin.mutation(api.bookings.calendar.ical.addSource, { propertyId, platform: name, icalUrl: url });
		return { name, guests, closed, publish, readsUs, toldOwn, wasRead: () => { seen = new Set(nightsOf(guests)); } };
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
	const today = () => admin.query(api.bookings.calendar.siteStays.today, {});
	/** Hours go by: we read every hour, each site reads us every three. */
	const pass = async (hours: number, sites: readonly Awaited<ReturnType<typeof site>>[], each?: () => Promise<void>) => {
		for (let hour = 0; hour < hours; hour++) {
			vi.setSystemTime(Date.now() + HOUR);
			for (const one of sites) one.publish();
			await readAll();
			for (const one of sites) one.wasRead();
			if (Math.floor(Date.now() / HOUR) % 3 === 0) for (const one of sites) await one.readsUs();
			await each?.();
		}
	};
	/** Staff add the guests of these sites whose stays have none yet, with the dates they read on the site. */
	const addGuests = async (sites: readonly Awaited<ReturnType<typeof site>>[], picks: () => boolean) => {
		let added = 0;
		for (const stay of await t.run(ctx => ctx.db.query('icalStays').collect())) for (const guest of sites.find(one => one.name === stay.site)!.guests) {
			const free = (await admin.query(api.bookings.calendar.siteStays.get, { stayId: stay._id }))?.free;
			if (!free || guest.start < free.start || guest.end > free.end || (stay.site === 'airbnb' && guest.end !== free.end) || !picks()) continue;
			await admin.mutation(api.bookings.calendar.siteGuests.addGuest, { stayId: stay._id, checkIn: guest.start, checkOut: guest.end, guestName: `Guest ${guest.start}`, guests: 2, idempotencyKey: `add ${stay._id} ${guest.start} ${Date.now()}` });
			added++;
		}
		return added;
	};
	/** The guests staff added, as the bookings stand. */
	const siteGuests = async () => (await t.run(ctx => ctx.db.query('bookings').collect())).filter(row => row.siteStay && row.status !== 'cancelled');
	const answer = async (bookingId: Id<'bookings'>, said: 'move' | 'keep' | 'cancel', expectedRevision: number) => await admin.mutation(api.bookings.calendar.siteGuests.answer, { bookingId, answer: said, expectedRevision });
	const release = async () => { for (const store of stored) await store(); };
	return { site, readAll, website, book, cancel, admin, today, pass, release, firstLink, addGuests, siteGuests, answer };
}

it.each([
	['all list guests apart', { booking: false, agoda: false }], ['one joins neighbours', { booking: true, agoda: false }], ['two join them', { booking: true, agoda: true }],
	['a mix that shows news hours late', { booking: true, agoda: false, late: 5 }], ['a mix that sells the same nights twice', { booking: false, agoda: true, twice: true }],
	['staff add the guests, all listed apart', { booking: false, agoda: false, add: true }], ['staff add the guests, two sites join neighbours', { booking: true, agoda: true, add: true }],
	['staff add the guests, news comes hours late', { booking: true, agoda: false, late: 5, add: true }],
] as [string, { booking: boolean; agoda: boolean; late?: number; twice?: boolean; add?: boolean }][])('no sold night is open anywhere, and none stays closed for nobody: %s', async (_name, { booking, agoda, late = 0, twice = false, add = false }) => {
	const faults: string[] = [];
	let guestsAdded = 0;
	for (let seed = 1; seed <= SEEDS && !faults.length; seed++) {
		vi.setSystemTime(new Date('2030-01-05T05:00:00Z'));
		const next = random(seed * 7919), { site, website, book, cancel, admin, pass: play, addGuests, siteGuests, answer, today } = await setup();
		const sites = [await site('airbnb', true, late), await site('booking_com', booking, late), await site('agoda', agoda, late)];
		const ours: { id: Id<'bookings'>; stay: Range }[] = [], story: string[] = [];
		/** Two guests for one night: staff must solve that, and open it by hand if both leave. */
		const double = new Set<string>();
		/** Since when a night is sold, or free, without a break. */
		const dropped = new Map<string, number>();
		const drops = (name: string, guest: Range) => { if (add) for (const night of stayDates(guest.start, guest.end)) dropped.set(`${name} ${night}`, Date.now()); };
		const soldFor = new Map<string, number>(), freeFor = new Map<string, number>();
		const pass = (hours: number) => play(hours, sites, async () => {
				if (faults.length) return;
				const sold = new Set([...nightsOf(ours.map(item => item.stay)), ...sites.flatMap(one => nightsOf(one.guests)), ...(add ? (await siteGuests()).flatMap(row => stayDates(row.checkIn, row.checkOut)) : [])]);
				for (const one of sites) if (!twice && one.toldOwn.length) faults.push(`seed ${seed}: ${one.name} was told its own ${one.toldOwn.join()} by us; ${story.join('; ')}`);
				const here = await website();
				for (const night of new Set([...sold, ...soldFor.keys(), ...freeFor.keys()])) {
					const [now, not] = sold.has(night) ? [soldFor, freeFor] : [freeFor, soldFor];
					not.delete(night);
					now.set(night, (now.get(night) ?? 0) + 1);
					const open = [...(here.has(night) ? [] : ['website']), ...sites.filter(one => !one.closed().has(night) && !(sold.has(night) && Date.now() - (dropped.get(`${one.name} ${night}`) ?? 0) < (HEARD + late + DROPPED) * HOUR)).map(one => one.name)];
					if (sold.has(night) && now.get(night)! >= HEARD + late && open.length) faults.push(`seed ${seed}: ${night} is sold but open on ${open}; ${story.join('; ')}`);
					if (!sold.has(night) && !double.has(night) && now.get(night)! >= FREE_AGAIN + 2 * late && open.length < 4) faults.push(`seed ${seed}: nobody has ${night} but only ${open} open; ${story.join('; ')}`);
				}
		});
		await pass(3);
		for (let step = 0; step < 9 && !faults.length; step++) {
			const from = Math.floor(next() * 14), stay = { start: addDays('2030-02-01', from), end: addDays('2030-02-01', from + 1 + Math.floor(next() * 4)) };
			const taken = await website(), who = Math.floor(next() * 4), cancels = next() < 0.4, one = sites[who];
			if (add) {
				for (const item of (await today()).asked) {
					const said = item.ask === 'moved' ? (next() < 0.6 ? 'move' : 'keep') : next() < 0.6 ? 'cancel' : 'keep';
					// A booking of ours may be on the new dates by now; staff then keep the old ones.
					await answer(item.bookingId, said, item.revision).catch(() => answer(item.bookingId, 'keep', item.revision));
					story.push(`${item.name} ${item.ask}: ${said}`);
				}
				const added = await addGuests(sites, () => next() < 0.7);
				if (added) { guestsAdded += added; story.push(`${added} added`); }
			}
			const moves = add && one?.guests.length && next() < 0.3 ? one.guests[0] : undefined;
			if (one && moves && !one.closed().has(moves.end)) { story.push(`${one.name} moves ${moves.start}/${moves.end} a day on`); drops(one.name, moves); one.guests[0] = { ...moves, start: addDays(moves.start), end: addDays(moves.end) }; one.publish(); }
			else if (one && cancels && one.guests.length) { const gone = one.guests.shift()!; drops(one.name, gone); story.push(`${one.name} cancels ${gone.start}`); one.publish(); }
			else if (one && !stayDates(stay.start, stay.end).some(night => one.closed().has(night))) { one.guests.push(add ? { ...stay, id: `HM${seed}X${step}` } : stay); one.publish(); story.push(`${one.name} ${stay.start}/${stay.end}`);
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
	if (add) expect(guestsAdded).toBeGreaterThan(5);
}, 60_000);

const FEB = (start: number, end: number): Range => ({ start: `2030-02-${start}`, end: `2030-02-${end}` });

it.each([['airbnb', 'booking_com'], ['agoda', 'booking_com']] as const)('one stay of ours from before the release opens again on %s and %s after we cancel', async (first, second) => {
	const { site, website, book, cancel, today, pass, release, firstLink } = await setup(true);
	const sites = [await site(first, false, 0), await site(second, false, 0)];
	const stay = await book(FEB(10, 13));
	await release();
	await pass(12, sites);
	// Staff paste the new links, one site after the other.
	firstLink.delete(first);
	await pass(12, sites);
	firstLink.delete(second);
	await pass(12, sites);
	// Nobody can tell a single stay from a guest there on the same dates, so staff are asked.
	expect((await today()).clashes.length).toBeGreaterThan(0);
	await cancel(stay);
	await pass(24, sites);
	expect([...await website()]).toEqual([]);
	expect(sites.flatMap(one => [...one.closed()])).toEqual([]);
	expect(await today()).toMatchObject({ clashes: [], left: [] });
});

it('"Guest is there" closes the nights on the site that dropped the stay too', async () => {
	const { site, website, admin, today, pass } = await setup();
	const sites = [await site('airbnb', false, 0), await site('booking_com', true, 0)];
	sites[0].guests.push({ start: '2030-01-05', end: '2030-01-10' });
	await pass(8, sites);
	sites[0].guests.pop();
	await pass(10, sites);
	const [left] = (await today()).left;
	expect(left).toMatchObject({ site: 'airbnb', keeps: 'tonight' });
	await admin.mutation(api.bookings.calendar.siteStays.guestStays, { stayId: left.id, reason: 'Airbnb guest' });
	await pass(8, sites);
	const day = new Date(Date.now() + 7 * HOUR).toISOString().slice(0, 10), rest = stayDates(day, '2030-01-10');
	for (const one of sites) expect([...one.closed()]).toEqual(expect.arrayContaining(rest));
	expect([...await website()]).toEqual(expect.arrayContaining(rest));
	expect(await today()).toMatchObject({ clashes: [], left: [], news: [] });
	// And they open by themselves after check-out.
	await pass(24 * 5, sites);
	expect(sites.flatMap(one => [...one.closed()].filter(night => night >= '2030-01-10'))).toEqual([]);
});

it.each([['inside', FEB(11, 12)], ['longer', FEB(11, 15)]])('a night really sold twice stays on Today when a late site joins it with ours: %s', async (_name, guest) => {
	const { site, today, pass } = await setup();
	const sites = [await site('airbnb', false, 0), await site('booking_com', true, 3)];
	await pass(6, sites);
	// Both in the same hour: neither can know of the other.
	sites[0].guests.push(FEB(10, 13));
	sites[0].publish();
	await pass(3, sites, async () => { if (!sites[1].guests.length && (await today()).news.length) sites[1].guests.push(guest); });
	let warned = 0;
	await pass(30, sites, async () => {
		const { clashes } = await today();
		if (warned) expect(clashes.length).toBeGreaterThan(0);
		if (clashes.length) warned++;
	});
	expect(warned).toBeGreaterThan(20);
});

it.each([[3, 2], [6, 2]])('never says sold twice because a site is %s h late in showing our next stay, booked %s h later', async (late, hours) => {
	const { site, today, pass, book } = await setup();
	const sites = [await site('airbnb', false, 0), await site('booking_com', false, late)];
	await pass(6, sites);
	sites[0].guests.push(FEB(12, 14));
	await pass(hours, sites);
	await book(FEB(14, 15));
	await pass(30, sites);
	expect((await today()).clashes).toEqual([]);
});
