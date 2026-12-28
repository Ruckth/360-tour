import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import type { MessageLanguage } from '../../../shared/guestProfileOptions';
import { flightAnswer } from '../../../shared/notifications/flightAnswer';
import { stopWord } from '../../../shared/notifications/stopWords';
import type { TryState } from '../../../shared/notifications/rules';
import type { MessageAbout } from '../../../shared/notifications/types';
import { DAY_MS } from '../../../shared/time';
import { settingsRow } from '../settingsRow';
import { recordStop, spellings, stopOf, whatsappNumber } from '../stops';
import { sendCode } from './codes';
import { whatsappReady } from '../whatsappReady';
import { STOP_REPLY } from './stopReply';
import { askedBy } from './template';

/** What Meta's webhook brings for our own messages: a guest who says stop or answers one, and what became of a send. */

/** A guest whose number a message doesn't show: found again once a receipt names both. */
const unseen = (userId: string) => `id:${userId}`;
/** One answer to someone who writes STOP again and again. */
const ANSWERED_MS = 24 * 60 * 60_000;
const SENDS = 20;

type Sender = { /** As WhatsApp writes it. */ phone?: string; userId?: string; /** The number their chat has on file. */ chatPhone?: string };
const digits = (phone: string | undefined) => phone?.replace(/\D/g, '') || undefined;

/** Every address this guest's stop is about: the number they write from, and those we wrote to under the same WhatsApp id or number. */
async function addressesOf(ctx: MutationCtx, { phone, userId, chatPhone }: Sender): Promise<{ addresses: string[]; language?: MessageLanguage }> {
	const number = digits(phone), sends = () => ctx.db.query('whatsappSends');
	const sent = [
		...(userId ? await sends().withIndex('by_userId', (q) => q.eq('userId', userId)).order('desc').take(SENDS) : []),
		// Some countries' numbers are written another way on WhatsApp than on the phone.
		...(number ? await sends().withIndex('by_waId', (q) => q.eq('waId', number)).order('desc').take(SENDS) : []),
		...(number ? await sends().withIndex('by_to', (q) => q.eq('to', number)).order('desc').take(1) : []),
	];
	const known = [...(number ? [number, whatsappNumber(`+${number}`) ?? number].flatMap(spellings) : []), ...sent.map((send) => send.to)];
	const chat = known.length ? undefined : digits(chatPhone), addresses = [...known, ...(chat ? [chat, whatsappNumber(`+${chat}`) ?? chat].flatMap(spellings) : []), ...(number || !userId ? [] : [unseen(userId)])];
	return { addresses: [...new Set(addresses)], language: sent.sort((a, b) => b.createdAt - a.createdAt)[0]?.language };
}

/**
 * A guest's WhatsApp message that is nothing but STOP. Null: an ordinary message, or booking updates aren't on
 * WhatsApp here, and the chat goes on as always. Otherwise it is noted, and the chat must not answer it; `reply` is
 * the one short answer, unless they had it already.
 */
export async function whatsappStop(ctx: MutationCtx, message: { text: string | undefined } & Sender, now = Date.now()): Promise<{ reply: string | null } | null> {
	const said = stopWord(message.text);
	// Without the owner's settings nobody ever said yes here, so there is nothing to stop.
	if (!said || !await settingsRow(ctx)) return null;
	const { addresses, language } = await addressesOf(ctx, message);
	if (!addresses.length) return null;
	let answered = false;
	const ready = await whatsappReady(ctx);
	for (const address of addresses) {
		await recordStop(ctx, 'whatsapp', address, now, 'asked');
		const stop = await stopOf(ctx, 'whatsapp', address);
		if (stop?.answeredAt !== undefined && now - stop.answeredAt < ANSWERED_MS) answered = true;
		else if (ready && stop) await ctx.db.patch(stop._id, { answeredAt: now });
	}
	// Turned off for now: noted for later, and today's chat answers as it always did.
	return ready ? { reply: answered ? null : STOP_REPLY[said.language ?? language ?? 'en'] } : null;
}

/** WhatsApp's own "stop" button for this business, which guests press without writing to us. */
export async function whatsappStopSignal(ctx: MutationCtx, sender: Sender, at: number): Promise<void> {
	if (!await settingsRow(ctx)) return;
	for (const address of (await addressesOf(ctx, sender)).addresses) await recordStop(ctx, 'whatsapp', address, at, 'asked');
}

/** For this long a message of ours tells what a guest may be writing about: longer when it asked them something. */
const freshFor = (asked: unknown) => (asked ? 3 : 2) * DAY_MS;
const LATEST = 5;

/** The last message that went to this guest on WhatsApp before they wrote. */
async function lastSend(ctx: MutationCtx, { phone, userId }: Sender, at: number) {
	const number = digits(phone), sends = () => ctx.db.query('whatsappSends'), numbers = number ? [...new Set([number, whatsappNumber(`+${number}`) ?? number].flatMap(spellings))] : [];
	const found = [
		...(userId ? await sends().withIndex('by_userId', (q) => q.eq('userId', userId)).order('desc').take(LATEST) : []),
		...(number ? await sends().withIndex('by_waId', (q) => q.eq('waId', number)).order('desc').take(LATEST) : []),
		...(await Promise.all(numbers.map((to) => sends().withIndex('by_to', (q) => q.eq('to', to)).order('desc').take(LATEST)))).flat(),
	];
	return found.filter((send) => (send.state === 'accepted' || send.state === 'sending') && send.createdAt <= at).sort((a, b) => b.createdAt - a.createdAt)[0];
}

/**
 * The booking message a guest writes back to, noted on their first line after it and on every answer to our question
 * for their flight. `answer`: how surely this line is one (flightAnswer). Null: we sent nothing lately, or sending is
 * off; then the chat is as always.
 */
export async function whatsappReply(ctx: MutationCtx, sender: Sender & { text?: string }, at: number): Promise<{ answer: 'sure' | 'maybe' | null; about: MessageAbout } | null> {
	const settings = await settingsRow(ctx);
	if (!settings?.on || !settings.config.allowed.whatsapp) return null;
	const send = await lastSend(ctx, sender, at), asked = send && askedBy(send.text);
	if (!send || at - send.createdAt > freshFor(asked)) return null;
	const answer = asked ? flightAnswer(sender.text) : null, job = answer || send.repliedAt === undefined ? await ctx.db.get(send.jobId) : null;
	if (!job || job.subjectType === 'day') return null;
	if (send.repliedAt === undefined) await ctx.db.patch(send._id, { repliedAt: at });
	return { answer, about: { message: job.message, at: send.createdAt, subjectType: job.subjectType, subjectId: job.subjectId, ...(asked ? { asked } : {}) } };
}

/** Chat lines as the AI may read them: what they are about only while booking messages go out on WhatsApp, and not for long. */
export async function withFreshAbout<Line extends { about?: MessageAbout }>(ctx: Pick<QueryCtx, 'db'>, lines: Line[], now = Date.now()): Promise<Line[]> {
	if (!lines.some((line) => line.about)) return lines;
	const settings = await settingsRow(ctx), on = settings?.on === true && settings.config.allowed.whatsapp;
	return lines.map((line) => line.about && !(on && now - line.about.at <= freshFor(line.about.asked)) ? { ...line, about: undefined } : line);
}

export type Receipt = { providerMessageId: string; /** The id we gave the send. */ ours?: string; status: 'sent' | 'delivered' | 'read' | 'failed'; errorCode?: number; userId?: string; waId?: string };
export type TryNews = { jobId: Id<'notificationJobs'>; index: number; result: { state: Exclude<TryState, 'sending'>; code?: string } };

/** What a receipt says about one of our sends; null when it is about something else. */
export async function receiptNews(ctx: MutationCtx, receipt: Receipt, now = Date.now()): Promise<TryNews | null> {
	const byId = await ctx.db.query('whatsappSends').withIndex('by_providerMessageId', (q) => q.eq('providerMessageId', receipt.providerMessageId)).first();
	const ownId = byId || !receipt.ours ? null : ctx.db.normalizeId('whatsappSends', receipt.ours);
	const send: Doc<'whatsappSends'> | null = byId ?? (ownId && await ctx.db.get(ownId));
	if (!send) return null;
	const { userId, waId } = receipt, code = receipt.status === 'failed' ? sendCode(receipt.errorCode) : undefined;
	await ctx.db.patch(send._id, { providerMessageId: receipt.providerMessageId, ...(userId ? { userId } : {}), ...(waId ? { waId } : {}), filled: undefined, state: code ? 'ended' : 'accepted' });
	// They said stop under a name we could not match to a number; now we know which one it is.
	for (const other of [...(userId ? [unseen(userId)] : []), ...(waId && waId !== send.to ? [waId] : [])]) {
		const earlier = await stopOf(ctx, 'whatsapp', other);
		if (earlier) await recordStop(ctx, 'whatsapp', send.to, earlier.at, earlier.why);
	}
	if (code === 'guest_stopped') await recordStop(ctx, 'whatsapp', send.to, now, 'asked');
	return { jobId: send.jobId, index: send.tryIndex, result: code ? { state: 'failed', code } : { state: receipt.status } };
}
