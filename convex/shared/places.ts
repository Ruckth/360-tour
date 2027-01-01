import type { Range } from './schedule';
import type { FirstPlace } from './siteSettings';

/**
 * Where a massage fits and which place is offered first. One set of rules for the calendar, the booking
 * form, the chat and the save, so what a screen marks is what the save picks.
 */

const MINUTE = 60_000;
/** Bookings start on the quarter hour. */
export const START_STEP_MS = 15 * MINUTE;
/** How much later than the first free time "Fill gaps" and "Fair turns" may look. */
export const LATER_MS = 30 * MINUTE;
/** People who come together, each with their own therapist. */
export const MAX_TOGETHER = 4;

/** A therapist's day: `free` are the stretches nothing is in, in time order; `massages` those that start that day. */
export type Therapist<Id extends string = string> = { id: Id; name: string; massages: number; free: readonly Range[] };

/** One person to book: how long their therapist is taken, and who can do it (one, when the guest asked for them). */
export type Person<Id extends string = string> = { occupyMs: number; can: readonly Id[] };

/** `shortestMs`: the shortest massage on sale with its turnaround. A smaller hole can't be sold. */
export type Choosing = { rule: FirstPlace; shortestMs: number };

/** A therapist for each person, in the people's order, starting together. */
export type Team<Id extends string = string> = { start: number; staffIds: Id[] };

/** What is left of `window` outside the busy ranges (merged, in time order). */
export function freeStretches(busy: readonly Range[], [from, to]: Range): Range[] {
	const free: Range[] = [];
	let cursor = from;
	for (const [start, end] of busy) {
		if (start > cursor) free.push([cursor, Math.min(start, to)]);
		cursor = Math.max(cursor, end);
	}
	if (cursor < to) free.push([cursor, to]);
	return free;
}

const stretchAt = (free: readonly Range[], start: number, until: number) => free.find(([from, to]) => from <= start && until <= to);

export const fitsAt = (therapist: Pick<Therapist, 'free'>, start: number, occupyMs: number) => stretchAt(therapist.free, start, start + occupyMs) !== undefined;

/** Milliseconds nobody can sell once this massage is in: a hole before or after it, shorter than the shortest massage. */
export function uselessMs(free: readonly Range[], start: number, occupyMs: number, shortestMs: number): number {
	const stretch = stretchAt(free, start, start + occupyMs);
	if (!stretch) return 0;
	const useless = (hole: number) => hole < shortestMs ? hole : 0;
	return useless(start - stretch[0]) + useless(stretch[1] - start - occupyMs);
}

/** Plain order, the same in every browser and on the server. */
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

type Scored<Id extends string> = { ids: Id[]; names: string[]; useless: number; massages: number };

/** The fewest useless minutes, then the fewest massages that day; "Fair turns" the other way round. Then by name. */
function better<Id extends string>(a: Scored<Id>, b: Scored<Id>, rule: FirstPlace): number {
	const useless = a.useless - b.useless;
	const massages = a.massages - b.massages;
	const byWork = rule === 'fair_turns' ? massages || useless : useless || massages;
	if (byWork) return byWork;
	for (let i = 0; i < a.names.length; i++) {
		const byName = order(a.names[i], b.names[i]);
		if (byName) return byName;
	}
	for (let i = 0; i < a.ids.length; i++) {
		const byId = order(a.ids[i], b.ids[i]);
		if (byId) return byId;
	}
	return 0;
}

function bestTeam<Id extends string>(people: readonly Person<Id>[], therapists: readonly Therapist<Id>[], start: number, { rule, shortestMs }: Choosing, must?: Id): Scored<Id> | null {
	const choices: Scored<Id>[][] = [];
	for (const person of people) {
		const free = therapists.filter(one => person.can.includes(one.id) && fitsAt(one, start, person.occupyMs))
			.map((one): Scored<Id> => ({ ids: [one.id], names: [one.name], useless: uselessMs(one.free, start, person.occupyMs, shortestMs), massages: one.massages }))
			.sort((a, b) => better(a, b, rule));
		if (!free.length) return null;
		// The others take at most `people.length - 1` of these, so anybody further down is never the best.
		choices.push(free.filter((one, i) => i < people.length || one.ids[0] === must));
	}
	let best: Scored<Id> | null = null;
	const add = (team: Scored<Id>) => {
		const next = choices[team.ids.length];
		if (!next) {
			if ((!must || team.ids.includes(must)) && (!best || better(team, best, rule) < 0)) best = team;
			return;
		}
		for (const one of next) {
			if (team.ids.includes(one.ids[0])) continue;
			add({ ids: [...team.ids, ...one.ids], names: [...team.names, ...one.names], useless: team.useless + one.useless, massages: team.massages + one.massages });
		}
	};
	add({ ids: [], names: [], useless: 0, massages: 0 });
	return best;
}

/**
 * Who takes whom when everybody starts at `start`, or null when it doesn't fit. `must`: this therapist has
 * to be one of them (staff tapped a place in their column).
 */
export function teamAt<Id extends string>(people: readonly Person<Id>[], therapists: readonly Therapist<Id>[], start: number, choosing: Choosing, must?: Id): Team<Id> | null {
	const team = bestTeam(people, therapists, start, choosing, must);
	return team && { start, staffIds: team.ids };
}

/** Every way to give each of them their own therapist at `start`, the one `teamAt` picks first; of many people the best few for each. */
export function teamsAt<Id extends string>(people: readonly Person<Id>[], therapists: readonly Therapist<Id>[], start: number, { rule, shortestMs }: Choosing): Team<Id>[] {
	const few = people.length > 2 ? 5 : people.length > 1 ? 8 : therapists.length;
	const choices = people.map(person => therapists.filter(one => person.can.includes(one.id) && fitsAt(one, start, person.occupyMs))
		.map((one): Scored<Id> => ({ ids: [one.id], names: [one.name], useless: uselessMs(one.free, start, person.occupyMs, shortestMs), massages: one.massages }))
		.sort((a, b) => better(a, b, rule)).slice(0, few));
	let teams: Scored<Id>[] = [{ ids: [], names: [], useless: 0, massages: 0 }];
	for (const choice of choices) teams = teams.flatMap(team => choice.filter(one => !team.ids.includes(one.ids[0]))
		.map(one => ({ ids: [...team.ids, ...one.ids], names: [...team.names, ...one.names], useless: team.useless + one.useless, massages: team.massages + one.massages })));
	return teams.sort((a, b) => better(a, b, rule)).map(team => ({ start, staffIds: team.ids }));
}

/**
 * The place offered first among `starts` (in time order).
 * - `soonest`: the first free time.
 * - `fill_gaps`: up to 30 minutes later, if that place leaves no useless hole.
 * - `fair_turns`: up to 30 minutes later, for whoever has the fewest massages that day.
 * With one start in the list only the therapist is chosen, so a time a guest asked for never changes.
 */
export function firstPlace<Id extends string>(people: readonly Person<Id>[], therapists: readonly Therapist<Id>[], starts: readonly number[], choosing: Choosing): Team<Id> | null {
	let first: (Scored<Id> & { start: number }) | null = null;
	let fairest: (Scored<Id> & { start: number }) | null = null;
	for (const start of starts) {
		if (first && start > first.start + LATER_MS) break;
		const team = bestTeam(people, therapists, start, choosing);
		if (!team) continue;
		first ??= { ...team, start };
		if (choosing.rule === 'soonest') break;
		if (choosing.rule === 'fill_gaps' && !team.useless) return { start, staffIds: team.ids };
		if (choosing.rule === 'fair_turns' && (!fairest || team.massages < fairest.massages)) fairest = { ...team, start };
	}
	const chosen = fairest ?? first;
	return chosen && { start: chosen.start, staffIds: chosen.ids };
}

/** Starts a therapist can take, joined: every quarter hour from `first` to `last`. */
export type OpenRange = { first: number; last: number };

/** Whether each of these people can have a therapist of their own, out of those free for them. */
function eachHasOne<Id extends string>(freeFor: readonly (readonly Id[])[], taken: readonly Id[] = []): boolean {
	if (!freeFor.length) return true;
	const [next, ...rest] = [...freeFor].sort((a, b) => a.length - b.length);
	return next.some(id => !taken.includes(id) && eachHasOne(rest, [...taken, id]));
}

/** For each therapist, the starts among `starts` where somebody of these people can be theirs and all the others fit too. */
export function openRanges<Id extends string>(people: readonly Person<Id>[], therapists: readonly Therapist<Id>[], starts: readonly number[]): Map<Id, OpenRange[]> {
	const open = new Map(therapists.map(({ id }) => [id, [] as OpenRange[]]));
	const able = people.map(person => therapists.filter(one => person.can.includes(one.id)));
	for (const start of starts) {
		const freeFor = people.map((person, i) => able[i].filter(one => fitsAt(one, start, person.occupyMs)).map(one => one.id));
		if (!eachHasOne(freeFor)) continue;
		for (const [id, ranges] of open) {
			if (!freeFor.some((ids, i) => ids.includes(id) && eachHasOne(freeFor.filter((_, other) => other !== i), [id]))) continue;
			const last = ranges[ranges.length - 1];
			if (last && last.last + START_STEP_MS === start) last.last = start;
			else ranges.push({ first: start, last: start });
		}
	}
	return open;
}

/** Every start in these ranges once, in time order: what `firstPlace` chooses from. */
export function startsIn(ranges: readonly OpenRange[], since = 0): number[] {
	const starts = new Set<number>();
	for (const { first, last } of ranges) for (let start = first; start <= last; start += START_STEP_MS) if (start >= since) starts.add(start);
	return [...starts].sort((a, b) => a - b);
}
