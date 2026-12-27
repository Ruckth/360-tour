/**
 * A guest writes on LINE after a booking message that asked for their flight. What we asked, and when, is on
 * the booking's message; the chat's bookings say which of those are theirs.
 */
import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';
import { sameGuest } from '../../../shared/notifications/appointment';
import { flightAnswer, freshFor } from '../../../shared/notifications/flightAnswer';
import type { MessageAbout } from '../../../shared/notifications/types';
import { settingsRow } from '../settingsRow';
import { holderOf } from './links';

/** Bookings of one chat looked at, and messages of one booking. */
const RECENT = 20;

type Chat = { lineUserId: string; sessionId: Id<'conversations'> };
type Subject = { subjectType: 'stay' | 'appointment'; subjectId: string };

/** The stays and appointments whose messages go to this chat: linked with a code, or booked in it. */
async function bookingsOf(ctx: MutationCtx, { lineUserId, sessionId }: Chat): Promise<Subject[]> {
	const elsewhere = async (stay: Doc<'bookings'>) => (await holderOf(ctx, stay) ?? { lineUserId }).lineUserId !== lineUserId;
	const found = new Map<string, Subject>();
	const stayOwn = (appointment: Doc<'appointments'>, stay: Doc<'bookings'>) => sameGuest(appointment, { guestPhone: stay.guestPhone, guestEmail: stay.guestEmail, attendeeId: stay.customerId });
	const add = (subjectType: Subject['subjectType'], subjectId: string) => found.set(subjectId, { subjectType, subjectId });
	/** A stay, and the appointments on it that are that guest's own: their messages go where the stay's go. */
	const addStay = async (stay: Doc<'bookings'>) => {
		if (found.has(stay._id) || await elsewhere(stay)) return;
		add('stay', stay._id);
		const appointments = await ctx.db.query('appointments').withIndex('by_booking', (q) => q.eq('bookingId', stay._id)).order('desc').take(RECENT);
		for (const appointment of appointments) if (stayOwn(appointment, stay)) add('appointment', appointment._id);
	};
	const links = await ctx.db.query('lineLinks').withIndex('by_lineUserId', (q) => q.eq('lineUserId', lineUserId).eq('endedAt', undefined)).order('desc').take(RECENT);
	for (const link of links) {
		const id = link.ownerType === 'booking' ? ctx.db.normalizeId('bookings', link.ownerId) : null, stay = id ? await ctx.db.get(id) : null;
		if (stay) await addStay(stay);
	}
	for (const stay of await ctx.db.query('bookings').withIndex('by_chatSession', (q) => q.eq('chatSessionId', sessionId)).order('desc').take(RECENT)) await addStay(stay);
	const appointments = await ctx.db.query('appointments').withIndex('by_chatSession', (q) => q.eq('chatSessionId', sessionId)).order('desc').take(RECENT);
	for (const appointment of appointments) {
		const stay = appointment.bookingId ? await ctx.db.get(appointment.bookingId) : null;
		if (!stay || !stayOwn(appointment, stay) || !await elsewhere(stay)) add('appointment', appointment._id);
	}
	return [...found.values()];
}

/**
 * The LINE message that asked this chat for a flight and that the guest now writes after, noted on their first
 * line after it and on every answer. `answer`: how surely this line is one (flightAnswer). Null: we asked
 * nothing lately, or sending is off; then the chat is as always.
 */
export async function lineReply(ctx: MutationCtx, message: Chat & { text?: string }, at: number): Promise<{ answer: 'sure' | 'maybe' | null; about: MessageAbout } | null> {
	const settings = await settingsRow(ctx);
	if (!settings?.on || !settings.config.allowed.line) return null;
	let latest: { job: Doc<'notificationJobs'>; subject: Subject; at: number } | null = null;
	for (const subject of await bookingsOf(ctx, message)) {
		const jobs = await ctx.db.query('notificationJobs')
			.withIndex('by_subjectType_and_subjectId', (q) => q.eq('subjectType', subject.subjectType).eq('subjectId', subject.subjectId)).order('desc').take(RECENT);
		for (const job of jobs) {
			const sent = job.lineAsked && [...job.tries].reverse().find((item) => item.app === 'line' && item.state !== 'failed' && item.state !== 'skipped');
			if (sent && sent.at <= at && at - sent.at <= freshFor('flight') && sent.at > (latest?.at ?? 0)) latest = { job, subject, at: sent.at };
		}
	}
	if (!latest) return null;
	const { job, subject } = latest, answer = flightAnswer(message.text), first = job.lineAsked?.repliedAt === undefined;
	if (!answer && !first) return null;
	if (first) await ctx.db.patch(job._id, { lineAsked: { repliedAt: at } });
	return { answer, about: { message: job.message, at: latest.at, ...subject, asked: 'flight' } };
}
