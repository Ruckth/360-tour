import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { formatMoney, fill, GUEST_EMAIL_COPY, stayDate, type EmailBlock } from '../../bookings/model';
import { appointmentIntake } from '../../services/model';
import { addDaysIso } from '../../shared/dates';
import { serviceMinutes } from '../../shared/appointmentWindow';
import { namedTherapist } from '../../shared/notifications/appointment';
import { appointmentStay } from '../model';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { AppointmentMessage } from '../../shared/notifications/types';
import { zoneOffset } from '../../shared/notifications/zones';
import { appointmentAddOnsMinutes, appointmentTotalPrice } from '../../shared/serviceAddOns';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { RESORT_OFFSET_MS, resortLocalParts } from '../../shared/time';
import { isAirportRide } from '../../visits/model';
import type { Content } from './content';
import { APPOINTMENT_COPY, STAY_COPY } from './copy';
import type { Person } from './people';

/**
 * A message about one or several appointments of one day, as they are now. Only what the guest booked: never
 * health answers, notes or staff remarks. Of the booking questions only the flight number is read, for a ride.
 */
type Appointment = Doc<'appointments'> & { was?: number; wasWith?: string };

/** The price as agreed: none while a range is open, or when a package covers it. */
const agreed = (appointment: Appointment) =>
	appointment.coverage || (appointment.rangeOffer && !appointment.rangeFinal) ? 0 : appointmentTotalPrice(appointment);

/** The flight number of a ride from the airport, or that we still need it. */
async function flightOf(ctx: QueryCtx, appointment: Appointment): Promise<{ number?: string; ask: boolean }> {
	const intake = await appointmentIntake(ctx, appointment), answers = { ...intake?.bookingAnswers, ...intake?.beforeServiceAnswers };
	const number = typeof answers.flight === 'string' ? answers.flight.trim() : '';
	if (answers.airport === false) return { ask: false };
	if (number) return { number, ask: false };
	if (answers.airport === true) return { ask: true };
	// Nothing says which way: only around the arrival, and never on the day they check out.
	const stay = await appointmentStay(ctx, appointment), date = resortLocalParts(appointment.start).date;
	return { ask: stay !== null && date !== stay.checkOut && date >= addDaysIso(stay.checkIn, -1) && date <= addDaysIso(stay.checkIn, 1) };
}

/** Whether this person may read the times as their own clock's: then the message says whose they are. */
async function away(ctx: QueryCtx, appointment: Appointment, person: Person, now: number) {
	if (!person.zone || zoneOffset(person.zone, appointment.start) === RESORT_OFFSET_MS / 60_000) return false;
	const stay = await appointmentStay(ctx, appointment);
	return !stay || stay.status === 'cancelled' || resortLocalParts(now).date < stay.checkIn;
}

export async function appointmentContent(
	ctx: QueryCtx, message: AppointmentMessage, list: readonly Appointment[], given: { locale: MessageLanguage; person: Person; settings: EffectiveSettings; now: number; link: string | null },
): Promise<Content> {
	const { locale, person, settings, now, link } = given, copy = APPOINTMENT_COPY[locale], { words } = copy, guest = GUEST_EMAIL_COPY[locale];
	const rides = await Promise.all(list.map((appointment) => isAirportRide(ctx, appointment)));
	const ride = message !== 'thanks' && rides.every(Boolean);
	const text = (value: string, muted?: boolean): EmailBlock => ({ type: 'text', text: value, ...(muted ? { muted } : {}) });
	const address = settings.address.trim(), gone = message === 'dropped', past = message === 'thanks';
	const flights: { number?: string; ask: boolean }[] = [];
	let soon = '';
	const details: EmailBlock[] = [];
	const changed: string[] = [];
	const facts: { service: string; day: string; time: string; line: string }[] = [], several = new Set(list.map((item) => item.guestName.trim())).size > 1;
	for (const [index, appointment] of list.entries()) {
		const isRide = rides[index], date = stayDate(resortLocalParts(appointment.start).date, locale);
		const clock = resortLocalParts(appointment.start).time, away_ = await away(ctx, appointment, person, now);
		const time = fill(away_ ? words.resortTime : words.clock, { time: clock });
		// A reminder on the day itself says how soon it is, so it doesn't read like yesterday's.
		if (index === 0 && message === 'remind' && !away_ && resortLocalParts(appointment.start).date === resortLocalParts(now).date) {
			const hours = Math.round((appointment.start - now) / 3_600_000);
			if (hours >= 1) soon = fill(hours === 1 ? words.soonHour : words.soonHours, { time: words.clock === '{time}' ? clock : time, n: String(hours) });
		}
		if (appointment.was !== undefined && appointment.was !== appointment.start) {
			const at = (instant: number) => { const parts = resortLocalParts(instant); return `${stayDate(parts.date, locale)} ${fill(words.clock, { time: parts.time })}`; };
			changed.push(fill(STAY_COPY[locale].changed.time, { now: at(appointment.start), was: at(appointment.was) }));
		}
		const flight = isRide && !gone && !past ? await flightOf(ctx, appointment) : { ask: false };
		flights.push(flight);
		const addOns = (appointment.addOns ?? []).map((addOn) => addOn.name).join(', ');
		// Guests who booked in chat were told who it is with; those the desk booked were not.
		const therapist = isRide ? '' : namedTherapist(appointment);
		if (therapist && appointment.wasWith && appointment.wasWith !== therapist) changed.push(fill(STAY_COPY[locale].changed.therapist, { now: therapist, was: appointment.wasWith }));
		const price = agreed(appointment);
		const length = gone || past || isRide ? '' : fill(words.minutes, { n: String(serviceMinutes(appointment) + appointmentAddOnsMinutes(appointment)) });
		// The same in one line, for an app whose texts have no table.
		const line = [`${past ? '' : `${time} `}${appointment.serviceNameSnapshot}${several ? ` (${appointment.guestName.trim()})` : ''}`, length].filter(Boolean).join(', ');
		facts.push({ service: appointment.serviceNameSnapshot, day: date, time, line });
		const rows: [string, string][] = [
			[isRide ? words.pickup : words.service, appointment.serviceNameSnapshot],
			// Appointments booked for several people under one contact.
			...(several ? [['', appointment.guestName.trim()] as [string, string]] : []),
			[words.day, date], [words.time, time],
			[words.length, length],
			...(gone || past ? [] : [[words.extras, addOns], [words.therapist, therapist], [words.price, price > 0 ? formatMoney(price, appointment.currency) : ''], [words.flight, flight.number ?? '']] as [string, string][]),
			// The code to quote on the phone.
			...(past ? [] : [[STAY_COPY[locale].reference, appointment.confirmationCode ?? '']] as [string, string][]),
		];
		details.push({ type: 'rows', rows: rows.filter(([, value]) => value) });
	}
	const lines = ride ? copy.ride[message as Exclude<AppointmentMessage, 'thanks'>] : copy[list.length > 1 ? 'many' : 'one'][message];
	const first = facts[0], say = (value: string) => fill(value, { date: first.day });
	const where: EmailBlock[] = !gone && !past && !rides.every(Boolean) && address ? [{ type: 'rows', rows: [[words.where, address]] }] : [];
	const ask = flights.some((flight) => flight.ask) ? words.askFlight : '';
	// Where to go while there is still somewhere to go, and the guest's own page when they stay here. The first stands out.
	const directions = where.length ? settings.mapsUrl.trim() : '';
	const buttons = [...(directions ? [{ label: STAY_COPY[locale].directions, href: directions }] : []), ...(link ? [{ label: guest.myTrip, href: link }] : [])]
		.map((button, index): EmailBlock => ({ type: 'button', ...button, ...(index ? { quiet: true } : {}) }));
	return {
		locale, subject: soon || say(lines.subject), title: soon || lines.title, link,
		preview: changed.join(' ') || `${first.day} ${first.time} · ${facts.map((item) => item.service).join(', ')}`,
		blocks: [
			...(person.name ? [text(fill(guest.hi, { name: person.name }))] : []), ...changed.map((line) => text(line)), text(say(lines.lead)),
			...(past ? [] : details), ...where, ...(ask ? [text(ask)] : []), ...buttons, text(guest.help, true),
		],
		values: {
			name: person.name, service: facts.map((item) => item.service).join(', '), day: first.day, time: facts.map((item) => item.time).join(', '),
			address, flight: flights.map((item) => item.number).filter(Boolean).join(', '), askFlight: ask,
			ride: ride ? 'ride' : '', onlyTherapist: message === 'moved' && list.every((item) => item.was === item.start) ? 'yes' : '', list: facts.map((item) => item.line).join('; '), changed: changed.join('\n'), directions,
		},
	};
}
