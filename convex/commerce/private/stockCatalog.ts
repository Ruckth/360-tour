import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { budgetPage } from '../../lib/readBudget';
import { isPrintedNumber, looksLikeBarcode } from '../../shared/commerce/barcode';
import { activeBarcodeHolders } from './stockBarcode';
import { stockError, stockRead, stockText } from './stockLedger';
import type { stockPage } from './stockOperations';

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
export function pendingStockSkus(ctx: Pick<QueryCtx, 'db'>) {
  return stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_normalizedSku_and_sku',
    q => q.eq('normalizedSku', undefined).gt('sku', '')).take(PENDING_LIMIT + 1));
}
/** The pending range as a lookup uses it: the rows one read holds, and whether that is all of them. */
export async function loadPendingStockSkus(ctx: Pick<QueryCtx, 'db'>) {
  const rows = await pendingStockSkus(ctx);
  return { rows: rows.slice(0, PENDING_LIMIT), ready: rows.length <= PENDING_LIMIT };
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

/**
 * Active stock items, a page at a time: the exact SKU match first, else the items with that barcode, else the
 * name/SKU search, else the active catalog. A printed EAN or UPC number is looked up as a barcode before a SKU.
 * Balances and Compare branches page items the same way.
 */
export async function activeStockVariants(ctx: QueryCtx, term: string | undefined, options: ReturnType<typeof stockPage>) {
  const barcodePage = async (code: string) => {
    const holders = await activeBarcodeHolders(ctx, code);
    if (!holders.length) return null;
    const page = options.cursor ? [] : holders.map(({ variant, product }) => ({ ...variant, productName: product.name, productStatus: product.status }));
    return { page, isDone: true, continueCursor: '' };
  };
  const printed = term && isPrintedNumber(term) ? await barcodePage(term) : null;
  if (printed) return printed;
  const match = term ? await findStockSku(ctx, term) : undefined;
  const product = match?.status === 'active' ? await stockRead(ctx, () => ctx.db.get(match.productId)) : null;
  if (match && product?.status === 'active') {
    const page = options.cursor ? [] : [{ ...match, productName: product.name, productStatus: product.status }];
    return { page, isDone: true, continueCursor: '' };
  }
  const coded = !match && term && !isPrintedNumber(term) && looksLikeBarcode(term) ? await barcodePage(term) : null;
  if (coded) return coded;
  const result = budgetPage(ctx, term
    ? await ctx.db.query('productVariants').withSearchIndex('search_stock', q =>
      q.search('searchText', term).eq('status', 'active').eq('productStatus', 'active')).paginate(options)
    : await ctx.db.query('productVariants').withIndex('by_active_product', q =>
      // Legacy variants sort before the active prefix until search fields are backfilled.
      q.eq('status', 'active').lte('productStatus', 'active')).paginate(options));
  // An exact SKU on an inactive product can linger in the search index until its fields are refreshed.
  return match ? { ...result, page: result.page.filter(variant => variant._id !== match._id) } : result;
}
