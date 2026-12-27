/** One staff try, by LINE or email: the words are stored, sent from an action, and dropped when it ends. */
import { internal } from '../../../_generated/api';
import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';
import { finishTry, jobRefusal } from '../../model';
import type { Content } from '../content';
import { LINE_TEXT_MAX } from '../../../shared/lineQuota';
import { normalizeEmail } from '../../../shared/validation';
import { jobRecipient } from './refusal';
import { guestSendRefusal } from '../line/guest';

type Job = Doc<'notificationJobs'>;
export type StaffSend = Doc<'staffSends'>;

export const SEND_ATTEMPTS = 4;
/** Waits before attempts 2, 3 and 4: one, two, then four minutes. All within LINE's 24 hours for a retry key. */
const RETRY_MS = 60_000;
/** An attempt with no outcome by then stopped on the way. */
export const LEASE_MS = 5 * 60_000;

export async function queue(ctx: MutationCtx, send: Pick<StaffSend, 'jobId' | 'tryIndex' | 'app' | 'to' | 'text'> & Partial<Pick<StaffSend, 'accountId' | 'subject' | 'html'>>) {
	const sendId = await ctx.db.insert('staffSends', { ...send, retryKey: crypto.randomUUID(), state: 'queued', attempts: 0, createdAt: Date.now() });
	await ctx.scheduler.runAfter(0, internal.notifications.staffSend.run, { sendId, attempt: 0 });
}

export async function startStaffLine(ctx: MutationCtx, job: Job, to: string, content: Content) {
	const one = await jobRecipient(ctx, job);
	await queue(ctx, {
		jobId: job._id, tryIndex: job.tries.length - 1, app: 'line', to, text: content.values.text.slice(0, LINE_TEXT_MAX),
		...(one?.line?.accountId ? { accountId: one.line.accountId } : {}),
	});
}

export async function startStaffEmail(ctx: MutationCtx, job: Job, to: string, envelope: { subject: string; text: string; html: string }) {
	await queue(ctx, { jobId: job._id, tryIndex: job.tries.length - 1, app: 'email', to, subject: envelope.subject, text: envelope.text, html: envelope.html });
}

export async function forgetStaffSends(ctx: MutationCtx, jobId: Id<'notificationJobs'>, tryIndex: number) {
	const rows = await ctx.db.query('staffSends').withIndex('by_jobId', (q) => q.eq('jobId', jobId)).take(20);
	for (const row of rows) if (row.tryIndex === tryIndex) await ctx.db.delete(row._id);
}

async function end(ctx: MutationCtx, send: StaffSend, result: { state: 'sent' | 'failed' | 'unsure'; code?: string }) {
	await ctx.db.delete(send._id);
	await finishTry(ctx, send.jobId, send.tryIndex, result);
}

/** Why this send must not go out now; the job and the person are read again before every attempt. */
async function sendRefusal(ctx: MutationCtx, send: StaffSend, now: number) {
	const job = await ctx.db.get(send.jobId);
	if (job?.audience === 'guest') return await guestSendRefusal(ctx, send, job, now);
	// `off`: the step that follows reads the reason and ends the message with it.
	if (!job || job.state !== 'trying' || await jobRefusal(ctx, job, now)) return 'off';
	const one = await jobRecipient(ctx, job);
	const current = send.app === 'line' ? one?.line?.lineUserId : one?.email;
	return current && (send.app === 'line' ? current === send.to : normalizeEmail(current) === normalizeEmail(send.to)) ? null : 'recipient_changed';
}

/** Starts an attempt; null when there is none to make. */
export async function claimStaffSend(ctx: MutationCtx, sendId: Id<'staffSends'>, attempt: number, now = Date.now()) {
	const send = await ctx.db.get(sendId);
	if (!send || send.attempts !== attempt || send.state !== 'queued') return null;
	const job = await ctx.db.get(send.jobId), refusal = await sendRefusal(ctx, send, now);
	if (!job || refusal) {
		// An earlier attempt may have gone out: then it is not sent again, to anyone.
		await end(ctx, send, attempt ? { state: 'unsure', code: 'no_answer' } : { state: 'failed', code: refusal ?? 'off' });
		return null;
	}
	await ctx.db.patch(sendId, { state: 'sending', attempts: attempt + 1 });
	await ctx.scheduler.runAfter(LEASE_MS, internal.notifications.staffSend.recover, { sendId, attempt: attempt + 1 });
	return { send: { ...send, attempts: attempt + 1 }, message: job.message, audience: job.audience };
}

export type SendOutcome = { state: 'sent' } | { state: 'failed'; code: string } | { state: 'retry' };

export async function finishStaffSend(ctx: MutationCtx, sendId: Id<'staffSends'>, attempt: number, outcome: SendOutcome) {
	const send = await ctx.db.get(sendId);
	if (!send || send.attempts !== attempt || send.state !== 'sending') return;
	if (outcome.state !== 'retry') return await end(ctx, send, outcome);
	if (attempt >= SEND_ATTEMPTS) return await end(ctx, send, { state: 'unsure', code: 'no_answer' });
	await ctx.db.patch(sendId, { state: 'queued' });
	await ctx.scheduler.runAfter(RETRY_MS * 2 ** (attempt - 1), internal.notifications.staffSend.run, { sendId, attempt });
}
