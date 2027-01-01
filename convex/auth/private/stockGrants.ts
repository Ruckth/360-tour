import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';

/** Per-branch stock roles live beside the staff grant they extend; commerce owns the stock rules that read them. */
export function readStockGrant(ctx: QueryCtx, branchId: Id<'branches'>, staffGrantId: Id<'staffGrants'>) {
  return ctx.db.query('stockGrants').withIndex('by_branch_staff', q => q.eq('branchId', branchId).eq('staffGrantId', staffGrantId)).unique();
}

/** The branches, of these, where the person holds any stock role, and whether one of them reads stock costs (buyer or lead). */
export async function stockRolesAt(ctx: QueryCtx, staffGrantId: Id<'staffGrants'>, branchIds: Id<'branches'>[]) {
  const grants = await Promise.all(branchIds.map(branchId => readStockGrant(ctx, branchId, staffGrantId)));
  return {
    branchIds: branchIds.filter((_, index) => Object.values(grants[index]?.roles ?? {}).some(Boolean)),
    costs: grants.some(grant => grant?.roles.buyer || grant?.roles.lead),
  };
}

export function readStockPolicy(ctx: QueryCtx, branchId: Id<'branches'>) {
  return ctx.db.query('stockBranchPolicies').withIndex('by_branch', q => q.eq('branchId', branchId)).unique();
}

const STOCK_ROLES = ['requester', 'approver', 'buyer', 'receiver', 'lead'] as const;
type StockRole = (typeof STOCK_ROLES)[number];
/** Stock grants read at once: a few roles rows for each person on the team. */
export const STOCK_READ = 2_000;

/** The stock roles of everyone on the team, at any branch, for the Team page. */
export async function readStockRolesByPerson(ctx: QueryCtx) {
  const people = new Map<Id<'staffGrants'>, StockRole[]>();
  for (const grant of await ctx.db.query('stockGrants').take(STOCK_READ)) {
    const roles = STOCK_ROLES.filter(role => grant.roles[role] || people.get(grant.staffGrantId)?.includes(role));
    if (roles.length) people.set(grant.staffGrantId, roles);
  }
  return people;
}
