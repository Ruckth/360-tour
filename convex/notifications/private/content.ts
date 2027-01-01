import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { bookingEmailParts, fill, formatMoney, stayDate, stayEmailFacts, stayEmailParts, stayPayUrl, type EmailBlock, type EmailParts } from '../../bookings/model';
import { getEffectiveSettings } from '../../settings/model';
import { directLateCheckout } from '../../shared/guestPolicy';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import { realPictures } from '../../shared/pictures';
import { guestMoney, stayOwes } from '../../shared/notifications/stay';
import type { StayMessage } from '../../shared/notifications/types';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { STAY_COPY } from './copy';
import type { StaySubject } from './subjects';

/** Thailand's own page for its arrival card: free, filled in within 3 days before landing. */
const ARRIVAL_CARD = 'https://tdac.immigration.go.th';

type StayValue = 'name' | 'villa' | 'checkIn' | 'checkOut' | 'checkInTime' | 'checkOutTime' | 'lateCheckOutTime' | 'nights' | 'guests' | 'total' | 'amountPaid' | 'amountDue' | 'payLink' | 'address' | 'contact' | 'arrivalCard' | 'flight' | 'money' | 'changed' | 'directions' | 'reference';

/** What one message says, in one language: written out for email, and fact by fact for apps with approved texts. */
export type Content = {
	locale: MessageLanguage;
	subject: string; title: string; blocks: EmailBlock[];
	/** Every value the message can hold, ready to print; empty when there is none. Appointments: name, service, day, time, address, flight, askFlight. */
	values: Record<string, string>;
	/** What an inbox shows under an email's subject: the one thing to know. */
	preview?: string;
	/** The guest's My trip page. A secret: never stored outside the job, never logged. */
	link: string | null;
	/** A picture of the villa, when the message is about one. */
	photo?: string;
};

/** The booking email that already says it; the others are the engine's own. */
const TODAY = { confirmed: 'stay_confirmed', changed: 'booking_update', cancelled: 'stay_cancelled', before: 'pre_arrival', after: 'post_stay' } as const;

/**
 * A message about a stay as it is now. `more`: another message is still to come before they arrive, so a
 * confirmation may say so.
 */
/** What is different from what the guest last heard, in one line each; none when nothing they were told is. */
async function changes(ctx: QueryCtx, stay: StaySubject['stay'], was: NonNullable<Doc<'notificationJobs'>['was']>, locale: MessageLanguage, villa: string) {
	const words = STAY_COPY[locale].changed, date = (value: string) => stayDate(value, locale), money = (amount: number) => formatMoney(amount, stay.currency);
	const other = was.propertyId === stay.propertyId ? null : (await ctx.db.get(was.propertyId))?.name;
	return [
		...(was.checkIn === stay.checkIn && was.checkOut === stay.checkOut ? [] : [fill(words.dates, { checkIn: date(stay.checkIn), checkOut: date(stay.checkOut), wasIn: date(was.checkIn), wasOut: date(was.checkOut) })]),
		...(other ? [fill(words.villa, { villa, was: other })] : []),
		// A price still open has rows of its own.
		...(was.total === stay.total || stay.rangeOffer ? [] : [fill(words.total, { total: money(stay.total), was: money(was.total) })]),
	];
}

export async function stayContent(
	ctx: QueryCtx, message: StayMessage, subject: StaySubject, given: { locale: MessageLanguage; link: string | null; more: boolean; settings?: EffectiveSettings; was?: Doc<'notificationJobs'>['was']; /** The guest's other stays on these dates that one reminder names too. */ also?: readonly Doc<'bookings'>[] },
): Promise<Content> {
	const { stay, person, times, flight } = subject, { locale, link, more } = given, own = STAY_COPY[locale];
	const settings = given.settings ?? await getEffectiveSettings(ctx);
	const facts = await stayEmailFacts(ctx, stay, settings, { kind: message in TODAY ? TODAY[message as keyof typeof TODAY] : 'pre_arrival', locale, tripLink: link });
	const also = given.also ?? [], photo = also.length ? undefined : realPictures((await ctx.db.get(stay.propertyId))?.images ?? [])[0];
	// Every villa by name and everyone who comes. Money stays off a message about several: each has its own.
	if (also.length) {
		facts.villa = [facts.villa, ...await Promise.all(also.map(async (other) => (await ctx.db.get(other.propertyId))?.name ?? ''))].filter(Boolean).join(', ');
		facts.guests += also.reduce((sum, other) => sum + other.guests, 0);
	}
	const { money, say, text, hi, details, trip, help, copy } = stayEmailParts(locale, facts), checkIn = stayDate(stay.checkIn, locale), checkOut = stayDate(stay.checkOut, locale);
	const checkInLine = text(own.checkIn, { time: times.checkInLocal, date: checkIn });
	const contact = [settings.contactPhone, settings.contactEmail].map((part) => part.trim()).filter(Boolean).join(' · '), address = settings.address.trim();
	const owes = stayOwes(stay), payLink = owes > 0 ? stayPayUrl(stay, locale) : null;
	const held = !also.length && (message === 'confirmed' || message === 'changed' || message === 'cancelled' || message === 'arrive' || message === 'receipt') ? guestMoney(stay) : null;
	const moneyRows: [string, string][] = !held ? []
		: 'left' in held ? [...(held.paid ? [[own.money.paid, money(held.paid)] satisfies [string, string]] : []), [own.money.left, money(held.left)]]
			: ([[own.money.refunded, held.refunded], [own.money.kept, held.kept]] satisfies [string, number][]).filter(([, amount]) => amount > 0).map(([label, amount]) => [label, money(amount)]);
	const moneyBlock: EmailBlock[] = moneyRows.length ? [{ type: 'rows', rows: moneyRows }] : [];
	// The booking emails show them where today's have their own two; a price still open keeps its own rows.
	if (held) facts.moneyRows = moneyRows;
	const directions = settings.mapsUrl.trim();
	const whereRows: [string, string][] = ([[own.arrive.address, address], [own.arrive.contact, contact]] satisfies [string, string][]).filter(([, value]) => value);
	const where: EmailBlock[] = whereRows.length ? [{ type: 'rows', rows: whereRows }] : [];
	const changed = message === 'changed' && given.was ? await changes(ctx, stay, given.was, locale, facts.villa) : [];
	if (changed.length) facts.changed = changed.map((line) => ({ type: 'text', text: line }));
	// Every stay in the app is a direct booking.
	const late = directLateCheckout(times.checkOutLocal);
	// The later check-out a direct booking has, wherever the usual time is said.
	const lateLine = late ? [text(own.leave.late, { time: late })] : [];
	if (message === 'confirmed' || message === 'changed') facts.underDates = [checkInLine, text(own.leave.lead, { time: times.checkOutLocal, date: checkOut }), ...lateLine, ...where];
	const button = (label: string, href: string): EmailBlock => ({ type: 'button', label, href });
	// By the guest's own language: whose Thai is their first doesn't need a card to come home.
	const card = person.locale === 'th' ? [] : [text(own.card.text), button(own.card.button, ARRIVAL_CARD)];
	const flightLine = flight ? [text(own.flight[flight])] : [];
	const written = ({ subject: line, title }: { subject: string; title: string }, blocks: EmailBlock[], after: EmailBlock[] = []): EmailParts => ({ subject: say(line), title, blocks: [hi, ...blocks, ...trip, ...after, help] });
	const parts: Record<StayMessage, () => EmailParts> = {
		confirmed: () => bookingEmailParts('stay_confirmed', locale, { ...facts, next: more ? own.next : null }),
		changed: () => bookingEmailParts('booking_update', locale, facts),
		cancelled: () => bookingEmailParts('stay_cancelled', locale, facts),
		after: () => bookingEmailParts('post_stay', locale, facts),
		pay: () => written(own.pay, [text(own.pay.lead, { amount: money(owes) }), details(true), ...(payLink ? [button(own.pay.button, payLink)] : [])]),
		trip: () => written(own.trip, [text(own.trip.lead, { date: checkIn }), ...flightLine]),
		// The guest's own page first; the government's card after it.
		before: () => written(copy.preArrival, [text(copy.preArrival.lead), details(false), checkInLine, ...flightLine], card),
		arrive: () => written(own.arrive, [
			text(own.arrive.lead), checkInLine,
			...where,
			...moneyBlock,
			...(directions ? [button(own.directions, directions)] : []),
		]),
		receipt: () => written(own.receipt, [text(own.receipt.lead), ...moneyBlock, ...(payLink ? [button(own.pay.button, payLink)] : [])]),
		leave: () => written(own.leave, [text(own.leave.lead, { time: times.checkOutLocal, date: checkOut }), ...lateLine]),
	};
	const said = (block: EmailBlock) => block.type === 'text' ? block.text : '';
	const dates = `${checkIn} – ${checkOut}`;
	const previews: Partial<Record<StayMessage, string>> = {
		pay: said(text(own.pay.lead, { amount: money(owes) })),
		leave: said(text(own.leave.lead, { time: times.checkOutLocal, date: checkOut })),
		receipt: moneyRows.map(([label, value]) => `${label}: ${value}`).join(' · '),
		cancelled: [dates, ...moneyRows.map(([label, value]) => `${label}: ${value}`)].join(' · '),
		after: dates,
		changed: changed.join(' ') || `${dates} · ${said(checkInLine)}`,
	};
	const composed = parts[message](), reference = [stay, ...also].map((one) => one.confirmationCode).filter(Boolean).join(', ');
	// The code to quote on the phone, after the facts and before what there is to press.
	if (reference) {
		const at = composed.blocks.findIndex((block) => block.type === 'button' || (block.type === 'text' && block.muted));
		const cut = at < 0 ? composed.blocks.length : at;
		composed.blocks = [...composed.blocks.slice(0, cut), { type: 'rows', rows: [[own.reference, reference]] }, ...composed.blocks.slice(cut)];
	}
	// One button stands out: the first. Any other is quieter.
	let filled = false;
	const blocks = composed.blocks.map((block): EmailBlock => {
		if (block.type !== 'button') return block;
		const quiet = filled;
		filled = true;
		return quiet ? { ...block, quiet } : block;
	});
	return {
		locale, ...composed, blocks, link, ...(photo ? { photo } : {}), preview: previews[message] ?? `${dates} · ${said(checkInLine)}`,
		values: {
			name: stay.guestName, villa: facts.villa, checkIn, checkOut, checkInTime: times.checkInLocal, checkOutTime: times.checkOutLocal, lateCheckOutTime: late ?? '',
			nights: String(stay.nights), guests: String(facts.guests), total: money(stay.total), amountPaid: facts.part ? money(facts.part.received) : '', amountDue: owes > 0 ? money(owes) : '', payLink: payLink ?? '',
			address, contact, arrivalCard: card.length ? ARRIVAL_CARD : '', flight: flight ?? '', money: moneyRows.map(([label, value]) => `${label}: ${value}`).join('\n'), changed: changed.join('\n'), directions: message === 'arrive' ? directions : '', reference,
		} satisfies Record<StayValue, string>,
	};
}
