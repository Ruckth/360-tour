import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { barcodeForms, normalizeBarcode } from '../../shared/commerce/barcode';
import { requireStockAccess } from './stockAccess';
import { stockError, stockRead } from './stockLedger';

/** Rows read per lookup, archived ones included: a barcode stays on every retired product that had it. */
const READ = 100;

export async function requireProductEditor(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>) {
  await requireStockAccess(ctx, actor, branchId, 'lead');
  if (!actor.capabilities.operations) stockError('STOCK_CATALOG_FORBIDDEN', 'Product editing requires operations access.');
}

/**
 * Every variant with this barcode, archived ones included. The index finds the tidy values; imported ones with stray
 * spaces are found through the search text, which holds the barcode too.
 */
export async function findVariantsByBarcode(ctx: QueryCtx, value: string): Promise<Doc<'productVariants'>[]> {
  const forms = barcodeForms(value);
  if (!forms[0]) return [];
  const [exact, loose] = await Promise.all([
    Promise.all(forms.map(form => stockRead(ctx, () => ctx.db.query('productVariants')
      .withIndex('by_barcode', q => q.eq('barcode', form)).take(READ)))),
    stockRead(ctx, () => ctx.db.query('productVariants').withSearchIndex('search_stock', q => q.search('searchText', forms.join(' '))).take(READ)),
  ]);
  const found = new Map<Id<'productVariants'>, Doc<'productVariants'>>();
  for (const variant of [...exact.flat(), ...loose.filter(row => forms.includes(normalizeBarcode(row.barcode)))]) {
    found.set(variant._id, variant);
  }
  return [...found.values()];
}

/** The items a scan of this barcode can mean: neither the variant nor its product is archived. */
export async function liveBarcodeHolders(ctx: QueryCtx, value: string) {
  const variants = (await findVariantsByBarcode(ctx, value)).filter(variant => variant.status !== 'archived');
  const holders = await Promise.all(variants.map(async variant => {
    const product = await stockRead(ctx, () => ctx.db.get(variant.productId));
    return product && product.status !== 'archived' ? { variant, product } : null;
  }));
  return holders.filter(holder => holder !== null);
}

/** Of those, the items on sale and in stock lists: a draft product's barcode is kept but not yet found by a scan. */
export async function activeBarcodeHolders(ctx: QueryCtx, value: string) {
  return (await liveBarcodeHolders(ctx, value)).filter(({ variant, product }) => variant.status === 'active' && product.status === 'active');
}

export function duplicateBarcode(barcode: string, item: string): never {
  return stockError('DUPLICATE_STOCK_BARCODE', `Barcode "${barcode}" is already on ${item}.`, { barcode, item });
}

/** Refuses a barcode that another item in use has. `own`: variants checked by the caller, or being changed. */
export async function requireFreeBarcode(ctx: QueryCtx, barcode: string, own: ReadonlySet<Id<'productVariants'>>) {
  const holder = (await liveBarcodeHolders(ctx, barcode)).find(row => !own.has(row.variant._id));
  if (holder) duplicateBarcode(barcode, `${holder.product.name} · ${holder.variant.label}`);
}
