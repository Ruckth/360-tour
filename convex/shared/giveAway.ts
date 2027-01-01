import { teamAt, teamsAt, type Choosing, type Person, type Team, type Therapist } from './places';
import { mergeRanges, type Range } from './schedule';

/**
 * Who takes over when therapists are away: everybody who can keep their time gets a therapist who is free then, by the
 * rule every screen chooses with (shared/places). Pure, so the list on screen is what one press saves.
 */

/** People who start together: all of them are given away, or none. `frees`: what their own therapist has free without them. */
export type GiveUnit<Id extends string = string> = { key: string; start: number; people: (Person<Id> & { from: Id; frees: readonly Range[] })[] };

/** Tries before the best found so far is good enough; a day of a spa needs a few dozen. */
const TRIES = 2000;

const end = (unit: GiveUnit) => unit.start + Math.max(...unit.people.map(person => person.occupyMs));

/** The day once this unit is with its new therapists. */
function given<Id extends string>(day: readonly Therapist<Id>[], unit: GiveUnit<Id>, team: readonly Id[]): Therapist<Id>[] {
	return day.map(one => {
		const taken = unit.people.find((_, i) => team[i] === one.id), left = unit.people.filter(person => person.from === one.id).flatMap(person => person.frees);
		if (!taken && !left.length) return one;
		const free = left.length ? mergeRanges([...one.free, ...left].map(([from, to]): Range => [from, to])) : one.free;
		if (!taken) return { ...one, free };
		const [from, to] = [unit.start, unit.start + taken.occupyMs];
		return { ...one, massages: one.massages + 1, free: free.flatMap(([a, b]): Range[] => b <= from || a >= to ? [[a, b]] : [[a, from], [to, b]]).filter(([a, b]) => a < b) };
	});
}

/**
 * The therapists for each unit that can keep its time, by `key`: as many people as fit, nobody twice. `day`: the therapists
 * with everybody still where they are. First the choice of the screens, one after the other; another only when that leaves somebody out.
 */
export function giveAway<Id extends string>(units: readonly GiveUnit<Id>[], day: readonly Therapist<Id>[], choosing: Choosing): Map<string, Id[]> {
	const sorted = [...units].sort((a, b) => a.start - b.start || (a.key < b.key ? -1 : 1)), answer = new Map<string, Id[]>();
	let now = [...day];
	for (let from = 0, to = 0; from < sorted.length; from = to) {
		// Only units whose times touch can be in each other's way.
		let until = 0;
		for (to = from; to < sorted.length && (to === from || sorted[to].start < until); to++) until = Math.max(until, end(sorted[to]));
		const group = sorted.slice(from, to), left = group.map((_, i) => group.slice(i).reduce((sum, unit) => sum + unit.people.length, 0));
		let best = { count: 0, teams: new Map<string, Id[]>(), day: now }, tries = TRIES;
		const go = (i: number, day: Therapist<Id>[], count: number, teams: Map<string, Id[]>) => {
			if (count > best.count) best = { count, teams, day };
			if (i === group.length || tries-- <= 0) return;
			const unit = group[i];
			for (const { staffIds } of teamsAt(unit.people, day, unit.start, choosing)) {
				if (count + left[i] <= best.count) return;
				go(i + 1, given(day, unit, staffIds), count + unit.people.length, new Map([...teams, [unit.key, staffIds]]));
			}
			if (count + (left[i + 1] ?? 0) > best.count) go(i + 1, day, count, teams);
		};
		go(0, now, 0, new Map());
		for (const [key, staffIds] of best.teams) answer.set(key, staffIds);
		now = best.day;
	}
	return answer;
}

/** A booking that could go to somebody else at its own time; `frees` as in a unit. */
export type Movable<Id extends string = string> = Person<Id> & { key: string; start: number; from: Id; frees: readonly Range[] };

/**
 * The first of `starts` where these people fit once one other booking is with another free therapist: `to`, chosen by the
 * same rule, and the people with their therapists. One booking goes, never two, and no time changes.
 */
export function oneMove<Id extends string>(people: readonly Person<Id>[], day: readonly Therapist<Id>[], others: readonly Movable<Id>[], starts: readonly number[], choosing: Choosing): (Team<Id> & { key: string; to: Id }) | null {
	const longest = Math.max(...people.map(person => person.occupyMs)), sorted = [...others].sort((a, b) => a.start - b.start || (a.key < b.key ? -1 : 1));
	for (const start of starts) {
		for (const other of sorted) {
			if (other.start >= start + longest || other.start + other.occupyMs <= start) continue;
			for (const { staffIds: [to] } of teamsAt([other], day, other.start, choosing)) {
				const team = teamAt(people, given(day, { key: other.key, start: other.start, people: [other] }, [to]), start, choosing, other.from);
				if (team) return { ...team, key: other.key, to };
			}
		}
	}
	return null;
}
