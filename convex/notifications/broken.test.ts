// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { at, closeResort, day, openResort, resort } from '../testing/notifications.test-support';
import * as visits from '../visits/model';

/** One broken booking among many: everyone else still gets their messages, and staff can see it. */
const { broken } = vi.hoisted(() => ({ broken: new Set<string>() }));
vi.mock('../visits/model', async (load) => {
	const real = await load<typeof visits>();
	return { ...real, stayRideRows: async (...[ctx, bookingId]: Parameters<typeof real.stayRideRows>) => {
		if (broken.has(bookingId)) throw new Error('Private words of a guest');
		return await real.stayRideRows(ctx, bookingId);
	} };
});

beforeEach(openResort);
afterEach(() => { closeResort(); broken.clear(); vi.restoreAllMocks(); });

const { admin: desk } = api.notifications;
const seenOn = day(0), firstPage = { numItems: 20, cursor: null };
const breakIt = (bookingId: Id<'bookings'>) => { broken.add(bookingId); };

it('one stay that can’t be read holds up nobody else; the log has its id and a code, and staff see that it has none', async () => {
	const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
	const { admin, book, villa, until, mails } = await resort({});
	const to = async (name: string) => ({ propertyId: await villa(name), guestEmail: `${name}@example.com`, guestPhone: '', status: 'confirmed' as const, guestLocale: 'th' as const });
	const bad = await book({ ...await to('broken'), checkIn: day(4), checkOut: day(6), nights: 2 });
	await book({ ...await to('next'), checkIn: day(4), checkOut: day(7), nights: 3 });
	await book({ ...await to('leaving'), checkIn: day(-2), checkOut: day(1), nights: 3, createdAt: at(-9, '10:00') });
	breakIt(bad);
	const { page } = await admin.query(desk.upcoming, { about: 'arrival', paginationOpts: firstPage, seenOn });
	expect(page.map((row) => ['bookingId' in row && row.bookingId === bad, row.messages?.length])).toEqual([[true, undefined], [false, 3]]);
	expect((await admin.query(desk.forSubject, { subjectType: 'stay', subjectId: bad, seenOn }))!.coming).toBeNull();
	await until(at(1, '12:00'));
	expect(mails().map((mail) => String(mail.to)).sort()).toEqual(['leaving@example.com', 'next@example.com', 'next@example.com']);
	expect(new Set(logged.mock.calls.map(([line]) => String(line)))).toEqual(new Set([JSON.stringify({ event: 'notification_stay_failed', id: bad })]));
});

/** The scheduler's failed steps are what these tests are about. */
const quietly = () => { vi.spyOn(console, 'error').mockImplementation(() => undefined); };
type World = Awaited<ReturnType<typeof resort>>;
const problems = async ({ admin }: World) => await admin.query(desk.problems, { seenOn });
/** Ten minutes at a time, as the crons do it. */
const pass = async ({ tick }: World, minutes: number) => { for (let left = minutes; left > 0; left -= 10) { vi.advanceTimersByTime(600_000); await tick(); } };

it('a confirmation that can’t be written is on the staff’s list within the hour, and goes once the booking is right', async () => {
	quietly();
	const world = await resort({}), stay = await world.book();
	breakIt(stay);
	await world.confirm(stay);
	expect(await problems(world)).toMatchObject({ failed: [], stuck: [], held: [] });
	await pass(world, 60);
	expect(await problems(world)).toMatchObject({ failed: [], stuck: [{ message: 'confirmed', bookingId: stay, state: 'due', guestName: 'Sample Guest', phone: '+66810000001', contactAt: null }] });
	broken.clear();
	await pass(world, 10);
	expect([world.sent(), await world.states()]).toEqual([['0 13:10 Your stay at Villa Sample is confirmed'], ['confirmed sent email:sent']]);
	expect((await problems(world)).stuck).toEqual([]);
});

it('a stuck message leaves the list when staff told the guest, and does not go afterwards', async () => {
	quietly();
	const world = await resort({}), stay = await world.book();
	breakIt(stay);
	await world.confirm(stay);
	await pass(world, 60);
	const [{ id }] = (await problems(world)).stuck;
	await world.admin.mutation(desk.contacted, { id });
	broken.clear();
	await pass(world, 60);
	expect([(await problems(world)).stuck, world.sent(), await world.states()]).toEqual([[], [], ['confirmed failed']]);
});

it('one that was due and never went in time ends on the list, with when to contact them; one nobody has to call says why', async () => {
	quietly();
	const world = await resort({}), { book, until, states, jobs, admin } = world;
	// Asleep in London at two, but by then they are here.
	const stay = await book({ status: 'confirmed', checkIn: day(5), checkOut: day(7), nights: 2, guestTimeZone: 'Europe/London' });
	await until(at(2, '08:00'));
	breakIt(stay);
	await until(at(7, '12:00'), [8, 9, 11, 14, 18]);
	expect(await states()).toEqual(['trip sent email:sent', 'before skipped other_goes', 'arrive failed too_late', 'leave skipped too_late']);
	// The arrival message took the place of "coming up", so staff are asked in its name.
	const arrive = (await jobs()).find(({ message }) => message === 'arrive')!;
	expect(arrive.contactAt).toBe(at(5, '14:00'));
	const view = (await admin.query(desk.forSubject, { subjectType: 'stay', subjectId: stay, seenOn: day(7) }))!;
	expect(view.messages.map(({ message, reason, instead }) => [message, reason, instead])).toEqual([['trip', null, null], ['before', 'other_goes', 'arrive'], ['arrive', 'too_late', null], ['leave', 'too_late', null]]);
	// Not for someone who cancelled meanwhile.
	const gone = await book({ status: 'confirmed', propertyId: await world.villa('gone'), guestEmail: 'gone@example.com', guestPhone: '', checkIn: day(9), checkOut: day(11), nights: 2 });
	breakIt(gone);
	await until(at(7, '19:00'), [18]);
	await world.t.run((ctx) => ctx.db.patch(gone, { status: 'cancelled' }));
	await until(at(9, '20:00'), [18, 19]);
	expect((await jobs()).filter((job) => job.subjectId === gone).map(({ message, state, reason }) => [message, state, reason])).toEqual([['before', 'skipped', 'cancelled']]);
	vi.setSystemTime(at(5, '20:00'));
	expect((await problems(world)).failed).toMatchObject([{ message: 'arrive', bookingId: stay, reason: 'too_late', contactAt: at(5, '14:00') }]);
});
