import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { commerceTermsOf, readCommerceSettings, readDefaultBranch } from '../../commerce/model';
import { issueReferralCredit, revokeReferralCredit } from '../../pos/model';
import { referralCreditExpiry } from '../../shared/inviteOffers';
import { nextStage } from '../../shared/referralLedger';
import { bahtText } from '../../shared/referralProgram';
import { appendCreditChange, frozenSettings } from '../affiliateCredits';
import { creditLines } from './ledgerLines';

/**
 * An inviting guest's reward lines become resort credit. Each reward and each
 * milestone bonus is its own voucher, so a refund takes back only what it reverses. Lines are summed per
 * bucket (the reward: earn and reversal lines; a milestone: its note), never assumed one per kind.
 *
 * Imported only by the ledger sweep (referralLedger.ts): it reads commerce/model for the voucher terms,
 * which must not be reachable from marketing/model or pos/model (import cycle).
 */

type Line = Doc<'referralLedger'>;
type Commerce = Parameters<typeof issueReferralCredit>[1]['commerce'];

const SYSTEM = 'system:affiliate';

const bucketOf = (line: Line) => `${line.customerId}:${line.kind === 'milestone' ? line.note ?? 'milestone' : 'reward'}`;

/** The voucher terms of the default branch now, read once per sweep page. */
export function referralCommerce(ctx: MutationCtx) {
  let read: Promise<Commerce | null> | null = null;
  return () => {
    read ??= (async () => {
      const [branch, settings] = await Promise.all([readDefaultBranch(ctx), readCommerceSettings(ctx)]);
      return branch ? { branchId: branch._id, settingsRevision: settings.revision, terms: commerceTermsOf(settings) } : null;
    })();
    return read;
  };
}

export type IssueResult = { issued: number; takenBack: number; spent: number; recovered: number; waiting: boolean };

const inviterOf = (ctx: MutationCtx, customerId: Id<'customers'>) =>
  ctx.db.query('referralInviters').withIndex('by_customerId', q => q.eq('customerId', customerId)).first();

/**
 * Settles a credit's guest lines that have no voucher yet. Money owed (a bucket's new lines add up to
 * more than ฿0) is issued once the credit is payable or paid, as one voucher expiring `validMonths` after
 * it is issued, less any spent credit the guest still owes (`referralInviters.creditOwed`). It waits
 * while the inviter is blocked (released if staff unblock them). Money reversed is taken back from that
 * bucket's vouchers, unspent balance only; what was already spent becomes owed. Lines left with no
 * voucher are marked settled so the sweep stops reading them. A payable credit ends paid once nothing
 * waits, or void when its reward came to nothing before it was issued.
 */
export async function issueGuestCredit(ctx: MutationCtx, creditId: Id<'affiliateCredits'>, commerce: () => Promise<Commerce | null>, now: number): Promise<IssueResult> {
  const result: IssueResult = { issued: 0, takenBack: 0, spent: 0, recovered: 0, waiting: false };
  const credit = await ctx.db.get(creditId);
  if (!credit) return result;
  const lines = (await creditLines(ctx, creditId)).filter(line => line.payeeKind === 'guest' && line.customerId !== undefined);
  const buckets = new Map<string, Line[]>();
  for (const line of lines) buckets.set(bucketOf(line), [...(buckets.get(bucketOf(line)) ?? []), line]);
  const issuable = credit.stage === 'payable' || credit.stage === 'paid';
  const settings = await frozenSettings(ctx, credit);
  for (const bucket of buckets.values()) {
    const pending = bucket.filter(line => line.voucherId === undefined && line.settledAt === undefined);
    if (!pending.length) continue;
    const customerId = pending[0]!.customerId!;
    const amount = pending.reduce((total, line) => total + line.amount, 0);
    // Newest first: a reversal takes back from the latest credit first.
    const vouchers = [...new Set(bucket.filter(line => line.voucherId !== undefined).sort((a, b) => b.createdAt - a.createdAt).map(line => line.voucherId!))];
    let voucherId: Id<'vouchers'> | undefined;
    if (amount > 0) {
      const inviter = await inviterOf(ctx, customerId);
      // Held: not payable yet, no default branch, or a blocked inviter (vouchers already issued stay theirs).
      const terms = issuable && inviter?.status !== 'blocked' ? await commerce() : null;
      if (!terms) {
        result.waiting = true;
        continue;
      }
      const recovered = Math.min(inviter?.creditOwed ?? 0, amount);
      if (inviter && recovered > 0) await ctx.db.patch(inviter._id, { creditOwed: inviter.creditOwed! - recovered });
      result.recovered += recovered;
      if (amount > recovered) {
        voucherId = await issueReferralCredit(ctx, {
          customerId, amount: amount - recovered, creditId, actor: SYSTEM, commerce: terms,
          expiresAt: referralCreditExpiry(now, settings.invites.validMonths), key: pending[0]!._id,
        });
        result.issued += amount - recovered;
      }
    } else if (amount < 0) {
      let owed = -amount;
      for (const id of vouchers) {
        if (owed <= 0) break;
        const taken = await revokeReferralCredit(ctx, { voucherId: id, actor: SYSTEM, reason: 'Invite reward reversed: the friend’s sale was refunded, cancelled or changed', amount: owed });
        owed -= taken;
        result.takenBack += taken;
        voucherId ??= id;
      }
      // Spent credit stays spent: the guest owes it from their next invite credit.
      if (owed > 0) {
        const inviter = await inviterOf(ctx, customerId);
        if (inviter) await ctx.db.patch(inviter._id, { creditOwed: (inviter.creditOwed ?? 0) + owed });
        result.spent += owed;
      }
      voucherId ??= vouchers[0];
    } else voucherId = vouchers[0];
    // No voucher to point at (capped at ฿0, reversed before it was issued, or all owed): settled.
    for (const line of pending) await ctx.db.patch(line._id, voucherId ? { voucherId } : { settledAt: now });
  }
  const changes = [
    result.issued ? `Resort credit issued: ${bahtText(result.issued)}` : null,
    result.recovered ? `Spent credit owed from an earlier refund, subtracted: ${bahtText(result.recovered)}` : null,
    result.takenBack ? `Resort credit taken back: ${bahtText(result.takenBack)}` : null,
    result.spent ? `Already spent, owed from the next invite credit: ${bahtText(result.spent)}` : null,
  ].filter(Boolean).join(' · ');
  const payee = credit.payee?.kind === 'guest' ? credit.payee.customerId : null;
  const held = lines.filter(line => line.customerId === payee).reduce((total, line) => total + line.amount, 0);
  const stage = credit.stage === 'payable' && payee && !result.waiting ? (held > 0 ? nextStage('payable', { kind: 'paid' }) : 'void' as const) : credit.stage;
  if (!changes && stage === credit.stage) return result;
  const fields = { stage, revision: credit.revision + 1, updatedAt: now };
  await ctx.db.patch(credit._id, fields);
  await appendCreditChange(ctx, { ...credit, ...fields }, SYSTEM, stage !== credit.stage ? 'stage_changed' : 'credit_changed',
    [stage !== credit.stage ? `${credit.stage} → ${stage}` : null, changes || null].filter(Boolean).join(' · '));
  return result;
}
