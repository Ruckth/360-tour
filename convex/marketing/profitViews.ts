import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { internalMutation, marketingMutation, marketingQuery } from '../auth/model';
import { ReadBudgetExceeded } from '../lib/readBudget';
import { MAX_REPORT_DAYS, reportDayCount } from '../shared/marketingReport';
import { filled, readState } from './private/reportHealth';
import { retireView, storeSourceView, viewOwner } from './private/profitViews';
import { readServiceFinanceFacts } from './private/serviceFinanceFacts';

const lifetime = 15 * 60_000;
const snapshotLimit = 6_000_000;
/** Null while past visits are still being added up after an update. */
export const openView = marketingMutation({
  permission: 'spend',
  args: { from: v.string(), to: v.string(), refresh: v.boolean() },
  returns: v.union(v.null(), v.id('serviceProfitViews')),
  handler: async (ctx, { from, to, refresh }): Promise<Id<'serviceProfitViews'> | null> => {
    const days = reportDayCount(from, to);
    if (!days || days > MAX_REPORT_DAYS) throw new ConvexError('Select between 1 and 92 Bangkok days.');
    const named = ctx.marketing.capabilities.serviceFinance,
      owner = await viewOwner(ctx);
    const previous = await ctx.db
      .query('serviceProfitViews')
      .withIndex('by_owner_range_parent', (q) =>
        q.eq('owner', owner).eq('from', from).eq('to', to).eq('named', named).eq('parentViewId', undefined),
      )
      .order('desc')
      .first();
    // One saved before the last fill may hold figures of older rules, or lack what an update added.
    const rows = await readState(ctx);
    if (previous && previous.expiresAt > Date.now() + 60_000 && !refresh && filled(rows, 'profit') && previous._creationTime >= rows.filledAt) return previous._id;
    const facts = await readServiceFinanceFacts(ctx, from, to, named).catch((error: unknown) => {
      if (error instanceof ReadBudgetExceeded) throw new ConvexError('Choose a shorter period to open this report.');
      throw error;
    });
    if (!facts.health.ready) return null;
    const data = JSON.stringify(facts);
    if (new TextEncoder().encode(data).length > snapshotLimit)
      throw new ConvexError('Choose a shorter period to open this report.');
    const active = await ctx.db.query('serviceProfitViews').withIndex('by_owner_parent_expiry', (q) =>
      q.eq('owner', owner).eq('parentViewId', undefined).gt('expiresAt', Date.now()),
    ).take(4);
    if (active.length === 4) await retireView(ctx, active[0]);
    const id = await ctx.db.insert('serviceProfitViews', { owner, from, to, named, expiresAt: Date.now() + lifetime });
    await storeSourceView(ctx, id, data);
    await ctx.scheduler.runAfter(lifetime, internal.marketing.profitViews.expireView, { id });
    return id;
  },
});
export const sourceStatus = marketingQuery({
  permission: 'spend',
  args: { id: v.id('serviceProfitViews') },
  returns: v.union(v.literal('ready'), v.literal('expired')),
  handler: async (ctx, { id }) => {
    const view = await ctx.db.get(id);
    if (!view || view.parentViewId || view.owner !== await viewOwner(ctx) ||
      // eslint-disable-next-line convex-queries/no-clock -- access: a report view ends at its own time
      view.named !== ctx.marketing.capabilities.serviceFinance || view.expiresAt <= Date.now()) return 'expired';
    return 'ready';
  },
});

export const expireView = internalMutation({
  args: { id: v.id('serviceProfitViews') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const view = await ctx.db.get(id);
    if (!view) return null;
    // Retiring one source also invalidates and queues every active child; each has its own bounded cleanup.
    if (!view.parentViewId) {
      const children = await ctx.db.query('serviceProfitViews')
        .withIndex('by_parent_expiry', (q) => q.eq('parentViewId', id).gt('expiresAt', Date.now()))
        .take(3);
      for (const child of children) await retireView(ctx, child);
    }
    const parts = await ctx.db.query('serviceProfitViewChunks')
      .withIndex('by_view', (q) => q.eq('viewId', id)).take(32);
    for (const part of parts) await ctx.db.delete(part._id);
    if (parts.length === 32)
      await ctx.scheduler.runAfter(0, internal.marketing.profitViews.expireView, { id });
    else await ctx.db.delete(id);
    return null;
  },
});
