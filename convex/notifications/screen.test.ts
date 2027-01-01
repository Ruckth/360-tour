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

	it('a save takes the days as they are then for a message the screen left out', async () => {
		const { admin } = await resort();
		const others: Partial<ReturnType<typeof config>['messages']> = { ...config().messages };
		delete others.before;
		await admin.mutation(api.settings.settings.update, { bookingRules: { preArrivalDaysBefore: 6 } });
		await admin.mutation(owner.save, { expectedRevision: 0, config: { ...config(), messages: others } });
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
			// LINE is plain text: what the button opens stands in it as an address, as the guest gets it.
			expect(shown.line, `${message} ${locale}`).toContain(shown.subject);
			if ((STAY_MESSAGES as readonly string[]).includes(message)) expect(shown.line, `${message} ${locale}`).toContain('/trip/sample');
			if (message !== 'receipt' && ['en', 'de', 'fr', 'th'].includes(locale)) {
				expect(shown.whatsapp?.footer, `${message} ${locale}`).toBeTruthy();
				expect(shown.whatsapp?.body, `${message} ${locale}`).not.toContain('{{');
				expect(shown.whatsapp?.body, `${message} ${locale}`).toContain((STAY_MESSAGES as readonly string[]).includes(message) ? 'Sample Guest' : 'Sample');
			} else expect(shown.whatsapp, `${message} ${locale}`).toBeNull();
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
			.page.flatMap((row) => 'messages' in row && row.messages ? row.messages.filter((item) => item.message === 'before').map((item) => item.at) : []);
		expect(await times()).toEqual([at(5, '09:00')]);
		expect(await times(arrivalDays(2))).toEqual([at(6, '09:00')]);
		expect(await times(arrivalDays(99))).toEqual([]);
		expect((await settings()).config.messages.before?.times?.[0].n).toBe(3);
	});
});

describe('what the screen is told', () => {
	it('gives each guest a key that is never their phone or email, one per customer or booking', async () => {
		const { admin, book, villa } = await resort({});
		await book({ status: 'confirmed', checkIn: day(8), checkOut: day(9), nights: 1 });
		await book({ propertyId: await villa('other'), status: 'confirmed', checkIn: day(8), checkOut: day(9), nights: 1 });
		const rows = (await admin.query(desk.upcoming, { about: 'arrival', paginationOpts: firstPage, seenOn: day(0) })).page;
		const keys = rows.map((row) => 'person' in row ? row.person : '');
		expect(new Set(keys).size).toBe(2);
		for (const key of keys) expect(key).not.toMatch(/@|\+66/);
	});

	it('counts a draft with the ids its new times would get, keeping those it has', async () => {
		const { admin, book, settings } = await resort({});
		await book({ status: 'confirmed', checkIn: day(8), checkOut: day(9), nights: 1 });
		const draft = (await settings()).config;
		draft.messages.before!.times = [...draft.messages.before!.times!, { n: 2, unit: 'day', at: '12:00' } as never];
		const page = (await admin.query(desk.upcoming, { about: 'arrival', paginationOpts: firstPage, seenOn: day(0), draft })).page;
		expect(page.flatMap((row) => 'messages' in row ? row.messages?.filter((item) => item.message === 'before') ?? [] : [])).toHaveLength(2);
	});

	it('says whether the person sees bookings, and which apps report arrival', async () => {
		const { admin } = await resort();
		const got = await admin.query(owner.get, {});
		expect([got.desk, got.apps.find((app) => app.id === 'email')?.tells]).toEqual([true, false]);
	});

	it('does not offer the email again for a message staff told the guest about themselves', async () => {
		const { admin, book, t } = await resort({});
		const bookingId = await book({ status: 'confirmed', checkIn: day(8), checkOut: day(9), nights: 1 });
		const id = await t.run(async (ctx) => {
			const jobId = await ctx.db.insert('notificationJobs', {
				key: 'k', message: 'before', audience: 'guest', subjectType: 'stay', subjectId: bookingId, version: 'v', person: 'p', locale: 'en',
				due: 1, state: 'failed', tries: [], nextAt: 1, contactAt: 1, createdAt: 1,
			});
			await ctx.db.insert('guestEmailDeliveries', {
				kind: 'notification', jobId, message: 'before', sourceId: bookingId, key: 'k', recipient: 'guest@example.com', state: 'failed',
				attempts: 4, sendKey: 'k', locale: 'en', nextAt: 1, createdAt: 1, audit: [],
			} as never);
			return jobId;
		});
		const offered = () => admin.query(api.bookings.guestEmailDelivery.failed, { seenOn: day(0) });
		expect(await offered()).toHaveLength(1);
		await admin.mutation(desk.contacted, { id });
		expect(await offered()).toHaveLength(0);
	});
});
