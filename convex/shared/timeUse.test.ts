import { describe, expect, it } from 'vitest';
import type { Range } from './schedule';
import { timeUse, type Visit } from './timeUse';

const HOUR = 3_600_000;
/** Hours from Monday's midnight: 33 is 09:00 on Tuesday. */
const at = (hour: number) => hour * HOUR;
const span = (from: number, to: number): Range => [at(from), at(to)];
const visit = (from: number, to: number, ready = to): Visit => ({ start: at(from), end: at(to), blockedUntil: at(ready) });
const week = span(0, 168);
const use = (working: Range[], away: Range[] = [], visits: Visit[] = []) => {
	const { shiftMs, bookedMs, turnaroundMs, outsideMs, free } = timeUse(week, working, away, visits);
	return { shift: shiftMs / HOUR, booked: bookedMs / HOUR, turnaround: turnaroundMs / HOUR, outside: outsideMs / HOUR, free: free.map(([from, to]) => [from / HOUR, to / HOUR]) };
};

describe('how a therapist’s time is used', () => {
	it('has nothing without a shift, and a massage booked anyway is outside it', () => {
		expect(use([])).toEqual({ shift: 0, booked: 0, turnaround: 0, outside: 0, free: [] });
		expect(use([], [], [visit(10, 11, 11.25)])).toEqual({ shift: 0, booked: 0, turnaround: 0, outside: 1, free: [] });
	});

	it('takes breaks out of the shift and counts massages and turnaround apart', () => {
		expect(use([span(9, 17)], [span(12, 13)], [visit(9, 10, 10.25), visit(14, 15.5, 15.75)]))
			.toEqual({ shift: 7, booked: 2.5, turnaround: 0.5, outside: 0, free: [[10.25, 12], [13, 14], [15.75, 17]] });
	});

	it('counts a shift and a massage that run past midnight as one stretch', () => {
		expect(use([span(22, 26)], [], [visit(23.5, 25, 25.25)]))
			.toEqual({ shift: 4, booked: 1.5, turnaround: 0.25, outside: 0, free: [[22, 23.5], [25.25, 26]] });
	});

	it('splits a massage that starts before the shift or ends after it, and one in a break', () => {
		expect(use([span(9, 17)], [span(12, 13)], [visit(8, 10), visit(16.5, 18, 18.5), visit(12, 13)]))
			.toEqual({ shift: 7, booked: 1.5, turnaround: 0, outside: 3, free: [[10, 12], [13, 16.5]] });
	});

	it('counts two shifts of different lengths, and a turnaround under the next massage once', () => {
		expect(use([span(9, 17), span(33, 37)], [], [visit(9, 10, 10.5), visit(10.25, 11.25), visit(33, 34)]))
			.toEqual({ shift: 12, booked: 3, turnaround: 0.25, outside: 0, free: [[11.25, 17], [34, 37]] });
	});

	it('leaves a day off out altogether, whole or in part', () => {
		expect(use([span(9, 17), span(33, 41)], [span(0, 24)])).toEqual({ shift: 8, booked: 0, turnaround: 0, outside: 0, free: [[33, 41]] });
		expect(use([span(9, 17)], [span(15, 48)])).toMatchObject({ shift: 6, free: [[9, 15]] });
	});

	it('keeps to the week it is asked about', () => {
		expect(use([span(0, 4)], [], [visit(-1, 1, 1.5)])).toEqual({ shift: 4, booked: 1, turnaround: 0.5, outside: 0, free: [[1.5, 4]] });
	});
});
