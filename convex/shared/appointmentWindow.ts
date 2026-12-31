import type { Doc } from '../_generated/dataModel';

/**
 * Pure appointment timing rules shared by the Convex mutations and the admin calendar.
 * An appointment occupies its staff member from `start` to `blockedUntil`: the service
 * (`start`–`end`) and then its own turnaround (`end`–`blockedUntil`).
 * `serviceMinutes` answers how long the booked service is; `blockMinutes` and `bookingWindow`
 * answer how long a booking holds its staff member. Ask these instead of re-deriving either.
 */

const MINUTE = 60_000;
export const TURNAROUND_STEP_MIN = 5;

type Window = Pick<Doc<'appointments'>, 'start' | 'end' | 'blockedUntil'>;
type Timed = Pick<Doc<'appointments'>, 'start' | 'end' | 'serviceDurationMin'>;
type Lifecycle = Pick<Doc<'appointments'>, 'status' | 'start'>;

export const appointmentRevision = (appointment: Pick<Doc<'appointments'>, 'revision'>) => appointment.revision ?? 0;

export const turnaroundMinutes = (appointment: Window) => Math.round((appointment.blockedUntil - appointment.end) / MINUTE);

/** Minutes of the booked service length. Rows saved before `serviceDurationMin` use their `start`–`end` length. */
export const serviceMinutes = (appointment: Timed) => appointment.serviceDurationMin ?? (appointment.end - appointment.start) / MINUTE;

/** Minutes a booking holds its staff member: the service, then the turnaround. */
export const blockMinutes = (serviceMin: number, turnaroundMin: number) => serviceMin + turnaroundMin;

/** A new booking's times: the service from `start`, then its turnaround. */
export function bookingWindow(start: number, serviceMin: number, turnaroundMin: number): Window {
	const end = start + serviceMin * MINUTE;
	return { start, end, blockedUntil: end + turnaroundMin * MINUTE };
}

/** The same service length and turnaround, starting at `start`. */
export function movedWindow(appointment: Window, start: number): Window {
	const end = start + (appointment.end - appointment.start);
	return { start, end, blockedUntil: end + (appointment.blockedUntil - appointment.end) };
}

/** The same service, with a different turnaround after it. */
export function withTurnaround(appointment: Window, turnaroundMin: number): Window {
	return { start: appointment.start, end: appointment.end, blockedUntil: appointment.end + turnaroundMin * MINUTE };
}

/** Why a turnaround can't be used with a service of this length, or null. */
export function turnaroundProblem(turnaroundMin: number, durationMin: number): string | null {
	if (!Number.isInteger(turnaroundMin) || turnaroundMin < 0 || turnaroundMin % TURNAROUND_STEP_MIN !== 0) {
		return `Turnaround must be a nonnegative multiple of ${TURNAROUND_STEP_MIN} minutes`;
	}
	if (blockMinutes(durationMin, turnaroundMin) > 1440) return 'Duration and turnaround cannot exceed 24 hours';
	return null;
}

/** Only upcoming booked appointments move; arrived or running ones need a separate operational flow. */
export const canReschedule = (appointment: Lifecycle, now: number) => appointment.status === 'booked' && appointment.start > now;

/** Admin correction covers every recorded state, including mistaken future starts; public rescheduling stays future-only. */
export const canCorrectAppointmentTime = (appointment: Lifecycle, now: number) =>
	canReschedule(appointment, now) || appointment.start <= now || appointment.status !== 'booked';

/** Turnaround still matters while the appointment holds the staff member's time. */
export const canEditTurnaround = (appointment: Lifecycle) =>
	appointment.status === 'booked' || appointment.status === 'arrived' || appointment.status === 'in_service';

export const canBookAgain = (appointment: Lifecycle) => appointment.status === 'cancelled' || appointment.status === 'no_show';

/** The reason a booking carries that was taken back right after it was made (Undo). */
export const UNDONE = 'Undone right after booking';

/**
 * Taken back with Undo: a slip of the desk, never a cancellation by the guest. Whatever counts or lists cancelled
 * appointments leaves it out; its own history and its reference still show it.
 */
export const wasUndone = (appointment: Pick<Doc<'appointments'>, 'status' | 'cancellationReason'>) =>
	appointment.status === 'cancelled' && appointment.cancellationReason === UNDONE;
