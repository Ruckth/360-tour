import { mergeRanges, type Range } from './schedule';
import { freeStretches } from './places';

/** A visit that takes a therapist's time: the massage, then the turnaround until the room is ready. */
export type Visit = { start: number; end: number; blockedUntil: number };

/**
 * How one therapist's time in `window` is used. Shift time is the rostered hours less breaks and time off.
 * `booked` and `turnaround` are what of the shift they take; `outside` is massage time that isn't in the shift;
 * `free` are the stretches of the shift with nothing in them, in time order.
 */
export type TimeUse = { shiftMs: number; bookedMs: number; turnaroundMs: number; outsideMs: number; free: Range[] };

/** What of `ranges` lies outside `taken` (merged, in time order). */
const without = (ranges: readonly Range[], taken: readonly Range[]) => ranges.flatMap((range) => freeStretches(taken, range).filter(([from, to]) => to > from));
const within = (ranges: readonly Range[], bounds: readonly Range[]) => without(ranges, without(ranges, bounds));
const length = (ranges: readonly Range[]) => ranges.reduce((sum, [from, to]) => sum + to - from, 0);

/** `working` and `away` may be given in any order and overlap; cancelled and no-show visits must be left out. */
export function timeUse(window: Range, working: Range[], away: Range[], visits: readonly Visit[]): TimeUse {
	const [from, to] = window;
	const shift = without(mergeRanges(working), mergeRanges(away));
	const massage = mergeRanges(visits.map((visit): Range => [Math.max(from, visit.start), Math.min(to, visit.end)]));
	const after = mergeRanges(visits.map((visit): Range => [visit.end, visit.blockedUntil]));
	const taken = mergeRanges(visits.map((visit): Range => [visit.start, visit.blockedUntil]));
	return {
		shiftMs: length(shift),
		bookedMs: length(within(massage, shift)),
		turnaroundMs: length(within(without(after, massage), shift)),
		outsideMs: length(without(massage, shift)),
		free: without(shift, taken),
	};
}
