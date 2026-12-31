import { describe, expect, it } from 'vitest';
import { bedless, dice, fits, plainFirst, randomDay, teams, type PlainDay, type PlainGuest } from '../testing/spaDay.test-support';
import { bedSteps, bedsClosed, bedsShort, bedsShortText, bedsWithin } from './beds';
import { firstPlace, freeStretches, openRanges, START_STEP_MS, teamAt, uselessMs, type Therapist } from './places';
import { FIRST_PLACES } from './siteSettings';
import { mergeRanges, type Range } from './schedule';

const DAY = 86_400_000;
const midnight = Date.parse('2026-09-25T00:00:00+07:00');
const at = (time: string, days = 0) => midnight + days * DAY + (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) * 60_000;
const min = (n: number) => n * 60_000;
const starts = Array.from({ length: 96 }, (_, i) => midnight + i * START_STEP_MS);

/** The same day as the real rules read it: what each therapist is busy with, joined. */
function therapistsOf(day: PlainDay, without: string[] = []): Therapist[] {
	const window: Range = [midnight - DAY, midnight + 2 * DAY];
	return day.people.map(person => {
		const mine = day.bookings.filter(row => row.who === person.id && !without.includes(row.id));
		const working = freeStretches(mergeRanges(person.works), window);
		return {
			id: person.id, name: person.name, massages: mine.filter(row => row.from >= midnight && row.from < midnight + DAY).length,
			free: freeStretches(mergeRanges([...working, ...person.off, ...mine.map((row): Range => [row.from, row.to])]), window),
		};
	});
}

function randomGuests(roll: ReturnType<typeof dice>, day: PlainDay, count: number): PlainGuest[] {
	return Array.from({ length: count }, () => ({ ms: min(roll.pick([45, 60, 75, 90, 105])), can: day.people.filter(() => roll.chance(0.75)).map(person => person.id), bed: roll.chance(0.8) }));
}

describe('beds', () => {
	it('says the most in use within an hour, for the numbers beside the hours', () => {
		const steps = bedSteps([[at('10:00'), at('11:15')], [at('10:45'), at('12:00')], [at('10:50'), at('11:00')]]);
		const hour = (from: string, to: string) => bedsWithin(steps, at(from), at(to));
		expect([hour('09:00', '10:00'), hour('10:00', '10:45'), hour('10:00', '11:00'), hour('11:00', '12:00'), hour('12:00', '13:00')]).toEqual([0, 1, 3, 2, 0]);
	});
	it('counts one bed per massage from its start until its turnaround is over', () => {
		expect(bedSteps([[at('13:00'), at('14:00')], [at('13:30'), at('14:30')], [at('14:30'), at('15:00')]])).toEqual([
			{ from: at('13:00'), to: at('13:30'), count: 1 }, { from: at('13:30'), to: at('14:00'), count: 2 }, { from: at('14:00'), to: at('15:00'), count: 1 },
		]);
		expect(bedSteps([])).toEqual([]);
	});
	it('says how many are needed, how many there are and when', () => {
		const inUse = bedSteps([[at('13:00'), at('14:30')], [at('13:30'), at('14:30')], [at('16:00'), at('17:00')]]);
		const short = bedsShort(2, inUse, [[at('14:00'), at('15:15')]]);
		expect(short).toEqual({ needed: 3, have: 2, from: at('14:00'), to: at('14:30') });
		expect(bedsShortText(short!)).toBe('3 beds needed, you have 2 (14:00 to 14:30).');
		// From the moment one is free again it fits.
		expect(bedsShort(2, inUse, [[at('14:30'), at('15:45')]])).toBeNull();
		// Two people need two.
		expect(bedsShort(2, inUse, [[at('16:30'), at('17:30')], [at('16:30'), at('17:30')]])).toMatchObject({ needed: 3, from: at('16:30'), to: at('17:00') });
	});
	it('counts nothing until somebody sets a number, or when no bed is needed', () => {
		const inUse = bedSteps([[at('13:00'), at('14:00')]]);
		expect(bedsShort(0, inUse, [[at('13:00'), at('14:00')]])).toBeNull();
		expect(bedsShort(1, inUse, [])).toBeNull();
	});
	it('never holds against a booking the bed it has already', () => {
		const inUse = bedSteps([[at('13:00'), at('15:00')], [at('13:00'), at('15:00')]]);
		const held: Range[] = [[at('13:00'), at('14:00')]];
		// Three in a room for two already: another therapist at the same time makes it no worse.
		expect(bedsShort(2, inUse, [[at('13:00'), at('14:00')]], held)).toBeNull();
		expect(bedsShort(2, inUse, [[at('13:15'), at('14:15')]], held)).toEqual({ needed: 3, have: 2, from: at('14:00'), to: at('14:15') });
	});
	it('keeps a full time from the right people only', () => {
		const closed = (whenFull: 'warn' | 'warn_hide_online' | 'never', have = 2) => [bedsClosed({ have, whenFull }, false), bedsClosed({ have, whenFull }, true)];
		expect([closed('warn'), closed('warn_hide_online'), closed('never')]).toEqual([[false, false], [false, true], [true, true]]);
		expect(closed('never', 0)).toEqual([false, false]);
	});
});

describe('the first place', () => {
	const free = (name: string, massages: number, ...stretches: [string, string][]): Therapist => ({ id: name, name, massages, free: stretches.map(([a, b]): Range => [at(a), at(b)]) });
	const guest = { occupyMs: min(75), can: ['Dao', 'Mali', 'Nok', 'Ploy'] };
	const choose = (rule: (typeof FIRST_PLACES)[number], therapists: Therapist[], from = '14:00', to = '18:00') => {
		const place = firstPlace([guest], therapists, starts.filter(start => start >= at(from) && start <= at(to)), { rule, shortestMs: min(75) });
		return place && `${new Date(place.start + 7 * 3_600_000).toISOString().slice(11, 16)} ${place.staffIds[0]}`;
	};
	it('counts a hole as useless only when the shortest massage does not fit in it', () => {
		const stretch: Range[] = [[at('13:00'), at('16:45')]];
		expect(uselessMs(stretch, at('14:00'), min(75), min(75))).toBe(min(60));
		expect(uselessMs(stretch, at('14:15'), min(75), min(75))).toBe(0);
		expect(uselessMs(stretch, at('13:00'), min(75), min(75))).toBe(0);
		expect(uselessMs(stretch, at('15:30'), min(75), min(75))).toBe(0);
	});
	it('soonest: the first free time, for whoever is left with the smallest hole, then the fewest massages, then the name', () => {
		expect(choose('soonest', [free('Mali', 0, ['13:30', '19:00']), free('Nok', 5, ['14:00', '19:00'])])).toBe('14:00 Nok');
		expect(choose('soonest', [free('Mali', 3, ['14:00', '19:00']), free('Nok', 1, ['14:00', '19:00'])])).toBe('14:00 Nok');
		expect(choose('soonest', [free('Nok', 1, ['14:00', '19:00']), free('Mali', 1, ['14:00', '19:00'])])).toBe('14:00 Mali');
		expect(choose('soonest', [free('Mali', 0, ['14:15', '19:00']), free('Nok', 9, ['13:30', '19:00'])])).toBe('14:00 Nok');
	});
	it('fill_gaps: up to 30 minutes later when that leaves no hole, else as soonest', () => {
		const gap = free('Nok', 0, ['13:30', '19:00']);
		expect(choose('fill_gaps', [gap, free('Mali', 9, ['14:30', '19:00'])])).toBe('14:30 Mali');
		// Its own hole is gone at 14:45, which is too late.
		expect(choose('fill_gaps', [gap])).toBe('14:00 Nok');
		expect(choose('fill_gaps', [gap, free('Mali', 0, ['14:45', '19:00'])])).toBe('14:00 Nok');
	});
	it('fair_turns: up to 30 minutes later, for whoever has the fewest massages', () => {
		const busy = free('Nok', 4, ['14:00', '19:00']);
		expect(choose('fair_turns', [busy, free('Mali', 1, ['14:20', '19:00'])])).toBe('14:30 Mali');
		expect(choose('fair_turns', [busy, free('Mali', 1, ['14:45', '19:00'])])).toBe('14:00 Nok');
	});
	it('never changes a time that was asked for', () => {
		const day = [free('Nok', 4, ['13:30', '19:00']), free('Mali', 0, ['14:30', '19:00'])];
		for (const rule of FIRST_PLACES) expect(choose(rule, day, '14:00', '14:00')).toBe('14:00 Nok');
	});
	it('gives people who come together their own therapists, whoever the choice falls on first', () => {
		const day = [free('Dao', 0, ['14:00', '19:00']), free('Mali', 0, ['14:00', '19:00'])];
		const people = [{ occupyMs: min(75), can: ['Dao', 'Mali'] }, { occupyMs: min(105), can: ['Dao'] }];
		expect(teamAt(people, day, at('14:00'), { rule: 'soonest', shortestMs: min(75) })).toEqual({ start: at('14:00'), staffIds: ['Mali', 'Dao'] });
		expect(teamAt([...people, people[0]], day, at('14:00'), { rule: 'soonest', shortestMs: min(75) })).toBeNull();
	});
	it('puts the tapped therapist in the team', () => {
		const day = ['Dao', 'Mali', 'Nok'].map(name => free(name, 0, ['14:00', '19:00']));
		const people = [guest, guest];
		const choosing = { rule: 'soonest', shortestMs: min(75) } as const;
		expect(teamAt(people, day, at('14:00'), choosing)?.staffIds).toEqual(['Dao', 'Mali']);
		expect(teamAt(people, day, at('14:00'), choosing, 'Nok')?.staffIds).toEqual(['Dao', 'Nok']);
	});
});

describe('days made up at random, against the plain rule', () => {
	it('finds the same places, the same first one and the same missing beds, for one to four people', () => {
		let places = 0, short = 0, moved = 0;
		for (let seed = 1; seed <= 250; seed++) {
			const roll = dice(seed), day = randomDay(roll, midnight, roll.pick([0, 1, 2, 3, 4]));
			const guests = randomGuests(roll, day, roll.pick([1, 1, 1, 2, 2, 3, 4]));
			const without = roll.chance(0.3) ? day.bookings.slice(0, 2).map(row => row.id) : [];
			const therapists = therapistsOf(day, without), people = guests.map(guest => ({ occupyMs: guest.ms, can: guest.can }));
			const shortest = min(roll.pick([45, 60, 75]));
			const ranges = openRanges(people, therapists, starts);
			const inUse = bedSteps(day.bookings.filter(row => row.bed && !without.includes(row.id)).map((row): Range => [row.from, row.to]));
			const held = day.bookings.filter(row => row.bed && without.includes(row.id)).map((row): Range => [row.from, row.to]);
			for (const start of starts) {
				const all = teams(day, guests, start, without);
				for (const person of day.people) {
					const open = ranges.get(person.id)!.some(range => range.first <= start && start <= range.last);
					expect(open, `day ${seed}, ${person.id}, ${new Date(start).toISOString()}`).toBe(all.some(team => team.includes(person.id)));
					if (open) places++;
				}
				const missing = bedless(day, guests, start, without);
				const found = bedsShort(day.beds, inUse, guests.filter(guest => guest.bed).map((guest): Range => [start, start + guest.ms]), held);
				expect(found !== null, `beds on day ${seed}, ${new Date(start).toISOString()}`).toBe(missing.length > 0);
				if (!found) continue;
				short++;
				if (held.length) moved++;
				expect(found.needed).toBe(Math.max(...missing.map(([, needed]) => needed)));
				expect(missing.some(([moment]) => moment === found.from) && !missing.some(([moment]) => moment === found.to)).toBe(true);
			}
			for (const rule of FIRST_PLACES) {
				const plain = plainFirst(day, guests, starts, rule, shortest, [midnight, midnight + DAY], without);
				expect(firstPlace(people, therapists, starts, { rule, shortestMs: shortest }), `first on day ${seed}, ${rule}`).toEqual(plain && { start: plain.start, staffIds: plain.team });
			}
		}
		// The days are worth something: many places, many without a bed, some for a booking being moved.
		expect(places).toBeGreaterThan(10_000);
		expect(short).toBeGreaterThan(3_000);
		expect(moved).toBeGreaterThan(300);
	}, 60_000);
	it('has a plain rule that says no when somebody is taken', () => {
		const day: PlainDay = { people: [{ id: 'a', name: 'A', works: [[at('10:00'), at('18:00')]], off: [[at('12:00'), at('13:00')]] }], bookings: [{ id: 'b', who: 'a', from: at('14:00'), to: at('15:15'), bed: true }], beds: 1 };
		expect([fits(day, 'a', at('10:00'), min(120)), fits(day, 'a', at('10:15'), min(120)), fits(day, 'a', at('13:00'), min(60)), fits(day, 'a', at('13:00'), min(75)), fits(day, 'a', at('17:00'), min(75))]).toEqual([true, false, true, false, false]);
	});
});
