import type { SkuBefore, SkuUndo } from '../../../commerce/model';
import { refuse } from '../../../shared/refuse';
import type { TaskReadCtx } from '../task';
import type { StaffTaskUndo } from '../validators';

/**
 * The "Clear a duplicate SKU" task's undo payload: commerce's SkuUndo as the engine's `fields` targets, and back.
 * Products carry only their revision after; variants their SKU and search fields before (null when absent).
 */

/**
 * Names a variant that kept the SKU (SkuUndo.keptBy, the keeper first). Never written or checked; a SKU may be put
 * back beside it. The keeper's entry carries `cut: true` when more variants kept the SKU than keptBy holds.
 */
const KEEP_TABLE = 'skuKeptBy';
const BEFORE_KEYS = ['sku', 'normalizedSku', 'searchText', 'productName'] as const;
/** The engine's field-by-field undo, the only kind this task writes. */
type FieldsUndo = Extract<StaffTaskUndo, { type: 'fields' }>;

export function toTaskUndo(undo: SkuUndo): FieldsUndo {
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
function beforeOf(before: FieldsUndo['targets'][number]['before']): SkuBefore | null {
  const strings = BEFORE_KEYS.map(key => before[key]);
  if (strings.some(value => value !== null && typeof value !== 'string')) return null;
  const status = before.productStatus;
  if (status !== null && status !== 'active' && status !== 'archived') return null;
  const [sku, normalizedSku, searchText, productName] = strings as (string | null)[];
  return { sku, normalizedSku, searchText, productName, productStatus: status };
}

/** The payload is server-written, so one that doesn't read is a bug: refuse rather than guess. */
function unreadable(): never {
  refuse('not_found', 'This change could not be read.');
}

/** The stored payload back as SkuUndo. */
export function fromTaskUndo(ctx: Pick<TaskReadCtx, 'db'>, undo: StaffTaskUndo): SkuUndo {
  const keptBy: SkuUndo['keptBy'] = [];
  let keptByCut = false;
  const variants: SkuUndo['variants'] = [];
  const products: SkuUndo['products'] = [];
  if (undo.type !== 'fields') unreadable();
  for (const target of undo.targets) {
    if (target.table === 'products') {
      const productId = ctx.db.normalizeId('products', target.id);
      if (!productId) unreadable();
      products.push({ productId, revisionAfter: target.revisionAfter });
    } else if (target.table === KEEP_TABLE) {
      const variantId = ctx.db.normalizeId('productVariants', target.id);
      if (!variantId) unreadable();
      keptBy.push(variantId);
      keptByCut ||= target.before.cut === true;
    } else if (target.table === 'productVariants') {
      const variantId = ctx.db.normalizeId('productVariants', target.id);
      const before = beforeOf(target.before);
      if (!variantId || !before) unreadable();
      variants.push({ variantId, before, revisionAfter: target.revisionAfter });
    }
  }
  if (keptBy.length === 0 || variants.length === 0) unreadable();
  return { keptBy, keptByCut, variants, products };
}
