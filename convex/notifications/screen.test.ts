// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api, internal } from '../_generated/api';
import { MESSAGE_LANGUAGES } from '../shared/guestProfileOptions';
import { APPOINTMENT_MESSAGES, STAY_MESSAGES } from '../shared/notifications/types';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';

/** What the settings screen relies on: its own reads, and that moving the two "days" settings there changes nothing. */

beforeEach(openResort);
afterEach(closeResort);

const { admin: desk, settings: owner } = api.notifications;
const firstPage = { numItems: 20, cursor: null };
const arrivalDays = (n: number) => config({ before: { on: true, times: [{ n, unit: 'day', at: '09:00' }] } });

describe('the days of today’s emails', () => {
	it('still drive the emails while sending is off, whatever the message settings say', async () => {
		const { admin, book, villa, t } = await resort();
		await book({ status: 'confirmed', checkIn: day(2), checkOut: day(4), nights: 2 });
		await book({ propertyId: await villa('later'), status: 'confirmed', checkIn: day(5), checkOut: day(7), nights: 2 });
		await admin.mutation(owner.save, { expectedRevision: 0, config: arrivalDays(10) });
		const queue = () => t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival' as const });
		// Three days ahead, as booking rules say: the nearer stay only.
		expect(await queue()).toBe(1);
		await admin.mutation(api.settings.settings.update, { bookingRules: { preArrivalDaysBefore: 5 } });
		expect(await queue()).toBe(1);
	});

	it('a message the owner never changed follows them, so Start says what today’s email would', async () => {
		const { admin } = await resort();
		const others: Partial<ReturnType<typeof config>['messages']> = { ...config().messages };
		delete others.before;
		await admin.mutation(owner.save, { expectedRevision: 0, config: { ...config(), messages: others } });
		await admin.mutation(api.settings.settings.update, { bookingRules: { preArrivalDaysBefore: 6 } });
		expect((await admin.query(owner.get, {})).config.messages.before.times).toEqual([expect.objectContaining({ n: 6 })]);
	});
});

describe('preview', () => {
	it('shows every message in every language with an invented guest and no link to open', async () => {
		const { admin, t } = await resort();
		await t.run((ctx) => ctx.db.insert('services', {
			slug: 'massage', name: 'Sample massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 0, price: 150_000,
			currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1,
		}));
		for (const message of [...STAY_MESSAGES, ...APPOINTMENT_MESSAGES]) for (const locale of MESSAGE_LANGUAGES) {
			const shown = (await admin.query(desk.preview, { message, locale }))!;
			expect(shown.subject, `${message} ${locale}`).not.toBe('');
			expect(JSON.stringify(shown.blocks)).not.toContain('href');
		}
		expect(JSON.stringify(await admin.query(desk.preview, { message: 'before', locale: 'en' }))).toContain('Sample Guest');
	});

	it('is for the team only', async () => {
		const { t, staff } = await resort();
		await expect((await staff('cashier')).query(desk.preview, { message: 'before', locale: 'en' })).rejects.toThrow('Not authorized');
		await expect(t.query(desk.preview, { message: 'before', locale: 'en' })).rejects.toThrow();
	});
});

describe('who a change touches', () => {
	it('lists what settings not saved yet would send, without saving them; nothing for settings that could not be saved', async () => {
		const { admin, book, settings } = await resort({});
		await book({ status: 'confirmed', checkIn: day(8), checkOut: day(9), nights: 1 });
		const times = async (draft?: ReturnType<typeof config>) => (await admin.query(desk.upcoming, { about: 'arrival', paginationOpts: firstPage, seenOn: day(0), ...(draft ? { draft } : {}) }))
			.page.flatMap((row) => 'messages' in row ? row.messages.filter((item) => item.message === 'before').map((item) => item.at) : []);
		expect(await times()).toEqual([at(5, '09:00')]);
		expect(await times(arrivalDays(2))).toEqual([at(6, '09:00')]);
		expect(await times(arrivalDays(99))).toEqual([]);
		expect((await settings()).config.messages.before?.times?.[0].n).toBe(3);
	});
});
