import { paginationOptsValidator, type PaginationResult } from 'convex/server';
import { v } from 'convex/values';
import type { Id, TableNames } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { staffQuery, type StaffActor } from '../auth/model';
import { readBudget } from '../lib/readBudget';
import { isCredit } from '../shared/commerce/credit';
import type { AdjustmentTarget } from './private/adjustments';
import { assertPageBytes, listGuestCommerceHistory, listStaffCommerceHistory, type CommerceHistoryRow } from './private/history';
import { staffHistoryEntry, type HistoryEntryView } from './private/historyView';
import { adjustmentTarget } from './validators';
import { canReadCheckoutOrder, reachReader } from '../pos/model';

const benefitTarget = v.union(
  v.object({ targetType: v.literal('voucher'), targetId: v.id('vouchers') }),
  v.object({ targetType: v.literal('grant'), targetId: v.id('sessionGrants') }),
);

/** Catalogue and room-rate history belongs to the people who edit future sales (D19). */
const CATALOGUE = new Set<AdjustmentTarget['targetType']>(['product', 'variant', 'package', 'voucherTemplate', 'service', 'property']);

async function get<T extends TableNames>(ctx: QueryCtx, id: Id<T>) {
  const budget = readBudget(ctx);
  budget.range();
  budget.assert();
  const doc = await ctx.db.get(id);
  if (doc) budget.document(doc);
  budget.assert();
  return doc;
}

/**
 * Who may open an item's History. A receipt or room charge follows the receipt rule (a cashier sees
 * today's receipts only); a voucher, package or stock card opens only within the staff member's branch scope,
 * and someone's voucher or package, for staff with their own list, only for a customer they reach.
 */
async function canReadHistory(ctx: QueryCtx, actor: StaffActor, target: AdjustmentTarget) {
  const covers = (branchId: Id<'branches'>) => actor.companyScope || actor.branchIds.includes(branchId);
  switch (target.targetType) {
    case 'settings': return actor.capabilities.operations;
    case 'order': return canReadCheckoutOrder(actor, await get(ctx, target.targetId));
    case 'handover': {
      const handover = await get(ctx, target.targetId);
      return !!handover && canReadCheckoutOrder(actor, await get(ctx, handover.orderId));
    }
    // Prepaid credit's history is the company-scoped Customers timeline only (Phase 4c), never Checkout's.
    case 'voucher': {
      const voucher = await get(ctx, target.targetId);
      return !voucher || !isCredit(voucher) && covers(voucher.branchId) && (!voucher.customerId || await reachReader(ctx, actor).customer(voucher.customerId));
    }
    case 'grant': {
      const grant = await get(ctx, target.targetId);
      return !grant || covers(grant.branchId) && await reachReader(ctx, actor).customer(grant.ownerId);
    }
    case 'stock': {
      const stock = await get(ctx, target.targetId);
      if (!stock || !covers(stock.branchId)) return false;
      const branch = await get(ctx, stock.branchId);
      return branch !== null && branch.state !== 'archived';
    }
    default: return CATALOGUE.has(target.targetType) && actor.capabilities.operations;
  }
}

/** What the guest said to a voucher's or package's change, or to the return of a package passed on to them. */
async function agreementOf(ctx: QueryCtx, row: CommerceHistoryRow) {
  if (!('voucherId' in row || 'grantId' in row)) return;
  if (row.adjustmentId) return (await get(ctx, row.adjustmentId))?.consent?.evidence;
  const [from, id] = row.sourceKey.split(':');
  const returnId = 'grantId' in row && from === 'return' ? ctx.db.normalizeId('orderReturns', id) : null;
  if (!returnId || !('grantId' in row) || (await get(ctx, row.grantId))?.passedOnAt === undefined) return;
  return (await get(ctx, returnId))?.consent;
}

const nothing: PaginationResult<HistoryEntryView> = { page: [], isDone: true, continueCursor: '' };

/** One item's History for staff, newest first, ≤ 20 rows and ≤ 160 KiB a page, from its one stream (D19). */
export const staffPage = staffQuery({
  capability: 'checkout',
  args: { target: adjustmentTarget, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { target, paginationOpts }) => {
    if (!await canReadHistory(ctx, ctx.staff, target)) return nothing;
    const mayRead = ctx.staff.role === 'owner' || ctx.staff.role === 'manager';
    return await listStaffCommerceHistory(ctx, target, paginationOpts, async row => {
      const entry = staffHistoryEntry(row), agreed = mayRead && await agreementOf(ctx, row);
      return agreed && entry.staff ? { ...entry, staff: { ...entry.staff, agreed } } : entry;
    });
  },
});

/**
 * Show guest for a voucher or package (journey 12), shaped here: dated facts and balances only, from
 * the current owner's transfer-in entry onwards, without staff names, notes or full codes.
 */
export const guestPage = staffQuery({
  capability: 'checkout',
  args: { target: benefitTarget, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { target, paginationOpts }) => {
    if (!await canReadHistory(ctx, ctx.staff, target)) return nothing;
    const result = await listGuestCommerceHistory(ctx, target, paginationOpts);
    return assertPageBytes({
      ...result,
      page: result.page.map(({ entryId, recordedAt, fact, before, after }): HistoryEntryView => ({
        entryId, at: recordedAt, fact,
        balance: { unit: target.targetType === 'voucher' ? 'money' : 'sessions', before, after },
      })),
    });
  },
});
