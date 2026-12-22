import type { GenericDatabaseReader } from 'convex/server';
import type { DataModel, Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { MAX_SKU_CLEAR } from '../../shared/commerce/skuRepair';
import type { RecordOrigin } from '../../shared/staffTasks';
import { catalogueFields, recordCatalogueEditAs } from './adjustments';
import { loadPendingStockSkus, normalizeStockSku, stockSearchFields } from './stockCatalog';
import { stockError, stockRead } from './stockReads';

/**
 * Duplicate SKU repair: find variants that share one SKU, clear it from all but the one that keeps it, and put
 * cleared SKUs back. Two front doors use it: the operator command stock:clearConflictingSku (as SKU_REPAIR_ACTOR,
 * with its original history keys) and Ask AI's "Clear a duplicate SKU" card (as the owner who confirmed it, with
 * origin { via: 'askAi', changeId } and ask-ai:<changeId> keys). Every write bumps the product and variant
 * revisions through the catalogue edit log, so staff History shows who cleared or restored each SKU. Every read
 * counts against the invocation's read budget (stockRead).
 */

type Reader = { db: GenericDatabaseReader<DataModel> };
type SkuActor = Pick<StaffActor, 'tokenIdentifier' | 'email'>;
type Variant = Doc<'productVariants'>;

/** Variants a lookup shows for one SKU: the variant that keeps it and five to clear. */
const GROUP_SHOW = MAX_SKU_CLEAR + 1;
/** Variants a lookup reads for one SKU: more than it shows, so active ones (that may keep it) come first. */
const GROUP_READ = GROUP_SHOW * 2;
/** Variants a repair records as still having the SKU (SkuUndo.keptBy). Past this many, its Undo refuses (keptByCut). */
const KEPT_READ = 20;
/** A name search reads this many variants, then looks each distinct SKU up. */
const SEARCH_READ = 20;
const SEARCH_SKUS = 8;

export type SkuConflictVariant = {
  variantId: Id<'productVariants'>; productId: Id<'products'>;
  productName: string; variantLabel: string; sku: string;
  /** The variant or its product is archived: it may lose the SKU, but never keep it. */
  archived: boolean;
  variantRevision: number; productRevision: number;
};
/** Variants that share one SKU (compared NFKC, trimmed, case-insensitive). `more`: further variants share it too. */
export type SkuConflict = { sku: string; variants: SkuConflictVariant[]; more: boolean };

/**
 * Variants with a SKU but no search key (loadPendingStockSkus): an import the backfill has not reached. Their SKUs
 * still count, so one lookup reads them once. `ready` is false while more are pending than one read holds: a lookup
 * that must see every holder then says so instead of answering, and the repair (which unblocks that backfill) takes
 * what the read holds.
 */
type Pending = Awaited<ReturnType<typeof loadPendingStockSkus>>;
const get = <T extends 'products' | 'productVariants'>(ctx: Reader, id: Id<T>) => stockRead(ctx, () => ctx.db.get(id));

/** Variants whose SKU normalizes to `key`, at most `limit` of them, the pending ones included. */
async function variantsWithSku(ctx: Reader, key: string, pending: Pending, limit: number): Promise<Variant[]> {
  if (!key) return [];
  const indexed = await stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_normalizedSku_and_sku', q => q.eq('normalizedSku', key)).take(limit));
  return [...indexed, ...pending.rows.filter(row => row.sku !== undefined && normalizeStockSku(row.sku) === key)].slice(0, limit);
}

export function canKeepSku(variant: Pick<Variant, 'status'>, product: Pick<Doc<'products'>, 'status'>) {
  return variant.status === 'active' && product.status === 'active';
}

async function conflictFor(ctx: Reader, key: string, pending: Pending): Promise<SkuConflict | null> {
  const rows = await variantsWithSku(ctx, key, pending, GROUP_READ);
  if (rows.length < 2) return null;
  const products = new Map<Id<'products'>, Doc<'products'> | null>();
  for (const row of rows) if (!products.has(row.productId)) products.set(row.productId, await get(ctx, row.productId));
  const variants = rows.flatMap((row): SkuConflictVariant[] => {
    const product = products.get(row.productId);
    return product && row.sku ? [{
      variantId: row._id, productId: product._id, productName: product.name, variantLabel: row.label, sku: row.sku,
      archived: !canKeepSku(row, product), variantRevision: row.revision, productRevision: product.revision,
    }] : [];
  });
  // Active variants first (only they may keep the SKU), otherwise in index order.
  const shown = [...variants.filter(row => !row.archived), ...variants.filter(row => row.archived)].slice(0, GROUP_SHOW);
  if (shown.length < 2) return null;
  // Name the SKU as one of its variants writes it already tidy (NFKC, no outer spaces), else the first one, trimmed.
  const tidy = shown.find(row => row.sku.normalize('NFKC').trim() === row.sku)?.sku ?? shown[0].sku.trim();
  return { sku: tidy, variants: shown, more: rows.length > shown.length };
}

/**
 * A lookup's answer. `ready: false`: more imported variants wait for the search backfill than one read holds, so a
 * duplicate could hide among them; the lookup answers nothing rather than an incomplete list.
 */
export type SkuConflictLookup = { ready: true; conflicts: SkuConflict[] } | { ready: false; conflicts: [] };

/**
 * Duplicate SKUs: by `sku` (that one SKU, if more than one variant has it), or by `query` (a product or variant name,
 * or part of a SKU: the matching variants' SKUs that more than one variant shares). Reads a bounded number of rows.
 */
export async function findSkuConflicts(ctx: Reader, search: { sku: string } | { query: string }): Promise<SkuConflictLookup> {
  const pending = await loadPendingStockSkus(ctx);
  if (!pending.ready) return { ready: false, conflicts: [] };
  if ('sku' in search) {
    const conflict = await conflictFor(ctx, normalizeStockSku(search.sku), pending);
    return { ready: true, conflicts: conflict ? [conflict] : [] };
  }
  const term = search.query.normalize('NFKC').trim().slice(0, 100);
  if (!term) return { ready: true, conflicts: [] };
  const matches = await stockRead(ctx, () => ctx.db.query('productVariants').withSearchIndex('search_stock', q => q.search('searchText', term)).take(SEARCH_READ));
  const exact = normalizeStockSku(term);
  const keys = [...new Set([exact, ...matches.flatMap(row => (row.sku ? [normalizeStockSku(row.sku)] : []))])].filter(Boolean).slice(0, SEARCH_SKUS);
  const conflicts: SkuConflict[] = [];
  for (const key of keys) {
    const conflict = await conflictFor(ctx, key, pending);
    if (conflict) conflicts.push(conflict);
  }
  return { ready: true, conflicts };
}

/**
 * A variant's SKU and search fields as they were before a write (null when absent). An import the search backfill
 * has not reached has none of the search fields; putting its SKU back leaves it so, for the backfill to index.
 */
export type SkuBefore = {
  sku: string | null; normalizedSku: string | null; searchText: string | null;
  productName: string | null; productStatus: Doc<'products'>['status'] | null;
};

/**
 * What puts a repair back: each variant's SKU and search fields before it and its revision after, the revision of
 * each product the repair bumped, and `keptBy`: the variants that still had the SKU after the clear (the keeper
 * first). They are never written; a SKU may be put back while they have it, which restores the duplicate exactly as
 * it was. `keptByCut`: more variants kept the SKU than keptBy holds, so whether a new one took it can't be told.
 */
export type SkuUndo = {
  keptBy: Id<'productVariants'>[];
  keptByCut: boolean;
  variants: { variantId: Id<'productVariants'>; before: SkuBefore; revisionAfter: number }[];
  products: { productId: Id<'products'>; revisionAfter: number }[];
};

const beforeOf = (variant: Variant): SkuBefore => ({
  sku: variant.sku ?? null, normalizedSku: variant.normalizedSku ?? null, searchText: variant.searchText ?? null,
  productName: variant.productName ?? null, productStatus: variant.productStatus ?? null,
});
/** The fields that put `before` back exactly: absent ones removed. */
const fieldsOf = (before: SkuBefore) => ({
  sku: before.sku ?? undefined, normalizedSku: before.normalizedSku ?? undefined, searchText: before.searchText ?? undefined,
  productName: before.productName ?? undefined, productStatus: before.productStatus ?? undefined,
});

/** One write: clear the variant's SKU (fresh search fields), or put `restore` back exactly. */
type SkuWrite = { variant: Variant; product: Doc<'products'>; restore: SkuBefore | null };

type WriteOptions = { clientKey?: string; origin?: RecordOrigin };
/** The edit-log key for one record: the caller's prefix (ask-ai:<changeId>) and the record, or the log's own default. */
const keyFor = (prefix: string | undefined, target: string) => (prefix ? { clientKey: `${prefix}:${target}` } : {});

/**
 * Clears each variant's SKU with fresh search fields, or puts its SKU and search fields back exactly, bumping each
 * product once first.
 */
async function writeSkus(ctx: MutationCtx, actor: SkuActor, writes: SkuWrite[], { clientKey, origin }: WriteOptions): Promise<Pick<SkuUndo, 'variants' | 'products'>> {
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
  for (const { variant, product, restore } of writes) {
    const fields = restore ? fieldsOf(restore) : { sku: undefined, ...stockSearchFields(product, { ...variant, sku: undefined }) };
    await recordCatalogueEditAs(ctx, actor, { targetType: 'variant', targetId: variant._id }, variant.revision, {
      ...await catalogueFields(variant, { sku: fields.sku }),
      apply: async ({ revisionAfter }) => {
        await ctx.db.patch(variant._id, { ...fields, revision: revisionAfter });
        return [];
      },
    }, { ...keyFor(clientKey, `variant:${variant._id}`), ...(origin ? { origin } : {}) });
    variants.push({ variantId: variant._id, before: beforeOf(variant), revisionAfter: variant.revision + 1 });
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
 * The same bounded read at preview, Confirm and write time. One extra holder tells us when the
 * snapshot would be incomplete and the card must warn that the clear cannot be undone.
 */
export async function remainingSkuHolders(ctx: Reader, sku: string, { keepVariantId, clearVariantIds }: Pick<ClearSkuRequest, 'keepVariantId' | 'clearVariantIds'>) {
  const holders = await variantsWithSku(ctx, normalizeStockSku(sku), await loadPendingStockSkus(ctx), KEPT_READ + clearVariantIds.length + 1);
  const kept = [keepVariantId, ...holders.map(row => row._id).filter(id => id !== keepVariantId && !clearVariantIds.includes(id))];
  return { keptBy: kept.slice(0, KEPT_READ), keptByCut: kept.length > KEPT_READ };
}

/**
 * Clears the SKU from 1–5 variants that share it with `keepVariantId`, once each still has exactly the SKU and
 * revisions the person reviewed. Records each product and variant edit as `actor`. Returns what puts them back,
 * unless `undo: false` (the operator command, which has no Undo, skips reading the variants that kept the SKU).
 */
export async function clearDuplicateSku(ctx: MutationCtx, actor: SkuActor, request: ClearSkuRequest, options: WriteOptions & { undo: false }): Promise<null>;
export async function clearDuplicateSku(ctx: MutationCtx, actor: SkuActor, request: ClearSkuRequest, options?: WriteOptions): Promise<SkuUndo>;
export async function clearDuplicateSku(ctx: MutationCtx, actor: SkuActor, request: ClearSkuRequest, options: WriteOptions & { undo?: false } = {}): Promise<SkuUndo | null> {
  const { keepVariantId, clearVariantIds, expected } = request;
  if (clearVariantIds.length < 1 || clearVariantIds.length > MAX_SKU_CLEAR || new Set(clearVariantIds).size !== clearVariantIds.length) {
    stockError('INVALID_SKU_REPAIR', `Choose 1 to ${MAX_SKU_CLEAR} different variants to clear.`);
  }
  const keep = await get(ctx, keepVariantId);
  const writes: SkuWrite[] = [];
  for (const variantId of clearVariantIds) {
    const variant = await get(ctx, variantId);
    const seen = expected.find(row => row.variantId === variantId);
    if (!variant || !variant.sku || !seen || variant.sku !== seen.sku || !keep?.sku || variantId === keepVariantId ||
        normalizeStockSku(variant.sku) !== normalizeStockSku(keep.sku) || (seen.variantRevision !== undefined && seen.variantRevision !== variant.revision)) {
      stockError('STOCK_SKU_CONFLICT_CHANGED', 'Review both variants and their current SKUs before clearing the duplicate.');
    }
    const product = writes.find(row => row.product._id === variant.productId)?.product ?? await get(ctx, variant.productId);
    if (!product || product.revision !== seen.productRevision) {
      stockError('STALE_STOCK_PRODUCT', 'Review the current product revision before clearing its duplicate SKU.');
    }
    writes.push({ variant, product, restore: null });
  }
  const { undo, ...writeOptions } = options;
  if (undo === false) {
    await writeSkus(ctx, actor, writes, writeOptions);
    return null;
  }
  const remaining = await remainingSkuHolders(ctx, writes[0].variant.sku!, request);
  return { ...remaining, ...await writeSkus(ctx, actor, writes, writeOptions) };
}

/**
 * Why a SKU repair can't be put back now. `changed_since`: a record moved after it, or (clearing again) the variant
 * that kept the SKU no longer has it or is archived; `sku_taken`: another variant has the SKU now;
 * `search_not_ready`: imported variants still wait for the search backfill, so a holder could hide among them;
 * `too_many_holders`: more variants kept the SKU than the repair recorded (keptByCut), so a new one can't be told apart.
 */
export type SkuRestoreRefusal = 'changed_since' | 'sku_taken' | 'search_not_ready' | 'too_many_holders';

/**
 * Whether `undo` can be applied now: every product and variant it touched still has the revision the repair left.
 * Putting a SKU back: no variant outside the repair (the variants it names and those that kept the SKU) has it.
 * Clearing one again (a redo): the variant that kept it (keptBy[0]) still exists, is active with an active product,
 * and still has that SKU, so the clear never leaves the SKU on no variant. Returns the records it would write, or
 * why not. Reads only.
 */
export async function checkSkuRestore(ctx: Reader, undo: SkuUndo): Promise<{ ok: true; writes: SkuWrite[] } | { ok: false; reason: SkuRestoreRefusal }> {
  const restoring = undo.variants.some(row => row.before.sku !== null);
  if (restoring && undo.keptByCut) return { ok: false, reason: 'too_many_holders' };
  const products = new Map<Id<'products'>, Doc<'products'>>();
  for (const { productId, revisionAfter } of undo.products) {
    const product = await get(ctx, productId);
    if (!product || product.revision !== revisionAfter) return { ok: false, reason: 'changed_since' };
    products.set(productId, product);
  }
  let keptKey: string | null = null;
  if (undo.variants.some(row => row.before.sku === null)) {
    const keeper = undo.keptBy[0] ? await get(ctx, undo.keptBy[0]) : null;
    const keeperProduct = keeper && await get(ctx, keeper.productId);
    if (!keeper?.sku || !keeperProduct || !canKeepSku(keeper, keeperProduct)) return { ok: false, reason: 'changed_since' };
    keptKey = normalizeStockSku(keeper.sku);
  }
  const group = new Set<Id<'productVariants'>>([...undo.keptBy, ...undo.variants.map(row => row.variantId)]);
  let pending: Pending | null = null;
  // Each SKU's holders are read once, however many of the repair's variants put it back.
  const taken = new Map<string, boolean>();
  const writes: SkuWrite[] = [];
  for (const { variantId, before, revisionAfter } of undo.variants) {
    const variant = await get(ctx, variantId);
    const product = variant && (products.get(variant.productId) ?? null);
    if (!variant || !product || variant.revision !== revisionAfter) return { ok: false, reason: 'changed_since' };
    if (before.sku === null) {
      if (!variant.sku || normalizeStockSku(variant.sku) !== keptKey) return { ok: false, reason: 'changed_since' };
    } else {
      pending ??= await loadPendingStockSkus(ctx);
      if (!pending.ready) return { ok: false, reason: 'search_not_ready' };
      const key = normalizeStockSku(before.sku);
      if (!taken.has(key)) {
        // One more row than the repair's own variants: any holder outside it shows up.
        const holders = await variantsWithSku(ctx, key, pending, group.size + 1);
        taken.set(key, holders.some(row => !group.has(row._id)));
      }
      if (taken.get(key)) return { ok: false, reason: 'sku_taken' };
    }
    writes.push({ variant, product, restore: before.sku === null ? null : before });
  }
  return { ok: true, writes };
}

/**
 * Puts each SKU in `undo` back exactly, with its search fields as they were (or clears it again, with fresh ones, for
 * a SKU that was none), once checkSkuRestore allows it. Records each edit as `actor` and returns the payload that
 * reverses this one.
 */
export async function restoreClearedSku(ctx: MutationCtx, actor: SkuActor, undo: SkuUndo, options: WriteOptions = {}): Promise<SkuUndo> {
  const check = await checkSkuRestore(ctx, undo);
  if (!check.ok) {
    if (check.reason === 'sku_taken') stockError('DUPLICATE_STOCK_SKU', 'Another variant has this SKU now. Change one of them by hand.');
    if (check.reason === 'search_not_ready') stockError('PRODUCT_SEARCH_NOT_READY', 'Finish the variant search backfill before putting SKUs back.');
    if (check.reason === 'too_many_holders') stockError('DUPLICATE_STOCK_SKU', 'Too many variants share this SKU to check it safely. Change it on the Products screen.');
    stockError('STALE_STOCK_PRODUCT', 'This product or variant changed after its SKU was cleared. Review it before changing the SKU again.');
  }
  return { keptBy: undo.keptBy, keptByCut: undo.keptByCut, ...await writeSkus(ctx, actor, check.writes, options) };
}
