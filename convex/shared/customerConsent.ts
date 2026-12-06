import { v, type Infer } from 'convex/values';

/**
 * Marketing consent and occasions (Customers Phase 4b), shared by the server and the screens. Pure.
 * Consent is opt-in per channel and starts Not asked (off). Occasions are a month and day, never a year.
 */

export const CONSENT_CHANNELS = ['email', 'phone', 'line', 'whatsapp', 'messenger'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];
export const consentChannel = v.union(v.literal('email'), v.literal('phone'), v.literal('line'), v.literal('whatsapp'), v.literal('messenger'));
export const CHANNEL_LABELS: Record<ConsentChannel, string> = { email: 'Email', phone: 'Phone or SMS', line: 'LINE', whatsapp: 'WhatsApp', messenger: 'Messenger' };

/** How the guest gave or withdrew consent, as staff record it. */
export const consentSource = v.union(v.literal('in_person'), v.literal('phone_call'), v.literal('written_form'), v.literal('guest_message'));
export type ConsentSource = Infer<typeof consentSource>;
/** Every stored source: staff sources, plus `guest_account` (the signed-in guest changed it themselves; never a staff choice). */
export const storedConsentSource = v.union(consentSource, v.literal('guest_account'));
export type StoredConsentSource = Infer<typeof storedConsentSource>;
/** The sources a staff member may pick when recording consent. */
export const STAFF_CONSENT_SOURCES: readonly ConsentSource[] = ['in_person', 'phone_call', 'written_form', 'guest_message'];
export const SOURCE_LABELS: Record<StoredConsentSource, string> = { in_person: 'In person', phone_call: 'Phone call', written_form: 'Written form', guest_message: 'Message from the guest', guest_account: 'Guest account (signed in)' };

/**
 * The wording staff show or read to the guest before recording consent. A new version gets a new
 * constant and becomes current; each event keeps the version that was shown. The one post-stay
 * feedback email (bookings `queueLifecycleEmails`) is operational and sent without consent, so the
 * wording says so; staff-made review requests in To chase still need consent (stricter than this).
 */
export const MARKETING_CONSENT_V1 = {
	version: 'v1',
	text: 'May we contact you with news and offers, such as a return offer, or a birthday or anniversary greeting? We will only use the channels you agree to. You can ask us to stop at any time, and we will record it straight away. Messages about a booking or bill you already have, and one feedback email after a stay, are not affected.',
} as const;
export const CONSENT_WORDING = MARKETING_CONSENT_V1;
/** What staff confirm with the guest when recording a withdrawal; its version is kept on the event. */
export const MARKETING_WITHDRAWAL_V1 = {
	version: 'withdrawal-v1',
	text: 'We will stop sending you news and offers on this channel. Messages about a booking or bill you already have, and one feedback email after a stay, are not affected.',
} as const;
export const WITHDRAWAL_WORDING = MARKETING_WITHDRAWAL_V1;
/** Every version ever shown, so history can still show the words behind an old event. */
export const CONSENT_WORDINGS: Record<string, string> = { [MARKETING_CONSENT_V1.version]: MARKETING_CONSENT_V1.text, [MARKETING_WITHDRAWAL_V1.version]: MARKETING_WITHDRAWAL_V1.text };

/** The guest site's languages; a guest-facing consent wording has a text in each. */
export const CONSENT_LOCALES = ['en', 'th', 'zh-CN', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'it', 'hi'] as const;
export type ConsentLocale = (typeof CONSENT_LOCALES)[number];

/**
 * Frozen text for the unticked offers box on the online booking form (W11): email news and offers
 * only (not birthday or anniversary greetings). Immutable: a new wording is a new constant and version.
 * Nothing shows it or records it yet. A tick on its own proves no inbox, so capture waits for an
 * email-verified step bound to this version and locale, with outreach checked per purpose and the
 * unsubscribe this wording promises working in every offer email; until then
 * guests opt in from their signed-in account (`pos/guestAccount` setConsent, source `guest_account`).
 */
export const BOOKING_OFFERS_CONSENT_V1 = {
	version: 'booking-offers-v1',
	channels: ['email'],
	texts: {
		en: 'Email me news and offers, such as a return offer. Booking emails come either way, and I can unsubscribe at any time.',
		th: 'ส่งข่าวสารและข้อเสนอให้ฉันทางอีเมล เช่น ข้อเสนอสำหรับการกลับมาพักอีกครั้ง อีเมลเกี่ยวกับการจองจะส่งถึงฉันไม่ว่ากรณีใด และฉันยกเลิกการรับได้ทุกเมื่อ',
		'zh-CN': '通过邮件向我发送资讯和优惠，例如回访优惠。预订相关邮件照常发送，我可以随时退订。',
		ja: 'お知らせや特典（再訪特典など）をメールで受け取る。予約に関するメールはこの選択にかかわらず届き、いつでも配信を停止できます。',
		ko: '재방문 혜택 같은 소식과 혜택을 이메일로 받겠습니다. 예약 이메일은 선택과 관계없이 발송되며, 언제든지 수신을 거부할 수 있습니다.',
		fr: 'Je souhaite recevoir par e-mail des actualités et des offres, comme une offre pour revenir. Les e-mails de réservation arrivent dans tous les cas, et je peux me désabonner à tout moment.',
		de: 'Schickt mir Neuigkeiten und Angebote per E-Mail, etwa ein Angebot für einen weiteren Aufenthalt. Buchungs-E-Mails kommen ohnehin, und ich kann mich jederzeit abmelden.',
		es: 'Quiero recibir por correo novedades y ofertas, como una oferta para volver. Los correos de la reserva llegan igualmente y puedo darme de baja en cualquier momento.',
		ru: 'Присылайте мне новости и предложения по электронной почте, например предложение для следующего визита. Письма о бронировании приходят в любом случае, и я могу отписаться в любой момент.',
		it: 'Desidero ricevere via email novità e offerte, come un’offerta per tornare. Le email sulla prenotazione arrivano comunque e posso disiscrivermi in qualsiasi momento.',
		hi: 'मुझे ईमेल से समाचार और ऑफ़र भेजें, जैसे दोबारा आने का ऑफ़र। बुकिंग ईमेल हर हाल में आते हैं, और मैं कभी भी अनसब्सक्राइब कर सकता/सकती हूँ।',
	} satisfies Record<ConsentLocale, string>,
} as const;

/** Outreach task triggers (To chase, Outreach filter). */
export const outreachTrigger = v.union(v.literal('review_request'), v.literal('return_offer'), v.literal('birthday'), v.literal('anniversary'));
export type OutreachTrigger = Infer<typeof outreachTrigger>;

/** Days after a completed stay a review request may be made, and before an occasion its task is due. */
export const OUTREACH_DAYS = 14;
/** Days a return offer is due, counting the day the customer became Lapsed. */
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
