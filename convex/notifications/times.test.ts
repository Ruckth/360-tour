// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { MessageId, NotificationConfig, SentMessageSetting } from '../shared/notifications/types';
import { at, closeResort, config, day, openResort, resort, when } from '../testing/notifications.test-support';

/** The owner changes when a message goes, in the middle of sending it. */
beforeEach(openResort);
afterEach(closeResort);

const { settings, admin: desk } = api.notifications;
type Times = NonNullable<SentMessageSetting['times']>;
const DAYTIME = [9, 10, 11, 12, 14];
const days = (n: number, time = '09:00') => ({ n, unit: 'day' as const, at: time });
const withoutIds = (times: Times): Times => times.map(({ n, unit, at: time }) => ({ n, unit, at: time }));

const ONLY_BEFORE = { trip: { on: false, times: [days(7)] }, arrive: { on: false, times: [days(0)] }, leave: { on: false, times: [days(1)] }, after: { on: false, times: [days(1)] } };
/** Only "coming up", at these times. */
const comingUpAt = (times: Times, more: Partial<Record<MessageId, SentMessageSetting>> = {}) => config({ ...ONLY_BEFORE, before: { on: true, times }, ...more });
/** The day of the month and the time at the resort. */
const clockOf = (instant: number) => new Date(instant + 7 * 3_600_000).toISOString().slice(8, 16).replace('T', ' ');

/** Someone arrives in ten days, and only "coming up" is on before that, at these times. */
async function comingUp(times: Times) {
	const world = await resort({ config: config({ before: { on: true, times }, trip: { on: false, times: [days(7)] }, arrive: { on: false, times: [days(0)] } }) });
	const stay = await world.book({ status: 'confirmed' });
	const change = async (edit: (times: Times) => Times) => {
		const { config: now, revision } = await world.admin.query(settings.get, {});
		await world.admin.mutation(settings.save, { expectedRevision: revision, config: { ...now, messages: { ...now.messages, before: { on: true, times: edit(now.messages.before.times!) } } } });
	};
	const went = () => world.mails().map((mail) => clockOf(mail.at));
	return { ...world, stay, change, went };
}
/** The day of the month `offset` days from the start. */
const on = (offset: number, time: string) => `${day(offset).slice(8)} ${time}`;

describe('a message that went', () => {
	it.each<[string, Times, number, ((times: Times) => Times)[], string[]]>([
		['when a time is added before it', [days(3)], 7, [(times) => [days(7), ...times]], [on(7, '09:00')]],
		['when a time is added before it that was due yesterday', [days(3)], 7, [(times) => [days(4, '12:00'), ...times]], [on(7, '09:00')]],
		['when two times change places: the other one goes at its time', [days(3), days(1)], 7, [(times) => [...times].reverse()], [on(7, '09:00'), on(9, '09:00')]],
		['when the time it went at is taken out: the other one still goes', [days(5), days(3)], 5, [(times) => times.slice(1)], [on(5, '09:00'), on(7, '09:00')]],
		['when its time becomes later the same day', [days(3)], 7, [([time]) => [{ ...time, at: '11:00' }]], [on(7, '09:00')]],
		['when its time is taken out and put back', [days(3), days(1)], 7, [(times) => times.slice(1), (times) => [days(3), ...times]], [on(7, '09:00'), on(9, '09:00')]],
		['when a screen that knows no ids adds, swaps and edits', [days(3), days(1)], 7, [(times) => withoutIds([days(7), ...times].reverse()), (times) => withoutIds(times.map((time) => time.n === 3 ? { ...time, at: '11:00' } : time))], [on(7, '09:00'), on(9, '09:00')]],
	])('does not go again %s', async (_name, times, went, changes, expected) => {
		const world = await comingUp(times);
		await world.until(at(went, '09:30'), DAYTIME);
		for (const change of changes) await world.change(change);
		await world.until(at(10, '12:00'), DAYTIME);
		expect(world.went()).toEqual(expected);
	});

	it('is not among what is still to come once its time was edited', async () => {
		const { admin, stay, change, until } = await comingUp([days(3)]);
		await until(at(7, '09:30'), DAYTIME);
		await change(([time]) => [{ ...time, at: '11:00' }]);
		const seenOn = day(7), view = (await admin.query(desk.forSubject, { subjectType: 'stay', subjectId: stay, seenOn }))!;
		expect([view.messages.map(({ message }) => message), view.coming!.map(({ message }) => message)]).toEqual([['before'], ['leave', 'after']]);
		expect((await admin.query(desk.upcoming, { about: 'arrival', paginationOpts: { numItems: 20, cursor: null }, seenOn })).page).toEqual([]);
	});
});

describe('a time that becomes earlier', () => {
	const SEVEN = (times: Times): Times => times.map((time) => ({ ...time, ...days(7) }));
	/** Only "coming up", three days before. Guests arrive so many days after the day the time is changed. */
	async function guests(row: Parameters<typeof resort>[0], changeDay: number, arrive: readonly number[]) {
		const world = await resort(row && { config: comingUpAt([days(3)]), ...row });
		for (const n of arrive) await world.book({ status: 'confirmed', propertyId: await world.villa(`villa-${n}`), guestEmail: `in-${n}@example.com`, guestPhone: '', checkIn: day(changeDay + n), checkOut: day(changeDay + n + 1), nights: 1 });
		const save = async (edit: (times: Times) => Times, more: Partial<Record<MessageId, SentMessageSetting>> = {}) => {
			const { config: now, revision } = await world.admin.query(settings.get, {});
			await world.admin.mutation(settings.save, { expectedRevision: revision, config: { ...now, messages: { ...now.messages, before: { on: true, times: edit(now.messages.before.times!) }, ...more } } });
		};
		const upcoming = async () => (await world.admin.query(desk.upcoming, { about: 'arrival', paginationOpts: { numItems: 20, cursor: null }, seenOn: day(changeDay) })).page
			.map((row) => ['checkIn' in row ? row.checkIn : null, ...row.messages!.flatMap((item) => [item.message, item.at && when(item.at), when(item.planned!)])]);
		return { ...world, save, upcoming, went: () => world.mails().map((mail) => `${when(mail.at)} ${String(mail.to).split('@')[0]}`) };
	}

	it('long after Start: those in between get it next, once, and staff see that before it goes', async () => {
		const { until, save, upcoming, went } = await guests({}, 6, [2, 4, 5, 6, 8]);
		await until(at(6, '12:00'), DAYTIME);
		expect(went()).toEqual(['5 09:00 in-2']);
		await save(SEVEN);
		expect(await upcoming()).toEqual([[day(10), 'before', '6 12:00', '3 09:00'], [day(11), 'before', '6 12:00', '4 09:00'], [day(12), 'before', '6 12:00', '5 09:00'], [day(14), 'before', '7 09:00', '7 09:00']]);
		await until(at(15, '12:00'), DAYTIME);
		expect(went()).toEqual(['5 09:00 in-2', '6 14:00 in-4', '6 14:00 in-5', '6 14:00 in-6', '7 09:00 in-8']);
	});

	it('an hour after Start: the same, and nobody gets again what today’s email said', async () => {
		const { until, start, save, upcoming, went } = await guests({ on: false }, 6, [2, 3, 4, 5, 6, 8]);
		await until(at(6, '12:00'), DAYTIME);
		await start();
		await until(at(6, '13:00'), [12, 13]);
		const today = ['5 09:00 in-2', '6 09:00 in-3'];
		expect(went()).toEqual(today);
		await save(SEVEN);
		expect((await upcoming()).map(([checkIn, , time]) => [checkIn, time])).toEqual([[day(10), '6 13:00'], [day(11), '6 13:00'], [day(12), '6 13:00'], [day(14), '7 09:00']]);
		await until(at(15, '12:00'), DAYTIME);
		expect(went()).toEqual([...today, '6 14:00 in-4', '6 14:00 in-5', '6 14:00 in-6', '7 09:00 in-8']);
	});

	it.each([
		['with nothing changed after Start, each waits for its own time', false, ['7 09:00 in-4', '8 09:00 in-5', '9 09:00 in-6', '11 09:00 in-8']],
		['changed before Start, what was over then stays over', true, ['7 09:00 in-8']],
	])('%s', async (_name, change, expected) => {
		const { until, start, save, upcoming, went } = await guests({ on: false }, 6, [4, 5, 6, 8]);
		await until(at(6, '11:00'), DAYTIME);
		if (change) await save(SEVEN);
		await until(at(6, '12:00'), DAYTIME);
		const shown = await upcoming();
		await start();
		expect(await upcoming()).toEqual(shown);
		await until(at(15, '12:00'), DAYTIME);
		expect(went()).toEqual(expected);
	});

	it('changed at night, they get it in the morning, also when another message had that same time', async () => {
		const trip = { on: true, times: [days(7)] };
		const { until, save, upcoming, went } = await guests({ config: comingUpAt([days(3)], { trip, arrive: { on: false, times: [days(0)] } }) }, 6, [5]);
		await until(at(6, '22:00'), DAYTIME);
		expect(went()).toEqual(['4 09:00 in-5']);
		// Both at 09:00 a week before: for later guests that is one message, but this one had only the other.
		await save(SEVEN);
		expect(await upcoming()).toEqual([[day(11), 'before', '7 08:00', '4 09:00']]);
		await until(at(12, '12:00'), [8, ...DAYTIME]);
		expect(went()).toEqual(['4 09:00 in-5', '7 08:00 in-5']);
	});

	it('a message turned on later goes to those in between; not what a stay moved near had already done without', async () => {
		const { until, save, went, edit, book, t } = await guests({}, 20, [2, 5]);
		const moved = await book({ status: 'confirmed', guestPhone: '', guestEmail: 'guest@example.com', checkIn: day(60), checkOut: day(63) });
		await until(at(17, '08:00'), DAYTIME);
		await save((times) => times, { trip: { on: true, times: [days(7)] } });
		await until(at(17, '12:00'), DAYTIME);
		expect(went()).toEqual(['17 09:00 in-2']);
		// Three days ahead: "coming up" goes in place of the trip message, for good.
		await edit(moved, { checkIn: day(20), checkOut: day(23) });
		await t.run((ctx) => ctx.db.patch(moved, { guestPhone: '' }));
		await until(at(20, '13:30'), [...DAYTIME, 13]);
		expect(went().filter((line) => line.endsWith('guest'))).toEqual(['17 12:00 guest', '17 14:00 guest']);
	});
});

it('two times that are both over when the engine gets to them go once', async () => {
	const world = await comingUp([days(3), days(2), days(1)]);
	vi.stubEnv('ARCH_RESET_PAUSED', '1');
	await world.until(at(8, '12:00'), DAYTIME);
	vi.stubEnv('ARCH_RESET_PAUSED', '0');
	await world.until(at(10, '12:00'), DAYTIME);
	expect(world.went()).toEqual([on(8, '14:00'), on(9, '09:00')]);
});

it.each<[string, Partial<Record<MessageId, SentMessageSetting>>, Partial<NotificationConfig>, number, string]>([
	['two late in the evening, with no hours between messages', { before: { on: true, times: [days(1, '22:00'), days(1, '23:00')] } }, { gapHours: 0 }, 9, '19:00'],
	['two in the night after they leave', { before: { on: false, times: [days(3)] }, after: { on: true, times: [days(1, '22:00'), days(1, '23:00')] } }, {}, 15, '08:00'],
])('%s go once', async (_name, messages, change, date, time) => {
	const { book, until, mails } = await resort({ config: config({ ...ONLY_BEFORE, ...messages }, change) }, { checksOut: true });
	await book({ status: 'confirmed' });
	await until(at(date - 1, '12:00'), [9]);
	await until(at(date + 1, '12:00'), [8, ...DAYTIME, 19, 20]);
	expect(mails().map((mail) => clockOf(mail.at))).toEqual([on(date, time)]);
});

it('one hour before goes, once, also when the engine comes some minutes later', async () => {
	const { book, until, tick, mails, states } = await resort({ config: comingUpAt([{ n: 1, unit: 'hour' }]) });
	await book({ status: 'confirmed' });
	await until(at(10, '12:59'), DAYTIME);
	expect(mails()).toEqual([]);
	await until(at(10, '13:09'), []);
	await tick();
	await until(at(10, '20:00'), [14, 15]);
	expect([mails().map((mail) => clockOf(mail.at)), await states()]).toEqual([[on(10, '13:09')], ['before sent email:sent']]);
});

it('notes when a time was last changed, by the server’s clock only', async () => {
	const { change, until, settings: row } = await comingUp([days(3), days(1)]);
	const set = async () => (await row()).config.messages.before!.times!.map(({ n, setAt }) => [n, setAt]);
	await until(at(1, '12:00'), []);
	await change(([first, second]) => [{ ...first, setAt: 5 }, { ...second, at: '10:00', setAt: 6 }]);
	expect(await set()).toEqual([[3, undefined], [1, at(1, '12:00')]]);
	await until(at(2, '12:00'), []);
	await change((times) => [...withoutIds(times), days(5)]);
	expect(await set()).toEqual([[3, undefined], [1, at(1, '12:00')], [5, at(2, '12:00')]]);
});

it('ids are the server’s: one from elsewhere, one used twice or none at all gets a new one; a kept message keeps its own', async () => {
	const { admin, change, settings: row } = await comingUp([days(3)]);
	const ids = async () => (await row()).config.messages.before!.times!.map(({ id }) => id);
	const [own] = await ids();
	await change(([time]) => [{ ...days(9), id: 'mine' }, { ...time, at: '10:00' }, { ...days(1), id: time.id }, days(5)].slice(0, 3));
	const [strange, kept, twice] = await ids();
	expect(kept).toBe(own);
	expect(new Set([strange, kept, twice]).size).toBe(3);
	expect([strange, twice]).toEqual([expect.stringMatching(/^[0-9a-f]{8}$/), expect.stringMatching(/^[0-9a-f]{8}$/)]);
	// Taken out for good: its id never comes back, also when someone sends it.
	await change((times) => times.filter(({ id }) => id !== own));
	await change((times) => [...times, { ...days(3), id: own }]);
	expect((await ids())[2]).not.toBe(own);
	// A screen that does not send a message leaves it as it is.
	const before = (await row()).config;
	await admin.mutation(settings.save, { expectedRevision: (await row()).revision, config: { ...before, messages: { ...before.messages, before: undefined } } });
	expect((await row()).config).toEqual(before);
});
