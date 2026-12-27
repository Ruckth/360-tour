/**
 * The owner's email after all: it was left out because someone who stands for that inbox would be told, and
 * none of them was.
 */
import type { Id } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';
import { queueOwnerNotice } from '../../../bookings/model';

/** Ended without the news getting there, as far as we know. */
const MISSED = new Set(['failed', 'skipped', 'unsure']);

export async function staffEnded(ctx: MutationCtx, jobId: Id<'notificationJobs'>) {
	const job = await ctx.db.get(jobId), bookingId = job?.staff?.bookingId;
	if (!job || job.message !== 'newb' || !bookingId || !job.staff?.standsIn || !MISSED.has(job.state)) return;
	const stay = await ctx.db.get(bookingId);
	// No booking to tell of any more.
	if (!stay || (stay.status !== 'confirmed' && stay.status !== 'completed')) return;
	const customer = stay.customerId ? await ctx.db.get(stay.customerId) : null;
	if (customer?.erasingAt !== undefined || customer?.erasedAt !== undefined) return;
	// The person who has that inbox: their email is the owner's usual one, whoever else was told.
	if (!job.staff.inbox) {
		const others = await ctx.db.query('notificationJobs').withIndex('by_subjectType_and_subjectId', (q) => q.eq('subjectType', 'day').eq('subjectId', bookingId)).take(200);
		// Somebody else who stands for it was told, or still will be.
		if (others.some((other) => other.version === job.version && other.message === 'newb' && other.staff?.standsIn && !MISSED.has(other.state))) return;
	}
	// The key names the event: two that miss queue one email.
	await queueOwnerNotice(ctx, bookingId, job.version);
}
