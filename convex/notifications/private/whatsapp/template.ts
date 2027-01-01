import type { MessageId } from '../../../shared/notifications/types';
import { BUTTONS, CARD, EXAMPLES, FOOTER, TEXTS, TEXT_IDS, TEXT_LANGUAGES, type Text, type TextButton, type TextId, type TextLanguage } from './texts';

/**
 * Our texts as Meta's message templates: how one is asked for, how an approved one is compared with ours, which
 * one a message uses and how its values go in. Pure. Rules from Meta's pages "Template components", "Template
 * review" and "Template management" (developers.facebook.com, Cloud API).
 */
export const LIMITS = { body: 1024, footer: 60, button: 40, name: 512, value: 1000 };
/** Meta stops trying to deliver a text about a set time after this long; its longest for booking texts. */
const TIMED_SECONDS = 43_200;
/** The one value of a button: the end of its web address. Named like the values in the words, and the same when a text is asked for as when it is sent. */
const PAGE_END = 'page_end';
const PLACE = /\{\{(\w+)\}\}/g;

export const isTextLanguage = (locale: string): locale is TextLanguage => (TEXT_LANGUAGES as readonly string[]).includes(locale);
const textOf = (id: TextId): Text => TEXTS[id];
/** A text's button in one language: none for the card where the words have none. */
export const buttonOf = (id: TextId, language: TextLanguage): TextButton | undefined => { const { button } = textOf(id); return button === 'card' && !CARD[language] ? undefined : button; };
export const textName = (id: TextId) => `${id}_v${textOf(id).version}`;
const BY_NAME = new Map(TEXT_IDS.map((id) => [textName(id), id]));
export const textByName = (name: string) => BY_NAME.get(name);
/** What a text we sent asks the guest to write back; also one of an older version. */
export const askedBy = (name: string) => { const id = TEXT_IDS.find((known) => name.replace(/_v\d+$/, '') === known); return id && textOf(id).asks; };
/** The values a text needs, in the order they stand in it. */
export const placesOf = (text: string) => [...new Set([...text.matchAll(PLACE)].map((match) => match[1]))];

/** What a button opens: a fixed page, or the start of an address that ends in the guest's own part. Null without a site address. */
export function buttonAddress(button: TextButton, language: TextLanguage, site: string | null): { start: string; own: boolean } | null {
	if (button === 'card') return { start: 'https://tdac.immigration.go.th', own: false };
	if (!site) return null;
	const pages = `${site}${language === 'en' ? '' : `/${language}`}`;
	return { start: button === 'trip' ? `${pages}/trip/` : `${pages}/booking/pay?`, own: true };
}

const EXAMPLE_END = { trip: 'sample-page', pay: 'bookingId=sample&token=sample', card: '' } satisfies Record<TextButton, string>;
const example = (name: string, language: TextLanguage) => { const value = EXAMPLES[name]; return typeof value === 'string' ? value : value?.[language]; };

/** What to post to Meta to ask for approval of one text; null when it has a button and the site has no https address. */
export function approvalRequest(id: TextId, language: TextLanguage, site: string | null) {
	const text = textOf(id), body = text.body[language], button = buttonOf(id, language), address = button && buttonAddress(button, language, site);
	if (button && !address) return null;
	return {
		name: textName(id), language, category: 'UTILITY', parameter_format: 'NAMED',
		...(text.timed ? { message_send_ttl_seconds: TIMED_SECONDS } : {}),
		components: [
			{ type: 'BODY', text: body, example: { body_text_named_params: placesOf(body).map((name) => ({ param_name: name, example: example(name, language) })) } },
			{ type: 'FOOTER', text: FOOTER[language] },
			...(button && address ? [{ type: 'BUTTONS', buttons: [{
				type: 'URL', text: BUTTONS[button][language],
				...(address.own ? { url: `${address.start}{{${PAGE_END}}}`, example: [EXAMPLE_END[button]] } : { url: address.start }),
			}] }] : []),
		],
	};
}

const same = (value: unknown) => typeof value === 'string' ? value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').trim() : '';
const list = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : [];
/** Everything a guest reads or opens in a text, as one string. Two are the same text only when these are equal. */
function wordingOf(template: { parameter_format?: unknown; components?: unknown }): string {
	const parts = list(template.components).map((part) => {
		const type = same(part.type).toUpperCase();
		if (type !== 'BUTTONS') return [type, same(part.format), same(part.text)].join('|');
		return [type, ...list(part.buttons).map((button) => [same(button.type).toUpperCase(), same(button.text), same(button.url).replace(/\{\{\w+\}\}$/, '{{1}}')].join('|'))].join('\n');
	});
	return [same(template.parameter_format).toUpperCase(), ...parts.sort()].join('\n\n');
}
/** Our own text as it is now; null when it can't be written without a site address. */
export function ourWording(id: TextId, language: TextLanguage, site: string | null): string | null {
	const request = approvalRequest(id, language, site);
	return request && wordingOf(request);
}

export type TextState = 'waiting' | 'approved' | 'refused' | 'changed';
/** Meta's own words for a refusal, as the codes we keep. Anything else is `other`: their free text is never kept. */
const REASONS = ['ABUSIVE_CONTENT', 'INVALID_FORMAT', 'PROMOTIONAL', 'SCAM', 'TAG_CONTENT_MISMATCH', 'INCORRECT_CATEGORY'];
const OFF = ['PAUSED', 'DISABLED', 'LIMIT_EXCEEDED', 'ARCHIVED', 'DELETED', 'PENDING_DELETION'];

/** Where one of Meta's templates with a name of ours stands. Only word for word ours, and as a booking text, is it `approved`. */
export function textState(template: Record<string, unknown>, id: TextId, language: TextLanguage, site: string | null): { state: TextState; code?: string } {
	const status = same(template.status).toUpperCase(), reason = same(template.rejected_reason).toUpperCase();
	if (status === 'REJECTED') return { state: 'refused', code: REASONS.includes(reason) ? reason.toLowerCase() : 'other' };
	if (OFF.includes(status)) return { state: 'refused', code: status.toLowerCase() };
	const ours = ourWording(id, language, site);
	if (ours === null || wordingOf(template) !== ours) return { state: 'changed' };
	// Meta may file a booking text under marketing: other prices, other rules, and no yes of ours covers it.
	if (same(template.category).toUpperCase() !== 'UTILITY') return { state: 'refused', code: 'incorrect_category' };
	return status === 'APPROVED' ? { state: 'approved' } : { state: 'waiting' };
}

type Values = Record<string, string>;
/** The text that says what this message has to say; null when none says all of it: then another app does. */
export function chooseText(message: MessageId, values: Values, link: string | null): TextId | null {
	const flight = values.flight === 'ride' || values.flight === 'pickup' ? `_${values.flight}` as const : '';
	const ride = values.ride === 'ride', ask = Boolean(values.askFlight);
	switch (message) {
		case 'confirmed': return link ? 'stay_confirmed_link' : 'stay_confirmed';
		case 'changed': return link ? 'stay_changed_link' : 'stay_changed';
		case 'cancelled': return 'stay_cancelled';
		case 'pay': return 'stay_pay';
		case 'trip': return `stay_trip${flight}`;
		case 'before': return `stay_before${flight}`;
		case 'arrive': return 'stay_arrive';
		case 'leave': return values.lateCheckOutTime ? 'stay_leave_late' : 'stay_leave';
		case 'after': return 'stay_after';
		case 'booked': return ride ? ask ? 'appointment_booked_flight' : 'appointment_booked_ride' : ask ? null : 'appointment_booked';
		case 'remind': return ride ? ask ? 'appointment_remind_flight' : 'appointment_remind_ride' : ask ? null : 'appointment_remind';
		// Somebody else does it, at the same time: our approved text names no therapist, so another app says it.
		case 'moved': return values.onlyTherapist ? null : ask ? ride ? 'appointment_moved_flight' : null : 'appointment_moved';
		case 'dropped': return 'appointment_dropped';
		case 'thanks': return 'appointment_thanks';
		default: return null;
	}
}
/** Every text a message may use, to know whether it can go at all before its details are known. */
export function textsFor(message: MessageId): TextId[] {
	const flights = message === 'trip' || message === 'before' ? ['', 'ride', 'pickup'] : [''], both = ['', 'x'];
	const all = flights.flatMap((flight) => both.flatMap((ride) => both.flatMap((askFlight) => both.map((link) => chooseText(message, { flight, ride: ride && 'ride', askFlight, lateCheckOutTime: link }, link || null)))));
	return [...new Set(all.filter((id) => id !== null))];
}
/** Whether this text gives the guest their My trip page. */
export const hasTripLink = (id: TextId) => textOf(id).button === 'trip';

/** `checkInTime` in our own messages is `check_in_time` at Meta. */
const ourName = (place: string) => place.replace(/_(\w)/g, (_match, letter: string) => letter.toUpperCase());
/** Meta refuses values with line breaks, tabs or many spaces. */
const tidy = (value: string | undefined) => (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();

export type Filled = { values: Values; suffix?: string };
/** A text with this guest's values; a code when it can't say what it must. */
export function fillText(id: TextId, language: TextLanguage, content: { values: Values; link: string | null }, site: string | null): Filled | { code: string } {
	const body = textOf(id).body[language], button = buttonOf(id, language), values: Values = {};
	for (const place of placesOf(body)) {
		const value = tidy(content.values[ourName(place)]);
		if (!value) return { code: 'value_missing' };
		values[place] = value;
	}
	if (readText(body, values).length > LIMITS.body || Object.values(values).some((value) => value.length > LIMITS.value)) return { code: 'too_long' };
	if (!button) return { values };
	const address = buttonAddress(button, language, site), link = button === 'trip' ? content.link : button === 'pay' ? content.values.payLink : content.values.arrivalCard;
	if (!address || !link?.startsWith(address.start)) return { code: 'value_missing' };
	if (!address.own) return { values };
	const suffix = link.slice(address.start.length);
	return suffix ? { values, suffix } : { code: 'value_missing' };
}
const readText = (body: string, values: Values) => body.replace(PLACE, (match, name: string) => values[name] ?? match);

/** The message as Meta's send request takes it, apart from who it goes to. */
export function sendBody(id: TextId, language: TextLanguage, { values, suffix }: Filled) {
	return {
		type: 'template',
		template: {
			name: textName(id), language: { code: language },
			components: [
				{ type: 'body', parameters: Object.entries(values).map(([name, value]) => ({ type: 'text', parameter_name: name, text: value })) },
				...(suffix ? [{ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', parameter_name: PAGE_END, text: suffix }] }] : []),
			],
		},
	};
}

/** Every text in every language, as the owner's list shows them. */
export const ALL_TEXTS = TEXT_IDS.flatMap((id) => TEXT_LANGUAGES.map((language) => ({ id, language })));
/** An invented guest's values, for a test. */
export function sampleValues(id: TextId, language: TextLanguage): Filled {
	const button = buttonOf(id, language), { body } = textOf(id);
	return { values: Object.fromEntries(placesOf(body[language]).map((name) => [name, example(name, language) ?? name])), ...(button && button !== 'card' ? { suffix: EXAMPLE_END[button] } : {}) };
}
/** A text as a guest reads it, for a screen: these values where there are any, an invented guest's for the rest. */
export function readAs(id: TextId, language: TextLanguage, given: Values = {}) {
	const body = textOf(id).body[language], button = buttonOf(id, language), values = sampleValues(id, language).values;
	for (const place of placesOf(body)) values[place] = tidy(given[ourName(place)]) || values[place];
	return { body: readText(body, values), footer: FOOTER[language], button: button ? BUTTONS[button][language] : null };
}
