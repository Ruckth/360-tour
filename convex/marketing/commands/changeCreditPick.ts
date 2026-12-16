import { v } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { marketingMutation } from '../../auth/model';
import { flags } from '../../lib/env';
import { refuse } from '../../shared/refuse';
import { releaseAtFor, samePayee, type Payee, type Stage } from '../../shared/referralLedger';
import { appendCreditChange, creditMoney, creditTerms, frozenSettings } from '../affiliateCredits';
import { settleTo } from '../private/ledgerLines';

/**
 * Review › Change: staff move a programme credit to another frozen claimant (a partner candidate or the
 * inviting guest) or to nobody, with a reason, until it is paid. Money moves by ledger lines: a reversal
 * for whatever the previous payee holds (a guest's milestone follows their rewarded count) and, once
 * payable, a new earn line for the new one.
 */
export const changeCreditPick = marketingMutation({
  permission: 'reviewCredits',
  args: {
    creditId: v.id('affiliateCredits'),
    expectedRevision: v.number(),
    pick: v.union(
      v.object({ kind: v.literal('partner'), affiliateId: v.id('marketingAffiliates') }),
      v.object({ kind: v.literal('guest') }),
      v.object({ kind: v.literal('nobody') }),
    ),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    if (!flags.affiliateProgramme()) refuse('PROGRAMME_OFF', 'The affiliate programme is not switched on.');
    const row = await ctx.db.get(args.creditId);
    if (!row) refuse('NOT_FOUND', 'Credit not found');
    if (row.revision !== args.expectedRevision) refuse('STALE_CREDIT', 'Credit changed; refresh before changing it');
    if (row.stage !== 'tracked' && row.stage !== 'on_hold' && row.stage !== 'payable')
      refuse('refused', 'Only a tracked, on-hold or payable credit that is not paid can change hands');
    const reason = args.reason.trim();
    if (!reason || reason.length > 1000) refuse('INVALID_REASON', 'Give a reason of 1–1000 characters');
    const payee = await pickedPayee(ctx, row, args.pick);
    if (samePayee(payee, row.payee ?? null)) refuse('NO_CHANGE', 'This credit already goes to them');
    const now = Date.now();
    const actor = ctx.marketing.email;
    const settings = await frozenSettings(ctx, row);
    const money = await creditMoney(ctx, row);
    const sale = {
      booking: row.bookingId ? await ctx.db.get(row.bookingId) : null,
      order: row.orderId ? await ctx.db.get(row.orderId) : null,
    };
    const terms = await creditTerms(ctx, sale, settings, payee, money.net);
    let stage: Stage = row.stage;
    let expected = terms.expected;
    if (row.payee) await settleTo(ctx, row, row.payee, 0, settings, actor, now, { note: 'pick_changed' });
    if (row.stage === 'payable') {
      expected = payee ? (await settleTo(ctx, row, payee, money.eligible ? terms.expected : 0, settings, actor, now, { note: 'pick_changed' })).after : 0;
      if (expected <= 0) stage = 'void';
    } else if (!payee) stage = 'void';
    const releaseAt = row.completedAt !== undefined && payee ? releaseAtFor(row.completedAt, payee.kind, settings) : row.releaseAt;
    const fields = {
      payee: payee ?? undefined, affiliateId: payee?.kind === 'partner' ? payee.affiliateId : undefined,
      state: payee ? 'approved' as const : 'rejected' as const,
      approvedNet: payee && money.eligible ? money.net : 0,
      eligible: money.eligible, eligibleNet: money.net,
      stage, expected, parts: terms.parts, prepicked: false, releaseAt, reason,
      revision: row.revision + 1, updatedAt: now,
    };
    await ctx.db.patch(row._id, fields);
    await appendCreditChange(ctx, { ...row, ...fields }, actor, 'pick_changed', reason);
    return null;
  },
});

async function pickedPayee(
  ctx: MutationCtx,
  row: Doc<'affiliateCredits'>,
  pick: { kind: 'partner'; affiliateId: Doc<'marketingAffiliates'>['_id'] } | { kind: 'guest' } | { kind: 'nobody' },
): Promise<Payee | null> {
  if (pick.kind === 'nobody') return null;
  if (pick.kind === 'guest') {
    const invite = row.snapshot.invite;
    if (!invite?.eligible) refuse('refused', 'This sale has no eligible inviting guest');
    return { kind: 'guest', customerId: invite.customerId };
  }
  if (!row.snapshot.candidates.some(candidate => candidate.affiliateId === pick.affiliateId && candidate.eligible))
    refuse('refused', 'Choose an eligible frozen partner candidate');
  const partner = await ctx.db.get(pick.affiliateId);
  if (!partner || partner.status === 'archived') refuse('refused', 'Archived partner cannot receive credit');
  return { kind: 'partner', affiliateId: pick.affiliateId };
}
