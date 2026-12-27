import type { Doc } from '../../_generated/dataModel';
import { needsServiceDeposit } from '../serviceRange';
import { canonicalPhone } from '../phone';
import { resortLocalParts } from '../time';
import { normalizeEmail } from '../validation';
import type { AppointmentEvent, AppointmentMessage } from './types';

type Appointment = Doc<'appointments'>;
type State = Pick<Appointment, 'status' | 'start' | 'rangeOffer' | 'coverage' | 'amountPaid'>;

/**
 * Messages that go right away wait this long first, so appointments booked, moved or cancelled one after
 * another make one message. Each new one starts the wait again, at most this long after the first.
 */
export const GATHER_MS = 5 * 60_000;
export const GATHER_MAX_MS = 15 * 60_000;

/** Booked as the guest understands it: on the calendar, and not a hold that still waits for its deposit. */
export const isBooked = (appointment: State) =>
	(appointment.status === 'booked' || appointment.status === 'arrived' || appointment.status === 'in_service') && !needsServiceDeposit(appointment);

/** The visit happened, as far as staff recorded it. */
export const wasVisited = (appointment: Pick<Appointment, 'status'>) =>
	appointment.status === 'arrived' || appointment.status === 'in_service' || appointment.status === 'completed';

/** What one change means for the guest; null for staff, notes, money and anything else that says nothing new. */
export function appointmentEvent(before: State, after: State): AppointmentEvent | null {
	const was = isBooked(before), is = isBooked(after);
	if (!was && is) return 'booked';
	// Also one whose payment has gone since: whoever was told it is on has to hear that it is off.
	if (after.status === 'cancelled' && (before.status === 'booked' || before.status === 'arrived' || before.status === 'in_service')) return 'dropped';
	return was && is && before.start !== after.start ? 'moved' : null;
}

/**
 * Why a message about this appointment must not go (any more), read from the appointment as it is now: a fixed
 * code, null when it may go. `at`: the start the message is about.
 */
export function appointmentRefusal(message: AppointmentMessage, at: number, appointment: Appointment, now: number): string | null {
	if (message === 'dropped') {
		if (appointment.status !== 'cancelled') return 'reopened';
	} else {
		if (appointment.status === 'cancelled' || appointment.status === 'no_show') return 'cancelled';
		if (needsServiceDeposit(appointment)) return 'not_confirmed';
		if (message === 'thanks') {
			if (!wasVisited(appointment)) return 'over';
		} else if (appointment.status !== 'booked') return appointment.status === 'completed' ? 'over' : 'already_here';
	}
	if (appointment.start !== at) return 'moved';
	return message !== 'thanks' && now > appointment.start ? 'too_late' : null;
}

type Guest = Pick<Appointment, 'attendeeId' | 'guestPhone' | 'guestEmail'>;
const email = (guest: Guest) => normalizeEmail(guest.guestEmail ?? '');
const phone = (guest: Guest) => canonicalPhone(guest.guestPhone) ?? guest.guestPhone.replace(/\D/g, '');

/** Whether two appointments are written to the same place about the same person, so one message can list both. */
export const sameGuest = (a: Guest, b: Guest) => email(a) === email(b) && (a.attendeeId !== undefined && a.attendeeId === b.attendeeId || phone(a) === phone(b) && (phone(a) !== '' || email(a) !== ''));

/** Somewhere to write to, or to call. */
export const hasContact = (guest: Guest) => phone(guest) !== '' || email(guest) !== '';

export const resortDayOf = (instant: number) => resortLocalParts(instant).date;
