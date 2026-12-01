import type { Doc } from '../_generated/dataModel';
import { v, type Infer } from 'convex/values';

export const branchState = v.union(v.literal('setup'), v.literal('active'), v.literal('suspended'), v.literal('archived'));
export type BranchState = Infer<typeof branchState>;

/** Selling branch pinned to a checkout order by stock or prepaid credit. */
export function orderSellingBranch(order: Pick<Doc<'orders'>, 'stockBranchId' | 'creditBranchId'> | null) {
  return order?.stockBranchId ?? order?.creditBranchId;
}
