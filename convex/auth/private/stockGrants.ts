import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';

/** Per-branch stock roles live beside the staff grant they extend; commerce owns the stock rules that read them. */
export function readStockGrant(ctx: QueryCtx, branchId: Id<'branches'>, staffGrantId: Id<'staffGrants'>) {
  return ctx.db.query('stockGrants').withIndex('by_branch_staff', q => q.eq('branchId', branchId).eq('staffGrantId', staffGrantId)).unique();
}

/** The branches, of these, where the person holds any stock role. */
export async function branchesWithStockRole(ctx: QueryCtx, staffGrantId: Id<'staffGrants'>, branchIds: Id<'branches'>[]) {
  const grants = await Promise.all(branchIds.map(branchId => readStockGrant(ctx, branchId, staffGrantId)));
  return branchIds.filter((_, index) => Object.values(grants[index]?.roles ?? {}).some(Boolean));
}

export function readStockPolicy(ctx: QueryCtx, branchId: Id<'branches'>) {
  return ctx.db.query('stockBranchPolicies').withIndex('by_branch', q => q.eq('branchId', branchId)).unique();
}
