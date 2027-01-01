/** Stores one try's words and sends them from an action. Apart from send.ts, which asks each audience whether it still may go. */
import { internal } from '../../../_generated/api';
import type { Doc } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';

export type StaffSend = Doc<'staffSends'>;

export async function queue(ctx: MutationCtx, send: Pick<StaffSend, 'jobId' | 'tryIndex' | 'app' | 'to' | 'text'> & Partial<Pick<StaffSend, 'accountId' | 'subject' | 'html' | 'card'>>) {
	const sendId = await ctx.db.insert('staffSends', { ...send, retryKey: crypto.randomUUID(), state: 'queued', attempts: 0, createdAt: Date.now() });
	await ctx.scheduler.runAfter(0, internal.notifications.staffSend.run, { sendId, attempt: 0 });
}
