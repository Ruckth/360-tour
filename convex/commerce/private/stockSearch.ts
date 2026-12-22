import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { readStockAccess } from './stockAccess';
import { stockSearchTerm } from './stockCatalog';
import { readIncomingUnits, readStockLevel, stockRead } from './stockLedger';

const SEARCH_ITEMS = 5;

export async function searchStockItems(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>, search: string) {
  const access = await readStockAccess(ctx, staff, branchId);
  if (!access.read) return [];
  const term = stockSearchTerm(search);
  if (!term) return [];
  const variants = await stockRead(ctx, () => ctx.db.query('productVariants').withSearchIndex('search_stock', q =>
    q.search('searchText', term).eq('status', 'active').eq('productStatus', 'active')).take(SEARCH_ITEMS));
  return Promise.all(variants.map(async variant => {
    const [level, onOrder] = await Promise.all([
      readStockLevel(ctx, branchId, variant._id), readIncomingUnits(ctx, branchId, variant._id),
    ]);
    return {
      variantId: variant._id, productName: variant.productName ?? variant.label, label: variant.label,
      sku: variant.sku ?? null, onHand: level?.onHand ?? 0, onOrder,
    };
  }));
}
