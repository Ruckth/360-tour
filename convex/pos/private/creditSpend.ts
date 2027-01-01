import { holdsCreditBranch, orderSellingBranch } from '../../shared/branchTypes';
import type { Doc, Id } from '../../_generated/dataModel';
import { requireBranchAccess } from '../../branches/model';
import type { StaffActor } from '../../auth/model';
import { readDefaultBranch } from '../../commerce/model';
import { canSpendVoucher, splitBenefitUse } from '../../shared/commerce';
import { voucherSpendable } from './benefitUse';
import { creditAt } from './customerCredit';
import { reachReader } from './customerScope';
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

/** Whether the staff member's grant covers the branch (company scope covers every branch). */
export function coversBranch(actor: Pick<StaffActor, 'companyScope' | 'branchIds'>, branchId: Id<'branches'>) {
  return actor.companyScope || actor.branchIds.includes(branchId);
}
export type CreditFunding = { funding: FundingVoucher; voucher: Doc<'vouchers'> };

/**
 * The branch an order's prepaid credit sells at: its stock branch, else the credit branch a top-up or voucher row,
 * an entered voucher or a payment spending credit pinned, else the screen's working branch, else the default branch.
 * `pinned: false` (nothing on the order holds it and no payment is in progress) lets the working branch replace a credit
 * branch left by an earlier, cancelled payment. Returns the branch id, unchecked.
 */
export async function creditBranchId(
  ctx: PaymentCtx, order: Pick<Doc<'orders'>, 'stockBranchId' | 'creditBranchId'>, preferred?: Id<'branches'>, pinned = true,
): Promise<Id<'branches'> | undefined> {
  const sellingBranch = orderSellingBranch(order);
  if (!pinned && preferred && !order.stockBranchId) return preferred;
  return sellingBranch ?? preferred ?? (await readDefaultBranch(ctx))?._id;
}

/**
 * The credit branch a payment pins on the order: spending credit, selling a top-up or gift voucher, or a
 * voucher entered on the bill pins one (see `creditBranchId`); a payment with none of these has none, so a
 * credit branch left by an earlier one no longer picks the selling branch. Payment (startPaymentAttempt)
 * and the pay panel read it alike.
 */
export async function paymentCreditBranch(
  ctx: PaymentCtx, order: Pick<Doc<'orders'>, 'stockBranchId' | 'creditBranchId' | 'enteredVouchers'>, lines: readonly Pick<Doc<'orderLines'>, 'kind' | 'coverage'>[],
  credit?: { amount: number; branchId?: Id<'branches'> },
) {
  const held = holdsCreditBranch(order, lines);
  return (credit?.amount ?? 0) > 0 || held ? await creditBranchId(ctx, order, credit?.branchId, held) : undefined;
}

/**
 * The bill's payer, who alone may spend their credit: linked to the order, a live (not merged)
 * profile, and not part of a merge that is still moving records. `moneyTaken`: the guest has already paid the rest, so
 * a merge that began since doesn't stop it; only for a reward, which a merge leaves where it is (prepaid credit moves).
 */
export async function creditPayer(ctx: PaymentCtx, order: Doc<'orders'>, moneyTaken = false) {
  if (!order.customerId) paymentError('credit_payer_required', 'Link the guest who owns the credit before using it.');
  const customer = await paymentGet(ctx, order.customerId);
  if (!customer || customer.mergedInto) paymentError('credit_changed', "The guest's credit changed. Review the payment again.");
  if (moneyTaken) return customer;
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
 * What the payer can spend at the branch now: their one funded account there (the primary; returns,
 * voids and merges fold credit into it), so credit is always one tender. Credit has no end, so
 * Checkout's rule needs no time here (queries take none). `goodwill`: how much of it is adjusted
 * credit, spent first as a discount (a credit tender row only for what goes past it).
 */
export async function spendableCredit(ctx: PaymentCtx, customerId: Id<'customers'>, branchId: Id<'branches'>) {
  const { primary } = await creditAt(ctx, customerId, branchId);
  const account = primary && primary.effectiveExpiresAt === null && voucherSpendable(primary, 0) && primary.paidBalance + primary.goodwillBalance > 0 ? primary : null;
  return { account, available: account ? account.paidBalance + account.goodwillBalance : 0, goodwill: account?.goodwillBalance ?? 0 };
}

/**
 * The funding for `amount` of credit: from the payer's one funded account at the branch, goodwill
 * first. Refused when the payer's credit no longer covers it; `expected`: the split a payment step
 * reviewed earlier. It binds the same payer and branch, and the same goodwill-first allocation
 * for the amount requested, including a smaller recovery amount.
 */
export async function creditFunding(
  ctx: PaymentCtx, input: {
    order: Doc<'orders'>; lines: Doc<'orderLines'>[]; branch: Doc<'branches'> | null; amount: number; issuesVoucher: boolean; goodwillDue: number;
    actor: StaffActor; expected?: ReviewedCredit;
  },
): Promise<{ split: ReviewedCredit; funding: CreditFunding[] }> {
  const { order, lines, branch, amount, issuesVoucher, goodwillDue, actor, expected } = input;
  if (issuesVoucher || !canSpendVoucher(lines, order.bookingId)) {
    paymentError('voucher_not_allowed', 'Credit cannot pay a stay or a sale that adds credit or issues voucher value.');
  }
  if (!branch) paymentError('branch_unavailable', 'Checkout is still being set up.');
  // The selling branch must be one this staff member works at, the order's own or the default one alike.
  await requireBranchAccess(ctx, actor, branch._id);
  const payer = await creditPayer(ctx, order);
  // Whether an amount is covered tells what a customer has. A payment already reviewed and under way still finishes.
  if (!expected && !await reachReader(ctx, actor).customer(payer._id)) paymentError('customer_unavailable', 'Ask someone who can open any customer.');
  // Bound to the payer and branch it was reviewed for: a relinked payer's credit is never spent instead.
  if (expected && (expected.customerId !== payer._id || expected.branchId !== branch._id)) {
    paymentError('credit_changed', "The guest's credit changed. Review the payment again.");
  }
  const { account } = await spendableCredit(ctx, payer._id, branch._id);
  const goodwillAvailable = Math.min(account?.goodwillBalance ?? 0, goodwillDue);
  if (!account || amount > account.paidBalance + goodwillAvailable) paymentError('credit_changed', "The guest's credit changed. Review the payment again.");
  const { paid, goodwill } = splitBenefitUse({ paid: account.paidBalance, goodwill: goodwillAvailable }, amount);
  if (expected) {
    const reviewed = splitBenefitUse(expected, amount);
    if (reviewed.paid !== paid || reviewed.goodwill !== goodwill) {
      paymentError('credit_changed', "The guest's credit changed. Review the payment again.");
    }
  }
  return { split: { paid, goodwill, customerId: payer._id, branchId: branch._id }, funding: [{ funding: { voucherId: account._id, paid, goodwill }, voucher: account }] };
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
