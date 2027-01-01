// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { firstPlace, openRanges, startsIn } from '../shared/places';
import { dice, randomDay } from '../testing/spaDay.test-support';
import { appointment, at, clock, DATE, emptySpa, insertDay, NOW } from '../testing/spaDb.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const MIN = 60_000;
type Spa = Awaited<ReturnType<typeof emptySpa>>;
const plan = (spa: Spa, staffId: Id<'staff'>, shifts: [string, string][], breaks: [string, string][] = []) => spa.t.run(ctx => ctx.db.insert('staffDays', {
	staffId, date: DATE, updatedAt: NOW, shifts: shifts.map(([start, end]) => ({ start, end })), breaks: breaks.map(([start, end]) => ({ start, end, label: 'Rest' })),
}));
const places = async (spa: Spa, breakMin: number) => {
	const { days, ...answer } = await spa.admin.query(api.services.places.openPlaces, { people: [{ breakMin }], dates: [DATE] });
	return { ...answer, day: days[0] };
};
const add = (spa: Spa, staffId: Id<'staff'>, start: number, minutes: number) => spa.admin.mutation(api.services.roster.addBreak, { staffId, start, minutes });
const day = async (spa: Spa) => (await spa.admin.query(api.services.admin.listSchedule, { from: at('00:00'), to: at('00:00') + 24 * 60 * MIN })).blocks
	.flatMap(block => block.kind === 'break' ? [`${block.label} ${clock(block.start)}-${clock(block.end)}`] : []);

describe('a break in an empty place', () => {
	it('fits where somebody works and nothing is in, with everybody who works that day and no bed', async () => {
		const spa = await emptySpa({ beds: 1, whenBedsFull: 'never' });
		const [dao, mali, nok, ploy] = [await spa.therapist('Dao'), await spa.therapist('Mali'), await spa.therapist('Nok'), await spa.therapist('Ploy')];
		const serviceId = await spa.service('Thai massage', [dao]);
		await appointment(spa.t, { staffId: dao, serviceId, start: at('10:00'), blockedUntil: at('20:15') });
		// Two shifts that touch are two shifts: a break lies in one of them.
		await plan(spa, mali, [['10:00', '11:00'], ['11:00', '12:00'], ['15:00', '15:15']]);
		await plan(spa, nok, []);
		// The day has room for four breaks.
		await plan(spa, ploy, [['09:00', '20:00']], [['10:00', '10:15'], ['11:00', '11:15'], ['12:00', '12:15'], ['13:00', '13:15']]);
		const { day: one, ...answer } = await places(spa, 30);
		expect(answer).toMatchObject({ problem: null, beds: null, people: [{ occupyMs: 30 * MIN, usesBed: false }] });
		expect(Object.fromEntries(one.therapists.map(({ name, open }) => [name, open.map(({ first, last }) => `${clock(first)}-${clock(last)}`)])))
			.toEqual({ Dao: ['09:00-09:30', '20:15-20:30'], Mali: ['10:00-10:30', '11:00-11:30'], Nok: [], Ploy: [] });
	});

	it('is a break of its own: not with a massage, and not of any length', async () => {
		const spa = await emptySpa(), dao = await spa.therapist('Dao'), serviceId = await spa.service('Thai massage', [dao]);
		const ask = (people: ({ breakMin: number } | { serviceId: Id<'services'> })[]) => spa.admin.query(api.services.places.openPlaces, { people, dates: [DATE] });
		await expect(ask([{ breakMin: 30 }, { serviceId }])).rejects.toThrow('A break is added by itself');
		for (const breakMin of [0, 20, 255, -15, 30.5]) await expect(ask([{ breakMin }])).rejects.toThrow('Choose a break of 15 minutes to 4 hours');
		await expect(add(spa, dao, at('12:00'), 20)).rejects.toThrow('Choose a break of 15 minutes to 4 hours');
	});

	it('is added to that day only, keeps the rest of its plan, and is taken back', async () => {
		const spa = await emptySpa(), dao = await spa.therapist('Dao');
		await spa.t.run(ctx => ctx.db.patch(dao, { breaks: [{ weekday: 5, start: '12:00', end: '12:30', label: 'Lunch' }] }));
		const saved = await add(spa, dao, at('15:00'), 45);
		expect(await day(spa)).toEqual(['Lunch 12:00-12:30', 'Break 15:00-15:45']);
		// Sent again after a lost answer: still one.
		expect(await add(spa, dao, at('15:00'), 45)).toEqual({ batchId: null });
		expect(await day(spa)).toEqual(['Lunch 12:00-12:30', 'Break 15:00-15:45']);
		await spa.admin.mutation(api.services.roster.undo, { batchId: saved.batchId! });
		expect(await day(spa)).toEqual(['Lunch 12:00-12:30']);
		expect(await spa.t.run(ctx => ctx.db.query('staffDays').collect())).toEqual([]);
	});

	it('is refused where somebody booked, rests or doesn’t work by now, in words', async () => {
		const spa = await emptySpa(), dao = await spa.therapist('Dao'), serviceId = await spa.service('Thai massage', [dao]);
		await appointment(spa.t, { staffId: dao, serviceId, start: at('14:00'), end: at('15:00'), blockedUntil: at('15:15') });
		await expect(add(spa, dao, at('13:45'), 30)).rejects.toThrow('Dao has a booking 14:00 to 15:15. Choose another place.');
		// Getting the room ready counts too.
		await expect(add(spa, dao, at('15:00'), 30)).rejects.toThrow('Dao has a booking 14:00 to 15:15. Choose another place.');
		await expect(add(spa, dao, at('20:45'), 30)).rejects.toThrow('Breaks must fall inside a shift');
		await add(spa, dao, at('15:15'), 30);
		await expect(add(spa, dao, at('15:30'), 30)).rejects.toThrow('Breaks cannot overlap');
		await spa.t.run(ctx => ctx.db.insert('staffTimeOff', { staffId: dao, start: at('18:00'), end: at('19:00'), label: 'Dentist' }));
		await expect(add(spa, dao, at('17:45'), 30)).rejects.toThrow('Dao is away until 19:00. Choose another place.');
		const off = await spa.therapist('Nok');
		await plan(spa, off, []);
		await expect(add(spa, off, at('12:00'), 30)).rejects.toThrow('Nok is off that day. Choose another place.');
		await spa.t.run(ctx => ctx.db.patch(dao, { status: 'archived' }));
		await expect(add(spa, dao, at('17:00'), 30)).rejects.toThrow('Dao is archived');
	});
});

describe('on days made up at random', () => {
	it('every place offered is saved, and none is left out that would be', async () => {
		let saved = 0, refused = 0;
		for (let seed = 1; seed <= 40; seed++) {
			const roll = dice(seed * 977), spa = await emptySpa({ beds: roll.pick([0, 1]), whenBedsFull: 'never' });
			await insertDay(spa.t, roll, randomDay(roll, at('00:00'), roll.pick([0, 1, 2, 3])));
			for (let turn = 0; turn < 4; turn++) {
				const minutes = roll.pick([15, 30, 45, 60, 90]), { people, day: one, choosing } = await places(spa, minutes);
				const open = openRanges(people, one.therapists, startsIn(one.therapists.flatMap(person => person.open)));
				// What the screen works out for itself is what the server said.
				expect([...open].map(([id, ranges]) => [id, ranges])).toEqual(one.therapists.map(person => [person.id, person.open]));
				const person = roll.pick(one.therapists), start = at('00:00') + 15 * MIN * roll.upTo(95), offered = startsIn(person.open).includes(start);
				if (offered) {
					expect((await add(spa, person.id, start, minutes)).batchId, `day ${seed}`).toBeTruthy();
					saved++;
				} else {
					await expect(add(spa, person.id, start, minutes), `day ${seed} ${person.name} ${clock(start)}`).rejects.toThrow();
					refused++;
				}
				const first = firstPlace(people, one.therapists, startsIn(one.therapists.flatMap(({ open }) => open)), choosing!);
				if (first && !offered) await add(spa, first.staffIds[0], first.start, minutes);
			}
		}
		expect([saved > 30, refused > 60], `${saved} ${refused}`).toEqual([true, true]);
	}, 60_000);
});
