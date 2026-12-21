import type { GenericDatabaseReader } from 'convex/server';
import type { DataModel, Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import type { RecordOrigin } from '../../shared/staffTasks';
import { catalogueFields, recordCatalogueEditAs } from './adjustments';
import { normalizeStockSku, stockSearchFields } from './stockCatalog';
import { stockError } from './stockReads';

/**
 * Duplicate SKU repair: find variants that share one SKU, clear it from all but the one that keeps it, and put
 * cleared SKUs back. Two front doors use it: the operator command stock:clearConflictingSku (as SKU_REPAIR_ACTOR,
 * with its original history keys) and Ask AI's "Clear a duplicate SKU" card (as the owner who confirmed it, with
 * origin { via: 'askAi', changeId } and ask-ai:<changeId> keys). Every write bumps the product and variant
 * revisions through the catalogue edit log, so staff History shows who cleared or restored each SKU.
 */

type Reader = { db: GenericDatabaseReader<DataModel> };
type SkuActor = Pick<StaffActor, 'tokenIdentifier' | 'email'>;
type Variant = Doc<'productVariants'>;

/** Ask AI clears a SKU from at most this many variants at once. */
export const MAX_SKU_CLEAR = 5;
/** Variants read for one SKU: the variant that keeps it, five to clear, and one more to know there are more. */
const GROUP_READ = MAX_SKU_CLEAR + 2;
/** Imported rows that have a SKU but no search key yet (as stockCatalog's pending range). */
const PENDING_LIMIT = 50;
/** A name search reads this many variants, then looks each distinct SKU up. */
const SEARCH_READ = 20;
const SEARCH_SKUS = 8;

export type SkuConflictVariant = {
  variantId: Id<'productVariants'>; productId: Id<'products'>;
  productName: string; variantLabel: string; sku: string;
  variantStatus: Variant['status']; productStatus: Doc<'products'>['status'];
  variantRevision: number; productRevision: number;
};
/** Variants that share one SKU (compared NFKC, trimmed, case-insensitive). `more`: further variants share it too. */
export type SkuConflict = { sku: string; variants: SkuConflictVariant[]; more: boolean };

/**
 * Variants with a SKU but no search key: an import the backfill has not reached. Their SKUs still count, so a lookup
 * that must see every holder refuses while more are pending than one read holds; `partial` takes what one read holds.
 */
async function pendingSkus(ctx: Reader, partial: boolean) {
  const rows = await ctx.db.query('productVariants').withIndex('by_normalizedSku_and_sku', q => q.eq('normalizedSku', undefined).gt('sku', '')).take(PENDING_LIMIT + 1);
  if (rows.length > PENDING_LIMIT && !partial) stockError('PRODUCT_SEARCH_NOT_READY', 'Finish the variant search backfill before searching or assigning SKUs.');
  return rows.slice(0, PENDING_LIMIT);
}

/** Every variant whose SKU normalizes to `key`, at most GROUP_READ of them. */
async function variantsWithSku(ctx: Reader, key: string, partial = false): Promise<Variant[]> {
  if (!key) return [];
  const [indexed, pending] = await Promise.all([
    ctx.db.query('productVariants').withIndex('by_normalizedSku_and_sku', q => q.eq('normalizedSku', key)).take(GROUP_READ),
    pendingSkus(ctx, partial),
  ]);
  return [...indexed, ...pending.filter(row => row.sku !== undefined && normalizeStockSku(row.sku) === key)].slice(0, GROUP_READ);
}

async function conflictFor(ctx: Reader, key: string): Promise<SkuConflict | null> {
  const rows = await variantsWithSku(ctx, key);
  if (rows.length < 2) return null;
  const products = new Map<Id<'products'>, Doc<'products'> | null>();
  for (const row of rows) if (!products.has(row.productId)) products.set(row.productId, await ctx.db.get(row.productId));
  const variants = rows.flatMap((row): SkuConflictVariant[] => {
    const product = products.get(row.productId);
    return product && row.sku ? [{
      variantId: row._id, productId: product._id, productName: product.name, variantLabel: row.label, sku: row.sku,
      variantStatus: row.status, productStatus: product.status, variantRevision: row.revision, productRevision: product.revision,
    }] : [];
  });
  const shown = variants.slice(0, MAX_SKU_CLEAR + 1);
  if (shown.length < 2) return null;
  // Name the SKU as one of its variants writes it already tidy (NFKC, no outer spaces), else the first one, trimmed.
  const tidy = shown.find(row => row.sku.normalize('NFKC').trim() === row.sku)?.sku ?? shown[0].sku.trim();
  return { sku: tidy, variants: shown, more: rows.length > shown.length };
}

/**
 * Duplicate SKUs: by `sku` (that one SKU, if more than one variant has it), or by `query` (a product or variant name,
 * or part of a SKU: the matching variants' SKUs that more than one variant shares). Reads a bounded number of rows.
 */
export async function findSkuConflicts(ctx: Reader, _actor: SkuActor, search: { sku: string } | { query: string }): Promise<SkuConflict[]> {
  if ('sku' in search) {
    const conflict = await conflictFor(ctx, normalizeStockSku(search.sku));
    return conflict ? [conflict] : [];
  }
  const term = search.query.normalize('NFKC').trim().slice(0, 100);
  if (!term) return [];
  const matches = await ctx.db.query('productVariants').withSearchIndex('search_stock', q => q.search('searchText', term)).take(SEARCH_READ);
  const exact = normalizeStockSku(term);
  const keys = [...new Set([exact, ...matches.flatMap(row => (row.sku ? [normalizeStockSku(row.sku)] : []))])].filter(Boolean).slice(0, SEARCH_SKUS);
  const conflicts: SkuConflict[] = [];
  for (const key of keys) {
    const conflict = await conflictFor(ctx, key);
    if (conflict) conflicts.push(conflict);
  }
  return conflicts;
}

/**
 * What puts a repair back: each variant's SKU before it (null when it had none) and its revision after, the
 * revision of each product the repair bumped, and `keptBy`: the variants that still had the SKU after the clear
 * (the keeper first). They are never written; a SKU may be put back while they have it, which restores the
 * duplicate exactly as it was.
 */
export type SkuUndo = {
  keptBy: Id<'productVariants'>[];
  variants: { variantId: Id<'productVariants'>; sku: string | null; revisionAfter: number }[];
  products: { productId: Id<'products'>; revisionAfter: number }[];
};

type WriteOptions = { clientKey?: string; origin?: RecordOrigin };
/** The edit-log key for one record: the caller's prefix (ask-ai:<changeId>) and the record, or the log's own default. */
const keyFor = (prefix: string | undefined, target: string) => (prefix ? { clientKey: `${prefix}:${target}` } : {});

/** Sets each variant's SKU (undefined clears it) with fresh search fields, bumping each product once first. */
async function writeSkus(ctx: MutationCtx, actor: SkuActor, writes: { variant: Variant; product: Doc<'products'>; sku: string | undefined }[],
  { clientKey, origin }: WriteOptions): Promise<Pick<SkuUndo, 'variants' | 'products'>> {
  const products: SkuUndo['products'] = [];
  const bumped = new Map<Id<'products'>, Doc<'products'>>();
  for (const { product } of writes) {
    if (bumped.has(product._id)) continue;
    const revisionAfter = product.revision + 1;
    await recordCatalogueEditAs(ctx, actor, { targetType: 'product', targetId: product._id }, product.revision, {
      before: {}, after: {},
      apply: async ({ revisionAfter: next }) => {
        await ctx.db.patch(product._id, { revision: next });
        return [];
      },
    }, { ...keyFor(clientKey, `product:${product._id}`), ...(origin ? { origin } : {}) });
    bumped.set(product._id, { ...product, revision: revisionAfter });
    products.push({ productId: product._id, revisionAfter });
  }
  const variants: SkuUndo['variants'] = [];
  for (const { variant, product, sku } of writes) {
    await recordCatalogueEditAs(ctx, actor, { targetType: 'variant', targetId: variant._id }, variant.revision, {
      ...await catalogueFields(variant, { sku }),
      apply: async ({ revisionAfter }) => {
        await ctx.db.patch(variant._id, { sku, ...stockSearchFields(product, { ...variant, sku }), revision: revisionAfter });
        return [];
      },
    }, { ...keyFor(clientKey, `variant:${variant._id}`), ...(origin ? { origin } : {}) });
    variants.push({ variantId: variant._id, sku: variant.sku ?? null, revisionAfter: variant.revision + 1 });
  }
  return { variants, products };
}

export type ClearSkuRequest = {
  keepVariantId: Id<'productVariants'>;
  clearVariantIds: Id<'productVariants'>[];
  /** What the person reviewed, per variant to clear: its SKU exactly, its product's revision and, optionally, its own. */
  expected: { variantId: Id<'productVariants'>; sku: string; productRevision: number; variantRevision?: number }[];
};

/**
 * Clears the SKU from 1–5 variants that share it with `keepVariantId`, once each still has exactly the SKU and
 * revisions the person reviewed. Records each product and variant edit as `actor`. Returns what puts them back.
 */
export async function clearDuplicateSku(ctx: MutationCtx, actor: SkuActor, request: ClearSkuRequest, options: WriteOptions = {}): Promise<SkuUndo> {
  const { keepVariantId, clearVariantIds, expected } = request;
  if (clearVariantIds.length < 1 || clearVariantIds.length > MAX_SKU_CLEAR || new Set(clearVariantIds).size !== clearVariantIds.length) {
    stockError('INVALID_SKU_REPAIR', `Choose 1 to ${MAX_SKU_CLEAR} different variants to clear.`);
  }
  const keep = await ctx.db.get(keepVariantId);
  const writes: { variant: Variant; product: Doc<'products'>; sku: undefined }[] = [];
  for (const variantId of clearVariantIds) {
    const variant = await ctx.db.get(variantId);
    const seen = expected.find(row => row.variantId === variantId);
    if (!variant || !variant.sku || !seen || variant.sku !== seen.sku || !keep?.sku || variantId === keepVariantId ||
        normalizeStockSku(variant.sku) !== normalizeStockSku(keep.sku) || (seen.variantRevision !== undefined && seen.variantRevision !== variant.revision)) {
      stockError('STOCK_SKU_CONFLICT_CHANGED', 'Review both variants and their current SKUs before clearing the duplicate.');
    }
    const product = writes.find(row => row.product._id === variant.productId)?.product ?? await ctx.db.get(variant.productId);
    if (!product || product.revision !== seen.productRevision) {
      stockError('STALE_STOCK_PRODUCT', 'Review the current product revision before clearing its duplicate SKU.');
    }
    writes.push({ variant, product, sku: undefined });
  }
  // The repair also unblocks an import's backfill (stock:clearConflictingSku), so it never waits for that backfill here.
  const others = keep?.sku ? (await variantsWithSku(ctx, normalizeStockSku(keep.sku), true)).map(row => row._id) : [];
  const keptBy = [keepVariantId, ...others.filter(id => id !== keepVariantId && !clearVariantIds.includes(id))];
  return { keptBy, ...await writeSkus(ctx, actor, writes, options) };
}

/** Why a SKU repair can't be put back now. `changed_since`: a record moved after it; `sku_taken`: another variant has the SKU now. */
export type SkuRestoreRefusal = 'changed_since' | 'sku_taken';

/**
 * Whether `undo` can be applied now: every product and variant it touched still has the revision the repair left,
 * and no variant outside the repair (the variants it names and those that kept the SKU) has a SKU it puts back.
 * Returns the records it would write, or why not. Reads only.
 */
export async function checkSkuRestore(ctx: Reader, undo: SkuUndo):
  Promise<{ ok: true; writes: { variant: Variant; product: Doc<'products'>; sku: string | undefined }[] } | { ok: false; reason: SkuRestoreRefusal }> {
  const products = new Map<Id<'products'>, Doc<'products'>>();
  for (const { productId, revisionAfter } of undo.products) {
    const product = await ctx.db.get(productId);
    if (!product || product.revision !== revisionAfter) return { ok: false, reason: 'changed_since' };
    products.set(productId, product);
  }
  const group = new Set<Id<'productVariants'>>([...undo.keptBy, ...undo.variants.map(row => row.variantId)]);
  const writes: { variant: Variant; product: Doc<'products'>; sku: string | undefined }[] = [];
  for (const { variantId, sku, revisionAfter } of undo.variants) {
    const variant = await ctx.db.get(variantId);
    const product = variant && (products.get(variant.productId) ?? null);
    if (!variant || !product || variant.revision !== revisionAfter) return { ok: false, reason: 'changed_since' };
    if (sku !== null && (await variantsWithSku(ctx, normalizeStockSku(sku))).some(row => !group.has(row._id))) return { ok: false, reason: 'sku_taken' };
    writes.push({ variant, product, sku: sku ?? undefined });
  }
  return { ok: true, writes };
}

/**
 * Puts each SKU in `undo` back exactly (or clears it again, for a SKU that was none), with fresh search fields, once
 * checkSkuRestore allows it. Records each edit as `actor` and returns the payload that reverses this one.
 */
export async function restoreClearedSku(ctx: MutationCtx, actor: SkuActor, undo: SkuUndo, options: WriteOptions = {}): Promise<SkuUndo> {
  const check = await checkSkuRestore(ctx, undo);
  if (!check.ok) {
    if (check.reason === 'sku_taken') stockError('DUPLICATE_STOCK_SKU', 'Another variant has this SKU now. Change one of them by hand.');
    stockError('STALE_STOCK_PRODUCT', 'This product or variant changed after its SKU was cleared. Review it before changing the SKU again.');
  }
  return { keptBy: undo.keptBy, ...await writeSkus(ctx, actor, check.writes, options) };
}
