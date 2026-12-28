import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { appointmentIntake } from '../../services/model';
import { getGuestPolicy } from '../../settings/model';
import type { GuestPolicy } from '../../shared/guestPolicy';
import { fromResortClock, resortClock, zoneAhead } from '../../shared/notifications/clock';
import { HOUR, schedule, turnTime, type Happening, type Row } from '../../shared/notifications/rules';
import { hasFreePickup, stayOwes } from '../../shared/notifications/stay';
import { messageRules, timingRules, type NotificationConfig, type StayMessage } from '../../shared/notifications/types';
import { DAY_MS, resortDateTime, resortMidnight } from '../../shared/time';
import { stayRideRows } from '../../visits/model';
import { linkedApp, stayPerson, type Person } from './people';

type Stay = Doc<'bookings'>;
type Times = Pick<GuestPolicy, 'checkInLocal' | 'checkOutLocal'>;
/** What to ask about the flight: for the ride they booked, or to use their free pick-up; null when there is nothing to ask. */
export type FlightQuestion = 'ride' | 'pickup' | null;
export type StaySubject = { stay: Stay; person: Person; times: Times; happening: Happening; flight: FlightQuestion };

/** Check-in and check-out times the stay was booked with, else the resort's. */
export const stayTimes = (stay: Pick<Stay, 'policySnapshot'>, policy: GuestPolicy): Times => stay.policySnapshot ?? policy;

const happeningOf = (stay: Stay, times: Times, booked: number): Happening => ({
	booked: resortClock(booked), start: resortClock(resortDateTime(stay.checkIn, times.checkInLocal)), end: resortClock(resortDateTime(stay.checkOut, times.checkOutLocal)),
});

/**
 * Asked only for a ride from the airport that is booked without a flight, or a free pick-up not booked yet. A late
 * flight's ride is after midnight, so rides count until noon the next day; not on the day they leave again, when
 * it takes them back.
 */
export async function flightQuestion(ctx: QueryCtx, stay: Stay): Promise<FlightQuestion> {
	const from = resortMidnight(stay.checkIn), until = from + DAY_MS + (stay.nights > 1 ? 12 * HOUR : 0);
	const rides = (await stayRideRows(ctx, stay._id)).filter((ride) => ride.start >= from && ride.start < until);
	if (!rides.length) return hasFreePickup(stay) ? 'pickup' : null;
	for (const ride of rides) {
		const intake = await appointmentIntake(ctx, ride), answers = { ...intake?.bookingAnswers, ...intake?.beforeServiceAnswers };
		if (answers.airport !== false && !answers.flight) return 'ride';
	}
	return null;
}

/** When this guest is here. */
export const stayHappening = async (ctx: QueryCtx, stay: Stay) => happeningOf(stay, stayTimes(stay, await getGuestPolicy(ctx)), stay.createdAt);

export async function staySubject(ctx: QueryCtx, stay: Stay): Promise<StaySubject> {
	const times = stayTimes(stay, await getGuestPolicy(ctx));
	const person = stayPerson(stay);
	return { stay, person: { ...person, own: await linkedApp(ctx, stay) ?? person.own }, times, happening: happeningOf(stay, times, stay.createdAt), flight: await flightQuestion(ctx, stay) };
}

/** A message with nothing to say to this guest doesn't go. `flight` undefined: not looked up yet, so it may. */
function need(message: StayMessage, stay: Stay, person: Person, flight: FlightQuestion | undefined): string | null {
	if (message === 'pay') return stayOwes(stay) > 0 ? null : 'nothing_to_say';
	return message === 'trip' && person.locale === 'th' && flight === null ? 'nothing_to_say' : null;
}

/** When these messages go for this stay. Times are on the resort's clock. */
export function stayRows<Id extends StayMessage>(
	ids: readonly Id[], stay: Stay, given: { config: NotificationConfig; times: Times; booked: number; since?: number; flight?: FlightQuestion },
): Row<Id>[] {
	const { config, times, booked, since, flight } = given, person = stayPerson(stay);
	const rules = messageRules(config, ids).map((rule) => ({ ...rule, need: () => need(rule.id, stay, person, flight) }));
	return schedule(rules, { ...happeningOf(stay, times, booked), since: since === undefined ? undefined : resortClock(since) }, timingRules(config), zoneAhead(person.zone));
}

/** When a row that has come due goes, asked at `now`; null when it is too late for that. */
export function goesAt(row: Row, stay: Stay, config: NotificationConfig, now: number): number | null {
	const { due, last, ev } = row, at = due === null ? null : turnTime({ due, last, ev }, resortClock(now), timingRules(config), zoneAhead(stayPerson(stay).zone));
	return at === null ? null : fromResortClock(at);
}
