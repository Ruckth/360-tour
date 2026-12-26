/**
 * The scheduled side of looking for and erasing a customer (visits/erasure): one transaction at a time. A step's own work
 * is a nested transaction, so when it fails nothing of it stays and the failure can be counted. After five
 * in a row the job stops as `failed`, naming the step, for the owner to see and try again.
 */
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../auth/model';
import type { TableNames } from '../_generated/dataModel';
import { LOOK_MS } from './private/erasure/begin';
import { markOf } from './private/erasure/find';
import { changedLine } from './private/erasure/lines';
import { MAX_TRIES, restart, STALE_MS } from './private/erasure/restart';
import { erasureStep } from './private/erasure/run';
import { rowOf } from './private/erasure/whose';

const RETRY_MS = 30_000;
const job = { jobId: v.id('careErasureJobs'), run: v.number() };

export const work = internalMutation({
  args: job,
  returns: v.null(),
  handler: async (ctx, { jobId, run }) => {
    const row = await ctx.db.get(jobId);
    // An older chain of a restarted job stops here.
    if (!row || row.status !== 'running' || row.run !== run) return null;
    const { next, done } = await erasureStep(ctx, row);
    const now = Date.now();
    await ctx.db.patch(jobId, { ...next, updatedAt: now, tries: 0, error: undefined });
    if (!done) {
      await ctx.scheduler.runAfter(0, internal.visits.erasureJob.step, { jobId, run });
      return null;
    }
    if (row.phase === 'look') {
      await ctx.db.patch(jobId, { status: 'ready' });
      return null;
    }
    for (const id of row.customerIds) await ctx.db.patch(id, { erasingAt: undefined });
    // The job says how much changed, never what: the person's words leave with it.
    await ctx.db.patch(jobId, { status: 'completed', identity: undefined, chats: undefined, completedAt: now });
    return null;
  },
});

export const step = internalMutation({
  args: job,
  returns: v.null(),
  handler: async (ctx, { jobId, run }) => {
    try {
      await ctx.runMutation(internal.visits.erasureJob.work, { jobId, run });
    } catch {
      const row = await ctx.db.get(jobId);
      if (!row || row.status !== 'running' || row.run !== run) return null;
      const tries = (row.tries ?? 0) + 1;
      // The stage only: a failure's own words may quote a row.
      await ctx.db.patch(jobId, { tries, error: row.stage, updatedAt: Date.now(), ...(tries >= MAX_TRIES ? { status: 'failed' as const } : {}) });
      if (tries < MAX_TRIES) await ctx.scheduler.runAfter(tries * RETRY_MS, internal.visits.erasureJob.step, { jobId, run });
    }
    return null;
  },
});

/**
 * Jobs whose own schedule was lost, or whose step ran past its limits, start again; that too is a try. A look
 * nobody used within a day loses the person's words: the list stays, and erasing asks for another look.
 */
export const resumeStale = internalMutation({
  args: {},
  returns: v.number(),
  handler: async ctx => {
    const now = Date.now();
    // Nearly always all three are empty: read side by side, so this costs one read's wait every ten minutes.
    const looked = (status: 'ready' | 'failed') => ctx.db.query('careErasureJobs')
      .withIndex('by_phase_and_status_and_lookedAt', q => q.eq('phase', 'look').eq('status', status).lt('lookedAt', now - LOOK_MS)).take(50);
    const [ready, failed, jobs] = await Promise.all([looked('ready'), looked('failed'),
      ctx.db.query('careErasureJobs').withIndex('by_status_and_updatedAt', q => q.eq('status', 'running').lt('updatedAt', now - STALE_MS)).take(10)]);
    for (const row of [...ready, ...failed]) await ctx.db.patch(row._id, { status: 'expired', identity: undefined, seen: undefined, error: undefined, updatedAt: now });
    for (const row of jobs) {
      const tries = (row.tries ?? 0) + 1;
      if (tries >= MAX_TRIES) await ctx.db.patch(row._id, { status: 'failed', tries, error: row.stage, updatedAt: now });
      else await restart(ctx, row, tries);
    }
    return jobs.length;
  },
});

/**
 * Every night: a line whose row is gone, or says something else by now, loses its hash, so that a number taken
 * out by hand can't be guessed back from it. The line stays, not ticked, as "Changed since" or "Deleted since". Answers
 * where it goes on.
 */
export const forgetMarks = internalMutation({
  args: { cursor: v.union(v.null(), v.string()) },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query('careErasureFinds').withIndex('by_state', q => q.gt('state', 'done')).paginate({ numItems: 100, cursor, maximumBytesRead: 1_000_000 });
    const subject = { rows: new Map() };
    for (const line of page.page) {
      if (!line.mark) continue;
      const table = line.table as TableNames, row = await rowOf(ctx, subject, table, line.rowId);
      if (!row || await markOf(ctx, subject, table, row) !== line.mark) await changedLine(ctx, line);
    }
    if (page.isDone) return null;
    await ctx.scheduler.runAfter(0, internal.visits.erasureJob.forgetMarks, { cursor: page.continueCursor });
    return page.continueCursor;
  },
});
