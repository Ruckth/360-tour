import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { stockError, stockRead, stockText } from './stockLedger';

export const normalizeStockSku = (value: string) => value.normalize('NFKC').trim().toLowerCase();
export function stockSearchFields(
  product: Pick<Doc<'products'>, 'name' | 'status'>,
  variant: Pick<Doc<'productVariants'>, 'label' | 'sku' | 'barcode'>,
) {
  const normalizedSku = normalizeStockSku(variant.sku ?? '') || undefined;
  // Include punctuation-free SKU so exact fragments remain searchable after the tokenizer splits hyphens.
  const compactSku = normalizedSku?.replace(/[\p{P}\p{S}\s]/gu, '');
  return {
    productName: product.name, productStatus: product.status, normalizedSku,
    searchText: [product.name, variant.label, normalizedSku, compactSku, variant.barcode].filter(Boolean).join(' '),
  };
}

// Only imported rows that have a SKU but no search key are in this range. SKU-less variants never fill it.
const PENDING_LIMIT = 50;
function requireCompleteSkuRange(pending: Doc<'productVariants'>[]) {
  if (pending.length > PENDING_LIMIT) {
    stockError('PRODUCT_SEARCH_NOT_READY', 'Finish the variant search backfill before searching or assigning SKUs.');
  }
}
export function pendingStockSkus(ctx: QueryCtx) {
  return stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_normalizedSku_and_sku',
    q => q.eq('normalizedSku', undefined).gt('sku', '')).take(PENDING_LIMIT + 1));
}

function indexedStockSkus(ctx: QueryCtx, key: string) {
  return stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_normalizedSku_and_sku',
    q => q.eq('normalizedSku', key)).take(2));
}

function duplicateSku(sku: string, conflict: Doc<'productVariants'>, otherId?: Id<'productVariants'>): never {
  const variants = otherId ? `variants ${otherId} and ${conflict._id}` : `variant ${conflict._id}`;
  return stockError('DUPLICATE_STOCK_SKU', `SKU "${sku}" conflicts with ${variants}. Remove or change the conflicting SKU.`);
}

export async function requireUniqueStockSku(ctx: QueryCtx, sku: string, pending: Doc<'productVariants'>[], variantId?: Id<'productVariants'>) {
  const key = normalizeStockSku(sku);
  const indexed = await indexedStockSkus(ctx, key);
  const conflict = indexed.find(row => row._id !== variantId)
    ?? pending.find(row => row._id !== variantId && normalizeStockSku(row.sku!) === key);
  if (conflict) duplicateSku(sku, conflict, variantId);
  requireCompleteSkuRange(pending);
}

export async function findStockSku(ctx: QueryCtx, term: string) {
  const key = normalizeStockSku(term);
  const [indexed, pending] = await Promise.all([indexedStockSkus(ctx, key), pendingStockSkus(ctx)]);
  requireCompleteSkuRange(pending);
  const matches = indexed.concat(pending.filter(row => normalizeStockSku(row.sku!) === key));
  if (matches.length > 1) duplicateSku(term, matches[1], matches[0]._id);
  return matches[0];
}

export async function refreshStockSearch(ctx: MutationCtx, variant: Doc<'productVariants'>, product: Pick<Doc<'products'>, 'name' | 'status'>, verifySku = false) {
  const fields = stockSearchFields(product, variant);
  if (fields.normalizedSku && (verifySku || fields.normalizedSku !== variant.normalizedSku)) {
    const conflict = (await indexedStockSkus(ctx, fields.normalizedSku)).find(row => row._id !== variant._id);
    if (conflict) duplicateSku(variant.sku!, conflict, variant._id);
  }
  const clearBlankSku = variant.sku !== undefined && fields.normalizedSku === undefined;
  if (!clearBlankSku && variant.searchText === fields.searchText && variant.productName === fields.productName &&
      variant.normalizedSku === fields.normalizedSku && variant.productStatus === fields.productStatus) return false;
  await ctx.db.patch(variant._id, { ...fields, ...(clearBlankSku ? { sku: undefined } : {}) });
  return true;
}

export async function getProductCategory(ctx: MutationCtx, categoryId?: Id<'productCategories'>) {
  if (categoryId) {
    if (!await stockRead(ctx, () => ctx.db.get(categoryId))) stockError('STOCK_CATEGORY_NOT_FOUND', 'This product category no longer exists.');
    return categoryId;
  }
  const general = await stockRead(ctx, () => ctx.db.query('productCategories').withIndex('by_name', q => q.eq('name', 'General')).first());
  return general?._id ?? await ctx.db.insert('productCategories', { name: 'General', sort: 0 });
}

export function stockSearchTerm(value: string | undefined) {
  return stockText(value?.normalize('NFKC'), 'Search', 100);
}
