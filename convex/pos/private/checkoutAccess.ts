import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { cashierRulesOf, type StaffActor } from '../../auth/model';
import { cashierRules } from '../../settings/model';
import { orderSellingBranch } from '../../shared/branchTypes';
import { percentageOf } from '../../shared/money';
import { type PricedLine } from '../../shared/orderMath';
import { manualReduction } from '../../shared/staffDiscount';
import type { CashierAction } from '../../shared/staffTypes';
import { isSettledOrder } from '../../shared/tenderProjection';
import { resortTodayIso } from '../../shared/time';
import { isOpenOrder } from './orderLinks';

/** Someone with "Approve refunds and discounts" does these at once; anyone else as the owner's cashier rules say, or asks. */
export async function requireCashierAction(ctx: QueryCtx | MutationCtx, actor: StaffActor, action: CashierAction) {
  if (!actor.capabilities.approve && cashierRulesOf(await cashierRules(ctx), actor)[action] !== 'cashier')
    throw new ConvexError({ code: 'NEEDS_APPROVAL', kind: action, message: 'Ask a manager to approve this action.' });
}

export async function assertCashierDiscount(ctx: QueryCtx | MutationCtx, actor: StaffActor, line: PricedLine & { catalogUnitPrice?: number }) {
  if (actor.capabilities.approve) return;
  const rules = await cashierRules(ctx);
  const reduction = manualReduction(line);
  const limitSatang = percentageOf(reduction.subtotalSatang, rules.discountLimitPercent);
  if (reduction.reductionSatang > limitSatang) throw new ConvexError({
    code: 'NEEDS_APPROVAL', kind: 'discount', message: 'This manual discount needs manager approval.',
    ...reduction, amount: reduction.reductionSatang, limitSatang, discountLimitPercent: rules.discountLimitPercent,
  });
}

/** The order's selling branch (its stock branch, else its prepaid credit branch) must be one the actor works at, when it has one. */
export function canAccessCheckoutOrderBranch(actor: StaffActor, order: Pick<Doc<'orders'>, 'stockBranchId'> & { creditBranchId?: Id<'branches'> }) {
  const branchId = orderSellingBranch(order);
  return !branchId || actor.companyScope || actor.branchIds.includes(branchId);
}

/** Cashier recall is limited to active checkout and receipts on today's resort business date. */
export function canReadCheckoutOrder(actor: StaffActor, order: Doc<'orders'> | null) {
  if (!order || !canAccessCheckoutOrderBranch(actor, order)) return false;
  if (actor.role !== 'cashier') return true;
  if (isOpenOrder(order)) return true;
  const settledAt = order.paymentEffectiveAt ?? order.paidAt;
  return isSettledOrder(order) && settledAt !== undefined && resortTodayIso(settledAt) === resortTodayIso();
}
