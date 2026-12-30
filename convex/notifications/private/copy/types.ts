import type { AppointmentMessage } from '../../../shared/notifications/types';

/**
 * What the engine's own messages say, one file per language. English is the source; the others are drafts a
 * native reader still has to check. `{villa}`, `{amount}`, `{date}` and `{time}` are filled in. What today's
 * emails already say (confirmed, changed, cancelled, see you soon, thank you) stays in the bookings' copy.
 * Booking messages only: no offers, no prices of other things, no invitations.
 */
export type StayCopy = {
	/** On a confirmation, when at least one more message is still to come. */
	next: string;
	pay: { subject: string; title: string; lead: string; button: string };
	trip: { subject: string; title: string; lead: string };
	arrive: { subject: string; title: string; lead: string; address: string; contact: string };
	/** `late`: the free late check-out of the Terms and the FAQ, in their words. */
	leave: { subject: string; title: string; lead: string; late: string };
	/** After a payment or a refund, when the owner sends receipts. */
	receipt: { subject: string; title: string; lead: string };
	/** What the money rows are called. */
	money: { paid: string; left: string; refunded: string; kept: string };
	checkIn: string;
	/** For guests from abroad: Thailand's own arrival card. */
	card: { text: string; button: string };
	/** `ride`: a ride is booked, without a flight. `pickup`: they may have one for free. Only the first promises a driver. */
	flight: { ride: string; pickup: string };
	/** The first words of a change: only what is different from what the guest last heard. `time`: an appointment's. */
	changed: { dates: string; villa: string; total: string; time: string; therapist: string };
	/** The button to the resort's map link, when Settings has one. */
	/** Beside the code a guest quotes on the phone. */
	reference: string;
	directions: string;
	/** LINE has no “reply to this email”: how a guest answers there. */
	chat: { afterStay: string; afterVisit: string; help: string };
	/** The same questions on LINE, answered in the chat; `ask`: an appointment's ride without a flight. */
	chatFlight: { ride: string; pickup: string; ask: string };
};

type Lines = { subject: string; title: string; lead: string };
/**
 * What the messages about appointments say: `one` appointment, `many` on one day, or airport pick-ups (`ride`).
 * `{date}`, `{time}` and `{n}` are filled in.
 */
export type AppointmentCopy = {
	one: Record<AppointmentMessage, Lines>;
	many: Record<AppointmentMessage, Lines>;
	ride: Record<Exclude<AppointmentMessage, 'thanks'>, Lines>;
	words: Record<'service' | 'pickup' | 'day' | 'time' | 'clock' | 'soonHour' | 'soonHours' | 'resortTime' | 'length' | 'minutes' | 'extras' | 'therapist' | 'price' | 'where' | 'flight' | 'askFlight', string>;
};
