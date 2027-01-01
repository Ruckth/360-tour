// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../_generated/api';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';
import { configFrom } from '../shared/notifications/types';
import { BOOKING_RULE_DEFAULTS } from '../shared/siteSettings';

beforeEach(openResort);
afterEach(closeResort);

const { settings, admin: desk } = api.notifications;
const CONFIRMED = 'Your stay at Villa Sample is confirmed', TRIP = 'Before your trip to Villa Sample', SOON = 'Your stay at Villa Sample is coming up';
const ARRIVE = 'Your arrival at Villa Sample', LEAVE = 'Your check-out from Villa Sample', THANKS = 'Thank you for staying at Villa Sample';

describe('Start', () => {
	it('in the middle of everything: nothing goes twice, nothing from before goes late, the rest goes on time', async () => {
		const { book, confirm, until, villa, mails, start } = await resort(undefined, { checksOut: true });
		const to = async (name: string) => ({ propertyId: await villa(name), guestEmail: `${name}@example.com`, guestPhone: '' });
		// Everyone books and hears from today's emails first.
		await confirm(await book({ ...await to('here'), checkIn: day(2), checkOut: day(7), nights: 5 }));
		await confirm(await book({ ...await to('left'), checkIn: day(2), checkOut: day(4), nights: 2 }));
		await confirm(await book({ ...await to('told'), checkIn: day(7), checkOut: day(9), nights: 2 }));
		await confirm(await book({ ...await to('today'), checkIn: day(5), checkOut: day(6), nights: 1 }));
		await until(at(4, '12:00'));
		await confirm(await book({ ...await to('yesterday'), checkIn: day(20), checkOut: day(23) }));
		await until(at(5, '12:00'));
		// What to know was due three hours before Start, and today's email missed this stay.
		await book({ ...await to('missed'), status: 'confirmed', createdAt: at(4, '10:00'), checkIn: day(8), checkOut: day(9), nights: 1 });
		await start();
		await until(at(26, '12:00'));
		const said = (name: string, by: 'today' | 'engine') => mails().filter((mail) => String(mail.to) === `${name}@example.com` && (mail.at < at(5, '12:00') ? 'today' : 'engine') === by).map((mail) => mail.subject);
		expect(Object.fromEntries(['here', 'left', 'told', 'today', 'yesterday', 'missed'].map((name) => [name, [said(name, 'today'), said(name, 'engine')]]))).toEqual({
			here: [[CONFIRMED, SOON], [LEAVE, THANKS]],
			left: [[CONFIRMED, SOON, THANKS], []],
			told: [[CONFIRMED, SOON], [ARRIVE, LEAVE, THANKS]],
			// Arrived today: what was due this morning is not sent this afternoon.
			today: [[CONFIRMED, SOON], [LEAVE, THANKS]],
			yesterday: [[CONFIRMED], [SOON, ARRIVE, LEAVE, THANKS]],
			missed: [[], [ARRIVE, LEAVE, THANKS]],
		});
	});

	it('on, off and on again: whoever is in charge that day tells the guest, and nobody tells them twice', async () => {
		const { book, confirm, until, sent, start, stop } = await resort(undefined, { checksOut: true });
		await start();
		await confirm(await book());
		await until(at(4, '12:00'));
		await stop();
		// Today's email goes three days before, as always.
		await until(at(8, '12:00'));
		await start();
		await until(at(12, '19:00'));
		await stop();
		// And its thank-you the day after they left.
		await until(at(14, '12:00'));
		await start();
		await until(at(17, '12:00'));
		expect(sent()).toEqual([`0 12:00 ${CONFIRMED}`, `7 09:00 ${SOON}`, `10 09:00 ${ARRIVE}`, `12 18:00 ${LEAVE}`, `14 09:00 ${THANKS}`]);
	});

	it('after a message of the engine, today’s email does not repeat it', async () => {
		const { book, until, sent, stop } = await resort({});
		await book({ status: 'confirmed' });
		await until(at(7, '09:30'));
		await stop();
		await until(at(12, '12:00'));
		expect(sent()).toEqual([`3 09:00 ${TRIP}`, `7 09:00 ${SOON}`]);
	});
});

describe('Stop', () => {
	it('a confirmation that was still held goes by today’s email, once', async () => {
		const { book, confirm, until, sent, states, pause, stop } = await resort({});
		await pause();
		await confirm(await book());
		expect([sent(), await states()]).toEqual([[], ['confirmed held paused']]);
		await stop();
		await until(at(1, '12:00'));
		expect([sent(), await states()]).toEqual([[`0 12:00 ${CONFIRMED}`], ['confirmed skipped stopped']]);
	});

	it('but not when the booking was cancelled meanwhile: that is what they hear', async () => {
		const { book, confirm, cancel, until, sent, pause, stop } = await resort({});
		await pause();
		const stay = await book();
		await confirm(stay);
		await cancel(stay);
		await stop();
		await until(at(1, '12:00'));
		expect(sent()).toEqual(['0 12:00 Your booking at Villa Sample is cancelled']);
	});

	it('an email on its way finishes, and today’s does not repeat it', async () => {
		const { book, confirm, until, provider, sent, states, stop } = await resort({});
		provider.does = 'busy';
		await confirm(await book());
		await stop();
		provider.does = 'accept';
		await until(at(1, '12:00'));
		expect([sent(), await states()]).toEqual([[`0 12:01 ${CONFIRMED}`], ['confirmed sent email:sent']]);
	});

	it('ends with many emails on their way: each ends when its answer comes, or when the time for one is over', async () => {
		const { t, book, until, jobs, stop } = await resort({});
		const stay = await book({ status: 'confirmed' }), nextAt = at(0, '14:00');
		await t.run(async (ctx) => {
			for (let i = 0; i < 60; i++) await ctx.db.insert('notificationJobs', {
				key: `trip:stay:${stay}:${i}:x`, message: 'trip', audience: 'guest', subjectType: 'stay', subjectId: stay, version: day(10), person: 'x', locale: 'en', due: at(0, '12:00'), state: 'trying',
				tries: [{ app: 'email', at: at(0, '12:00'), state: 'sending' }], nextAt, createdAt: at(0, '12:00'),
			});
		});
		await stop();
		expect(new Set((await jobs()).map((job) => `${job.state} ${job.nextAt === nextAt}`))).toEqual(new Set(['trying true']));
		await until(at(0, '14:01'), []);
		expect(new Set((await jobs()).map((job) => `${job.state} ${job.tries[0].code}`))).toEqual(new Set(['unsure no_answer']));
	});

	it('a timed message that was waiting is left to today’s email', async () => {
		const { book, confirm, villa, until, sent, states, stop } = await resort({});
		await book({ status: 'confirmed' });
		await until(at(7, '08:30'), [9]);
		await confirm(await book({ propertyId: await villa('other'), checkIn: day(60), checkOut: day(62), nights: 2 }));
		await until(at(7, '09:05'), []);
		await until(at(7, '10:00'), [10]);
		expect((await states()).slice(-1)).toEqual(['before due']);
		await stop();
		await until(at(9, '12:00'));
		expect([sent().slice(2), (await states()).slice(-1)]).toEqual([[`8 09:00 ${SOON}`], ['before skipped stopped']]);
	});
});

describe('Pause', () => {
	it('holds what comes due; after Resume staff send or skip each one', async () => {
		const { book, confirm, villa, admin, until, settle, sent, states, jobs, pause, resume } = await resort({});
		await pause();
		await book({ status: 'confirmed' });
		await confirm(await book({ propertyId: await villa('other'), checkIn: day(40), checkOut: day(42), nights: 2, guestPhone: '', guestEmail: 'other@example.com' }));
		await until(at(3, '12:00'));
		expect([sent(), await states()]).toEqual([[], ['confirmed held paused', 'trip held paused']]);
		const [confirmed, trip] = await jobs();
		await expect(admin.mutation(desk.decideHeld, { ids: [confirmed._id], send: true })).rejects.toThrow('Resume sending first');
		await resume();
		await until(at(3, '14:00'), [13]);
		expect(sent()).toEqual([]);
		await admin.mutation(desk.decideHeld, { ids: [confirmed._id], send: true });
		await admin.mutation(desk.decideHeld, { ids: [trip._id], send: false });
		await settle();
		expect([sent(), await states()]).toEqual([[`3 14:00 ${CONFIRMED}`], ['confirmed sent email:sent', 'trip skipped staff']]);
	});

	it('Send does not bring back what is no use any more, and nobody deciding is a no', async () => {
		const { book, until, settle, admin, edit, sent, states, jobs, pause, resume } = await resort({});
		await pause();
		const stay = await book({ status: 'confirmed' });
		await until(at(3, '12:00'));
		await resume();
		await edit(stay, { checkIn: day(20), checkOut: day(23) });
		await admin.mutation(desk.decideHeld, { ids: [(await jobs())[0]._id], send: true });
		await settle();
		expect((await states()).filter((state) => state.startsWith('trip'))).toEqual(['trip skipped moved']);
		await pause();
		await until(at(20, '18:30'));
		expect((await states()).filter((state) => !state.startsWith('trip skipped moved') && !state.startsWith('changed'))).toEqual(['trip skipped too_late', 'before skipped too_late', 'arrive skipped too_late']);
		expect(sent()).toEqual(['3 12:00 Your booking at Villa Sample was updated']);
	});

	it('takes back an email that still waits for its next attempt', async () => {
		const { t, book, confirm, admin, provider, until, settle, sent, states, jobs, pause, resume } = await resort({});
		provider.does = 'busy';
		await confirm(await book());
		await pause();
		provider.does = 'accept';
		await until(at(0, '13:00'));
		expect([sent(), await states()]).toEqual([[], ['confirmed held paused email:paused']]);
		// Not in the list of failed emails: it is in the list of held messages.
		expect(await t.run((ctx) => ctx.db.query('guestEmailDeliveries').withIndex('by_sourceId_and_kind').filter((q) => q.eq(q.field('kind'), 'notification')).collect())).toEqual([]);
		await resume();
		await admin.mutation(desk.decideHeld, { ids: [(await jobs())[0]._id], send: true });
		await settle();
		expect([sent(), await states()]).toEqual([[`0 13:00 ${CONFIRMED}`], ['confirmed sent email:paused email:sent']]);
	});
});

describe('saving', () => {
	const later = config({ trip: { on: true, times: [{ n: 5, unit: 'day', at: '10:00' }] } });

	it('counts from the next tick, never starts sending, and stays when sending starts', async () => {
		const { admin, book, start, until, sent, settings: row } = await resort();
		await admin.mutation(settings.save, { expectedRevision: 0, config: later });
		expect(await row()).toMatchObject({ on: false, revision: 1 });
		await start();
		await book({ status: 'confirmed' });
		await until(at(6, '12:00'));
		expect(sent()).toEqual([`5 10:00 ${TRIP}`]);
	});

	it('only from what the person saw, and only settings that work; each change is in the history', async () => {
		const { t, admin, start } = await resort();
		await start();
		await expect(admin.mutation(settings.save, { expectedRevision: 0, config: later })).rejects.toThrow('These settings changed');
		await expect(admin.mutation(settings.save, { expectedRevision: 1, config: config({ trip: { on: true, times: [] } }) })).rejects.toThrow('Give each message 1 to 3 times');
		const twice = { n: 5, unit: 'day' as const, at: '10:00' };
		await expect(admin.mutation(settings.save, { expectedRevision: 1, config: config({ trip: { on: true, times: [twice, twice] } }) })).rejects.toThrow('Two times of a message are the same');
		await expect(admin.mutation(settings.start, { expectedRevision: 1 })).rejects.toThrow('already on');
		await expect(admin.mutation(settings.resume, { expectedRevision: 1 })).rejects.toThrow('not paused');
		await admin.mutation(settings.save, { expectedRevision: 1, config: later });
		const history = await t.run((ctx) => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', (q) => q.eq('entityType', 'notificationSettings').eq('entityId', 'default')).collect());
		expect(history.map(({ kind, actor }) => [kind, actor])).toEqual([['started', 'desk@example.com'], ['saved', 'desk@example.com']]);
	});

	it('is the owner’s: a manager and a cashier can’t change anything, and a stranger sees nothing', async () => {
		const { t, staff, settings: row } = await resort({});
		const before = await row();
		for (const person of [await staff('manager'), await staff('cashier')]) {
			await expect(person.mutation(settings.save, { expectedRevision: 1, config: later })).rejects.toThrow();
			for (const button of ['start', 'stop', 'pause', 'resume'] as const) await expect(person.mutation(settings[button], { expectedRevision: 1 })).rejects.toThrow('Not authorized');
		}
		for (const stranger of [t, t.withIdentity({ email: 'stranger@example.com', emailVerified: true, tokenIdentifier: 'issuer|stranger' })]) {
			await expect(stranger.query(settings.get, {})).rejects.toThrow();
			await expect(stranger.mutation(settings.stop, { expectedRevision: 1 })).rejects.toThrow();
		}
		expect(await row()).toEqual(before);
	});

	it('shows what would go before anything is saved, and which apps work', async () => {
		const { admin } = await resort();
		expect(await admin.query(settings.get, {})).toEqual({
			on: false, since: null, paused: null, revision: 0, config: configFrom(undefined, BOOKING_RULE_DEFAULTS), updatedAt: null, updatedBy: null,
			desk: true, returnsUnnoticed: true,
			apps: [{ id: 'whatsapp', ready: false, code: 'not_set_up', keys: [], tells: true }, { id: 'email', ready: true, code: null, keys: [], tells: false }, { id: 'line', ready: false, code: 'not_set_up', keys: [], tells: false }],
		});
	});
});
