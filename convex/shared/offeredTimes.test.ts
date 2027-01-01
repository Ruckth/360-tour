import { describe, expect, it } from 'vitest';
import { dice } from '../testing/spaDay.test-support';
import { offeredTimes, oneMoreTime, TIMES_OFFERED } from './offeredTimes';
import { openRanges, startsIn, type Choosing, type Person, type Therapist } from './places';
import { FIRST_PLACES } from './siteSettings';
import { resortDateTime, resortLocalParts } from './time';

const MIN = 60_000, HOUR = 60 * MIN, DATE = '2026-09-25', NEXT = '2026-09-26', THIRD = '2026-09-27';
const at = (time: string, date = DATE) => resortDateTime(date, time);
const said = (times: readonly number[]) => times.map(time => { const { date, time: clock } = resortLocalParts(time); return `${date.slice(-2)} ${clock}`; });
const choosing: Choosing = { rule: 'soonest', shortestMs: 45 * MIN };
const anna: Person = { occupyMs: 75 * MIN, can: ['dao', 'mali'] };

/** A day as the calendar reads it: who works, and what is free of them. */
function day(free: Record<string, [string, string][]>, { date = DATE, people = [anna] } = {}) {
	const team: Therapist[] = Object.entries(free).map(([id, ranges]) => ({ id, name: id, massages: 0, free: ranges.map(([from, to]) => [at(from, date), at(to, date)] as [number, number]) }));
	const quarters = Array.from({ length: 96 }, (_, i) => at('00:00', date) + i * 15 * MIN), open = openRanges(people, team, quarters);
	return { therapists: team.map(one => ({ ...one, open: open.get(one.id) ?? [] })) };
}
const offer = (days: ReturnType<typeof day>[], { people = [anna], now = at('07:00'), rule = choosing } = {}) => said(offeredTimes(days, people, rule, now));

describe('one more time beside those chosen', () => {
	const more = (free: string[], chosen: string[], now = '07:00') => { const one = oneMoreTime(free.map(time => at(time)), chosen.map(time => at(time)), at(now)); return one === undefined ? null : said([one])[0]; };
	it('the first that is two hours from each of them; else any other that is free', () => {
		expect(more(['11:00', '12:00', '12:15', '14:00', '18:00'], ['12:00', '18:00'])).toBe('25 14:00');
		expect(more(['11:00', '12:00', '12:15'], ['12:00'])).toBe('25 11:00');
		expect([more(['12:00'], ['12:00']), more([], ['12:00'])]).toEqual([null, null]);
	});
	it('never one that is over, and one within the hour only when there is no other', () => {
		expect(more(['11:00', '11:15', '15:00'], ['18:00'], '11:00')).toBe('25 15:00');
		expect(more(['11:00', '11:15'], ['18:00'], '11:00')).toBe('25 11:15');
		expect(more(['11:00', '11:15'], ['18:00'], '11:15')).toBeNull();
	});
});

describe('the free times to send a guest', () => {
	it('spreads over the day, on the hour: the first place, the middle, the last', () => {
		expect(offer([day({ dao: [['09:00', '21:00']] }), day({ dao: [['09:00', '21:00']] }, { date: NEXT })])).toEqual(['25 09:00', '25 14:00', '25 19:00']);
	});
	it('leaves out what a guest can’t come to any more: the next hour', () => {
		expect(offer([day({ dao: [['09:00', '21:00']] })], { now: at('12:20') })).toEqual(['25 13:30', '25 16:00', '25 19:00']);
	});
	it('fills up from the next days when this one has too few, and says fewer when the week has no more', () => {
		const short = day({ dao: [['16:00', '18:00']] }), full = day({ dao: [] }, { date: NEXT }), third = day({ mali: [['10:00', '12:00'], ['15:00', '17:00']] }, { date: THIRD });
		expect(offer([short, full, third])).toEqual(['25 16:00', '27 10:00', '27 15:00']);
		expect(offer([short, full])).toEqual(['25 16:00']);
		expect(offer([full])).toEqual([]);
		expect(offer([])).toEqual([]);
	});
	it('two who come together are offered only when two are free at once', () => {
		const both = [anna, anna], team = { dao: [['09:00', '12:00'], ['15:00', '18:00']], mali: [['10:30', '17:00']] } as Record<string, [string, string][]>;
		expect(offer([day(team, { people: both })], { people: both })).toEqual(['25 10:30', '25 15:00']);
	});
	it('no hole too small to sell where the spa fills gaps first', () => {
		const team = { dao: [['09:30', '13:00']] } as Record<string, [string, string][]>;
		expect(offer([day(team)], { now: at('08:40') })).toEqual(['25 09:45', '25 11:45']);
		expect(offer([day(team)], { now: at('08:40'), rule: { ...choosing, rule: 'fill_gaps' } })).toEqual(['25 10:15']);
	});
	it('days made up at random: never more than three, all free, in order, apart, and not too soon', () => {
		let offered = 0, twice = 0;
		for (let seed = 1; seed <= 400; seed++) {
			const roll = dice(seed * 17), now = at('06:00') + roll.pick([0, 15, 200, 500, 700]) * MIN, people = Array.from({ length: roll.pick([1, 1, 2, 3]) }, () => anna);
			const free = () => Array.from({ length: roll.pick([0, 1, 2, 3]) }, (_, i) => { const from = 8 + i * 4 + roll.pick([0, 1, 2]); return [`${String(from).padStart(2, '0')}:00`, `${String(from + roll.pick([1, 2, 2])).padStart(2, '0')}:30`] as [string, string]; });
			const days = [DATE, NEXT, THIRD].map(date => day({ dao: free(), mali: free() }, { date, people }));
			const starts = offeredTimes(days, people, { ...choosing, rule: roll.pick(FIRST_PLACES) }, now);
			const open = new Set(days.flatMap(one => startsIn(one.therapists.flatMap(person => person.open), now + HOUR)));
			expect(starts.length).toBeLessThanOrEqual(TIMES_OFFERED);
			expect(starts.every(start => open.has(start)), `seed ${seed}`).toBe(true);
			expect(starts.length > 0, `seed ${seed}`).toBe(open.size > 0);
			for (const [i, start] of starts.entries()) if (i) expect(start - starts[i - 1], `seed ${seed}`).toBeGreaterThanOrEqual(2 * HOUR);
			offered += starts.length; twice += Number(starts.length === TIMES_OFFERED);
		}
		expect([offered > 500, twice > 50]).toEqual([true, true]);
	});
});
