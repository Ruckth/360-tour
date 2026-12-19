// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import type { Id } from '../../_generated/dataModel';
import { markChaseStale } from '../../pos/model';
import type { MutationCtx } from '../../_generated/server';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import { settingsDocument } from './readSettings';
import { queueOrderMargins } from './stockMargins';

/** Call in the same mutation as the effects, with every owning order (including both ends of a move). */
export async function bumpOrderCommerceRevision(ctx: MutationCtx, orderIds: Iterable<Id<'orders'>>) {
  const ids = [...new Set(orderIds)];
  const budget = readBudget(ctx);
  const owners = new Set<Id<'customers'> | undefined>();
  reserveWrites(ctx, ids.length);
  await Promise.all(ids.map(async id => {
    budget.range();
    budget.assert();
    const order = await ctx.db.get(id);
    if (!order) throw new Error('Commerce effect has no owning order');
    budget.document(order);
    budget.assert();
    await ctx.db.patch(id, { commerceRevision: (order.commerceRevision ?? 0) + 1 });
    owners.add(order.customerId);
  }));
  // The packages and vouchers these orders sold belong to their payers: what is expiring to chase may change.
  await markChaseStale(ctx, [...owners]);
  // Their retail margins may have changed too (a sale, return or void): once valuation has started, refresh them. Only
  // the settings are read here, so a payment never conflicts with the valuation backfill; the refresh checks the rest.
  if ((await settingsDocument(ctx))?.stockCosting?.startedAt !== undefined) await queueOrderMargins(ctx, ids);
}
