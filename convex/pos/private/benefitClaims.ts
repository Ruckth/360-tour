import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { CHECKOUT_STOCK_HOLD_MS } from '../../shared/commerce/caps';
import { orderLines } from './orderLines';
import { needsPaymentCheck, paymentError, paymentRange, type FundingVoucher } from './paymentAttempt';

/** Open payments looked at for one benefit, the newest first of each kind. */
const LIVE_ATTEMPTS = 50;

/** Whether the guest has paid part of this open payment. A recovery carries on one that was paid into (its parent). */
function moneyTaken({ parentAttemptId, legs, resolution }: Doc<'paymentAttempts'>) {
  const taken = (rows: typeof legs) => rows.reduce((sum, leg) => sum + (leg.state === 'taken' ? leg.amount : 0), 0);
  return Boolean(parentAttemptId) || taken(legs) > taken(resolution?.giveBackLegs ?? []);
}

type Benefits = {
  /** Vouchers and credit this payment takes from, as the sale review found them. */
  funding: readonly { funding: FundingVoucher; voucher: Doc<'vouchers'> }[];
  credit?: { customerId: Id<'customers'>; branchId: Id<'branches'> };
  usedGrants: ReadonlyMap<Id<'sessionGrants'>, { grant: Doc<'sessionGrants'>; uses: readonly unknown[] }>;
};

/**
 * Before a guest is asked for money: the voucher, credit or package session on this bill isn't the one another
 * bill's guest is paying with right now. Two bills may both name a benefit, and the last step gives it to the
 * first that ends; without this the second learns of it after its card was charged.
 *
 * Nothing is reserved. The other bill counts while an instruction is out on it and no more than ten minutes old, as
 * long as its products are held, so a till that was closed blocks nobody for long; once its guest has paid a part, it
 * counts until that payment ends. Not taken, money given back or a cancelled payment frees the benefit at once. Read in the transaction that shows the instruction, so of
 * two tills at the same moment one sees the other. A payment without a voucher, credit or session reads nothing here.
 */
export async function assertBenefitsFree(ctx: MutationCtx, orderId: Id<'orders'>, sale: Benefits, now: number) {
  if (!sale.funding.length && !sale.usedGrants.size) return;
  const groups = await Promise.all((['collecting', 'recovering', 'refused'] as const).map(status => paymentRange(ctx, () =>
    ctx.db.query('paymentAttempts').withIndex('by_status', q => q.eq('status', status)).order('desc').take(LIVE_ATTEMPTS))));
  const live = groups.flat().filter(attempt => attempt.orderId !== orderId && (moneyTaken(attempt) || attempt.legs.some(leg =>
    needsPaymentCheck(leg) && leg.instructedAt !== undefined && now < leg.instructedAt + CHECKOUT_STOCK_HOLD_MS)));
  if (!live.length) return;

  for (const { funding, voucher } of sale.funding) {
    const credit = voucher.source.kind === 'credit' ? sale.credit : undefined;
    let { paid, goodwill } = funding;
    let shared = false;
    for (const { reviewedRequest } of live) {
      const other = credit
        ? reviewedRequest.credit?.customerId === credit.customerId && reviewedRequest.credit.branchId === credit.branchId ? reviewedRequest.credit : undefined
        : reviewedRequest.vouchers.find(row => row.voucherId === voucher._id);
      if (!other) continue;
      shared = true;
      paid += other.paid;
      goodwill += other.goodwill;
    }
    if (shared && (paid > voucher.paidBalance || goodwill > voucher.goodwillBalance)) {
      paymentError('benefit_in_use', credit
        ? "This guest's credit is paying another bill right now. Finish that payment, or take the credit off this bill."
        : 'This voucher is paying another bill right now. Finish that payment, or take the voucher off this bill.');
    }
  }

  if (!sale.usedGrants.size) return;
  const covered = (await Promise.all([...new Set(live.map(attempt => attempt.orderId))].map(id => paymentRange(ctx, () => orderLines(ctx, id)))))
    .flat().flatMap(line => line.coverage && !line.coverage.useId ? [line.coverage.grantId] : []);
  for (const [grantId, { grant, uses }] of sale.usedGrants) {
    const others = covered.filter(id => id === grantId).length;
    if (others && uses.length + others > grant.paidUnits + grant.goodwillUnits) {
      paymentError('benefit_in_use', "This package's last session is paying another bill right now. Finish that payment, or take the session off this bill.");
    }
  }
}
