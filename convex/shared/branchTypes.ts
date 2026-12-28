import type { Doc } from '../_generated/dataModel';
import { v, type Infer } from 'convex/values';

export const branchState = v.union(v.literal('setup'), v.literal('active'), v.literal('suspended'), v.literal('archived'));
export type BranchState = Infer<typeof branchState>;

/** Selling branch pinned to a checkout order by stock or prepaid credit. */
export function orderSellingBranch(order: Pick<Doc<'orders'>, 'stockBranchId' | 'creditBranchId'> | null) {
  return order?.stockBranchId ?? order?.creditBranchId;
}

/**
 * Whether the order itself holds its credit branch, with no payment in progress: a gift voucher or credit
 * top-up row sells there, or a voucher entered on the bill or a package session on a visit belongs there.
 */
export function holdsCreditBranch(order: Pick<Doc<'orders'>, 'enteredVouchers'>, lines: readonly Pick<Doc<'orderLines'>, 'kind' | 'coverage'>[]) {
  return !!order.enteredVouchers?.length || lines.some(line => line.kind === 'voucher' || line.coverage);
}

/**
 * The search param a link from outside the admin (the morning stock digest) names its branch with. The admin
 * opens that branch in the tab, if the person may work there, and drops the param.
 */
export const BRANCH_LINK_PARAM = 'branch';
