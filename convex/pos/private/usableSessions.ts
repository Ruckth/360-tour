import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { grantUsable } from './benefitUse';

/** Grants of one profile looked at; more than one person holds. */
const GRANTS = 50;

/** Package grants usable now, of every branch: whoever lists them says which branch is not the person's. */
export async function usableGrants(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], now: number) {
  const rows = await Promise.all(customerIds.map(ownerId => ctx.db.query('sessionGrants')
    .withIndex('by_ownerId_and_expiresAt', q => q.eq('ownerId', ownerId).gt('expiresAt', now)).take(GRANTS)));
  return rows.flat().filter(grant => grantUsable(grant, now));
}

/**
 * Package sessions this customer could use now at the person's branches, over all of their ids (customerIdSet).
 * A count, never money. The branch test is coversBranch's, written out: importing creditSpend makes a cycle.
 */
export async function usableSessions(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], actor: Pick<StaffActor, 'companyScope' | 'branchIds'>, now: number) {
  return (await usableGrants(ctx, customerIds, now)).filter(grant => actor.companyScope || actor.branchIds.includes(grant.branchId))
    .reduce((sum, grant) => sum + Math.max(0, grant.paidUnits + grant.goodwillUnits), 0);
}
