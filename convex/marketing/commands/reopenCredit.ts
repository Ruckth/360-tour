import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { marketingMutation } from '../../auth/model';
import { flags } from '../../lib/env';
import { refuse } from '../../shared/refuse';
import { appendCreditChange, creditMoney, creditTerms, frozenSettings, snapshotPayee } from '../affiliateCredits';
import { creditLines, settleTo } from '../private/ledgerLines';

/**
 * Review › Undo for "Nobody" and "No credit": a programme credit someone decided against
 * goes back to Review, pending, with the frozen pick as its payee again, so the next decision starts over.
 * Nothing is earned back here: approving it again earns through on hold and payable as usual. Any money a
 * payee still holds on it is settled to ฿0 by ledger lines (earlier lines are never edited).
 */
export const reopenCredit = marketingMutation({
  permission: 'reviewCredits',
  args: {
    creditId: v.id('affiliateCredits'),
    expectedRevision: v.number(),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    await reopenDecision(ctx, ctx.marketing.email, args);
    return null;
  },
});

/** An approved credit a batch Undo may send back: decided in Review and not earned or paid yet. */
const UNDOABLE_APPROVAL = new Set(['tracked', 'on_hold', 'tracked_only']);

/**
 * Sends a decided programme credit back to Review. Always: a Nobody or No credit decision. With
 * `approvals` (the Review batch Undo, at the exact revision it decided): an approval too, while the credit
 * is only tracked or on hold. A batch only takes credits that held no ledger line and had not completed
 * (decideCredits), and its Undo refuses once a line exists, so the completion and release date the
 * approval set are cleared and the credit is back as it was.
 */
export async function reopenDecision(
  ctx: MutationCtx,
  actor: string,
  args: { creditId: Id<'affiliateCredits'>; expectedRevision: number; reason: string },
  options: { approvals?: boolean } = {},
) {
  if (!flags.affiliateProgramme()) refuse('PROGRAMME_OFF', 'The affiliate programme is not switched on.');
  const row = await ctx.db.get(args.creditId);
  if (!row) refuse('NOT_FOUND', 'Credit not found');
  if (row.revision !== args.expectedRevision) refuse('STALE_CREDIT', 'Credit changed; refresh before changing it');
  const approval = options.approvals === true && row.state === 'approved' && row.stage !== undefined && UNDOABLE_APPROVAL.has(row.stage);
  if (!approval && (row.stage !== 'void' || row.state !== 'rejected'))
    refuse('refused', 'Only a credit decided as Nobody or No credit, and not paid, can go back to Review');
  const reason = args.reason.trim();
  if (!reason || reason.length > 1000) refuse('INVALID_REASON', 'Give a reason of 1–1000 characters');
  const now = Date.now();
  const settings = await frozenSettings(ctx, row);
  // A credit in Review holds nothing until it is approved again.
  const holders = new Map((await creditLines(ctx, row._id)).map(line => {
    const payee = line.payeeKind === 'partner'
      ? { kind: 'partner' as const, affiliateId: line.affiliateId! }
      : { kind: 'guest' as const, customerId: line.customerId! };
    return [payee.kind === 'partner' ? payee.affiliateId : payee.customerId, payee] as const;
  }));
  for (const holder of holders.values()) await settleTo(ctx, row, holder, 0, settings, actor, now, { lowerOnly: true, note: 'reopened' });
  const payee = row.payee ?? snapshotPayee(row.snapshot);
  const money = await creditMoney(ctx, row);
  const sale = {
    booking: row.bookingId ? await ctx.db.get(row.bookingId) : null,
    order: row.orderId ? await ctx.db.get(row.orderId) : null,
  };
  const terms = await creditTerms(ctx, sale, settings, payee, money.net);
  const fields = {
    stage: 'review' as const, state: 'pending' as const,
    payee: payee ?? undefined, affiliateId: payee?.kind === 'partner' ? payee.affiliateId : undefined,
    eligible: money.eligible, eligibleNet: money.net, approvedNet: 0,
    expected: terms.expected, parts: terms.parts, prepicked: false,
    // A reopened credit carries no decision; its history keeps the earlier one and this reason.
    reason: undefined, revision: row.revision + 1, updatedAt: now,
    // An undone batch approval waits in Review again, as before it: the approval set these, nothing earlier did.
    ...(approval ? { completedAt: undefined, releaseAt: undefined } : {}),
  };
  await ctx.db.patch(row._id, fields);
  await appendCreditChange(ctx, { ...row, ...fields }, actor, 'reopened', reason);
}
