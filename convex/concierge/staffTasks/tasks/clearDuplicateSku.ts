import { v } from 'convex/values';
import { staffQuery } from '../../../auth/model';
import {
  canKeepSku, checkSkuRestore, clearDuplicateSku as clearSku, findSkuConflicts, normalizeStockSku, remainingSkuHolders, restoreClearedSku,
  type SkuConflict, type SkuConflictLookup, type SkuUndo,
} from '../../../commerce/model';
import { MAX_SKU_CLEAR } from '../../../shared/commerce/skuRepair';
import { refuse } from '../../../shared/refuse';
import { refuseChangedSince } from '../lifecycle';
import { canRunTask, defineStaffTask, readOnlyCtx, writeOptions, type TaskReadCtx } from '../task';
import type { TaskExpect } from '../validators';
import { count, previewRows, restoreRows, reverseRows, type Reviewed } from './clearDuplicateSkuRows';
import { fromTaskUndo, toTaskUndo } from './clearDuplicateSkuUndo';

/**
 * Ask AI task: clear a SKU that more than one variant shares. One variant keeps it; it is cleared from the others (1–5).
 * The work is commerce's clearDuplicateSku, the same helper the operator command stock:clearConflictingSku runs, here
 * as the owner who confirmed the card, with origin { via: 'askAi', changeId } and ask-ai:<changeId> edit-log keys.
 * Undo puts each SKU back exactly (the duplicate included) while every product and variant it touched is unchanged,
 * and refuses once a variant outside the repair has the SKU. Its undo payload is in clearDuplicateSkuUndo, its card
 * rows in clearDuplicateSkuRows.
 */

const KIND = 'clear_duplicate_sku';
const MAX_TEXT = 100;
const READ_FLAGS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function invalid(): never {
  refuse('invalid_args', `Choose the variant that keeps the SKU and 1 to ${MAX_SKU_CLEAR} other variants to clear.`);
}
function keeperArchived(): never {
  refuse('sku_keeper_archived', 'The variant that keeps the SKU is archived. Choose an active variant to keep it.');
}
function conflictChanged(): never {
  refuse('sku_conflict_changed', 'These variants no longer share this SKU. Look the SKU up again.');
}

// ---------- Forward: what the card shows and Confirm re-checks ----------

const args = v.object({
  sku: v.string(),
  keep_variant_id: v.id('productVariants'),
  clear_variant_ids: v.array(v.id('productVariants')),
});
type Args = typeof args.type;

/**
 * The variants as they are now, refusing unless the keeper is active (variant and product) and each one to clear
 * still shares its SKU (normalized). An archived variant may lose the SKU, but never keeps it.
 */
async function review(ctx: TaskReadCtx, { sku: asked, keep_variant_id: keepId, clear_variant_ids: clearIds }: Args): Promise<Reviewed> {
  if (clearIds.length < 1 || clearIds.length > MAX_SKU_CLEAR || new Set(clearIds).size !== clearIds.length || clearIds.includes(keepId) || asked.length > MAX_TEXT) invalid();
  const keep = await ctx.db.get(keepId);
  const keepProduct = keep && await ctx.db.get(keep.productId);
  if (!keep?.sku || !keepProduct || normalizeStockSku(keep.sku) !== normalizeStockSku(asked)) conflictChanged();
  if (!canKeepSku(keep, keepProduct)) keeperArchived();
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

// ---------- Reverse: put each SKU back ----------

const restoreExpect = (undo: SkuUndo): TaskExpect => Object.fromEntries([
  ...undo.products.map(row => [`product:${row.productId}`, row.revisionAfter]),
  ...undo.variants.map(row => [`variant:${row.variantId}`, row.revisionAfter]),
]);

// ---------- The read tool ----------

/** A conflict's variants as the form and the AI read them: no revisions. */
const conflictRows = (conflict: SkuConflict) => conflict.variants.map(({ variantId, productId, productName, variantLabel, sku, archived }) =>
  ({ variantId, productId, productName, variantLabel, sku, archived }));

/** A conflict as the AI reads it: data only, ids it may pass on, never instructions. */
const conflictForAi = (conflict: SkuConflict) => ({
  sku: conflict.sku,
  more_variants_share_it: conflict.more,
  variants: conflictRows(conflict).map(row => ({ variant_id: row.variantId, product: row.productName, variant: row.variantLabel, sku: row.sku, archived: row.archived })),
});

async function lookUp(ctx: TaskReadCtx, search: { sku?: string; query?: string }): Promise<SkuConflictLookup> {
  const bySku = search.sku?.trim().slice(0, MAX_TEXT);
  const query = search.query?.trim().slice(0, MAX_TEXT);
  if (bySku) {
    const found = await findSkuConflicts(ctx, { sku: bySku });
    if (!found.ready || found.conflicts.length || !query) return found;
  }
  return query ? await findSkuConflicts(ctx, { query }) : { ready: true, conflicts: [] };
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
    async read(ctx, _actor, search) {
      const found = await lookUp(ctx, {
        ...(typeof search.sku === 'string' ? { sku: search.sku } : {}),
        ...(typeof search.query === 'string' ? { query: search.query } : {}),
      });
      return found.ready ? { search_ready: true, conflicts: found.conflicts.map(conflictForAi) } : { search_ready: false, conflicts: [] };
    },
  }],
  async preview(ctx, _actor, request) {
    const reviewed = await review(ctx, request);
    const { keptByCut } = await remainingSkuHolders(ctx, request.sku, {
      keepVariantId: request.keep_variant_id, clearVariantIds: request.clear_variant_ids,
    });
    // Confirm runs preview again. Crossing the undo limit requires a new card and a fresh decision.
    return { rows: previewRows(reviewed), expect: { ...expectOf(reviewed), keptByCut }, irreversible: keptByCut };
  },
  async run(ctx, actor, request, _expect, { changeId }) {
    const reviewed = await review(readOnlyCtx(ctx), request);
    const undo = await clearSku(ctx, actor, {
      keepVariantId: reviewed.keep._id,
      clearVariantIds: reviewed.clear.map(row => row.variant._id),
      expected: reviewed.clear.map(({ variant, product }) => ({ variantId: variant._id, sku: variant.sku, productRevision: product.revision, variantRevision: variant.revision })),
    }, writeOptions(changeId));
    return { result: { rows: [{ label: 'skusCleared', value: count(undo.variants.length) }] }, ...(undo.keptByCut ? {} : { undo: toTaskUndo(undo) }) };
  },
  reverse: {
    async preview(ctx, _actor, stored) {
      const undo = fromTaskUndo(ctx, stored);
      const check = await checkSkuRestore(ctx, undo);
      if (!check.ok) {
        if (check.reason === 'sku_taken') refuse('sku_taken', 'Another variant has this SKU now, so it cannot be put back. Change one of them by hand.');
        if (check.reason === 'search_not_ready') refuse('PRODUCT_SEARCH_NOT_READY', 'Product search is still being prepared. Try again later.');
        if (check.reason === 'too_many_holders') refuse('sku_too_many_holders', 'Too many variants share this SKU to check it safely. Change it on the Products screen.');
        refuseChangedSince();
      }
      return { rows: await restoreRows(ctx, undo), expect: restoreExpect(undo) };
    },
    async run(ctx, actor, stored, _expect, { changeId }) {
      const undo = fromTaskUndo(ctx, stored);
      const redo = await restoreClearedSku(ctx, actor, undo, writeOptions(changeId));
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
    const found = await lookUp(readOnlyCtx(ctx), { sku: term, query: term });
    return { ready: found.ready, conflicts: found.conflicts.map(conflict => ({ sku: conflict.sku, more: conflict.more, variants: conflictRows(conflict) })) };
  },
});
