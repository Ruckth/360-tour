import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';
import { USE_DAYS, type ItemUse } from '../../shared/commerce/reorderUse';
import { stockRead } from './stockLedger';

const DAY = 24 * 60 * 60_000;
/** Movements read for one item: past this a busy item's pace is taken from its newest ones. */
const MOVES_READ = 200;
/** How long without use puts an item on "Not used lately". */
export const IDLE_DAYS = 90;
/** Units leaving because guests bought or used them, and those coming back. A write-off, a count or a transfer isn't use. */
const USE_KINDS: ReadonlySet<Doc<'stockMovements'>['kind']> = new Set(['sale', 'service_use', 'room_bill', 'taken_back', 'return']);

const moves = (ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>) =>
  ctx.db.query('stockMovements').withIndex('by_variantId_and_branchId_and_createdAt', q => q.eq('variantId', variantId).eq('branchId', branchId));

function counted<Row>(ctx: QueryCtx, rows: Row[]) {
  for (const row of rows) readBudget(ctx).document(row);
  return rows;
}

/** What the branch used of an item in the last 30 days, or since its first movement when that is later. */
export async function readItemUse(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>, now: number): Promise<ItemUse> {
  const from = now - USE_DAYS * DAY;
  const [first, read] = await Promise.all([
    stockRead(ctx, () => moves(ctx, branchId, variantId).first()),
    stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_variantId_and_branchId_and_createdAt', q =>
      q.eq('variantId', variantId).eq('branchId', branchId).gte('createdAt', from)).order('desc').take(MOVES_READ)),
  ]);
  const recent = counted(ctx, read);
  if (!first) return { used: 0, days: 0 };
  const busy = recent.length === MOVES_READ;
  const since = busy ? recent[recent.length - 1].createdAt : Math.max(from, first.createdAt);
  const used = recent.reduce((sum, row) => USE_KINDS.has(row.kind) ? sum - row.delta : sum, 0);
  return { used: Math.max(0, used), days: Math.min(USE_DAYS, Math.max(1, Math.round((now - since) / DAY))), ...(busy ? { busy } : {}) };
}

/**
 * Whether an item that is in stock has gone 90 days without use, and when it was last used (null: not in what was
 * read). An item that arrived less than 90 days ago isn't idle yet.
 */
export async function readIdle(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>, now: number): Promise<{ lastUsedAt: number | null } | null> {
  const from = now - IDLE_DAYS * DAY;
  const first = await stockRead(ctx, () => moves(ctx, branchId, variantId).first());
  if (!first || first.createdAt >= from) return null;
  const isUse = (row: Doc<'stockMovements'>) => USE_KINDS.has(row.kind) && row.delta < 0;
  const recent = counted(ctx, await stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_variantId_and_branchId_and_createdAt', q =>
    q.eq('variantId', variantId).eq('branchId', branchId).gte('createdAt', from)).order('desc').take(MOVES_READ)));
  // An item with that many movements in 90 days is not one that lies still.
  if (recent.some(isUse) || recent.length === MOVES_READ) return null;
  const before = counted(ctx, await stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_variantId_and_branchId_and_createdAt', q =>
    q.eq('variantId', variantId).eq('branchId', branchId).lt('createdAt', from)).order('desc').take(50)));
  return { lastUsedAt: before.find(isUse)?.createdAt ?? null };
}
