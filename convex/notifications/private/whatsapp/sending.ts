import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { maintenancePaused } from '../../../lib/maintenance';
import { coveredNow, finishTry, isAppointmentNews, jobRefusal, noteAttempt } from '../../model';
import { guestNumber } from '../apps/whatsapp';
import { settingsRow } from '../settingsRow';
import { recordStop } from '../stops';
import { textApproved } from './approved';
import { whatsappSetup } from './setup';
import { sendBody, textByName } from './template';

/** One WhatsApp message from the engine's try to Meta's answer. It is handed over once: whatever comes back, or doesn't, it is never sent again. */
type Send = Doc<'whatsappSends'>;
type Job = Doc<'notificationJobs'>;

/** Why this message must not go after all, asked in the transaction that hands it over; null when it may. */
async function sendRefusal(ctx: QueryCtx, send: Send, job: Job, now: number): Promise<string | null> {
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	if (!row?.on || !row.config.allowed.whatsapp) return 'off';
	if (row.paused) return 'paused';
	const refusal = await jobRefusal(ctx, job, now);
	// What happened to an appointment is never given up here: the job looks at it again and says what is true now.
	if (refusal) return isAppointmentNews(job.message) ? 'rewrite' : refusal;
	// One of several listed has changed: the message is written again without it, or with its new time.
	if (job.covers && (await coveredNow(ctx, job, now)).length < job.covers.length) return 'rewrite';
	const number = await guestNumber(ctx, job, now);
	if (!number.ok) return number.code;
	return number.to === send.to ? null : 'recipient_changed';
}

/** Takes a message for its one send, as Meta wants it; null when it must not go, or someone has it already. */
export async function claimSend(ctx: MutationCtx, sendId: Id<'whatsappSends'>, now = Date.now()): Promise<Record<string, unknown> | null> {
	const send = await ctx.db.get(sendId);
	if (send?.state !== 'queued') return null;
	const job = await ctx.db.get(send.jobId), text = textByName(send.text), current = job?.tries[send.tryIndex];
	const setup = await whatsappSetup(ctx, now);
	const end = async (code: string) => {
		await ctx.db.patch(sendId, { state: 'ended', filled: undefined });
		await finishTry(ctx, send.jobId, send.tryIndex, { state: 'failed', code }, now);
		return null;
	};
	if (!job || current?.app !== 'whatsapp' || current.state !== 'sending' || !send.filled) return await end('gone');
	const refusal = await sendRefusal(ctx, send, job, now);
	if (refusal) return await end(refusal);
	if (!setup.ok) return await end(setup.code);
	if (!text || !await textApproved(ctx, setup.account, text, send.language)) return await end('no_text');
	await noteAttempt(ctx, job._id, send.tryIndex, { lost: false, again: true }, now);
	// From here on it may go out: what it says, with the guest's own link, is no longer needed here.
	await ctx.db.patch(sendId, { state: 'sending', filled: undefined });
	return { messaging_product: 'whatsapp', recipient_type: 'individual', to: send.to, ...sendBody(text, send.language, send.filled), biz_opaque_callback_data: sendId };
}

export type Answer = { state: 'sent'; providerMessageId?: string } | { state: 'failed'; code: string } | { state: 'unsure' };
/** Meta's answer to a send, or that there was none. A receipt may have been faster: nothing goes back from what it said. */
export async function finishSend(ctx: MutationCtx, sendId: Id<'whatsappSends'>, answer: Answer, now = Date.now()): Promise<void> {
	const send = await ctx.db.get(sendId);
	if (!send) return;
	// They stopped messages from us in WhatsApp itself, and Meta tells us only now.
	if (answer.state === 'failed' && answer.code === 'guest_stopped') await recordStop(ctx, 'whatsapp', send.to, now, 'asked');
	const providerMessageId = send.providerMessageId ?? (answer.state === 'sent' ? answer.providerMessageId : undefined);
	await ctx.db.patch(sendId, { filled: undefined, state: answer.state === 'failed' ? 'ended' : 'accepted', ...(providerMessageId ? { providerMessageId } : {}) });
	await finishTry(ctx, send.jobId, send.tryIndex, answer.state === 'failed' ? { state: 'failed', code: answer.code } : answer.state === 'sent' ? { state: 'sent' } : { state: 'unsure', code: 'no_answer' }, now);
}

/** A send whose worker never came back: not started, it did not go; started, it may have. */
export async function settleSend(ctx: MutationCtx, sendId: Id<'whatsappSends'>, now = Date.now()): Promise<void> {
	const send = await ctx.db.get(sendId);
	if (send?.state === 'queued') await finishSend(ctx, sendId, { state: 'failed', code: 'not_started' }, now);
	else if (send?.state === 'sending') await finishSend(ctx, sendId, { state: 'unsure' }, now);
}
