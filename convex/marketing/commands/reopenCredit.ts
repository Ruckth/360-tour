import { v } from 'convex/values';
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
    if (!flags.affiliateProgramme()) refuse('PROGRAMME_OFF', 'The affiliate programme is not switched on.');
    const row = await ctx.db.get(args.creditId);
    if (!row) refuse('NOT_FOUND', 'Credit not found');
    if (row.revision !== args.expectedRevision) refuse('STALE_CREDIT', 'Credit changed; refresh before changing it');
    if (row.stage !== 'void' || row.state !== 'rejected')
      refuse('refused', 'Only a credit decided as Nobody or No credit, and not paid, can go back to Review');
    const reason = args.reason.trim();
    if (!reason || reason.length > 1000) refuse('INVALID_REASON', 'Give a reason of 1–1000 characters');
    const now = Date.now();
    const actor = ctx.marketing.email;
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
    };
    await ctx.db.patch(row._id, fields);
    await appendCreditChange(ctx, { ...row, ...fields }, actor, 'reopened', reason);
    return null;
  },
});
