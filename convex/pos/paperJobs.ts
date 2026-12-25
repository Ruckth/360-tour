import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalMutation } from '../auth/model';
import { DAY_MS, resortTodayIso } from '../shared/time';
import { paperJob } from './paperTables';
import { closeGap, creditGap, gapOf, type PaperJob } from './private/paperGaps';
import { copyMissing, jobKey, orderKey, readSnapshot, refundKey, runPaperJob, stayKey, visitKey } from './private/paperSnapshots';
import { autoCreditNote, noteCredit, renewCreditNotes, taxPapersOn, type AutoCredit } from './private/taxPapers';

/**
 * Work on papers that people don't start. A copy is written inside the payment as a nested mutation (`keepCopy`), so
 * a failure undoes the copy alone. A credit note is made right after its refund is stored, in its own transaction.
 * `check` runs every night: it makes what is missing, and what it can't make stays on the owner's list.
 */

export const keepCopy = internalMutation({
  args: { job: paperJob, again: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { job, again }): Promise<null> => { await runPaperJob(ctx, job, again ?? false); return null; },
});
export const makeCreditNote = internalMutation({
  args: { snapshotId: v.id('receiptSnapshots') },
  returns: v.union(v.literal('done'), v.literal('off'), v.literal('person')),
  handler: (ctx, { snapshotId }): Promise<AutoCredit> => autoCreditNote(ctx, snapshotId),
});

/** Each is safe to repeat: a copy is found by its event, a credit note by its refund. */
async function tryCopy(ctx: MutationCtx, job: PaperJob): Promise<void> {
  try {
    await ctx.runMutation(internal.pos.paperJobs.keepCopy, { job, again: true });
    await closeGap(ctx, jobKey(job));
  } catch (error) {
    await copyMissing(ctx, job, error);
  }
}
async function tryCreditNote(ctx: MutationCtx, snapshotId: Id<'receiptSnapshots'>): Promise<void> {
  try {
    const came = await ctx.runMutation(internal.pos.paperJobs.makeCreditNote, { snapshotId });
    if (came === 'done') return await closeGap(ctx, creditGap(snapshotId));
    const refund = came === 'person' && (await gapOf(ctx, creditGap(snapshotId)))?.state !== 'person' ? await ctx.db.get(snapshotId) : null;
    if (refund) await noteCredit(ctx, refund, { person: true });
  } catch (error) {
    console.error('Papers: credit note not made', error instanceof Error ? error.name : 'error');
    const refund = await ctx.db.get(snapshotId);
    if (refund) await noteCredit(ctx, refund, { error });
  }
}

/** Scheduled by the refund's copy, so it runs only once the refund is stored. */
export const creditNote = internalMutation({
  args: { snapshotId: v.id('receiptSnapshots') },
  returns: v.null(),
  handler: async (ctx, { snapshotId }): Promise<null> => { await tryCreditNote(ctx, snapshotId); return null; },
});
/** The credit notes of a tax invoice made in place of another, inside that same action (`keepCreditNotes`). */
export const renewNotes = internalMutation({
  args: { documentId: v.id('taxDocuments'), by: v.string() },
  returns: v.null(),
  handler: async (ctx, { documentId, by }): Promise<null> => { await renewCreditNotes(ctx, documentId, by); return null; },
});
/** Those that could not be made there, one transaction each, in the order given. */
export const creditNotes = internalMutation({
  args: { snapshotIds: v.array(v.id('receiptSnapshots')) },
  returns: v.null(),
  handler: async (ctx, { snapshotIds: [first, ...rest] }): Promise<null> => {
    if (first) await tryCreditNote(ctx, first);
    if (rest.length) await ctx.scheduler.runAfter(0, internal.pos.paperJobs.creditNotes, { snapshotIds: rest });
    return null;
  },
});

const LOOK_BACK_MS = 2 * DAY_MS, KEPT_MS = 30 * DAY_MS, PAGE = 50, RETRIES = 20, PURGE = 200;
const PHASES = ['gaps', 'orders', 'orderRefunds', 'returns', 'visitPayments', 'visitRefunds', 'stayPayments', 'stayRefunds', 'creditNotes', 'requests'] as const;
const phase = v.union(v.literal('gaps'), v.literal('orders'), v.literal('orderRefunds'), v.literal('returns'), v.literal('visitPayments'), v.literal('visitRefunds'), v.literal('stayPayments'), v.literal('stayRefunds'), v.literal('creditNotes'), v.literal('requests'));

/**
 * Nightly, in chained pages: what is on record as missing first, then the money of the last two days beside its
 * papers. It looks no further back than the first copy ever made, so payments from before are left alone.
 */
export const check = internalMutation({
  args: { phase: v.optional(phase), cursor: v.optional(v.union(v.null(), v.string())), started: v.optional(v.number()), since: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const now = args.phase ?? 'gaps', started = args.started ?? Date.now(), opts = { numItems: PAGE, cursor: args.cursor ?? null };
    const since = args.since ?? Math.max(started - LOOK_BACK_MS, (await ctx.db.query('receiptSnapshots').first())?.createdAt ?? started);
    const go = (next: typeof PHASES[number] | undefined, cursor: string | null) => next ? ctx.scheduler.runAfter(0, internal.pos.paperJobs.check, { phase: next, cursor, started, since }) : null;
    const done = (page: { isDone: boolean; continueCursor: string }) => page.isDone ? go(PHASES[PHASES.indexOf(now) + 1], null) : go(now, page.continueCursor);
    const missing = async (key: string, ...jobs: PaperJob[]) => { if (!await readSnapshot(ctx, key)) for (const job of jobs) await tryCopy(ctx, job); };
    switch (now) {
      case 'gaps': {
        const gaps = await ctx.db.query('paperGaps').withIndex('by_state_and_triedAt', q => q.eq('state', 'retry').lt('triedAt', started)).take(RETRIES);
        for (const gap of gaps) {
          if (gap.job) await tryCopy(ctx, gap.job);
          // With tax papers off it waits, and is tried again once they are on.
          else if (gap.snapshotId && taxPapersOn()) await tryCreditNote(ctx, gap.snapshotId);
          else await ctx.db.patch(gap._id, { triedAt: started });
        }
        await done({ isDone: gaps.length < RETRIES, continueCursor: '' });
        break;
      }
      case 'orders': {
        const page = await ctx.db.query('orderPayments').withIndex('by_createdAt', q => q.gte('createdAt', since)).paginate(opts);
        for (const orderId of new Set(page.page.map(row => row.orderId))) {
          const order = await ctx.db.get(orderId);
          if (order?.receiptNumber === undefined) continue;
          await missing(orderKey(order), { kind: 'orderPayment', orderId }, ...(order.status === 'void' ? [{ kind: 'orderVoid' as const, orderId, reason: order.voidReason ?? 'Recorded by mistake', by: order.voidedBy ?? 'system:papers' }] : []));
        }
        await done(page);
        break;
      }
      case 'orderRefunds': {
        const page = await ctx.db.query('orderRefunds').withIndex('by_businessDate', q => q.gte('businessDate', resortTodayIso(since))).paginate(opts);
        for (const row of page.page) {
          if (row.returnId || row.createdAt < since) continue;
          await missing(refundKey.order(row._id), { kind: 'orderRefund', orderId: row.orderId, key: refundKey.order(row._id), refundId: row._id, returned: false, rows: [{ key: row.lineId, amount: row.amount }], tenders: [{ method: row.method, amount: row.amount }], at: row.createdAt, by: row.createdByEmail, reason: row.reason });
        }
        await done(page);
        break;
      }
      case 'returns': {
        const page = await ctx.db.query('orderReturns').withIndex('by_completedAt', q => q.gte('completedAt', since)).paginate(opts);
        for (const row of page.page) {
          const tenders = returnTenders(row);
          if (tenders.length) await missing(refundKey.return(row._id), { kind: 'orderRefund', orderId: row.orderId, key: refundKey.return(row._id), returnId: row._id, returned: true, tenders, at: row.completedAt!, by: 'system:papers', reason: row.reason });
        }
        await done(page);
        break;
      }
      case 'visitPayments': {
        const page = await ctx.db.query('appointmentPayments').withIndex('by_effectiveAt', q => q.gte('effectiveAt', since)).paginate(opts);
        for (const row of page.page) await missing(visitKey(row), { kind: 'visitPayment', paymentId: row._id }, ...(row.status === 'cancelled' ? [{ kind: 'visitCorrection' as const, paymentId: row._id, ...cancelled(row) }] : []));
        await done(page);
        break;
      }
      case 'stayPayments': {
        const page = await ctx.db.query('bookingPayments').withIndex('by_effectiveAt', q => q.gte('effectiveAt', since)).paginate(opts);
        for (const row of page.page) if (row.origin !== 'pos') await missing(stayKey(row._id), { kind: 'stayPayment', paymentId: row._id }, ...(row.status === 'cancelled' ? [{ kind: 'stayCorrection' as const, paymentId: row._id, ...cancelled(row) }] : []));
        await done(page);
        break;
      }
      case 'visitRefunds': {
        const page = await ctx.db.query('appointmentRefunds').withIndex('by_recordedAt', q => q.gte('recordedAt', since)).paginate(opts);
        for (const row of page.page) if (!row.returnId) await missing(refundKey.visit(row._id), { kind: 'visitRefund', refundId: row._id });
        await done(page);
        break;
      }
      case 'stayRefunds': {
        const page = await ctx.db.query('bookingRefunds').withIndex('by_recordedAt', q => q.gte('recordedAt', since)).paginate(opts);
        for (const row of page.page) await missing(refundKey.stay(row._id), { kind: 'stayRefund', refundId: row._id });
        await done(page);
        break;
      }
      case 'creditNotes': {
        if (!taxPapersOn()) { await go('requests', null); break; }
        const page = await ctx.db.query('receiptSnapshots').withIndex('by_creation_time', q => q.gte('_creationTime', since)).paginate(opts);
        for (const row of page.page) if (row.kind === 'refund' && row.original) await tryCreditNote(ctx, row._id);
        await done(page);
        break;
      }
      case 'requests': {
        const old = await ctx.db.query('paperRequests').withIndex('by_creation_time', q => q.lt('_creationTime', started - KEPT_MS)).take(PURGE);
        for (const row of old) await ctx.db.delete(row._id);
        if (old.length === PURGE) await go('requests', null);
      }
    }
    return null;
  },
});
const cancelled = (row: { method: string; effectiveAt: number; cancelReason?: string; cancelledBy?: string }) =>
  ({ was: { method: row.method, at: row.effectiveAt }, reason: row.cancelReason ?? 'Recorded by mistake', by: row.cancelledBy ?? 'system:papers' });
/** Every way the money or voucher value of a return went back. */
function returnTenders(row: { claims: ReadonlyArray<{ method: string; amount: number }>; voucherCredits: ReadonlyArray<{ paid: number }> }) {
  return [...row.claims.map(({ method, amount }) => ({ method, amount })), ...row.voucherCredits.map(({ paid }) => ({ method: 'voucher', amount: paid }))].filter(({ amount }) => amount > 0);
}
