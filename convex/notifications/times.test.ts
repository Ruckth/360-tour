// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { SentMessageSetting } from '../shared/notifications/types';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';

/** The owner changes when a message goes, in the middle of sending it. */
beforeEach(openResort);
afterEach(closeResort);

const { settings, admin: desk } = api.notifications;
type Times = NonNullable<SentMessageSetting['times']>;
const DAYTIME = [9, 10, 11, 12, 14];
const days = (n: number, time = '09:00') => ({ n, unit: 'day' as const, at: time });
const withoutIds = (times: Times): Times => times.map(({ n, unit, at: time }) => ({ n, unit, at: time }));

/** Someone arrives in ten days, and only "coming up" is on, at these times. */
async function comingUp(times: Times) {
	const world = await resort({ config: config({ before: { on: true, times }, trip: { on: false, times: [days(7)] }, arrive: { on: false, times: [days(0)] } }) });
	const stay = await world.book({ status: 'confirmed' });
	const change = async (edit: (times: Times) => Times) => {
		const { config: now, revision } = await world.admin.query(settings.get, {});
		await world.admin.mutation(settings.save, { expectedRevision: revision, config: { ...now, messages: { ...now.messages, before: { on: true, times: edit(now.messages.before.times!) } } } });
	};
	const went = () => world.mails().map((mail) => new Date(mail.at + 7 * 3_600_000).toISOString().slice(8, 16).replace('T', ' '));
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
