import { v, type Infer } from 'convex/values';
import { addDays } from './dates';

/**
 * Marketing consent and occasions (Customers Phase 4b), shared by the server and the screens. Pure.
 * Consent is opt-in per channel and starts Not asked (off). Occasions are a month and day, never a year.
 */

export const CONSENT_CHANNELS = ['email', 'phone', 'line', 'whatsapp', 'messenger'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];
export const consentChannel = v.union(v.literal('email'), v.literal('phone'), v.literal('line'), v.literal('whatsapp'), v.literal('messenger'));
export const CHANNEL_LABELS: Record<ConsentChannel, string> = { email: 'Email', phone: 'Phone or SMS', line: 'LINE', whatsapp: 'WhatsApp', messenger: 'Messenger' };

/** How the guest gave or withdrew consent. */
export const consentSource = v.union(v.literal('in_person'), v.literal('phone_call'), v.literal('written_form'), v.literal('guest_message'));
export type ConsentSource = Infer<typeof consentSource>;
export const SOURCE_LABELS: Record<ConsentSource, string> = { in_person: 'In person', phone_call: 'Phone call', written_form: 'Written form', guest_message: 'Message from the guest' };

/**
 * The wording staff show or read to the guest before recording consent. A new version gets a new
 * constant and becomes current; each event keeps the version that was shown.
 */
export const MARKETING_CONSENT_V1 = {
	version: 'v1',
	text: 'May we contact you with news and offers, such as a review request after your stay, a return offer, or a birthday or anniversary greeting? We will only use the channels you agree to. You can ask us to stop at any time, and we will record it straight away. Messages about a booking or bill you already have are not affected.',
} as const;
export const CONSENT_WORDING = MARKETING_CONSENT_V1;
/** Every version ever shown, so history can still show the words behind an old event. */
export const CONSENT_WORDINGS: Record<string, string> = { [MARKETING_CONSENT_V1.version]: MARKETING_CONSENT_V1.text };

/** Outreach task triggers (To chase, Outreach filter). */
export const outreachTrigger = v.union(v.literal('review_request'), v.literal('return_offer'), v.literal('birthday'), v.literal('anniversary'));
export type OutreachTrigger = Infer<typeof outreachTrigger>;

/** Days after a completed stay a review request may be made, and before an occasion its task is due. */
export const OUTREACH_DAYS = 14;
/** How long a return offer stays in To chase before it closes by itself. */
export const RETURN_OFFER_DAYS = 30;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/** Days in each month, Feb with 29: a month and day has no year, so 29 Feb is a valid birthday. */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** A month and day as stored: `MM-DD`, Feb 29 allowed. */
export function isMonthDay(value: string) {
	const match = /^(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const month = Number(match[1]);
	const day = Number(match[2]);
	return month >= 1 && month <= 12 && day >= 1 && day <= MONTH_DAYS[month - 1];
}

export const monthDay = (month: number, day: number) => `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
export const daysInMonth = (month: number) => MONTH_DAYS[month - 1] ?? 31;

/** "5 Jan". */
export function monthDayLabel(value: string) {
	if (!isMonthDay(value)) return '';
	return `${Number(value.slice(3))} ${MONTHS[Number(value.slice(0, 2)) - 1]}`;
}

const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** The occasion's date in `year`: 29 Feb falls on 28 Feb in other years. */
export function occasionIn(value: string, year: number) {
	const day = value === '02-29' && !isLeap(year) ? '02-28' : value;
	return `${String(year).padStart(4, '0')}-${day}`;
}

/** The next time the occasion falls on or after `today` (resort date). */
export function nextOccasion(value: string, today: string) {
	const year = Number(today.slice(0, 4));
	const thisYear = occasionIn(value, year);
	return thisYear >= today ? thisYear : occasionIn(value, year + 1);
}

/**
 * The stored month-day ranges an occasion must fall in to happen within `days` days of `today`
 * (inclusive), as index ranges: one, or two across New Year. 29 Feb counts when 28 Feb does in a
 * year without it.
 */
export function occasionRanges(today: string, days = OUTREACH_DAYS): { from: string; to: string }[] {
	const end = addDays(today, days);
	const from = today.slice(5);
	let to = end.slice(5);
	if (to === '02-28' && !isLeap(Number(end.slice(0, 4)))) to = '02-29';
	return from <= to ? [{ from, to }] : [{ from, to: '12-31' }, { from: '01-01', to }];
}
