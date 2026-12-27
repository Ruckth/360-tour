import type { Doc, Id } from '../../_generated/dataModel';
import { isCredit } from '../../shared/commerce';
import { assertMoney } from '../../shared/money';
import { MAX_TENDERS, type Tender } from '../../shared/orderMath';
import { voucherEntered, voucherSpendable } from './benefitUse';
import {
  assertPaymentPlan, paymentError, paymentGet,
  type Attempt, type ExternalLeg, type FundingVoucher, type PaymentCtx,
} from './paymentAttempt';

export { MAX_PAYMENT_ATTEMPT_DEPTH, paymentEvidence } from './tillPayments';

export function combinePaymentMethods(kept: Tender[], planned: Pick<ExternalLeg, 'method' | 'amount'>[]) {
  const byMethod = new Map(kept.map(tender => [tender.method, tender]));
  for (const { method, amount } of planned) {
    assertMoney(amount, 'Payment');
    const already = byMethod.get(method);
    byMethod.set(method, { method, amount: (already?.amount ?? 0) + amount });
  }
  return [...byMethod.values()];
}

export function assertRecoveryPlan(kept: Tender[], legs: Pick<ExternalLeg, 'method' | 'amount' | 'key'>[], vouchers: readonly Pick<FundingVoucher, 'paid' | 'goodwill'>[], due: number) {
  const voucherAmount = vouchers.reduce((sum, item) => sum + item.paid + item.goodwill, 0);
  const remaining = due - voucherAmount - kept.reduce((sum, tender) => sum + tender.amount, 0);
  assertPaymentPlan(legs, [], remaining);
  const combined = combinePaymentMethods(kept, legs);
  if (combined.length + vouchers.filter(voucher => voucher.paid > 0).length > MAX_TENDERS) {
    paymentError('payment_limit', 'Split across at most three payment methods including vouchers.');
  }
  return combined;
}

export function checkedLeg(attempt: Attempt, kind: 'collection' | 'give_back', legKey: string) {
  return (kind === 'collection' ? attempt.legs : attempt.resolution?.giveBackLegs ?? []).find(leg => leg.key === legKey);
}

export async function availableRecoveryVouchers(
  ctx: PaymentCtx, order: Doc<'orders'>, vouchers: FundingVoucher[], branch: Id<'branches'> | undefined, now: number,
) {
  const current = await Promise.all(vouchers.map(async funding => {
    const voucher = await paymentGet(ctx, funding.voucherId);
    // Prepaid credit is never funding by id (as checkFundingVouchers): refused before any balance is worked out.
    if (voucher && isCredit(voucher)) paymentError('voucher_changed', 'A funding voucher is no longer available for the reviewed amount.');
    return voucher && voucherEntered(order, voucher) && voucher.branchId === branch && voucherSpendable(voucher, now) && voucher.paidBalance >= funding.paid &&
      voucher.goodwillBalance >= funding.goodwill ? funding : null;
  }));
  return current.filter((item): item is FundingVoucher => item !== null);
}

export function recoveryView(attempt: Attempt, order: Doc<'orders'>) {
  return { orderRevision: order.revision, due: order.due, giveBackLegs: attempt.resolution?.giveBackLegs ?? [] };
}
