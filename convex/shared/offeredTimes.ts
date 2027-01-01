import { firstPlace, startsIn, type Choosing, type OpenRange, type Person, type Therapist } from './places';

/** How many free times staff send a guest who asks. */
export const TIMES_OFFERED = 3;
const HOUR = 3_600_000;
/** Between two of one day: closer is no choice. */
const APART_MS = 2 * HOUR;
/** A guest has to read it, answer and come. */
const SOON_MS = HOUR;

type Day<Id extends string> = { therapists: readonly (Therapist<Id> & { open: readonly OpenRange[] })[] };

/** One more beside those chosen, from what is free: no closer to them than the others are, where the week has such a one. */
export function oneMoreTime(free: readonly number[], chosen: readonly number[], now: number): number | undefined {
	const left = free.filter(start => start > now && !chosen.includes(start)), inTime = left.filter(start => start >= now + SOON_MS);
	return inTime.find(start => chosen.every(one => Math.abs(start - one) >= APART_MS)) ?? inTime[0] ?? left[0];
}

/** Resort hours are whole hours from UTC. */
const onTheHour = (time: number) => Math.floor(time / HOUR) * HOUR;

/**
 * Different times to offer: over the first day with places, from its first to its last, and over the next days
 * when that one has too few. Each is the place the calendar would mark first from that hour on.
 */
export function offeredTimes<Id extends string>(days: readonly Day<Id>[], people: readonly Person<Id>[], choosing: Choosing, now: number): number[] {
	const offered: number[] = [];
	for (const { therapists } of days) {
		const wanted = TIMES_OFFERED - offered.length;
		const starts = startsIn(therapists.flatMap(({ open }) => open), now + SOON_MS);
		if (!wanted || !starts.length) continue;
		const from = (time: number) => firstPlace(people, therapists, starts.filter(start => start >= time), choosing)?.start;
		const first = from(starts[0]), last = starts[starts.length - 1];
		if (first === undefined) continue;
		let before = first;
		offered.push(first);
		for (let i = 1; i < wanted; i++) {
			const next = from(Math.max(before + APART_MS, onTheHour(first + (last - first) * i / (wanted - 1))));
			if (next === undefined) break;
			offered.push(next);
			before = next;
		}
	}
	return offered;
}
