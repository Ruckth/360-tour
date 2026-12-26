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
	expect(page.map(({ bookingId, messages }) => [bookingId === bad, messages?.length])).toEqual([[true, undefined], [false, 3]]);
	expect((await admin.query(desk.forSubject, { subjectType: 'stay', subjectId: bad, seenOn }))!.coming).toBeNull();
	await until(at(1, '12:00'));
	expect(mails().map((mail) => String(mail.to)).sort()).toEqual(['leaving@example.com', 'next@example.com', 'next@example.com']);
	expect(new Set(logged.mock.calls.map(([line]) => String(line)))).toEqual(new Set([JSON.stringify({ event: 'notification_stay_failed', id: bad })]));
});
