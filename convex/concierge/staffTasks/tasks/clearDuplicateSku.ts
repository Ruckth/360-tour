import { v } from 'convex/values';
import type { Doc } from '../../../_generated/dataModel';
import { staffQuery, type StaffActor } from '../../../auth/model';
import {
  checkSkuRestore, clearDuplicateSku as clearSku, findSkuConflicts, MAX_SKU_CLEAR, normalizeStockSku, restoreClearedSku,
  type SkuBefore, type SkuConflict, type SkuConflictLookup, type SkuUndo,
} from '../../../commerce/model';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import { refuseChangedSince } from '../lifecycle';
import { canRunTask, defineStaffTask, readOnlyCtx, type TaskReadCtx } from '../task';
import type { StaffTaskUndo, TaskExpect } from '../validators';

/**
 * Ask AI task: clear a SKU that more than one variant shares. One variant keeps it; it is cleared from the others (1–5).
 * The work is commerce's clearDuplicateSku, the same helper the operator command stock:clearConflictingSku runs, here
 * as the owner who confirmed the card, with origin { via: 'askAi', changeId } and ask-ai:<changeId> edit-log keys.
 * Undo puts each SKU back exactly (the duplicate included) while every product and variant it touched is unchanged,
 * and refuses once a variant outside the repair has the SKU.
 */

const KIND = 'clear_duplicate_sku';
const MAX_TEXT = 100;
const READ_FLAGS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

type Variant = Doc<'productVariants'>;
type Product = Doc<'products'>;

/** How a card names a variant: its product, then its own label when it has one of its own. Data, not a sentence. */
const variantName = (product: Pick<Product, 'name'>, label: string) => (label.trim() && label !== product.name ? `${product.name} · ${label}` : product.name);
const text = (value: string) => ({ type: 'text' as const, text: value });
const sku = (value: string | null) => ({ type: 'sku' as const, sku: value });
const count = (value: number) => ({ type: 'count' as const, count: value });

function invalid(): never {
  refuse('invalid_args', `Choose the variant that keeps the SKU and 1 to ${MAX_SKU_CLEAR} other variants to clear.`);
}
function keeperArchived(): never {
  refuse('sku_keeper_archived', 'The variant that keeps the SKU is archived. Choose an active variant to keep it.');
}
function searchNotReady(): never {
  refuse('PRODUCT_SEARCH_NOT_READY', 'Product search is still being prepared. Try again later.');
}
function conflictChanged(): never {
  refuse('sku_conflict_changed', 'These variants no longer share this SKU. Look the SKU up again.');
}

// ---------- The undo payload: SkuUndo as the engine's fields targets ----------

/**
 * Names a variant that kept the SKU (SkuUndo.keptBy, the keeper first). Never written or checked; a SKU may be put
 * back beside it. The keeper's entry carries `cut: true` when more variants kept the SKU than keptBy holds.
 */
const KEEP_TABLE = 'skuKeptBy';
const BEFORE_KEYS = ['sku', 'normalizedSku', 'searchText', 'productName'] as const;

function toTaskUndo(undo: SkuUndo): StaffTaskUndo {
  return {
    type: 'fields',
    targets: [
      ...undo.products.map(row => ({ table: 'products', id: row.productId, revisionAfter: row.revisionAfter, before: {} })),
      ...undo.variants.map(row => ({ table: 'productVariants', id: row.variantId, revisionAfter: row.revisionAfter, before: { ...row.before } })),
      ...undo.keptBy.map((id, index) => ({ table: KEEP_TABLE, id, revisionAfter: 0, before: index === 0 && undo.keptByCut ? { cut: true } : ({} as Record<string, boolean>) })),
    ],
  };
}

/** A stored variant target's before-values, or null when one is missing or of the wrong type. */
function beforeOf(before: StaffTaskUndo['targets'][number]['before']): SkuBefore | null {
  const strings = BEFORE_KEYS.map(key => before[key]);
  if (strings.some(value => value !== null && typeof value !== 'string')) return null;
  const status = before.productStatus;
  if (status !== null && status !== 'active' && status !== 'archived') return null;
  const [sku, normalizedSku, searchText, productName] = strings as (string | null)[];
  return { sku, normalizedSku, searchText, productName, productStatus: status };
}

/** The stored payload back as SkuUndo. It is server-written, so a malformed one is a bug: refuse rather than guess. */
function fromTaskUndo(ctx: Pick<TaskReadCtx, 'db'>, undo: StaffTaskUndo): SkuUndo {
  const keptBy: SkuUndo['keptBy'] = [];
  let keptByCut = false;
  const variants: SkuUndo['variants'] = [];
  const products: SkuUndo['products'] = [];
  for (const target of undo.targets) {
    if (target.table === 'products') {
      const productId = ctx.db.normalizeId('products', target.id);
      if (!productId) refuse('not_found', 'This change could not be read.');
      products.push({ productId, revisionAfter: target.revisionAfter });
    } else if (target.table === KEEP_TABLE) {
      const variantId = ctx.db.normalizeId('productVariants', target.id);
      if (!variantId) refuse('not_found', 'This change could not be read.');
      keptBy.push(variantId);
      keptByCut ||= target.before.cut === true;
    } else if (target.table === 'productVariants') {
      const variantId = ctx.db.normalizeId('productVariants', target.id);
      const before = beforeOf(target.before);
      if (!variantId || !before) refuse('not_found', 'This change could not be read.');
      variants.push({ variantId, before, revisionAfter: target.revisionAfter });
    }
  }
  if (keptBy.length === 0 || variants.length === 0) refuse('not_found', 'This change could not be read.');
  return { keptBy, keptByCut, variants, products };
}

// ---------- Forward: what the card shows and Confirm re-checks ----------

const args = v.object({
  sku: v.string(),
  keep_variant_id: v.id('productVariants'),
  clear_variant_ids: v.array(v.id('productVariants')),
});
type Args = typeof args.type;

type Reviewed = { keep: Variant; keepProduct: Product; clear: { variant: Variant & { sku: string }; product: Product }[] };

/**
 * The variants as they are now, refusing unless the keeper is active (variant and product) and each one to clear
 * still shares its SKU (normalized). An archived variant may lose the SKU, but never keeps it.
 */
async function review(ctx: TaskReadCtx, { sku: asked, keep_variant_id: keepId, clear_variant_ids: clearIds }: Args): Promise<Reviewed> {
  if (clearIds.length < 1 || clearIds.length > MAX_SKU_CLEAR || new Set(clearIds).size !== clearIds.length || clearIds.includes(keepId) || asked.length > MAX_TEXT) invalid();
  const keep = await ctx.db.get(keepId);
  const keepProduct = keep && await ctx.db.get(keep.productId);
  if (!keep?.sku || !keepProduct || normalizeStockSku(keep.sku) !== normalizeStockSku(asked)) conflictChanged();
  if (keep.status !== 'active' || keepProduct.status !== 'active') keeperArchived();
  const clear: Reviewed['clear'] = [];
  for (const id of clearIds) {
    const variant = await ctx.db.get(id);
    const product = variant && await ctx.db.get(variant.productId);
    if (!variant?.sku || !product || normalizeStockSku(variant.sku) !== normalizeStockSku(keep.sku)) conflictChanged();
    clear.push({ variant: { ...variant, sku: variant.sku }, product });
  }
  return { keep, keepProduct, clear };
}

/**
 * What Confirm compares: the keeper's SKU, status and revision and its product's status and revision, and each
 * cleared variant's exact SKU and revision and its product's revision.
 */
function expectOf({ keep, keepProduct, clear }: Reviewed): TaskExpect {
  const expect: TaskExpect = {
    keep: keep._id, keepSku: keep.sku ?? null, keepStatus: keep.status, keepRevision: keep.revision,
    keepProductStatus: keepProduct.status, keepProductRevision: keepProduct.revision,
  };
  for (const { variant, product } of clear) {
    expect[`sku:${variant._id}`] = variant.sku;
    expect[`variant:${variant._id}`] = variant.revision;
    expect[`product:${product._id}`] = product.revision;
  }
  return expect;
}

function previewRows({ keep, keepProduct, clear }: Reviewed): CardRow[] {
  return [
    { label: 'skuKeptBy', value: text(variantName(keepProduct, keep.label)) },
    { label: 'sku', value: sku(keep.sku ?? null) },
    ...clear.flatMap(({ variant, product }): CardRow[] => [
      { label: 'variant', value: text(variantName(product, variant.label)) },
      { label: 'sku', before: sku(variant.sku), value: sku(null) },
    ]),
  ];
}

// ---------- Reverse: put each SKU back ----------

async function restoreRows(ctx: TaskReadCtx, undo: SkuUndo): Promise<CardRow[]> {
  const rows: CardRow[] = [];
  for (const { variantId, before: { sku: back } } of undo.variants) {
    const variant = await ctx.db.get(variantId);
    const product = variant && await ctx.db.get(variant.productId);
    if (!variant || !product) refuseChangedSince();
    rows.push({ label: 'variant', value: text(variantName(product, variant.label)) }, { label: 'sku', before: sku(variant.sku ?? null), value: sku(back) });
  }
  return rows;
}

const restoreExpect = (undo: SkuUndo): TaskExpect => Object.fromEntries([
  ...undo.products.map(row => [`product:${row.productId}`, row.revisionAfter]),
  ...undo.variants.map(row => [`variant:${row.variantId}`, row.revisionAfter]),
]);

/** A reverse run's result: how many SKUs it put back, or (a redo) cleared again. */
const reverseRows = (undo: SkuUndo): CardRow[] => {
  const restored = undo.variants.filter(row => row.before.sku !== null).length;
  return [restored ? { label: 'skusRestored', value: count(restored) } : { label: 'skusCleared', value: count(undo.variants.length) }];
};

// ---------- The read tool ----------

/** A conflict as the AI reads it: data only, ids it may pass on, never instructions. */
const conflictForAi = (conflict: SkuConflict) => ({
  sku: conflict.sku,
  more_variants_share_it: conflict.more,
  variants: conflict.variants.map(row => ({
    variant_id: row.variantId, product: row.productName, variant: row.variantLabel, sku: row.sku,
    archived: row.variantStatus !== 'active' || row.productStatus !== 'active',
  })),
});

async function lookUp(ctx: TaskReadCtx, actor: StaffActor, search: { sku?: string; query?: string }): Promise<SkuConflictLookup> {
  const bySku = search.sku?.trim().slice(0, MAX_TEXT);
  const query = search.query?.trim().slice(0, MAX_TEXT);
  if (bySku) {
    const found = await findSkuConflicts(ctx, actor, { sku: bySku });
    if (!found.ready || found.conflicts.length || !query) return found;
  }
  return query ? await findSkuConflicts(ctx, actor, { query }) : { ready: true, conflicts: [] };
}

export const clearDuplicateSku = defineStaffTask({
  kind: KIND,
  op: 'update',
  capability: 'operations',
  // Owners only, like the Ask AI page: a manager with operations access edits products on the Products screen.
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: `Clear a SKU (stock code) that more than one product variant shares: one variant keeps it and it is removed from up to ${MAX_SKU_CLEAR} others. Look the variants up with find_sku_conflicts first. The variant that keeps the SKU must be active (archived: false). If the owner has not said which variant keeps the SKU, ask them.`,
  notFor: 'Only removes a SKU that another variant also has; it never gives a variant a new or different SKU.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      sku: { type: 'string', description: 'The shared SKU, as find_sku_conflicts returned it.' },
      keep_variant_id: { type: 'string', description: 'The variant that keeps the SKU (a variant_id from find_sku_conflicts whose archived is false).' },
      clear_variant_ids: {
        type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_SKU_CLEAR,
        description: 'The other variants to clear the SKU from (variant_id values from find_sku_conflicts).',
      },
    },
    required: ['sku', 'keep_variant_id', 'clear_variant_ids'],
    additionalProperties: false,
  },
  readTools: [{
    name: 'find_sku_conflicts',
    description: 'Finds variants that share a SKU: by sku (that exact SKU), or by query (a product or variant name, or part of a SKU). Returns each shared SKU with its variants: variant_id, product, variant, sku and archived. An empty list means no duplicate was found. search_ready false means the product search is still being prepared: tell the owner to try again later.',
    annotations: READ_FLAGS,
    args: v.object({ sku: v.optional(v.string()), query: v.optional(v.string()) }),
    toolParameters: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'A SKU, when the owner named one.' },
        query: { type: 'string', description: 'A product or variant name, when the owner did not name a SKU.' },
      },
      required: [],
      additionalProperties: false,
    },
    async read(ctx, actor, search) {
      const found = await lookUp(ctx, actor, {
        ...(typeof search.sku === 'string' ? { sku: search.sku } : {}),
        ...(typeof search.query === 'string' ? { query: search.query } : {}),
      });
      return found.ready ? { search_ready: true, conflicts: found.conflicts.map(conflictForAi) } : { search_ready: false, conflicts: [] };
    },
  }],
  async preview(ctx, _actor, request) {
    const reviewed = await review(ctx, request);
    return { rows: previewRows(reviewed), expect: expectOf(reviewed) };
  },
  async recheck(ctx, _actor, request) {
    return expectOf(await review(ctx, request));
  },
  async run(ctx, actor, request, _expect, { changeId }) {
    const reviewed = await review(readOnlyCtx(ctx), request);
    const undo = await clearSku(ctx, actor, {
      keepVariantId: reviewed.keep._id,
      clearVariantIds: reviewed.clear.map(row => row.variant._id),
      expected: reviewed.clear.map(({ variant, product }) => ({ variantId: variant._id, sku: variant.sku, productRevision: product.revision, variantRevision: variant.revision })),
    }, { clientKey: `ask-ai:${changeId}`, origin: { via: 'askAi', changeId } });
    return { result: { rows: [{ label: 'skusCleared', value: count(undo.variants.length) }] }, undo: toTaskUndo(undo) };
  },
  reverse: {
    async preview(ctx, _actor, stored) {
      const undo = fromTaskUndo(ctx, stored);
      const check = await checkSkuRestore(ctx, undo);
      if (!check.ok) {
        if (check.reason === 'sku_taken') refuse('sku_taken', 'Another variant has this SKU now, so it cannot be put back. Change one of them by hand.');
        if (check.reason === 'search_not_ready') searchNotReady();
        if (check.reason === 'too_many_holders') refuse('sku_too_many_holders', 'Too many variants share this SKU to check it safely. Change it on the Products screen.');
        refuseChangedSince();
      }
      return { rows: await restoreRows(ctx, undo), expect: restoreExpect(undo) };
    },
    async run(ctx, actor, stored, _expect, { changeId }) {
      const undo = fromTaskUndo(ctx, stored);
      const redo = await restoreClearedSku(ctx, actor, undo, { clientKey: `ask-ai:${changeId}`, origin: { via: 'askAi', changeId } });
      return { result: { rows: reverseRows(undo) }, undo: toTaskUndo(redo) };
    },
  },
});

const conflictValidator = v.object({
  sku: v.string(),
  more: v.boolean(),
  variants: v.array(v.object({
    variantId: v.id('productVariants'), productId: v.id('products'),
    productName: v.string(), variantLabel: v.string(), sku: v.string(), archived: v.boolean(),
  })),
});

/**
 * The Tasks menu form's lookup (ClearDuplicateSkuForm): the duplicates of a typed SKU, or of the SKUs of variants
 * whose name matches. The same reads the AI's find_sku_conflicts makes, for a person who may prepare the task.
 * `ready: false` while imported variants wait for the search backfill: the form says so instead of a list.
 */
export const findConflicts = staffQuery({
  capability: 'operations',
  args: { search: v.string() },
  returns: v.object({ ready: v.boolean(), conflicts: v.array(conflictValidator) }),
  handler: async (ctx, { search }) => {
    if (!canRunTask(clearDuplicateSku, ctx.staff)) refuse('not_authorized', 'You do not have access to this task.');
    const term = search.trim().slice(0, MAX_TEXT);
    if (!term) return { ready: true, conflicts: [] };
    const found = await lookUp(readOnlyCtx(ctx), ctx.staff, { sku: term, query: term });
    return { ready: found.ready, conflicts: found.conflicts.map(conflict => ({
      sku: conflict.sku, more: conflict.more,
      variants: conflict.variants.map(row => ({
        variantId: row.variantId, productId: row.productId, productName: row.productName, variantLabel: row.variantLabel, sku: row.sku,
        archived: row.variantStatus !== 'active' || row.productStatus !== 'active',
      })),
    })) };
  },
});
