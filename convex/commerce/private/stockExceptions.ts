import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { reserveWrites } from '../../lib/readBudget';
import { stockRead } from './stockLedger';
import type { StockSellMode } from '../../shared/commerce/stock';

export type Oversell = {
  branchId: Id<'branches'>; variantId: Id<'productVariants'>; orderId: Id<'orders'>; attemptId?: Id<'paymentAttempts'>;
  quantity: number; sellableSeen: number; mode: StockSellMode; confirmedBy?: string; createdAt: number;
};

/**
 * One open `oversold` exception per order and item, written in the sale's own transaction. A retried
 * payment finds the first row by its key and writes nothing.
 */
export async function recordOversell(ctx: MutationCtx, row: Oversell) {
  const dedupeKey = `oversold:${row.orderId}:${row.variantId}`;
  const existing = await stockRead(ctx, () => ctx.db.query('stockExceptions').withIndex('by_dedupeKey', q => q.eq('dedupeKey', dedupeKey)).first());
  if (existing) return existing._id;
  reserveWrites(ctx, 1);
  return await ctx.db.insert('stockExceptions', { ...row, kind: 'oversold', status: 'open', dedupeKey });
}
