// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { MessageId, SentMessageSetting } from '../shared/notifications/types';
import { at, closeResort, config, day, openResort, resort, when } from '../testing/notifications.test-support';

/** The messages about the arrival have an order: before the trip, coming up, arrival. A guest never gets one after a later one. */
beforeEach(openResort);
afterEach(closeResort);

const { settings, admin: desk } = api.notifications;
const TICKS = [8, 9, 10, 11, 12, 13, 14, 18];
const days = (n: number, time = '09:00') => ({ n, unit: 'day' as const, at: time });
type World = Awaited<ReturnType<typeof resort>>;
type Messages = Partial<Record<MessageId, SentMessageSetting>>;
const QUIET: Messages = { leave: { on: false, times: [days(1)] }, after: { on: false, times: [days(1)] } };

const save = async ({ admin }: World, messages: Messages) => {
	const { config: now, revision } = await admin.query(settings.get, {});
	await admin.mutation(settings.save, { expectedRevision: revision, config: { ...now, messages: { ...now.messages, ...messages } } });
};
/** Who got what and when: each message by its name. */
const went = async ({ jobs, read }: World) => {
	const sent = await Promise.all((await jobs()).filter((job) => job.state === 'sent').map(async (job) => {
		const stay = await read((job.subjectId) as never) as unknown as { guestEmail: string };
		return { at: job.tries[job.tries.length - 1].at, line: `${stay.guestEmail.split('@')[0]} ${job.message}` };
	}));
	return sent.sort((a, b) => a.at - b.at).map(({ at: time, line }) => `${when(time)} ${line}`);
};
const guest = async (world: World, name: string, arrives: number, more: object = {}) =>
	await world.book({ status: 'confirmed', propertyId: await world.villa(name), guestEmail: `${name}@example.com`, guestPhone: '', checkIn: day(arrives), checkOut: day(arrives + 2), nights: 2, ...more });
const coming = async ({ admin }: World, subjectId: string) => {
	const view = (await admin.query(desk.forSubject, { subjectType: 'stay', subjectId, seenOn: day(0) }))!;
	return view.coming!.map((row) => [row.message, row.at && when(row.at), row.note, row.instead]);
};

it('on their own days all three go, as they are', async () => {
	const world = await resort({ config: config(QUIET) }), stay = await guest(world, 'usual', 10);
	expect(await coming(world, stay)).toEqual([['trip', '3 09:00', null, null], ['before', '7 09:00', null, null], ['arrive', '10 09:00', null, null]]);
	await world.until(at(12, '12:00'), TICKS);
	expect(await went(world)).toEqual(['3 09:00 usual trip', '7 09:00 usual before', '10 09:00 usual arrive']);
});

it('"before the trip" from 7 to 8 days, five minutes after Start: only those who have had no later one get it', async () => {
	const world = await resort({ on: false, config: config(QUIET) });
	const today = await guest(world, 'today', 8), soon = await guest(world, 'soon', 10);
	await guest(world, 'between', 13);
	await guest(world, 'later', 17);
	// Today's own emails tell the first two that their stay is coming up.
	await world.until(at(8, '08:30'), TICKS);
	await world.start();
	await world.until(at(8, '08:35'), []);
	await save(world, { trip: { on: true, times: [days(8)] } });
	expect(await coming(world, today)).toEqual([['trip', null, 'other_goes', 'arrive'], ['arrive', '8 09:00', null, null]]);
	expect(await coming(world, soon)).toEqual([['trip', null, 'other_goes', 'before'], ['arrive', '10 09:00', null, null]]);
	await world.until(at(10, '14:00'), TICKS);
	expect(await went(world)).toEqual(['8 09:00 today arrive', '8 09:00 between trip', '9 09:00 later trip', '10 09:00 soon arrive', '10 09:00 between before']);
});

it('set again after Start for someone who arrives today, whose later ones were over at Start: nothing', async () => {
	const world = await resort({ on: false, config: config(QUIET) });
	await world.until(at(7, '15:00'), TICKS);
	const today = await guest(world, 'today', 8);
	await world.until(at(8, '12:00'), TICKS);
	await world.start();
	await world.until(at(8, '12:05'), []);
	await save(world, { trip: { on: true, times: [days(8)] } });
	expect(await coming(world, today)).toEqual([]);
	await world.until(at(9, '12:00'), TICKS);
	expect(await world.jobs()).toEqual([]);
});

it.each(['08:50', '08:55'])('two turned on at %s, just before the arrival message: who arrives today gets that one, in time, and nothing after it', async (time) => {
	const off = { ...QUIET, trip: { on: false, times: [days(7)] }, before: { on: false, times: [days(3)] } };
	const world = await resort({ config: config(off) }), today = await guest(world, 'today', 9), soon = await guest(world, 'soon', 10);
	await world.until(at(9, time), TICKS);
	await save(world, { trip: { on: true, times: [days(7)] }, before: { on: true, times: [days(3)] } });
	const { page } = await world.admin.query(desk.upcoming, { about: 'arrival', paginationOpts: { numItems: 20, cursor: null }, seenOn: day(9) });
	expect(page.map(({ messages }) => messages!.map((row) => [row.message, row.at && when(row.at), row.instead]))).toEqual([
		[['trip', null, 'arrive'], ['before', null, 'arrive'], ['arrive', '9 09:00', null]],
		[['trip', null, 'before'], ['before', `9 ${time}`, null], ['arrive', '10 09:00', null]],
	]);
	// The engine looks before and after nine.
	await world.tick();
	await world.until(at(9, '09:02'), []);
	await world.tick();
	await world.until(at(11, '12:00'), TICKS);
	expect(await went(world)).toEqual([`9 ${time} soon before`, '9 09:02 today arrive', '10 09:00 soon arrive']);
	expect([await world.states(), await coming(world, today), await coming(world, soon)]).toEqual([['before sent email:sent', 'arrive sent email:sent', 'arrive sent email:sent'], [], []]);
});

it('someone who books late gets one message for what is over, also when a time changes afterwards', async () => {
	const world = await resort({ config: config(QUIET) });
	await world.until(at(5, '12:00'), TICKS);
	const stay = await guest(world, 'late', 7), same = await guest(world, 'same', 5, { createdAt: at(5, '10:00') });
	expect(await coming(world, same)).toEqual([['trip', null, 'other_goes', 'arrive'], ['before', null, 'other_goes', 'arrive'], ['arrive', '5 12:00', 'booked_late', null]]);
	await world.until(at(5, '14:30'), TICKS);
	await save(world, { trip: { on: true, times: [days(8)] } });
	expect(await coming(world, stay)).toEqual([['trip', null, 'other_goes', 'before'], ['arrive', '7 09:00', null, null]]);
	await world.until(at(8, '12:00'), TICKS);
	expect(await went(world)).toEqual(['5 13:00 same arrive', '5 14:00 late before', '7 09:00 late arrive']);
});

it('after an outage of a day only the last goes', async () => {
	const world = await resort({ config: config({ ...QUIET, trip: { on: true, times: [days(1, '10:00')] }, before: { on: true, times: [days(1, '18:00')] } }) });
	await guest(world, 'today', 5);
	await guest(world, 'tomorrow', 6);
	await world.until(at(4, '09:30'), TICKS);
	vi.stubEnv('ARCH_RESET_PAUSED', '1');
	await world.until(at(5, '11:30'), TICKS);
	vi.stubEnv('ARCH_RESET_PAUSED', '0');
	await world.until(at(7, '12:00'), TICKS);
	expect(await went(world)).toEqual(['5 12:00 today arrive', '5 12:00 tomorrow trip', '5 18:00 tomorrow before', '6 09:00 tomorrow arrive']);
});

describe('one that waits', () => {
	/** On the day they arrive, just before their messages are due, another stay of theirs is confirmed: so those wait. */
	const waiting = async (messages: Messages) => {
		const world = await resort({ config: config({ ...QUIET, ...messages }) });
		const stay = await world.book({ status: 'confirmed', checkIn: day(8), checkOut: day(10), nights: 2 });
		await world.until(at(8, '07:30'), TICKS);
		await world.confirm(await world.book({ checkIn: day(60), checkOut: day(62), nights: 2 }));
		return { ...world, stay };
	};

	it('makes way for the arrival message, and staff see which went', async () => {
		const world = await waiting({ before: { on: true, times: [{ n: 6, unit: 'hour' }] }, arrive: { on: true, times: [days(0, '10:30')] } });
		await world.until(at(8, '08:40'), TICKS);
		expect((await world.states()).slice(-1)).toEqual(['before due']);
		await world.confirm(await world.book({ checkIn: day(70), checkOut: day(72), nights: 2 }));
		await world.until(at(8, '10:32'), TICKS);
		await world.tick();
		await world.until(at(8, '11:00'), TICKS);
		expect((await world.states()).slice(-3)).toEqual(['before skipped other_goes', 'confirmed sent email:sent', 'arrive sent email:sent']);
		const view = (await world.admin.query(desk.forSubject, { subjectType: 'stay', subjectId: world.stay, seenOn: day(8) }))!;
		expect(view.messages.map(({ message, reason, instead }) => [message, reason, instead])).toEqual([['trip', null, null], ['before', 'other_goes', 'arrive'], ['arrive', null, null]]);
		expect(view.coming).toEqual([]);
	});

	it('goes after all when the arrival message is turned off before it went', async () => {
		const world = await waiting({ before: { on: true, times: [{ n: 6, unit: 'hour' }] }, arrive: { on: true, times: [days(0, '10:30')] } });
		await world.until(at(8, '08:40'), TICKS);
		await world.confirm(await world.book({ checkIn: day(70), checkOut: day(72), nights: 2 }));
		await world.until(at(8, '10:32'), TICKS);
		await world.tick();
		await world.until(at(8, '10:39'), []);
		await save(world, { arrive: { on: false, times: [days(0, '10:30')] } });
		await world.until(at(8, '20:00'), TICKS);
		expect((await world.jobs()).filter((job) => job.subjectId === world.stay && job.message !== 'trip').map(({ message, state, reason, tries }) => [message, state, reason, ...tries.map((item) => when(item.at))])).toEqual([['before', 'sent', undefined, '8 11:00'], ['arrive', 'skipped', 'off']]);
	});

	it('asking for money waits for the arrival message, which always goes in time', async () => {
		const world = await waiting({ before: { on: false, times: [days(3)] }, pay: { on: true, times: [{ n: 5, unit: 'hour' }] }, arrive: { on: true, times: [days(0, '09:00')] } });
		await world.until(at(8, '20:00'), [...TICKS, 15]);
		const [arrive] = (await world.jobs()).filter((job) => job.message === 'arrive'), [pay] = (await world.jobs()).filter((job) => job.message === 'pay');
		expect([when(arrive.tries[0].at), arrive.state]).toEqual(['8 09:30', 'sent']);
		expect([when(pay.tries[0].at), pay.state]).toEqual(['8 11:30', 'sent']);
	});
});

it('the arrival message goes in time also right after one that asks for money', async () => {
	const world = await resort({ config: config({ ...QUIET, trip: { on: false, times: [days(7)] }, before: { on: false, times: [days(3)] }, pay: { on: true, times: [days(0, '11:00')] }, arrive: { on: true, times: [days(0, '11:30')] } }, { gapHours: 5 }) });
	await guest(world, 'today', 8);
	await world.until(at(8, '11:00'), TICKS);
	await world.until(at(8, '11:35'), []);
	await world.tick();
	await world.until(at(8, '20:00'), TICKS);
	expect(await went(world)).toEqual(['8 11:00 today pay', '8 12:45 today arrive']);
});

it('when the arrival message stands in for "coming up" and reaches them on no app, staff are asked to call; else not', async () => {
	const world = await resort({ config: config(QUIET) });
	await guest(world, 'usual', 5);
	await world.until(at(5, '08:00'), TICKS);
	const late = await guest(world, 'late', 5);
	world.provider.does = 'refuse';
	await world.until(at(5, '12:00'), TICKS);
	expect((await world.states()).slice(-2)).toEqual(['arrive failed email:refused', 'arrive failed email:refused']);
	expect((await world.admin.query(desk.problems, { seenOn: day(5) })).failed).toMatchObject([{ message: 'arrive', bookingId: late, contactAt: at(5, '10:07') }]);
});
