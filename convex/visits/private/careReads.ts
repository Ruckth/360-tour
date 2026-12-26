import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { CustomerActor } from '../../auth/model';
import { refuse } from '../../shared/refuse';
import { resortTodayIso } from '../../shared/time';
import type { readKind } from '../validators';

type ReadKind = Infer<typeof readKind>;

/**
 * Who read whose health results or photos. A query can't write, so the page first calls a mutation
 * (visits/health:open, visits/files:open), and every query that answers with them calls requireCareRead,
 * which refuses until this person opened this customer's today.
 */
function readRow(ctx: QueryCtx, customerId: Id<'customers'>, viewer: string, what: ReadKind): Promise<Doc<'careReads'> | null> {
  return ctx.db.query('careReads').withIndex('by_customerId_and_viewer_and_day_and_what', q => q.eq('customerId', customerId).eq('viewer', viewer).eq('day', resortTodayIso()).eq('what', what)).unique();
}

/** Call it after requireCustomerSubject with the kept profile's id. */
export async function recordCareRead(ctx: MutationCtx, actor: CustomerActor, customerId: Id<'customers'>, what: ReadKind) {
  const now = Date.now();
  const row = await readRow(ctx, customerId, actor.email, what);
  if (row) await ctx.db.patch(row._id, { times: row.times + 1, lastAt: now });
  else await ctx.db.insert('careReads', { customerId, viewer: actor.email, day: resortTodayIso(now), what, times: 1, firstAt: now, lastAt: now });
}

/** Whether this person opened this customer's today. */
export async function hasCareRead(ctx: QueryCtx, actor: CustomerActor, customerIds: readonly Id<'customers'>[], what: ReadKind): Promise<boolean> {
  // An opening is written on the profile itself; on another only when it was merged in since then.
  const [first, ...merged] = customerIds;
  if (!first) return false;
  if (await readRow(ctx, first, actor.email, what)) return true;
  return (await Promise.all(merged.map(id => readRow(ctx, id, actor.email, what)))).some(Boolean);
}

/** Refuses with `not_opened` until recordCareRead ran today. Give it customerIds: a merge since then doesn't close it. */
export async function requireCareRead(ctx: QueryCtx, actor: CustomerActor, customerIds: readonly Id<'customers'>[], what: ReadKind) {
  if (!await hasCareRead(ctx, actor, customerIds, what)) refuse('not_opened', what === 'health' ? 'Open this customer\'s health results first.' : 'Open this customer\'s photos first.');
}
