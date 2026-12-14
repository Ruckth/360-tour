import { describe, expect, it } from 'vitest';
import { blockMinutes, bookingWindow, serviceMinutes, turnaroundProblem } from './appointmentWindow';

const MINUTE = 60_000;
const start = Date.UTC(2026, 11, 14, 3, 0);

describe('appointment service length and block', () => {
	it('reads the saved service length', () => {
		expect(serviceMinutes({ start, end: start + 90 * MINUTE, serviceDurationMin: 90 })).toBe(90);
		// The saved length wins over the times, so later minutes added after the service don't change it.
		expect(serviceMinutes({ start, end: start + 105 * MINUTE, serviceDurationMin: 90 })).toBe(90);
	});

	it('falls back to end − start for rows saved before the field', () => {
		expect(serviceMinutes({ start, end: start + 60 * MINUTE })).toBe(60);
		expect(serviceMinutes({ start, end: start + 90 * MINUTE, serviceDurationMin: undefined })).toBe(90);
		// Same unrounded division the readers used before.
		expect(serviceMinutes({ start, end: start + 90 * MINUTE + 30_000 })).toBe(90.5);
	});

	it('blocks the staff member for the service, then the turnaround', () => {
		expect(blockMinutes(90, 15)).toBe(105);
		expect(blockMinutes(60, 0)).toBe(60);
	});

	it('builds a new booking window from start, service and turnaround', () => {
		expect(bookingWindow(start, 90, 15)).toEqual({ start, end: start + 90 * MINUTE, blockedUntil: start + 105 * MINUTE });
		expect(bookingWindow(start, 60, 0)).toEqual({ start, end: start + 60 * MINUTE, blockedUntil: start + 60 * MINUTE });
		const window = bookingWindow(start, 120, 30);
		expect(window.blockedUntil - window.start).toBe(blockMinutes(120, 30) * MINUTE);
	});

	it('keeps the one-day limit on the whole block', () => {
		expect(turnaroundProblem(0, 1440)).toBeNull();
		expect(turnaroundProblem(15, 1425)).toBeNull();
		expect(turnaroundProblem(15, 1430)).toBe('Duration and turnaround cannot exceed 24 hours');
		expect(turnaroundProblem(7, 60)).toBe('Turnaround must be a nonnegative multiple of 5 minutes');
	});
});
