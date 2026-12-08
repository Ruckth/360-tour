import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { enforceRateLimit, rateLimitReached } from '../../messaging/model';
import { escapeHtml, footerHtml, fromHeader, getEffectiveSettings } from '../../settings/model';
import { MESSAGE_LANGUAGES, type MessageLanguage } from '../../shared/guestProfileOptions';
import { DAY_MS } from '../../shared/time';
import { normalizeEmail } from '../../shared/validation';
import { confirmTripLink, issueTripLink, withdrawTripLink } from './tripAccess';

/**
 * "Find my trip" delivery (shop plan W2a-2): the narrow durable send path for a fresh My trip link, in
 * the job shape W5a's outbox takes over (contract D: key, kind, recipient, locale and source; state,
 * attempts and nextAt; the provider id). Transactional only: one stay's link, to the address stored on
 * that stay, with nothing to sell in it.
 *
 * A dispatch issues its link on the first attempt without replacing the stay's current one, and keeps
 * the prepared email so every retry sends the same message under the same provider key (the provider
 * replays an accepted send instead of sending it twice). Once the provider accepts it, the older link
 * stops working. If every attempt fails, the new link is withdrawn and the old one still works. The
 * secret sits in the stored email only while the send is in flight.
 */

type Delivery = Doc<'tripRecoveryDeliveries'>;
type Envelope = NonNullable<Delivery['envelope']>;
export type TripDeliveryAttempt = { deliveryId: Id<'tripRecoveryDeliveries'>; attempt: number };
export type PreparedTripEmail = { envelope: Envelope; idempotencyKey: string; attempt: number };

const MAX_ATTEMPTS = 4;
/** Waits before attempts 2, 3 and 4: one, two, then four minutes. */
const RETRY_MS = 60_000;
/** A send not finished by then counts as failed; a retry with the same key settles what happened. */
const LEASE_MS = 5 * 60_000;
/** Resend keeps idempotency keys for 24 hours; past that, a retry could deliver a second copy. */
const SAFE_REPLAY_MS = 23 * 60 * 60_000;
/** Rows (and the address in them) are deleted a week after the request. */
export const TRIP_DELIVERY_RETENTION_MS = 7 * DAY_MS;
const SWEEP_BATCH = 50;
/** The scheduler normally runs each step on time; the sweep only picks up a step that is this late. */
const SWEEP_GRACE_MS = 10 * 60_000;
const IN_FLIGHT: ReadonlySet<Delivery['state']> = new Set(['queued', 'sending', 'retry']);
/** A stay emailed this recently is not emailed again: a new request rides on that email. */
const SENT_COOLDOWN_MS = 15 * 60_000;
/** Emails sent or on their way per stay in any 24 hours, so nobody can keep rotating a guest's link. */
const STAY_DAILY_DISPATCHES = 3;
/** A stay's dispatches read for that cap: an address asks at most five times a day, so ten cover a day. */
const STAY_DISPATCH_SCAN = 10;
/** Emails queued an hour for the whole site; past it a dispatch is dropped with `site_budget` for staff. */
const SITE_SEND_BUDGET = 300;
const SITE_SEND_BUDGET_KEY = 'trip-recovery:sends';
const HOUR_MS = 60 * 60_000;

export const tripDispatchKey = (bookingId: Id<'bookings'>) => `trip_recovery:${bookingId}`;

export function guestLocale(value: string): MessageLanguage {
	return (MESSAGE_LANGUAGES as readonly string[]).includes(value) ? value as MessageLanguage : 'en';
}

function siteBase(): string | null {
	const url = process.env.SITE_URL?.trim().replace(/\/+$/, '');
	return url && /^https:\/\/[^\s?#]+$/.test(url) ? url : null;
}

/** Whether a link can be emailed at all: provider key, sender and an https site address. */
export function tripMailConfigured(): boolean {
	return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM && siteBase());
}

export function tripLinkUrl(base: string, locale: MessageLanguage, token: string): string {
	return `${base}${locale === 'en' ? '' : `/${locale}`}/trip/${token}`;
}

/**
 * Accepts one dispatch for a stay, to its stored address. None of what follows shows to the requester,
 * who has already been told "sent". A request rides on the stay's newest dispatch while it is on its way
 * (so two sends never race to replace each other's link) or was sent in the last 15 minutes; a stay gets
 * at most three emails in 24 hours (a dispatch that ended without sending does not count); and past the
 * site's hourly email budget the dispatch is recorded as dropped (`site_budget`) instead of sent. True
 * when queued.
 */
export async function queueTripDelivery(
	ctx: MutationCtx,
	job: { bookingId: Id<'bookings'>; recipient: string; locale: MessageLanguage },
	now = Date.now(),
): Promise<boolean> {
	const recent = await ctx.db.query('tripRecoveryDeliveries')
		.withIndex('by_dispatchKey', (q) => q.eq('dispatchKey', tripDispatchKey(job.bookingId)))
		.order('desc')
		.take(STAY_DISPATCH_SCAN);
	const current = recent[0] as Delivery | undefined;
	if (current && IN_FLIGHT.has(current.state)) return false;
	if (current?.state === 'sent' && now - (current.sentAt ?? current.createdAt) < SENT_COOLDOWN_MS) return false;
	const sentToday = recent.filter((row) => row.state !== 'failed' && now - row.createdAt < DAY_MS).length;
	if (sentToday >= STAY_DAILY_DISPATCHES) return false;
	const row = {
		dispatchKey: tripDispatchKey(job.bookingId), kind: 'trip_recovery' as const, bookingId: job.bookingId,
		recipient: job.recipient, locale: job.locale, attempts: 0, createdAt: now,
	};
	if (await rateLimitReached(ctx, SITE_SEND_BUDGET_KEY, SITE_SEND_BUDGET)) {
		const purgeAt = now + TRIP_DELIVERY_RETENTION_MS;
		await ctx.db.insert('tripRecoveryDeliveries', { ...row, state: 'failed', issue: 'site_budget', nextAt: purgeAt });
		await ctx.scheduler.runAt(purgeAt, internal.bookings.tripRecovery.sweepDeliveries, {});
		return false;
	}
	await enforceRateLimit(ctx, SITE_SEND_BUDGET_KEY, SITE_SEND_BUDGET, HOUR_MS);
	const deliveryId = await ctx.db.insert('tripRecoveryDeliveries', { ...row, state: 'queued', nextAt: now });
	await ctx.scheduler.runAfter(0, internal.bookings.tripRecovery.send, { deliveryId, attempt: 0 });
	return true;
}

/** Ends a dispatch: the stored email (and its secret) goes, and the row is deleted after the retention. */
async function end(
	ctx: MutationCtx, row: Delivery, now: number,
	outcome: { state: 'sent'; providerId: string } | { state: 'failed'; issue: string; keepGrant?: boolean },
) {
	if (outcome.state === 'failed' && row.grantId && !outcome.keepGrant) await withdrawTripLink(ctx, row.grantId);
	const purgeAt = Math.max(row.createdAt + TRIP_DELIVERY_RETENTION_MS, now);
	await ctx.db.patch(row._id, outcome.state === 'sent'
		? { state: 'sent', providerId: outcome.providerId, sentAt: now, issue: undefined, envelope: undefined, nextAt: purgeAt }
		: { state: 'failed', issue: outcome.issue, envelope: undefined, nextAt: purgeAt });
	await ctx.scheduler.runAt(purgeAt, internal.bookings.tripRecovery.sweepDeliveries, {});
	return null;
}

async function failAttempt(ctx: MutationCtx, row: Delivery, issue: string, now: number) {
	if (row.attempts >= MAX_ATTEMPTS) return await end(ctx, row, now, { state: 'failed', issue });
	const nextAt = now + RETRY_MS * 2 ** (row.attempts - 1);
	await ctx.db.patch(row._id, { state: 'retry', issue, nextAt });
	await ctx.scheduler.runAt(nextAt, internal.bookings.tripRecovery.send, { deliveryId: row._id, attempt: row.attempts });
	return null;
}

/**
 * Starts one attempt. The first one issues the stay's new link and builds the email; later ones reuse
 * both. Null when there is nothing to send: a stale attempt, or a dispatch that ends here because its
 * stay is gone, the stay's address is no longer the one it was accepted for, links are switched off or
 * the stay's receipts have closed, email is not configured, or a first send is too old to retry safely.
 */
export async function prepareTripDelivery(ctx: MutationCtx, args: TripDeliveryAttempt, now = Date.now()): Promise<PreparedTripEmail | null> {
	const row = await ctx.db.get(args.deliveryId);
	if (!row || row.attempts !== args.attempt || (row.state !== 'queued' && row.state !== 'retry')) return null;
	const booking = await ctx.db.get(row.bookingId);
	if (!booking) return await end(ctx, row, now, { state: 'failed', issue: 'stay_gone' });
	if (normalizeEmail(booking.guestEmail ?? '') !== normalizeEmail(row.recipient)) {
		return await end(ctx, row, now, { state: 'failed', issue: 'recipient_changed' });
	}
	if (row.firstSendAt !== undefined && now - row.firstSendAt >= SAFE_REPLAY_MS) {
		// The first send may have gone out: keep its link live, and send nothing more.
		return await end(ctx, row, now, { state: 'failed', issue: 'outcome_unknown', keepGrant: true });
	}
	let envelope = row.envelope;
	if (!envelope) {
		const base = siteBase();
		const from = process.env.EMAIL_FROM;
		if (!base || !from || !process.env.RESEND_API_KEY) return await end(ctx, row, now, { state: 'failed', issue: 'not_configured' });
		const issued = await issueTripLink(ctx, { bookingId: booking._id, scope: 'trip_view', actor: 'recovery', replace: false }, now);
		if (!issued) return await end(ctx, row, now, { state: 'failed', issue: 'link_unavailable' });
		const [settings, property] = await Promise.all([getEffectiveSettings(ctx), ctx.db.get(booking.propertyId)]);
		const locale = row.locale;
		envelope = {
			from: fromHeader(from, settings),
			to: row.recipient,
			...tripRecoveryEmail({
				locale, link: tripLinkUrl(base, locale, issued.token), villa: property?.name ?? settings.businessName,
				checkIn: booking.checkIn, checkOut: booking.checkOut, businessName: settings.businessName, footer: footerHtml(settings),
			}),
		};
		await ctx.db.patch(row._id, { envelope, grantId: issued.grantId, grantVersion: issued.version });
	}
	const attempt = row.attempts + 1;
	await ctx.db.patch(row._id, { state: 'sending', attempts: attempt, firstSendAt: row.firstSendAt ?? now, nextAt: now + LEASE_MS, issue: undefined });
	await ctx.scheduler.runAfter(LEASE_MS, internal.bookings.tripRecovery.recoverSend, { deliveryId: row._id, attempt });
	return { envelope, idempotencyKey: `trip-recovery/${row._id}`, attempt };
}

/** The provider's answer to one attempt: accepted retires the stay's older link; anything else retries. */
export async function finishTripDelivery(
	ctx: MutationCtx, args: TripDeliveryAttempt & { providerId?: string; issue?: string }, now = Date.now(),
): Promise<void> {
	const row = await ctx.db.get(args.deliveryId);
	if (!row || row.attempts !== args.attempt || row.state !== 'sending') return;
	if (args.providerId) {
		if (row.grantId) await confirmTripLink(ctx, row.grantId, now);
		await end(ctx, row, now, { state: 'sent', providerId: args.providerId });
	} else {
		await failAttempt(ctx, row, args.issue ?? 'send_failed', now);
	}
}

/** The lease ran out with no answer recorded (the worker stopped): count it as a failed attempt. */
export async function recoverTripDelivery(ctx: MutationCtx, args: TripDeliveryAttempt, now = Date.now()): Promise<void> {
	const row = await ctx.db.get(args.deliveryId);
	if (row && row.attempts === args.attempt && row.state === 'sending') await failAttempt(ctx, row, 'worker_stopped', now);
}

/**
 * Bounded upkeep through the state/nextAt index: deletes ended rows past their retention, and restarts
 * a step the scheduler lost. True when a batch was full and more may remain.
 */
export async function sweepTripDeliveries(ctx: MutationCtx, now = Date.now()): Promise<boolean> {
	let full = false;
	for (const state of ['sent', 'failed'] as const) {
		const rows = await ctx.db.query('tripRecoveryDeliveries').withIndex('by_state_and_nextAt', (q) => q.eq('state', state).lte('nextAt', now)).take(SWEEP_BATCH);
		for (const row of rows) await ctx.db.delete(row._id);
		full ||= rows.length === SWEEP_BATCH;
	}
	for (const state of ['queued', 'retry', 'sending'] as const) {
		const rows = await ctx.db.query('tripRecoveryDeliveries')
			.withIndex('by_state_and_nextAt', (q) => q.eq('state', state).lte('nextAt', now - SWEEP_GRACE_MS)).take(SWEEP_BATCH);
		for (const row of rows) {
			if (state === 'sending') {
				await failAttempt(ctx, row, 'worker_stopped', now);
			} else {
				await ctx.db.patch(row._id, { nextAt: now });
				await ctx.scheduler.runAfter(0, internal.bookings.tripRecovery.send, { deliveryId: row._id, attempt: row.attempts });
			}
		}
		full ||= rows.length === SWEEP_BATCH;
	}
	return full;
}

// ---------------------------------------------------------------- the email

type RecoveryCopy = { subject: string; intro: string; button: string; replaces: string; keep: string; notYou: string };

/** `{villa}`, `{checkIn}` and `{checkOut}` in `intro` are filled in (escaped for the HTML part). */
const COPY: Record<MessageLanguage, RecoveryCopy> = {
	en: {
		subject: 'Your My trip link',
		intro: 'Here is a fresh link to your stay at {villa}, {checkIn} to {checkOut}.',
		button: 'Open My trip',
		replaces: 'It replaces any earlier link, which no longer works.',
		keep: 'Anyone with this link can see your stay, so please keep it to yourself.',
		notYou: "Didn't ask for it? You can ignore this email. We sent it only to this address.",
	},
	th: {
		subject: 'ลิงก์ ทริปของฉัน ของคุณ',
		intro: 'นี่คือลิงก์ใหม่สำหรับการเข้าพักของคุณที่ {villa} วันที่ {checkIn} ถึง {checkOut}',
		button: 'เปิด ทริปของฉัน',
		replaces: 'ลิงก์นี้ใช้แทนลิงก์ก่อนหน้า ซึ่งใช้ไม่ได้แล้ว',
		keep: 'ทุกคนที่มีลิงก์นี้จะเห็นรายละเอียดการเข้าพักของคุณ โปรดเก็บไว้เป็นความลับ',
		notYou: 'หากคุณไม่ได้ขอลิงก์นี้ ไม่ต้องทำอะไร เราส่งอีเมลนี้ถึงที่อยู่นี้เท่านั้น',
	},
	'zh-CN': {
		subject: '您的“我的行程”链接',
		intro: '这是您在 {villa} 入住（{checkIn} 至 {checkOut}）的新链接。',
		button: '打开“我的行程”',
		replaces: '它取代之前的所有链接，旧链接已失效。',
		keep: '任何拥有此链接的人都能查看您的入住信息，请勿转发他人。',
		notYou: '如果这不是您申请的，请忽略此邮件。我们只把它发送到了这个地址。',
	},
	ja: {
		subject: 'マイトリップのリンク',
		intro: '{villa}でのご滞在（{checkIn}〜{checkOut}）の新しいリンクをお送りします。',
		button: 'マイトリップを開く',
		replaces: 'これまでのリンクは使えなくなり、このリンクに置き換わります。',
		keep: 'このリンクを知っている人は誰でもご滞在内容を見られます。他の人と共有しないでください。',
		notYou: 'お心当たりがない場合は、このメールを無視してください。このアドレスにのみお送りしています。',
	},
	ko: {
		subject: '내 여행 링크',
		intro: '{villa} 숙박({checkIn} ~ {checkOut})의 새 링크입니다.',
		button: '내 여행 열기',
		replaces: '이 링크가 이전 링크를 대신하며, 이전 링크는 더 이상 사용할 수 없습니다.',
		keep: '이 링크가 있으면 누구나 숙박 정보를 볼 수 있으니 다른 사람과 공유하지 마세요.',
		notYou: '요청하지 않으셨다면 이 이메일을 무시하셔도 됩니다. 이 주소로만 보냈습니다.',
	},
	fr: {
		subject: 'Votre lien Mon voyage',
		intro: 'Voici un nouveau lien vers votre séjour à {villa}, du {checkIn} au {checkOut}.',
		button: 'Ouvrir Mon voyage',
		replaces: 'Il remplace tout lien précédent, qui ne fonctionne plus.',
		keep: 'Toute personne ayant ce lien peut voir votre séjour : gardez-le pour vous.',
		notYou: "Vous n'avez rien demandé ? Ignorez simplement cet e-mail. Nous l'avons envoyé uniquement à cette adresse.",
	},
	de: {
		subject: 'Ihr Link zu „Meine Reise“',
		intro: 'Hier ist ein neuer Link zu Ihrem Aufenthalt in {villa}, {checkIn} bis {checkOut}.',
		button: '„Meine Reise“ öffnen',
		replaces: 'Er ersetzt jeden früheren Link, der nicht mehr funktioniert.',
		keep: 'Jeder mit diesem Link kann Ihren Aufenthalt sehen. Bitte geben Sie ihn nicht weiter.',
		notYou: 'Nicht angefordert? Dann können Sie diese E-Mail ignorieren. Wir haben sie nur an diese Adresse gesendet.',
	},
	es: {
		subject: 'Tu enlace de Mi viaje',
		intro: 'Aquí tienes un enlace nuevo a tu estancia en {villa}, del {checkIn} al {checkOut}.',
		button: 'Abrir Mi viaje',
		replaces: 'Sustituye a cualquier enlace anterior, que ya no funciona.',
		keep: 'Cualquiera con este enlace puede ver tu estancia, así que no lo compartas.',
		notYou: '¿No lo has pedido? Puedes ignorar este correo. Solo lo hemos enviado a esta dirección.',
	},
	ru: {
		subject: 'Ваша ссылка «Моя поездка»',
		intro: 'Вот новая ссылка на ваше проживание в {villa}, с {checkIn} по {checkOut}.',
		button: 'Открыть «Моя поездка»',
		replaces: 'Она заменяет все прежние ссылки, они больше не работают.',
		keep: 'Любой, у кого есть эта ссылка, может видеть ваше бронирование, поэтому не передавайте её другим.',
		notYou: 'Не запрашивали? Просто проигнорируйте это письмо. Мы отправили его только на этот адрес.',
	},
	it: {
		subject: 'Il tuo link a Il mio viaggio',
		intro: 'Ecco un nuovo link al tuo soggiorno presso {villa}, dal {checkIn} al {checkOut}.',
		button: 'Apri Il mio viaggio',
		replaces: 'Sostituisce qualsiasi link precedente, che non funziona più.',
		keep: 'Chiunque abbia questo link può vedere il tuo soggiorno, quindi non condividerlo.',
		notYou: "Non l'hai richiesto? Puoi ignorare questa email. L'abbiamo inviata solo a questo indirizzo.",
	},
	hi: {
		subject: "आपका 'मेरी यात्रा' लिंक",
		intro: '{villa} में आपके ठहराव ({checkIn} से {checkOut}) के लिए यह नया लिंक है।',
		button: "'मेरी यात्रा' खोलें",
		replaces: 'यह पिछले किसी भी लिंक की जगह लेता है, जो अब काम नहीं करता।',
		keep: 'इस लिंक वाला कोई भी व्यक्ति आपका ठहराव देख सकता है, इसलिए इसे किसी से साझा न करें।',
		notYou: 'आपने यह नहीं माँगा? इस ईमेल को अनदेखा कर दें। हमने इसे केवल इसी पते पर भेजा है।',
	},
};

/**
 * A stay date (`2027-01-12`) the way the guest's pages show it (src/components/trip/format.ts): Thai on
 * the Buddhist calendar, US-style English. The date as given if the runtime cannot format it.
 */
function stayDate(iso: string, locale: MessageLanguage): string {
	const intlLocale = locale === 'th' ? 'th-TH-u-ca-buddhist' : locale === 'en' ? 'en-US' : locale;
	const date = new Date(`${iso}T00:00:00Z`);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(date.getTime())) return iso;
	try {
		return new Intl.DateTimeFormat(intlLocale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date);
	} catch {
		return iso;
	}
}

/** The recovery email in the stay's language (else the requester's): the link, what it replaces, and nothing else. */
export function tripRecoveryEmail(input: {
	locale: MessageLanguage; link: string; villa: string; checkIn: string; checkOut: string; businessName: string; footer: string;
}): { subject: string; html: string; text: string } {
	const copy = COPY[input.locale];
	const values = { villa: input.villa, checkIn: stayDate(input.checkIn, input.locale), checkOut: stayDate(input.checkOut, input.locale) };
	// One pass with a replacer function: a villa name is never read as a pattern (`$&`) or as a placeholder.
	const fill = (escape: (value: string) => string) =>
		copy.intro.replace(/\{(villa|checkIn|checkOut)\}/g, (_match, name: keyof typeof values) => escape(values[name]));
	const paragraph = (text: string) => `<p style="margin: 0 0 16px; line-height: 1.5;">${text}</p>`;
	const html = [
		paragraph(fill(escapeHtml)),
		`<p style="margin: 24px 0;"><a href="${escapeHtml(input.link)}" style="display: inline-block; min-height: 44px; line-height: 44px; padding: 0 24px; border-radius: 8px; background: #1f2a44; color: #ffffff; font-weight: 600; text-decoration: none;">${escapeHtml(copy.button)}</a></p>`,
		paragraph(escapeHtml(copy.replaces)),
		paragraph(escapeHtml(copy.keep)),
		`<p style="margin: 0 0 16px; line-height: 1.5; color: #666666; font-size: 13px;">${escapeHtml(copy.notYou)}</p>`,
		`<p>${escapeHtml(input.businessName)}</p>`,
		input.footer,
	].join('');
	const text = [fill((value) => value), `${copy.button}: ${input.link}`, copy.replaces, copy.keep, copy.notYou, input.businessName].join('\n\n');
	return { subject: copy.subject, html, text };
}
