import type { Doc } from '../../_generated/dataModel';
import { stayDate } from '../../shared/dates';
export { stayDate };
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { satangToBaht } from '../../shared/money';
import { chatMoney } from '../../shared/conciergeCopy';
import { GUEST_EMAIL_COPY } from './guestEmailCopy';
import { escapeHtml } from '../../lib/email';

/**
 * The one look for guest email (shop plan W5a-1, contract D): cream page, navy Georgia headings, a gold
 * line, navy buttons at least 44px tall, and a footer with the business name and contact from Settings.
 * Tables and inline styles only, so it holds at 320px and in Gmail's dark mode. Every value that comes
 * from data is escaped here; callers pass plain text.
 */

const CREAM = '#f7f3ea';
const NAVY = '#1f2a44';
const GOLD = '#c9a96e';
const INK = '#33384a';
const MUTED = '#6b6f7b';
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const SERIF = "Georgia, 'Times New Roman', serif";

export type EmailBlock =
	| { type: 'text'; text: string; muted?: boolean }
	| { type: 'rows'; rows: [string, string][]; total?: [string, string] }
	/** `quiet`: an outline, for a second button next to the one that matters. */
	| { type: 'button'; label: string; href: string; quiet?: boolean };

export type RenderedEmail = { subject: string; html: string; text: string };

/** Integer satang (minor units) printed the way the pages and receipts print it: "฿12,345", "฿2,594.50", "USD 300". */
export function formatMoney(amount: number, currency: string) {
	return chatMoney(satangToBaht(amount), currency);
}

/** Fills `{name}`-style placeholders in one pass, so a value is never read as a pattern or a placeholder. */
export function fill(template: string, values: Record<string, string>, escape: (value: string) => string = (value) => value): string {
	return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? escape(values[name]) : match));
}

function footer(settings: EffectiveSettings): { html: string; text: string } {
	const contact = [settings.contactEmail, settings.contactPhone].map((part) => part.trim()).filter(Boolean).join(' · ');
	const lines = [settings.businessName, settings.address, contact, settings.email.footer].map((line) => line.trim()).filter(Boolean);
	return {
		html: lines.map((line, index) => `<p style="margin: 0 0 4px; ${index === 0 ? `font-family: ${SERIF}; color: ${NAVY}; font-size: 14px;` : ''}">${escapeHtml(line)}</p>`).join(''),
		text: lines.join('\n'),
	};
}

function block(item: EmailBlock): string {
	if (item.type === 'text') {
		return `<p style="margin: 0 0 16px; line-height: 1.5;${item.muted ? ` color: ${MUTED}; font-size: 14px;` : ''}">${escapeHtml(item.text)}</p>`;
	}
	if (item.type === 'button') {
		return `<p style="margin: 24px 0;"><a href="${escapeHtml(item.href)}" style="display: inline-block; min-height: 44px; line-height: 44px; padding: 0 24px; border-radius: 8px; ${item.quiet ? `border: 1px solid ${NAVY}; color: ${NAVY};` : `background: ${NAVY}; color: #ffffff;`} font-weight: 600; text-decoration: none;">${escapeHtml(item.label)}</a></p>`;
	}
	const cell = 'padding: 8px 0; font-size: 14px;';
	const rows = item.rows.map(([label, value]) =>
		`<tr><td style="${cell} color: ${MUTED};">${escapeHtml(label)}</td><td style="${cell} text-align: right; font-weight: 600;">${escapeHtml(value)}</td></tr>`).join('');
	const total = item.total
		? `<tr><td style="padding: 12px 0 0; border-top: 1px solid ${GOLD}; font-weight: 700; font-size: 16px;">${escapeHtml(item.total[0])}</td><td style="padding: 12px 0 0; border-top: 1px solid ${GOLD}; text-align: right; font-weight: 700; font-size: 16px; color: ${NAVY};">${escapeHtml(item.total[1])}</td></tr>`
		: '';
	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 8px 0 24px; border-collapse: collapse;">${rows}${total}</table>`;
}

function blockText(item: EmailBlock): string {
	if (item.type === 'text') return item.text;
	if (item.type === 'button') return `${item.label}: ${item.href}`;
	return [...item.rows, ...(item.total ? [item.total] : [])].map(([label, value]) => `${label}: ${value}`).join('\n');
}

/** One email in the common layout, with a plain-text part that says the same. */
export function renderEmail(input: { lang: string; subject: string; title: string; blocks: EmailBlock[]; settings: EffectiveSettings; preview?: string }): RenderedEmail {
	// What an inbox shows under the subject, unseen in the email itself; the filler keeps the greeting out of it.
	const preview = input.preview ? `<div style="display: none; max-height: 0; overflow: hidden; mso-hide: all;">${escapeHtml(input.preview)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>` : '';
	const foot = footer(input.settings);
	const html = `<!doctype html><html lang="${escapeHtml(input.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${escapeHtml(input.subject)}</title></head>`
		+ `<body style="margin: 0; padding: 0; background: ${CREAM};">${preview}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: ${CREAM};"><tr><td align="center" style="padding: 24px 12px;">`
		+ `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; background: #ffffff; border-radius: 12px;">`
		+ `<tr><td style="padding: 24px 24px 0; font-family: ${SERIF}; color: ${NAVY}; font-size: 14px; letter-spacing: 0.08em; text-transform: uppercase;">${escapeHtml(input.settings.businessName)}</td></tr>`
		+ `<tr><td style="padding: 12px 24px 0;"><div style="height: 2px; line-height: 2px; font-size: 0; background: ${GOLD};">&nbsp;</div></td></tr>`
		+ `<tr><td style="padding: 24px; font-family: ${SANS}; color: ${INK}; font-size: 16px;">`
		+ `<h1 style="margin: 0 0 16px; font-family: ${SERIF}; font-weight: normal; font-size: 26px; line-height: 1.25; color: ${NAVY};">${escapeHtml(input.title)}</h1>`
		+ input.blocks.map(block).join('')
		+ `</td></tr><tr><td style="padding: 16px 24px 24px; border-top: 1px solid #eee5d3; font-family: ${SANS}; font-size: 12px; color: ${MUTED};">${foot.html}</td></tr>`
		+ '</table></td></tr></table></body></html>';
	const text = [input.title, ...input.blocks.map(blockText), foot.text].join('\n\n');
	return { subject: input.subject, html, text };
}

/** The guest-facing booking emails built here; `owner_confirmed` is the owner's English notice, `notification` the engine's. */
export type BookingEmailKind = Exclude<Doc<'guestEmailDeliveries'>['kind'], 'owner_confirmed' | 'notification'>;
export type EmailParts = { subject: string; title: string; blocks: EmailBlock[] };

export type StayFacts = {
	guestName: string; villa: string; checkIn: string; checkOut: string; nights: number; guests: number; total: number; currency: string;
	/** A fresh My trip link, when links are on; the button is left out otherwise. */
	tripLink: string | null;
	rangeUpdate?: { minimumTotal: number; maximumTotal: number; condition?: string; credit: number; amountDue: number; payLink: string | null };
	/** The code of a price-range stay that took nothing off its final price. */
	codeNotUsed?: { code: string; better: boolean };
	/** Part of the price is paid: what we hold, what is left, and the page to pay it on. */
	part?: { received: number; left: number; payLink: string | null };
	unavailableRefund?: number;
	/** The engine's first lines of a change: what is different from what the guest last heard. */
	changed?: EmailBlock[];
	/** The engine's lines under the dates: when the door opens and closes, and where it is. */
	underDates?: EmailBlock[];
	/** The engine's rows of what is paid, left, refunded or kept, already in words; they take the place of a part payment's two. */
	moneyRows?: [string, string][];
	/** What a confirmation says will follow, when that is not the usual line; null: nothing. */
	next?: string | null;
};

/** What every guest email about a stay is made of, in one language (English when the stay has none). */
export function stayEmailParts(locale: MessageLanguage, stay: StayFacts) {
	const copy = GUEST_EMAIL_COPY[locale] ?? GUEST_EMAIL_COPY.en;
	const money = (amount: number) => formatMoney(amount, stay.currency);
	const say = (template: string, extra: Record<string, string> = {}) => fill(template, { name: stay.guestName, villa: stay.villa, ...extra });
	const text = (template: string, extra?: Record<string, string>): EmailBlock => ({ type: 'text', text: say(template, extra) });
	const trip: EmailBlock[] = stay.tripLink ? [{ type: 'button', label: copy.myTrip, href: stay.tripLink }] : [];
	const help: EmailBlock = { type: 'text', text: copy.help, muted: true };
	const details = (total: boolean): EmailBlock => ({
		type: 'rows',
		rows: [[copy.villa, stay.villa], [copy.checkIn, stayDate(stay.checkIn, locale)], [copy.checkOut, stayDate(stay.checkOut, locale)], [copy.nights, String(stay.nights)], [copy.guests, String(stay.guests)]],
		total: total ? [copy.total, money(stay.total)] : undefined,
	});
	return { copy, money, say, text, hi: text(copy.hi), details, trip, help };
}

/** The content of a guest booking email, before the common look. */
export function bookingEmailParts(kind: BookingEmailKind, locale: MessageLanguage, stay: StayFacts): EmailParts {
	const { copy, money, say, text, hi, trip, help, details: rows } = stayEmailParts(locale, stay);
	const details = rows(kind === 'stay_confirmed' || (kind === 'booking_update' && !stay.rangeUpdate));
	const next = stay.next === undefined ? copy.confirmed.next : stay.next;
	const { part } = stay, first = part ? copy.partPaid : copy.confirmed;
	const held: [string, string][] = stay.moneyRows ?? (part ? [[copy.updated.paid, money(part.received)], [copy.updated.balance, money(part.left)]] : []);
	const rest: EmailBlock[] = [
		...(held.length ? [{ type: 'rows' as const, rows: held }] : []),
		...(part?.payLink ? [{ type: 'button' as const, label: copy.partPaid.pay, href: part.payLink }] : []),
	];
	const code: EmailBlock[] = stay.codeNotUsed ? [text(copy.codeNotUsed[stay.codeNotUsed.better ? 'better' : 'any'], { code: stay.codeNotUsed.code })] : [];
	const parts: Record<BookingEmailKind, () => EmailParts> = {
		stay_confirmed: () => ({ subject: copy.confirmed.subject, title: first.title, blocks: [hi, text(first.lead, part && { received: money(part.received), left: money(part.left) }), details, ...code, ...stay.underDates ?? [], ...rest, ...trip, ...(next ? [text(next)] : []), help] }),
		stay_cancelled: () => ({
			subject: copy.cancelled.subject, title: copy.cancelled.title,
			blocks: [hi, text(copy.cancelled.lead), details, ...(stay.unavailableRefund ? [text(copy.cancelled.refund, { amount: money(stay.unavailableRefund) })] : rest), ...trip, help],
		}),
		booking_update: () => {
			const range = stay.rangeUpdate;
			const lines: [string, string][] = !range ? []
				: range.condition
					? [[copy.total, money(stay.total)], [copy.updated.condition, range.condition], [copy.updated.paid, money(range.credit)], [copy.updated.balance, money(range.amountDue)]]
					: [[copy.updated.range, `${money(range.minimumTotal)}–${money(range.maximumTotal)}`], [copy.updated.deposit, money(range.amountDue)], [copy.updated.paid, money(range.credit)]];
			const pay: EmailBlock[] = range?.payLink ? [{ type: 'button', label: range.condition ? copy.updated.reviewFinal : copy.updated.review, href: range.payLink }] : [];
			return {
				subject: copy.updated.subject, title: copy.updated.title,
				blocks: [hi, ...stay.changed ?? [], text(copy.updated.lead), details, ...stay.underDates ?? [], ...(lines.length ? [{ type: 'rows' as const, rows: lines }] : []), ...code, ...pay, ...rest, ...trip, help],
			};
		},
		pre_arrival: () => ({ subject: copy.preArrival.subject, title: copy.preArrival.title, blocks: [hi, text(copy.preArrival.lead), details, ...trip, help] }),
		post_stay: () => ({ subject: copy.postStay.subject, title: copy.postStay.title, blocks: [hi, text(copy.postStay.lead), ...trip, help] }),
	};
	const { subject, title, blocks } = parts[kind]();
	return { subject: say(subject), title, blocks };
}

/** A guest booking email in the stay's language. */
export const bookingEmail = (kind: BookingEmailKind, locale: MessageLanguage, stay: StayFacts, settings: EffectiveSettings): RenderedEmail =>
	renderEmail({ lang: locale, ...bookingEmailParts(kind, locale, stay), settings });

/** The owner's notice of a new confirmed stay (staff email is English). */
export function ownerEmail(stay: StayFacts & { guestEmail: string; guestPhone: string }, settings: EffectiveSettings): RenderedEmail {
	return renderEmail({
		lang: 'en', settings, title: 'New direct booking',
		subject: `New Booking: ${stay.villa} (${stay.checkIn} - ${stay.checkOut})`,
		blocks: [{
			type: 'rows',
			rows: [['Villa', stay.villa], ['Guest', stay.guestName], ['Email', stay.guestEmail], ['Phone/WhatsApp', stay.guestPhone],
				['Dates', `${stay.checkIn} → ${stay.checkOut} (${stay.nights} nights)`], ['Guests', String(stay.guests)]],
			total: ['Revenue', formatMoney(stay.total, stay.currency)],
		}],
	});
}
