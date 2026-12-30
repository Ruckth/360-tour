// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { at, spa } from '../testing/appointments.test-support';
import { closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';

/**
 * A thank-you or review request looks back. It goes only for a stay or visit that ended after its message was
 * started, and only to a guest who came.
 */
beforeEach(openResort);
afterEach(closeResort);

/** A stay of one night that ends on this day, with its own address so the mails tell who got one. */
const ending = (days: number, name: string, fields: Partial<Doc<'bookings'>> = {}): Partial<Doc<'bookings'>> => ({
	status: 'confirmed', paymentStatus: 'paid', checkIn: day(days - 1), checkOut: day(days), nights: 1,
	guestEmail: `${name}@example.com`, stayStatus: 'checked_out', ...fields,
});

const STAYS = [
	ending(-3, 'last-week'),
	ending(-3, 'last-week-never-came', { stayStatus: undefined }),
	ending(0, 'today'),
	ending(0, 'today-never-came', { stayStatus: undefined }),
	ending(8, 'next-week'),
	ending(8, 'next-week-still-here', { stayStatus: 'checked_in' }),
	ending(8, 'next-week-never-came', { stayStatus: undefined }),
	ending(8, 'next-week-cancelled', { status: 'cancelled', stayStatus: undefined }),
	ending(8, 'next-week-no-show', { status: 'cancelled', noShow: true, stayStatus: undefined }),
];
const CAME_AFTER = ['next-week-still-here@example.com', 'next-week@example.com', 'today@example.com'];

describe.each([
	['the email keys alone: the daily review request', undefined],
	['the keys and Start: the thank-you of the engine', {}],
])('%s', (_name, row) => {
	it('goes only for a stay that ended after it started, to a guest who came', async () => {
		// Keys set, or Start pressed, at eight in the morning, before anyone leaves.
		vi.setSystemTime(at(0, '08:00'));
		const { book, until, mails } = await resort(row && { since: at(0, '08:00') });
		for (const stay of STAYS) await book(stay);
		await until(at(12, '12:00'), [8, 9, 10, 18]);
		expect(mails().filter((mail) => mail.subject === 'Thank you for staying at Villa Sample').map((mail) => String(mail.to)).sort()).toEqual(CAME_AFTER);
	});
});

const thanksOn = { n: 1, unit: 'day' as const, at: '10:00' };
const THANKS = 'Thank you for your visit';

it('a visit that ended before Start gets no thank-you; one after it does, and a guest who never came none', async () => {
	const { desk, until, mails, t, settle } = await spa({ since: at(1, '18:00'), config: config({ thanks: { on: true, times: [thanksOn] } }) });
	const visit = async (days: number, name: string, status: 'completed' | 'booked' | 'no_show') => {
		const id = await desk(days, '14:00', { guestEmail: `${name}@example.com`, guestPhone: `+668100${name.length}0${days}` });
		await t.run((ctx) => ctx.db.patch(id, { status }));
		await settle();
	};
	await visit(1, 'before-start', 'completed');
	await visit(2, 'after-start', 'completed');
	await visit(3, 'not-marked', 'booked');
	await visit(4, 'absent', 'no_show');
	await until(at(7, '12:00'), [9, 10, 11]);
	expect(mails().filter((mail) => mail.subject === THANKS).map((mail) => String(mail.to))).toEqual(['after-start@example.com']);
});

it('turning the thank-you on sends none for a visit that was over by then', async () => {
	const { desk, until, mails, t, admin, settle, settings } = await spa({});
	const early = await desk(1, '14:00', { guestEmail: 'early@example.com' });
	const later = await desk(3, '14:00', { guestEmail: 'later@example.com', guestPhone: '+66810000002' });
	await t.run(async (ctx) => { for (const id of [early, later]) await ctx.db.patch(id, { status: 'completed' }); });
	await until(at(2, '09:00'), [9]);
	const { revision, config: saved } = await settings();
	await admin.mutation(api.notifications.settings.save, {
		expectedRevision: revision, config: { ...saved, messages: { ...saved.messages, thanks: { on: true, times: saved.messages.thanks?.times ?? [thanksOn] } } },
	});
	await settle();
	await until(at(6, '12:00'), [9, 10, 11]);
	expect(mails().filter((mail) => mail.subject === THANKS).map((mail) => String(mail.to))).toEqual(['later@example.com']);
});
