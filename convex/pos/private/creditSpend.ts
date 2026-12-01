import type { Doc, Id } from '../../_generated/dataModel';
import { requireBranchAccess } from '../../branches/model';
import type { StaffActor } from '../../auth/model';
import type { CommerceSettings } from '../../commerce/model';
import { canSpendVoucher, COMMERCE_LIMITS, splitBenefitUse } from '../../shared/commerce';
import { voucherSpendable } from './benefitUse';
import { creditAt } from './customerCredit';
import { paymentError, paymentGet, paymentRange, type FundingVoucher, type PaymentCtx } from './paymentAttempt';

/**
 * Spending prepaid credit at Checkout (Customers Phase 4c-b). The browser names an amount, never an
 * account: the server finds the bill payer's own credit at the selling branch at every step (start,
 * plan change, settlement, recovery) and splits it goodwill first, as a voucher's. The result joins
 * the funding vouchers, so allocation, tenders, returns and reports treat it as voucher money.
 */

export type CreditSplit = { paid: number; goodwill: number };
/** A reviewed credit split with the payer and selling branch it was reviewed for. */
export type ReviewedCredit = CreditSplit & { customerId: Id<'customers'>; branchId: Id<'branches'> };

/** Whether the `credit` sale switch lets this staff member use credit now (absent reads Off). */
export function creditAllowed(settings: Pick<CommerceSettings, 'saleSwitches'>, actor: Pick<StaffActor, 'role'>) {
  const flag = settings.saleSwitches.credit ?? 'off';
  return flag === 'everyone' || (flag === 'managers' && actor.role !== 'cashier');
}

/** Whether the staff member's grant covers the branch (company scope covers every branch). */
export function coversBranch(actor: Pick<StaffActor, 'companyScope' | 'branchIds'>, branchId: Id<'branches'>) {
  return actor.companyScope || actor.branchIds.includes(branchId);
}
export type CreditFunding = { funding: FundingVoucher; voucher: Doc<'vouchers'> };

/** Accounts one bill may draw from: the primary first, at most two (the funding-voucher limit). */
const DRAWN = COMMERCE_LIMITS.sale.distinctFundingVouchers;

/**
 * The bill's payer, who alone may spend their credit: linked to the order, a live (not merged)
 * profile, and not part of a merge that is still moving records.
 */
export async function creditPayer(ctx: PaymentCtx, order: Doc<'orders'>) {
  if (!order.customerId) paymentError('credit_payer_required', 'Link the guest who owns the credit before using it.');
  const customer = await paymentGet(ctx, order.customerId);
  if (!customer || customer.mergedInto) paymentError('credit_changed', "The guest's credit changed. Review the payment again.");
  const [asSource, asKept] = await Promise.all([
    paymentRange(ctx, () => ctx.db.query('customerMergeJobs').withIndex('by_sourceId', q => q.eq('sourceId', customer._id)).take(1)),
    paymentRange(ctx, () => ctx.db.query('customerMergeJobs').withIndex('by_destinationId_and_status', q =>
      q.eq('destinationId', customer._id).eq('status', 'running')).take(1)),
  ]);
  if (asSource.some(job => job.status === 'running') || asKept.length) {
    paymentError('credit_merging', "This guest's profiles are being merged. Use credit once the merge finishes.");
  }
  return customer;
}

/**
 * What the payer can spend at the branch now: their spendable accounts, primary first, as many as a
 * bill may draw from. Credit has no end, so Checkout's rule needs no time here (queries take none).
 */
export async function spendableCredit(ctx: PaymentCtx, customerId: Id<'customers'>, branchId: Id<'branches'>) {
  const { accounts } = await creditAt(ctx, customerId, branchId);
  const usable = accounts.filter(account => account.effectiveExpiresAt === null && voucherSpendable(account, 0) && account.paidBalance + account.goodwillBalance > 0).slice(0, DRAWN);
  return { accounts: usable, available: usable.reduce((sum, account) => sum + account.paidBalance + account.goodwillBalance, 0) };
}

/**
 * The funding for `amount` of credit: from the primary account first, then one more, each goodwill
 * first. Refused when the payer's credit no longer covers it; `expected`: the split a payment step
 * reviewed earlier, which must come out the same.
 */
export async function creditFunding(
  ctx: PaymentCtx, input: {
    order: Doc<'orders'>; lines: Doc<'orderLines'>[]; branch: Doc<'branches'> | null; amount: number; issuesVoucher: boolean;
    actor: StaffActor; expected?: ReviewedCredit;
  },
): Promise<{ split: ReviewedCredit; funding: CreditFunding[] }> {
  const { order, lines, branch, amount, issuesVoucher, actor, expected } = input;
  if (issuesVoucher || !canSpendVoucher(lines, order.bookingId)) {
    paymentError('voucher_not_allowed', 'Credit cannot pay a stay or a sale that adds credit or issues voucher value.');
  }
  if (!branch) paymentError('branch_unavailable', 'Checkout is still being set up.');
  // The selling branch must be one this staff member works at, the order's own or the default one alike.
  await requireBranchAccess(ctx, actor, branch._id);
  const payer = await creditPayer(ctx, order);
  // Bound to the payer and branch it was reviewed for: a relinked payer's credit is never spent instead.
  if (expected && (expected.customerId !== payer._id || expected.branchId !== branch._id)) {
    paymentError('credit_changed', "The guest's credit changed. Review the payment again.");
  }
  const { accounts } = await spendableCredit(ctx, payer._id, branch._id);
  let remaining = amount;
  const funding: CreditFunding[] = [];
  for (const voucher of accounts) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, voucher.paidBalance + voucher.goodwillBalance);
    const { paid, goodwill } = splitBenefitUse({ paid: voucher.paidBalance, goodwill: voucher.goodwillBalance }, take);
    funding.push({ funding: { voucherId: voucher._id, paid, goodwill }, voucher });
    remaining -= take;
  }
  const sums = funding.reduce((sum, { funding: item }) => ({ paid: sum.paid + item.paid, goodwill: sum.goodwill + item.goodwill }), { paid: 0, goodwill: 0 });
  if (remaining > 0 || (expected && (expected.paid !== sums.paid || expected.goodwill !== sums.goodwill))) {
    paymentError('credit_changed', "The guest's credit changed. Review the payment again.");
  }
  return { split: { ...sums, customerId: payer._id, branchId: branch._id }, funding };
}

type Reviewed = { vouchers: readonly CreditSplit[]; credit?: CreditSplit };

/** A reviewed request's credit, as `prepareCommercePayment` takes it again: its amount and the split, payer and branch to match. */
export function reviewedCredit(request: { credit?: ReviewedCredit }) {
  const credit = request.credit;
  return credit && credit.paid + credit.goodwill > 0 ? { amount: credit.paid + credit.goodwill, expected: credit } : undefined;
}

/** What vouchers and credit pay of a reviewed request, each as an amount (credit as one more). */
export function fundedAmounts(request: Reviewed): readonly CreditSplit[] {
  return request.credit ? [...request.vouchers, request.credit] : request.vouchers;
}
