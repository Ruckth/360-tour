import { internal } from '../../../_generated/api';
import type { Doc } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';

/** A job with no step for this long lost its schedule and is started again. */
export const STALE_MS = 10 * 60_000;
/** Steps that may fail in a row before the job stops and waits for the owner. */
export const MAX_TRIES = 5;

/** Starts the job's steps again from where it stands, with its tries afresh; an older chain stops at its next step. */
export async function restart(ctx: MutationCtx, job: Doc<'careErasureJobs'>, tries = 0) {
  await ctx.db.patch(job._id, { status: 'running', tries, run: job.run + 1, updatedAt: Date.now() });
  await ctx.scheduler.runAfter(0, internal.visits.erasureJob.step, { jobId: job._id, run: job.run + 1 });
}
