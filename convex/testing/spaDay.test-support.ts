import type { FirstPlace } from '../shared/siteSettings';

/**
 * The spa's day a second time, in the plainest words, for tests only: five minutes at a time, with no
 * ranges, no indexes and nothing shared with the real rules. The real ones are held against it on days
 * made up at random, so a mistake would have to be made twice.
 */
export const CELL = 5 * 60_000;
const QUARTER = 3 * CELL;

export type PlainBooking = { id: string; who: string; from: number; to: number; bed: boolean };
export type PlainPerson = { id: string; name: string; works: [number, number][]; off: [number, number][] };
export type PlainDay = { people: PlainPerson[]; bookings: PlainBooking[]; beds: number };
/** One guest: how long, who can do it, and whether a bed is needed. */
export type PlainGuest = { ms: number; can: string[]; bed: boolean };

const inside = (at: number, [from, to]: [number, number]) => at >= from && at < to;
const cells = (from: number, to: number) => { const all: number[] = []; for (let at = from; at < to; at += CELL) all.push(at); return all; };

/** Nothing in this person's way at this moment. */
export const idle = (day: PlainDay, who: string, at: number, without: string[] = []) => {
	const person = day.people.find(one => one.id === who)!;
	return person.works.some(range => inside(at, range)) && !person.off.some(range => inside(at, range))
		&& !day.bookings.some(row => row.who === who && !without.includes(row.id) && inside(at, [row.from, row.to]));
};
export const fits = (day: PlainDay, who: string, start: number, ms: number, without: string[] = []) => cells(start, start + ms).every(at => idle(day, who, at, without));

/** Moments where one more bed than now is used, and there are too few: [moment, beds needed]. */
export function bedless(day: PlainDay, guests: PlainGuest[], start: number, without: string[] = []): [number, number][] {
	if (!day.beds) return [];
	const longest = Math.max(...guests.map(guest => guest.ms));
	return cells(start, start + longest).flatMap((at): [number, number][] => {
		const own = guests.filter(guest => guest.bed && at < start + guest.ms).length;
		const before = day.bookings.filter(row => without.includes(row.id) && row.bed && inside(at, [row.from, row.to])).length;
		const others = day.bookings.filter(row => !without.includes(row.id) && row.bed && inside(at, [row.from, row.to])).length;
		return own > before && own + others > day.beds ? [[at, own + others]] : [];
	});
}

/** Every way to give each guest their own therapist at this start. */
export function teams(day: PlainDay, guests: PlainGuest[], start: number, without: string[] = []): string[][] {
	let all: string[][] = [[]];
	for (const guest of guests) all = all.flatMap(team => guest.can.filter(who => !team.includes(who) && fits(day, who, start, guest.ms, without)).map(who => [...team, who]));
	return all;
}

/** How long this person stands idle right before `from` or right after `to`, or 0 when it is long enough to sell. */
function hole(day: PlainDay, who: string, at: number, step: 1 | -1, shortest: number, without: string[]) {
	let length = 0;
	for (let cell = step > 0 ? at : at - CELL; idle(day, who, cell, without); cell += step * CELL) {
		length += CELL;
		if (length >= shortest) return 0;
	}
	return length;
}

/** The place the settings put first, by trying every start and every team. */
export function plainFirst(day: PlainDay, guests: PlainGuest[], starts: number[], rule: FirstPlace, shortest: number, midnight: [number, number], without: string[] = []) {
	const massages = (who: string) => day.bookings.filter(row => row.who === who && !without.includes(row.id) && inside(row.from, midnight)).length;
	const all = starts.flatMap(start => teams(day, guests, start, without).map(team => ({
		start, team,
		useless: team.reduce((sum, who, i) => sum + hole(day, who, start, -1, shortest, without) + hole(day, who, start + guests[i].ms, 1, shortest, without), 0),
		massages: team.reduce((sum, who) => sum + massages(who), 0),
		names: team.map(who => day.people.find(one => one.id === who)!.name).join('\u0000') + '\u0001' + team.join('\u0000'),
	})));
	if (!all.length) return null;
	const first = Math.min(...all.map(one => one.start));
	const soon = all.filter(one => one.start - first <= 30 * 60_000);
	const pick = (from: typeof all, ...by: ((one: (typeof all)[number]) => number)[]) => [...from].sort((a, b) => {
		for (const key of by) if (key(a) !== key(b)) return key(a) - key(b);
		return a.names < b.names ? -1 : 1;
	})[0];
	if (rule === 'fair_turns') return pick(soon, one => one.massages, one => one.start, one => one.useless);
	const whole = soon.filter(one => one.useless === 0);
	if (rule === 'fill_gaps' && whole.length) return pick(whole, one => one.start, one => one.massages);
	return pick(all.filter(one => one.start === first), one => one.useless, one => one.massages);
}

/** Numbers that look random and are the same on every run. */
export function dice(seed: number) {
	let state = seed * 2_654_435_761 % 2 ** 32;
	const next = () => { state = (state * 1_664_525 + 1_013_904_223) % 2 ** 32; return state / 2 ** 32; };
	const upTo = (n: number) => Math.floor(next() * n);
	return { upTo, chance: (part: number) => next() < part, pick: <T>(from: readonly T[]) => from[upTo(from.length)] };
}
export type Dice = ReturnType<typeof dice>;

/** A day made up at random around `midnight`: one to six therapists, shifts, breaks, and bookings that touch, overlap midnight or have no turnaround. */
export function randomDay(roll: Dice, midnight: number, beds: number): PlainDay {
	const at = (minutes: number) => midnight + minutes * 60_000;
	const people = Array.from({ length: 1 + roll.upTo(6) }, (_, i): PlainPerson => {
		const from = 60 * roll.pick([0, 9, 10, 12]), to = 60 * roll.pick([16, 19, 22, 24]);
		return {
			id: `t${i}`, name: roll.pick(['Dao', 'Mali', 'Nok', 'Ploy']) + (roll.chance(0.7) ? i : ''),
			works: [[at(from - 1440), at(to - 1440)], ...(roll.chance(0.9) ? [[at(from), at(to)] as [number, number]] : []), [at(from + 1440), at(to + 1440)]],
			off: roll.chance(0.5) ? [[at(60 * roll.upTo(20) + 15 * roll.upTo(4)), at(60 * 21)]].map(([a]) => [a, a + QUARTER * (1 + roll.upTo(8))] as [number, number]) : [],
		};
	});
	const day: PlainDay = { people, bookings: [], beds };
	for (let n = roll.upTo(people.length * 7); n > 0; n--) {
		const who = roll.pick(people).id, from = at(5 * roll.pick([3, 6, 12]) * roll.upTo(120) - 180), to = from + 60_000 * roll.pick([45, 60, 75, 90, 100, 135]);
		if (!day.bookings.some(row => row.who === who && row.from < to && row.to > from)) day.bookings.push({ id: `b${n}`, who, from, to, bed: roll.chance(0.8) });
	}
	return day;
}
