import { ConvexError, v, type Infer } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { internalMutation, marketingMutation } from '../../auth/model';
import { flags } from '../../lib/env';
import type { Payee } from '../../shared/referralLedger';
import { REVIEW_BATCH_LIMIT, bulkGroup } from '../../shared/referralReview';
import { refuse } from '../../shared/refuse';
import { decideCredit } from './reviewCredit';
import { reopenDecision } from './reopenCredit';
import { hasLedgerLines, moneyMoved } from '../private/reviewFacts';

/**
 * Affiliates › Review in bulk (owner decision D4): credits waiting in Review that show the same flag,
 * decided together with one reason, and the Undo for that batch. Each credit runs the single path's
 * code (reviewCredit / reopenCredit) in its own sub-transaction, so one that fails (decided by someone
 * else, the sale changed) leaves no partial write and the others still go through. The result names
 * every credit that went through and every one that didn't, with why. Only a credit with one review reason
 * and no money moved on it can be in a batch (shared/referralReview), so a decision and its Undo never
 * write or reverse a ledger line.
 */

/** shared/referralReview BulkGroup: every review reason but money moved. */
const group = v.union(
  v.literal('self_referral'), v.literal('two_claim'), v.literal('staff'),
  v.literal('referral_claimed_slug'), v.literal('device_limit'), v.literal('over_limit'),
);
const item = v.object({ creditId: v.id('affiliateCredits'), expectedRevision: v.number() });
const outcome = v.object({
  done: v.array(item),
  failed: v.array(v.object({ creditId: v.id('affiliateCredits'), message: v.string() })),
});
type Outcome = Infer<typeof outcome>;

/** The items once each, at most REVIEW_BATCH_LIMIT. */
function batchOf(items: readonly Infer<typeof item>[]) {
  if (!items.length || items.length > REVIEW_BATCH_LIMIT) refuse('INVALID_BATCH', `Choose 1–${REVIEW_BATCH_LIMIT} credits.`);
  if (new Set(items.map(entry => entry.creditId)).size !== items.length) refuse('INVALID_BATCH', 'Each credit can be in a batch once.');
  return items;
}

/** A refusal's sentence (reviewCredit throws plain strings, refuse() objects); anything else stays generic. */
function messageOf(error: unknown) {
  const data = error instanceof ConvexError ? error.data as unknown : undefined;
  if (typeof data === 'string') return data;
  if (data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string') return (data as { message: string }).message;
  return 'Couldn’t save this one. Try it on its own.';
}

/** Runs `one` for each item in its own sub-transaction; a refusal is that item's result, not the batch's. */
async function eachApart(ctx: MutationCtx, items: readonly Infer<typeof item>[], one: (entry: Infer<typeof item>) => Promise<number>): Promise<Outcome> {
  const result: Outcome = { done: [], failed: [] };
  for (const entry of items) {
    try {
      result.done.push({ creditId: entry.creditId, expectedRevision: await one(entry) });
    } catch (error) {
      result.failed.push({ creditId: entry.creditId, message: messageOf(error) });
    }
  }
  return result;
}

/**
 * Approve or reject up to 50 credits in Review that share `group`, with one reason. An approval goes to
 * each credit's own frozen pick (the claim order's choice), never one picked here: rows whose pick should
 * change are decided one at a time. `done` holds each decided credit at its new revision (for Undo).
 */
export const decideCredits = marketingMutation({
  permission: 'reviewCredits',
  args: {
    items: v.array(item),
    group,
    decision: v.union(v.literal('approved'), v.literal('rejected')),
    reason: v.string(),
  },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    if (!flags.affiliateProgramme()) refuse('PROGRAMME_OFF', 'The affiliate programme is not switched on.');
    const reason = args.reason.trim();
    if (!reason || reason.length > 1000) refuse('INVALID_REASON', 'Give a reason of 1–1000 characters');
    const items = batchOf(args.items);
    const actor = ctx.marketing.email;
    // Typed: a same-file reference would otherwise make this function's type circular.
    return eachApart(ctx, items, async (entry): Promise<number> =>
      await ctx.runMutation(internal.marketing.commands.decideCredits.decideOne, { ...entry, group: args.group, decision: args.decision, reason, actor }));
  },
});

/** Undo for a batch: each credit back to Review, only at the revision the batch left it. */
export const undoDecisions = marketingMutation({
  permission: 'reviewCredits',
  args: { items: v.array(item) },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    if (!flags.affiliateProgramme()) refuse('PROGRAMME_OFF', 'The affiliate programme is not switched on.');
    const items = batchOf(args.items);
    const actor = ctx.marketing.email;
    return eachApart(ctx, items, async (entry): Promise<number> =>
      await ctx.runMutation(internal.marketing.commands.decideCredits.undoOne, { ...entry, actor }));
  },
});

/**
 * One credit of a batch: in Review, no money moved on it, the batch's one reason, then the single path's
 * decision. Returns its new revision.
 */
export const decideOne = internalMutation({
  args: {
    creditId: v.id('affiliateCredits'),
    expectedRevision: v.number(),
    group,
    decision: v.union(v.literal('approved'), v.literal('rejected')),
    reason: v.string(),
    actor: v.string(),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.creditId);
    if (!row) refuse('NOT_FOUND', 'Credit not found');
    if (row.revision !== args.expectedRevision) refuse('STALE_CREDIT', 'Credit changed; refresh before reviewing');
    if (row.stage !== 'review') refuse('refused', 'This credit no longer waits for a decision');
    if (await moneyMoved(ctx, row)) refuse('refused', 'Money already moved on this credit: decide it on its own');
    const shown = bulkGroup({ flags: row.snapshot.flags, candidates: row.snapshot.candidates, invite: row.snapshot.invite });
    if (shown !== args.group) refuse('refused', 'Only credits with the same flag can be decided together');
    const pick = args.decision === 'approved' ? approvedPick(row.payee) : {};
    await decideCredit(ctx, args.actor, {
      creditId: row._id, expectedRevision: row.revision, decision: args.decision, reason: args.reason, ...pick,
    });
    return row.revision + 1;
  },
});

/**
 * One credit of an Undo: the batch's decision taken back (reopenCredit's rules, approvals included), only
 * while no ledger line was written for it since (a release that earned, a rejection that reversed).
 */
export const undoOne = internalMutation({
  args: { creditId: v.id('affiliateCredits'), expectedRevision: v.number(), actor: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    if (await hasLedgerLines(ctx, args.creditId)) refuse('refused', 'Money moved on this credit since: change it on its own');
    await reopenDecision(ctx, args.actor, { creditId: args.creditId, expectedRevision: args.expectedRevision, reason: 'Undo' }, { approvals: true });
    return args.expectedRevision + 1;
  },
});

/** The frozen pick as reviewCredit's explicit choice; a credit with nobody picked is decided on its own. */
function approvedPick(payee: Payee | undefined): { affiliateId: Id<'marketingAffiliates'> } | { pick: 'guest' } {
  if (payee?.kind === 'partner') return { affiliateId: payee.affiliateId };
  if (payee?.kind === 'guest') return { pick: 'guest' as const };
  return refuse('refused', 'Nobody is picked for this credit: decide it on its own');
}
