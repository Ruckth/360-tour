import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readCommerceSettings } from './readSettings';

/* What stock answers for the list of what is left of a month (marketing/monthEnd). */

/** A branch's rounds looked back through: one that was posted is among the latest. */
const ROUNDS = 20;

/** The branches with stock where no count was finished since `from`; null when none has stock. */
export async function branchesNotCounted(ctx: QueryCtx, branches: readonly Pick<Doc<'branches'>, '_id' | 'name'>[], from: number): Promise<string[] | null> {
  const rows = await Promise.all(branches.map(async ({ _id, name }) => {
    if (!await ctx.db.query('stockLevels').withIndex('by_branchId_and_needsRecount', q => q.eq('branchId', _id)).first()) return null;
    const rounds = await ctx.db.query('stockCountSessions').withIndex('by_branchId_and_startedAt', q => q.eq('branchId', _id)).order('desc').take(ROUNDS);
    return { name, counted: rounds.some(round => round.state === 'posted' && (round.postedAt ?? 0) >= from) };
  }));
  const stocked = rows.filter(row => row !== null);
  return stocked.length ? stocked.filter(row => !row.counted).map(row => row.name) : null;
}

/** Items whose stock at these branches has no cost now, more than `most` counted as `most` + 1; null while stock isn't valued. */
export async function itemsWithoutCost(ctx: QueryCtx, branches: readonly Pick<Doc<'branches'>, '_id'>[], most: number): Promise<number | null> {
  if ((await readCommerceSettings(ctx)).stockCosting?.startedAt === undefined) return null;
  const rows = await Promise.all(branches.map(({ _id }) => ctx.db.query('stockValues')
    .withIndex('by_branchId_and_needsCost_and_value', q => q.eq('branchId', _id).eq('needsCost', true)).take(most + 1)));
  return Math.min(rows.flat().length, most + 1);
}
