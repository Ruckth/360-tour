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

/** The first name a guest is told their appointment is with: those who booked it themselves are, those the desk booked are not. */
export const namedTherapist = (appointment: Pick<Appointment, 'source' | 'staffNameSnapshot'>) =>
	appointment.source === 'admin' ? '' : appointment.staffNameSnapshot.trim().split(/\s+/)[0];

/** A ride from or to the airport: the app's own service (shared/intakeCatalog), or one made by hand with "airport" in its name. */
export const isRideService = (slug: string | undefined, name: string | undefined) => slug === 'airport-transfer' || /airport/i.test(name ?? '');

/** What a guest last heard about an appointment, or how it is now: on at this start, or off. `with`: the therapist they were told, if any. */
export type Standing = { on: boolean; start: number; with?: string };

/**
 * The one rule for "booked", "moved" and "cancelled": what this guest last heard, against how it is now. Null when
 * that is the same to them. `start` is the time the message names: for a cancellation the one they know, whatever
 * the appointment's own says by now.
 */
export function newsFor(heard: Standing | null, now: Standing): { message: AppointmentEvent; start: number } | null {
	if (!now.on) return heard?.on ? { message: 'dropped', start: heard.start } : null;
	if (!heard?.on) return { message: 'booked', start: now.start };
	// Told who it is with: somebody else is news too.
	return heard.start !== now.start || heard.with && now.with && heard.with !== now.with ? { message: 'moved', start: now.start } : null;
}

/** Why there is nothing to tell a guest of an appointment in this state, still to come or cancelled; null when there may be. */
export function silentState(appointment: State): string | null {
	const { status } = appointment;
	if (status === 'cancelled') return null;
	if (status === 'completed' || status === 'no_show') return 'over';
	if (needsServiceDeposit(appointment)) return 'not_confirmed';
	return status === 'booked' ? null : 'already_here';
}

/**
 * Why a reminder or thank-you about this appointment must not go (any more), read from the appointment as it is
 * now: a fixed code, null when it may go. `at`: the start the message is about.
 */
export function appointmentRefusal(message: Exclude<AppointmentMessage, AppointmentEvent>, at: number, appointment: Appointment, now: number): string | null {
	if (appointment.status === 'cancelled' || appointment.status === 'no_show') return 'cancelled';
	if (needsServiceDeposit(appointment)) return 'not_confirmed';
	const silent = message === 'remind' ? silentState(appointment) : wasVisited(appointment) ? null : 'over';
	if (silent) return silent;
	if (appointment.start !== at) return 'moved';
	return message !== 'thanks' && now > appointment.start ? 'too_late' : null;
}

type Guest = Pick<Appointment, 'attendeeId' | 'guestPhone' | 'guestEmail'>;
const email = (guest: Guest) => normalizeEmail(guest.guestEmail ?? '');
const phone = (guest: Guest) => canonicalPhone(guest.guestPhone) ?? guest.guestPhone.replace(/\D/g, '');

/** Whether two appointments are written to the same place about the same person, so one message can list both. */
export const sameGuest = (a: Guest, b: Guest) => email(a) === email(b) && (a.attendeeId !== undefined && a.attendeeId === b.attendeeId || phone(a) === phone(b) && (phone(a) !== '' || email(a) !== ''));

/** A stay's own guest, to set against who an appointment is for. */
export const stayGuest = (stay: Pick<Doc<'bookings'>, 'guestPhone' | 'guestEmail' | 'customerId'>): Guest => ({ guestPhone: stay.guestPhone, guestEmail: stay.guestEmail, attendeeId: stay.customerId });

const CUSTOMER = 'customer:';
/** Who an appointment is for: its customer, phone and email, as a message keeps them. Empty when there is nobody to write to or call. */
export function guestMarks(guest: Guest): string[] {
	const called = phone(guest), written = email(guest);
	if (!called && !written) return [];
	return [...(guest.attendeeId ? [CUSTOMER + guest.attendeeId] : []), ...(called ? [`phone:${called}`] : []), ...(written ? [`email:${written}`] : [])];
}

/** Whether a change may be news to the guest: on or off, its start, who it is for, or a therapist they were told. Not notes, or money as long as it stays booked. */
export const concernsGuest = (before: State & Guest & Parameters<typeof namedTherapist>[0], after: State & Guest & Parameters<typeof namedTherapist>[0]) =>
	appointmentEvent(before, after) !== null || before.start !== after.start || namedTherapist(before) !== namedTherapist(after) || (isBooked(before) && after.status === 'booked' && !isBooked(after)) || guestMarks(before).join() !== guestMarks(after).join();

/**
 * The two customers that would have to be one for these to be the same person; null when none stand in the way. The
 * same phone and email is the same reader, whichever customer it is on.
 */
export function customersApart(a: readonly string[], b: readonly string[]): [string, string] | null {
	const customer = (marks: readonly string[]) => marks.find((mark) => mark.startsWith(CUSTOMER))?.slice(CUSTOMER.length);
	const contact = (marks: readonly string[]) => marks.filter((mark) => !mark.startsWith(CUSTOMER)).join();
	const one = customer(a), other = customer(b);
	return one && other && one !== other && contact(a) !== contact(b) ? [one, other] : null;
}

/** Whether they share a customer, a phone or an email. */
export const sharesMark = (a: readonly string[], b: readonly string[]) => a.some((mark) => b.includes(mark));

/** Somewhere to write to, or to call. */
export const hasContact = (guest: Guest) => phone(guest) !== '' || email(guest) !== '';

export const resortDayOf = (instant: number) => resortLocalParts(instant).date;
