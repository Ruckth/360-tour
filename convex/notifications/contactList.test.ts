// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { guestMarks } from '../shared/notifications/appointment';
import { spa } from '../testing/appointments.test-support';
import { at, closeResort, config, day, HOUR, openResort, resort } from '../testing/notifications.test-support';

beforeEach(openResort);
afterEach(closeResort);

const { admin: desk, settings: owner } = api.notifications;
const seenOn = day(0);

/** An ended message as the engine leaves it: `contactAt` when somebody has to contact the guest. */
const failedJob = (stay: Id<'bookings'>, i: number, fields: Partial<Doc<'notificationJobs'>> = {}) => ({
	key: `confirmed:stay:${stay}:${i}:x`, message: 'confirmed' as const, audience: 'guest' as const, subjectType: 'stay' as const, subjectId: stay, version: day(10), person: 'x', locale: 'en' as const,
	due: at(0, '12:00'), state: 'failed' as const, tries: [], nextAt: at(5, '12:00'), createdAt: at(0, '12:00'), ...fields,
});

describe('the guests to contact', () => {
	const failedList = async (world: Pick<Awaited<ReturnType<typeof resort>>, 'admin'>) => await world.admin.query(desk.problems, { seenOn });

	it('holds a guest whose massage moved behind any number of refused thank-you emails', async () => {
		const world = await spa({ config: config() });
		const { t, provider, desk: bookAtDesk, move, gathered } = world;
		const id = await bookAtDesk(2, '14:00');
		await gathered();
		provider.does = 'refuse';
		await move(id, 2, '16:00');
		await gathered();
		await t.run(async (ctx) => {
			for (let i = 0; i < 110; i++) await ctx.db.insert('notificationJobs', {
				...failedJob('' as Id<'bookings'>, i), key: `thanks:appointment:${id}:${i}:x`, message: 'thanks', subjectType: 'appointment', subjectId: id, nextAt: at(1, '00:00') + i,
			});
		});
		const { failed, more } = await failedList(world);
		expect([failed.map((row) => [row.message, row.guestName]), more.failed]).toEqual([[['moved', 'Sample Guest']], false]);
	});

	it('lists the soonest first when there are more than a page, and says so; who was contacted, whose time is over and what is deleted leave', async () => {
		const world = await resort({});
		const { t, admin } = world;
		const stay = await world.book({ status: 'confirmed' });
		const ids = await t.run(async (ctx) => {
			const made = [];
			// Written latest first, so the order comes from the time to call.
			for (let i = 59; i >= 0; i--) made.unshift(await ctx.db.insert('notificationJobs', failedJob(stay, i, { contactAt: at(0, '13:00') + i * 60_000 })));
			return made;
		});
		const times = async () => { const { failed, more } = await failedList(world); return [failed.map((row) => (row.contactAt! - at(0, '13:00')) / 60_000), more.failed]; };
		const from = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => first + i);
		expect(await times()).toEqual([from(0, 49), true]);
		await admin.mutation(desk.contacted, { id: ids[0]! });
		// Its time in the list is over: it takes no place on the page.
		await t.run((ctx) => ctx.db.patch(ids[1]!, { nextAt: Date.now() }));
		await t.run((ctx) => ctx.db.delete(ids[2]!));
		expect(await times()).toEqual([from(3, 52), true]);
		await t.run(async (ctx) => { for (const id of ids.slice(3, 13)) await ctx.db.patch(id, { nextAt: Date.now() }); });
		expect(await times()).toEqual([from(13, 59), false]);
		vi.advanceTimersByTime(6 * 24 * HOUR);
		expect(await times()).toEqual([[], false]);
	});

	it('looks past bookings cancelled since, so they hide nobody', async () => {
		const world = await resort({});
		const { t } = world;
		const gone = await world.book({ status: 'cancelled' }), stay = await world.book({ status: 'confirmed', guestName: 'Waiting Guest' });
		await t.run(async (ctx) => {
			for (let i = 0; i < 80; i++) await ctx.db.insert('notificationJobs', failedJob(gone, i, { contactAt: at(0, '13:00') }));
			await ctx.db.insert('notificationJobs', failedJob(stay, 0, { contactAt: at(0, '14:00') }));
		});
		const { failed, more } = await failedList(world);
		expect([failed.map((row) => row.guestName), more.failed]).toEqual([['Waiting Guest'], false]);
	});

	it('is read within one call’s limits with every list full of messages for two appointments each', { timeout: 240_000 }, async () => {
		const world = await spa({ config: config() }, { limits: true });
		const { t, desk: bookAtDesk } = world;
		const first = await bookAtDesk(2, '14:00');
		const { _id, _creationTime, ...copy } = (await t.run((ctx) => ctx.db.get(first)))!;
		expect([_id, typeof _creationTime]).toEqual([first, 'number']);
		for (const [list, state] of [[0, 'failed'], [1, 'stuck'], [2, 'held'], [3, 'unsure']] as const) {
			for (let from = 0; from < 60; from += 20) await t.run(async (ctx) => {
				for (let i = from; i < from + 20; i++) {
					const guestPhone = `+6681000${list}${String(i).padStart(3, '0')}`, guestEmail = `guest-${list}-${i}@example.com`;
					const pair = [];
					for (const later of [0, 1]) {
						const start = at(3 + list, '10:00') + (i * 2 + later) * 60_000;
						const id = await ctx.db.insert('appointments', { ...copy, guestPhone, guestEmail, start, end: start + HOUR });
						pair.push({ id, at: start, who: guestMarks({ ...copy, guestPhone, guestEmail }) });
					}
					await ctx.db.insert('notificationJobs', {
						key: `booked:appointment:${pair[0]!.id}:0:x`, message: 'booked', audience: 'guest', subjectType: 'appointment', subjectId: pair[0]!.id, version: String(pair[0]!.at), person: guestPhone, locale: 'en',
						due: at(0, '12:00'), covers: pair, tries: [], createdAt: at(0, '12:00'), nextAt: at(2, '12:00'),
						...(state === 'failed' || state === 'unsure' ? { state, contactAt: at(0, '13:00') } : state === 'held' ? { state: 'held', reason: 'paused' } : { state: 'due', restarts: 3 }),
					});
				}
			});
		}
		const { failed, stuck, held, unsure, more } = await world.admin.query(desk.problems, { seenOn });
		for (const list of [failed, stuck, held, unsure]) expect([list.length, list.every((item) => 'appointments' in item && item.appointments!.length === 2)]).toEqual([50, true]);
		expect(more).toEqual({ failed: true, stuck: true, held: true, unsure: true });
	});
});

describe('Start while no app can send', () => {
	const noEmail = () => { vi.stubEnv('EMAIL_FROM', ''); vi.stubEnv('RESEND_API_KEY', ''); };

	it('is refused, with why, until an app that is allowed is set up', async () => {
		const world = await resort();
		const { admin, settings } = world;
		noEmail();
		await expect(admin.mutation(owner.start, { expectedRevision: 0 })).rejects.toThrow('Email or WhatsApp has to be set up and turned on first');
		vi.stubEnv('RESEND_API_KEY', 're_test_only');
		vi.stubEnv('EMAIL_FROM', 'stay@example.com');
		await admin.mutation(owner.save, { expectedRevision: 0, config: config({}, { allowed: { whatsapp: true, email: false, line: true } }) });
		await expect(admin.mutation(owner.start, { expectedRevision: 1 })).rejects.toThrow('Email or WhatsApp has to be set up and turned on first');
		await admin.mutation(owner.save, { expectedRevision: 1, config: config() });
		await admin.mutation(owner.start, { expectedRevision: 2 });
		expect((await settings()).on).toBe(true);
	});

	it('does not stop Resume', async () => {
		const { admin, settings } = await resort({});
		await admin.mutation(owner.pause, { expectedRevision: 1 });
		noEmail();
		await admin.mutation(owner.resume, { expectedRevision: 2 });
		expect((await settings()).paused).toBeUndefined();
	});

	it('names the missing variables to the owner only, never a value', async () => {
		const { admin, staff } = await resort();
		const email = async (who: Pick<typeof admin, 'query'>) => {
			const view = await who.query(owner.get, {});
			return [view.apps.find((app) => app.id === 'email')!.keys, view.returnsUnnoticed];
		};
		vi.stubEnv('RESEND_INBOUND_WEBHOOK_SECRET', '');
		vi.stubEnv('EMAIL_FROM', '');
		expect(await email(admin)).toEqual([['EMAIL_FROM'], true]);
		vi.stubEnv('RESEND_API_KEY', '');
		expect(await email(admin)).toEqual([['RESEND_API_KEY', 'EMAIL_FROM'], true]);
		expect(await email(await staff('manager'))).toEqual([[], false]);
		vi.stubEnv('EMAIL_FROM', 'stay@example.com');
		vi.stubEnv('RESEND_API_KEY', 're_test_only');
		vi.stubEnv('RESEND_INBOUND_WEBHOOK_SECRET', 'whsec_test_only');
		expect(await email(admin)).toEqual([[], false]);
	});
});
