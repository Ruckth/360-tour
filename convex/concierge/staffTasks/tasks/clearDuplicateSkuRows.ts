import type { Doc } from '../../../_generated/dataModel';
import type { SkuUndo } from '../../../commerce/model';
import { skuVariantName } from '../../../shared/commerce/skuRepair';
import type { CardRow } from '../../../shared/staffTasks';
import { refuseChangedSince } from '../lifecycle';
import type { TaskReadCtx } from '../task';

/** The "Clear a duplicate SKU" task's card rows: structured values only, translated in the browser. */

type Variant = Doc<'productVariants'>;
type Product = Doc<'products'>;

/** The variants a card names, as they are now: the keeper (active) and each variant to clear with its SKU. */
export type Reviewed = { keep: Variant; keepProduct: Product; clear: { variant: Variant & { sku: string }; product: Product }[] };

const variantName = (product: Pick<Product, 'name'>, label: string) => skuVariantName(product.name, label);
const text = (value: string) => ({ type: 'text' as const, text: value });
const sku = (value: string | null) => ({ type: 'sku' as const, sku: value });
export const count = (value: number) => ({ type: 'count' as const, count: value });

/** The forward card: the variant that keeps the SKU and its SKU, then each variant losing it. */
export function previewRows({ keep, keepProduct, clear }: Reviewed): CardRow[] {
  return [
    { label: 'skuKeptBy', value: text(variantName(keepProduct, keep.label)) },
    { label: 'sku', value: sku(keep.sku ?? null) },
    ...clear.flatMap(({ variant, product }): CardRow[] => [
      { label: 'variant', value: text(variantName(product, variant.label)) },
      { label: 'sku', before: sku(variant.sku), value: sku(null) },
    ]),
  ];
}

/** The undo (or redo) card: each variant, its SKU now and the SKU it gets back. */
export async function restoreRows(ctx: TaskReadCtx, undo: SkuUndo): Promise<CardRow[]> {
  const rows: CardRow[] = [];
  for (const { variantId, before: { sku: back } } of undo.variants) {
    const variant = await ctx.db.get(variantId);
    const product = variant && await ctx.db.get(variant.productId);
    if (!variant || !product) refuseChangedSince();
    rows.push({ label: 'variant', value: text(variantName(product, variant.label)) }, { label: 'sku', before: sku(variant.sku ?? null), value: sku(back) });
  }
  return rows;
}

/** A reverse run's result: how many SKUs it put back, or (a redo) cleared again. */
export function reverseRows(undo: SkuUndo): CardRow[] {
  const restored = undo.variants.filter(row => row.before.sku !== null).length;
  return [restored ? { label: 'skusRestored', value: count(restored) } : { label: 'skusCleared', value: count(undo.variants.length) }];
}
