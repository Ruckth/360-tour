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
 * One order for what a code finds, whoever asks: a printed EAN or UPC number lists its barcode items first, any other
 * code its SKU item first. Both are listed, each once.
 */
export function byCodeOrder<T>(code: string, bySku: readonly T[], byBarcode: readonly T[], id: (item: T) => string): T[] {
  const all = isPrintedNumber(code) ? [...byBarcode, ...bySku] : [...bySku, ...byBarcode];
  return [...new Map(all.map(item => [id(item), item])).values()];
}

/**
 * Every item on sale that a scanned or typed code can mean: the one with that SKU and those with that barcode.
 * `match` is the SKU's variant whatever its status.
 */
export async function activeItemsByCode(ctx: QueryCtx, code: string, barcode = true) {
  const [holders, match] = await Promise.all([barcode ? activeBarcodeHolders(ctx, code) : [], findStockSku(ctx, code)]);
  const product = match?.status === 'active' ? await stockRead(ctx, () => ctx.db.get(match.productId)) : null;
  const sku = match && product?.status === 'active' ? { variant: match, product } : null;
  return { match, sku, holders, all: byCodeOrder(code, sku ? [sku] : [], holders, item => item.variant._id) };
}

/**
 * Active stock items, a page at a time. An exact SKU that is nobody's barcode, and a printed EAN or UPC number that is
 * one, show those items alone. Any other code shows what it finds by SKU or barcode first, then the name search.
 * Balances and Compare branches page items the same way.
 */
export async function activeStockVariants(ctx: QueryCtx, term: string | undefined, options: ReturnType<typeof stockPage>) {
  const found = term ? await activeItemsByCode(ctx, term, looksLikeBarcode(term)) : null;
  const first = found?.all.map(({ variant, product }) => ({ ...variant, productName: product.name, productStatus: product.status })) ?? [];
  if (found && (found.holders.length ? isPrintedNumber(term!) : Boolean(found.sku))) {
    return { page: options.cursor ? [] : first, isDone: true, continueCursor: '' };
  }
  const result = budgetPage(ctx, term
    ? await ctx.db.query('productVariants').withSearchIndex('search_stock', q =>
      q.search('searchText', term).eq('status', 'active').eq('productStatus', 'active')).paginate(options)
    : await ctx.db.query('productVariants').withIndex('by_active_product', q =>
      // Legacy variants sort before the active prefix until search fields are backfilled.
      q.eq('status', 'active').lte('productStatus', 'active')).paginate(options));
  if (!found) return result;
  // Also an exact SKU on an inactive product, which can linger in the search index until its fields are refreshed.
  const listed = new Set([...first.map(variant => variant._id), ...(found.match ? [found.match._id] : [])]);
  const page = result.page.filter(variant => !listed.has(variant._id));
  return { ...result, page: options.cursor ? page : [...first, ...page] };
}
