/** A new booking nobody chosen could be told of still reaches the owner, by the email the app always sent. */
import type { Id } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';
import { queueOwnerNotice } from '../../../bookings/model';
import { staySubjectId } from './events';

/** Reasons that mean there is no booking to tell of any more. */
const MOOT = new Set(['cancelled', 'gone', 'erased']);

export async function staffEnded(ctx: MutationCtx, jobId: Id<'notificationJobs'>) {
	const job = await ctx.db.get(jobId), bookingId = job?.staff?.bookingId;
	if (!job || job.message !== 'newb' || !bookingId || (job.state !== 'failed' && job.state !== 'skipped') || MOOT.has(job.reason ?? '')) return;
	const others = await ctx.db.query('notificationJobs').withIndex('by_subjectType_and_subjectId', (q) => q.eq('subjectType', 'day').eq('subjectId', staySubjectId(bookingId))).take(200);
	// Somebody was told, may have been, or still will be.
	if (others.some((other) => other.version === job.version && other.message === 'newb' && other.state !== 'failed' && other.state !== 'skipped')) return;
	await queueOwnerNotice(ctx, bookingId, job.version);
}
