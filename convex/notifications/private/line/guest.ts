/** A guest's booking message on LINE, as the engine sends it: who may get it, what it says, and whether it still may go. */
import type { Doc } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { fill } from '../../../bookings/model';
import type { MessageLanguage } from '../../../shared/guestProfileOptions';
import { sameGuest, stayGuest } from '../../../shared/notifications/appointment';
import type { LineCard } from '../../../shared/notifications/lineCard';
import { LINE_EXTERNAL_BROWSER_PARAM, LINE_TEXT_MAX } from '../../../shared/lineQuota';
import { appointmentStay, coveredNow, finishTry, jobAppointment, jobStay } from '../../model';
import { handOverRefusal } from '../handOver';
import { settingsRow } from '../settingsRow';
import type { Content } from '../content';
import { APPOINTMENT_COPY, STAY_COPY } from '../copy';
import { queue, type StaffSend } from '../staff/queue';
import { stopOf } from '../stops';
import { asText, lineCard, type Line } from './card';
import { bookingLink, contactChangedSince, lineAccountReady, sameContact } from './links';

type Read = Pick<QueryCtx, 'db'>;
type Job = Doc<'notificationJobs'>;
type Stay = Doc<'bookings'>;
type Record = Stay | Doc<'appointments'>;
type Refusal = 'not_linked' | 'guest_changed' | 'guest_stopped' | 'not_set_up' | 'email_only';
export type GuestLine = { ok: true; to: string; accountId?: string } | { ok: false; code: Refusal };

const no = (code: Refusal): GuestLine => ({ ok: false, code });

/** `yes`: when they asked for this: the link, or the booking in the chat. A stop since then wins. */
async function open(ctx: Read, lineUserId: string, accountId: string | undefined, yes: number): Promise<GuestLine> {
	const stop = await stopOf(ctx, 'line', lineUserId);
	if (stop && stop.at >= yes) return no('guest_stopped');
	return lineAccountReady(accountId) ? { ok: true, to: lineUserId, ...(accountId ? { accountId } : {}) } : no('not_set_up');
}

/** The LINE chat a booking was made in, while the booking is still that person's. */
async function chatLine(ctx: Read, record: Record): Promise<GuestLine> {
	const chat = record.source === 'line' && record.chatSessionId ? await ctx.db.get(record.chatSessionId) : null;
	if (chat?.channel !== 'line' || !chat.channelRecipientId) return no('not_linked');
	if (await contactChangedSince(ctx, record, record.createdAt)) return no('guest_changed');
	return await open(ctx, chat.channelRecipientId, chat.channelAccountId, record.createdAt);
}

/** The LINE of a stay: the one linked with a code, which replaces the chat it was booked in. */
export async function stayLine(ctx: Read, stay: Stay): Promise<GuestLine> {
	const link = await bookingLink(ctx, stay._id);
	if (!link) return await chatLine(ctx, stay);
	if (!await sameContact(ctx, link.contact ?? '', stay)) return no('guest_changed');
	return await open(ctx, link.lineUserId, link.accountId, link.linkedAt);
}

type Appointment = Doc<'appointments'>;
const contactOf = (record: Record) => 'propertyId' in record ? stayGuest(record) : record;

/** An appointment goes to its stay's LINE when it is that guest's own, else to the chat it was booked in. */
async function appointmentLine(ctx: Read, appointment: Appointment): Promise<GuestLine> {
	const stay = await appointmentStay(ctx, appointment);
	if (stay && sameGuest(appointment, stayGuest(stay))) {
		const line = await stayLine(ctx, stay);
		if (line.ok || line.code !== 'not_linked') return line;
	}
	return await chatLine(ctx, appointment);
}

/**
 * The LINE chat for a job's message. Every appointment it lists must be that chat's booking or its guest's,
 * or the message goes by the next app.
 */
export async function guestLine(ctx: Read, job: Job, now: number): Promise<GuestLine> {
	const stay = job.subjectType === 'stay' ? await jobStay(ctx, job) : null;
	if (stay) {
		// An open price, or a deposit that went back, needs words and a page that only the email has.
		if ((job.message === 'confirmed' || job.message === 'changed' || job.message === 'cancelled') && stay.rangeOffer) return no('email_only');
		return await stayLine(ctx, stay);
	}
	const covered = (await coveredNow(ctx, job, now)).map((item) => item.appointment);
	const listed = covered.length ? covered : [await jobAppointment(ctx, job)].filter((row) => row !== null);
	const lines = await Promise.all(listed.map(async (appointment) => ({ appointment, line: await appointmentLine(ctx, appointment) })));
	const holder = lines.find((item) => item.line.ok);
	if (!holder?.line.ok) return lines[0]?.line ?? no('not_linked');
	for (const { appointment, line } of lines) {
		if (line.ok ? line.to !== holder.line.to : line.code !== 'not_linked' || !sameGuest(appointment, contactOf(holder.appointment))) return line.ok ? no('not_linked') : line;
	}
	return holder.line;
}

function external(link: string) {
	const url = new URL(link);
	url.searchParams.set(LINE_EXTERNAL_BROWSER_PARAM, '1');
	return url.toString();
}

/** The flight question or free pick-up this message puts to the guest, in LINE's words; null when the email asks nothing either. */
export function flightAsk(message: Job['message'], { locale, values }: Content): string | null {
	const own = STAY_COPY[locale].chatFlight;
	if (values.askFlight) return own.ask;
	return (message === 'trip' || message === 'before') && (values.flight === 'ride' || values.flight === 'pickup') ? own[values.flight] : null;
}

/**
 * The same message as the email, short: its subject, the facts that matter for it and the link. No greeting
 * or names, and nothing anyone wrote in a note or a health answer.
 */
function messageLines(message: Job['message'], content: Content): Line[] {
	const { locale, subject, blocks, values, link } = content, own = STAY_COPY[locale], lines: Line[] = [subject, ...(values.changed ? [values.changed] : [])].map((text) => ({ text }));
	const say = (...words: string[]) => lines.push(...words.map((text) => ({ text }))), open = (url: string, text = '') => lines.push({ text, url: external(url) });
	if (values.checkIn) {
		lines.push({ text: values.villa, dates: `${values.checkIn} – ${values.checkOut}` });
		if (values.reference) say(`${own.reference}: ${values.reference}`);
		const booked = message === 'confirmed' || message === 'changed';
		if (booked || message === 'before' || message === 'arrive') say(fill(own.checkIn, { time: values.checkInTime, date: values.checkIn }));
		if (booked || message === 'leave') say(fill(own.leave.lead, { time: values.checkOutTime, date: values.checkOut }));
		if (message === 'leave' && values.lateCheckOutTime) say(fill(own.leave.late, { time: values.lateCheckOutTime }));
		if (booked || message === 'arrive') say(...[[own.arrive.address, values.address], [own.arrive.contact, values.contact]].filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`));
		if (values.money) say(values.money);
		if (values.money && (values.amountPaid || message === 'receipt') && values.payLink) open(values.payLink);
		if (message === 'pay' && values.amountDue) say(fill(own.pay.lead, { amount: values.amountDue, villa: values.villa }));
		if (message === 'pay' && values.amountDue && values.payLink) open(values.payLink);
		if (message === 'before' && values.arrivalCard) say(own.card.text);
		if (message === 'before' && values.arrivalCard) open(values.arrivalCard);
	} else say(...appointmentLines(locale, blocks));
	const ask = flightAsk(message, content);
	if (ask) say(ask);
	if (message === 'after') say(own.chat.afterStay);
	if (message === 'thanks') say(own.chat.afterVisit);
	if (message === 'cancelled' || message === 'dropped') say(own.chat.help);
	if (values.directions) open(values.directions, own.directions);
	if (link) open(link);
	return lines;
}

export const lineText = (message: Job['message'], content: Content): string => asText(messageLines(message, content)).slice(0, LINE_TEXT_MAX);

/** The message as a picture card; null when it goes as its text. */
export const guestCard = (message: Job['message'], content: Content): LineCard | null => lineCard(messageLines(message, content), content, external);

/** Service, day and time of each appointment, and where: read off the email's tables, leaving names out. */
function appointmentLines(locale: MessageLanguage, blocks: Content['blocks']): string[] {
	const { words } = APPOINTMENT_COPY[locale];
	return blocks.flatMap((block) => {
		if (block.type !== 'rows') return [];
		const at = (label: string) => block.rows.find(([name]) => name === label)?.[1];
		const day = at(words.day), where = at(words.where);
		if (day === undefined) return where ? [`${words.where}: ${where}`] : [];
		const code = at(STAY_COPY[locale].reference);
		return [block.rows[0][1], [day, at(words.time)].filter(Boolean).join(' · '), ...(code ? [`${STAY_COPY[locale].reference}: ${code}`] : [])];
	});
}

export async function startGuestLine(ctx: MutationCtx, job: Job, to: string, content: Content) {
	const line = await guestLine(ctx, job, Date.now());
	if (!line.ok) return { code: line.code };
	// What we asked is kept with the booking's message: their answer goes to staff (reply.ts).
	await ctx.db.patch(job._id, { lineAsked: flightAsk(job.message, content) ? {} : undefined });
	const card = guestCard(job.message, content);
	await queue(ctx, { jobId: job._id, tryIndex: job.tries.length - 1, app: 'line', to, text: lineText(job.message, content), ...(card ? { card } : {}), ...(line.accountId ? { accountId: line.accountId } : {}) });
}

/** Why a guest's push must not go out now; everything is read again before every attempt. */
export async function guestSendRefusal(ctx: MutationCtx, send: StaffSend, job: Job, now: number): Promise<string | null> {
	if (job.state !== 'trying') return 'off';
	const refusal = await handOverRefusal(ctx, job, 'line', now);
	if (refusal) return refusal;
	const line = await guestLine(ctx, job, now);
	if (!line.ok) return line.code;
	return line.to === send.to ? null : 'recipient_changed';
}

/** Ended messages looked at when somebody blocks us: more than go out in the wait time. */
const JUST_SENT = 100;

/**
 * They blocked our account. LINE takes a push for someone who did and says nothing, so what it took within
 * the wait time is treated as not arrived and the next app goes. Call before the stop is noted.
 */
export async function resendAfterBlock(ctx: MutationCtx, { lineUserId, at }: { lineUserId: string; at: number }) {
	const wait = (await settingsRow(ctx))?.config.waitMinutes;
	if (!wait) return;
	const since = at - wait * 60_000;
	const jobs = await ctx.db.query('notificationJobs').withIndex('by_state_and_nextAt', (q) => q.eq('state', 'sent').gte('nextAt', since)).order('desc').take(JUST_SENT);
	for (const job of jobs) {
		const index = job.tries.findIndex((item) => item.app === 'line' && item.state === 'sent' && item.at >= since);
		if (job.audience !== 'guest' || index < 0) continue;
		const line = await guestLine(ctx, job, at);
		if (line.ok && line.to === lineUserId) await finishTry(ctx, job._id, index, { state: 'failed', code: 'guest_stopped' });
	}
}
