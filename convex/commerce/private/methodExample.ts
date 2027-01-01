import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';
import { purchaseValue } from '../../shared/commerce/stock';
import { stockRead } from './stockLedger';

/** Newest deliveries looked at, and lines of each. */
const RECEIPTS_READ = 20;
const LINES_READ = 50;
/** The picture sells this many, so each delivery must have brought at least as many. */
const SOLD = 3;

/** The branch's newest item that came in twice at different prices, older delivery first; `cost` is satang per unit. */
export async function methodExampleReceipts(ctx: QueryCtx, branchId: Id<'branches'>) {
  const receipts = await stockRead(ctx, () => ctx.db.query('supplierReceipts').withIndex('by_branchId_and_createdAt', q =>
    q.eq('branchId', branchId)).order('desc').take(RECEIPTS_READ));
  const newest = new Map<Id<'productVariants'>, { units: number; cost: number; receiptId: Id<'supplierReceipts'> }>();
  for (const receipt of receipts) {
    const lines = await stockRead(ctx, () => ctx.db.query('supplierReceiptLines').withIndex('by_receiptId', q => q.eq('receiptId', receipt._id)).take(LINES_READ));
    for (const line of lines) {
      readBudget(ctx).document(line);
      const units = line.accepted - line.corrected - line.returned;
      if (units < SOLD || line.unitCost === undefined) continue;
      const cost = Math.round(purchaseValue(units, { unitCost: line.unitCost, pack: line.pack }).value / units);
      const later = newest.get(line.variantId);
      if (!later) newest.set(line.variantId, { units, cost, receiptId: receipt._id });
      // Two lines of one receipt came in together: no older and newer price in them.
      else if (later.receiptId !== receipt._id && later.cost !== cost) {
        const { productName, variantLabel } = line.item;
        return { item: productName, label: variantLabel, deliveries: [{ units, cost }, { units: later.units, cost: later.cost }] };
      }
    }
  }
  return null;
}
