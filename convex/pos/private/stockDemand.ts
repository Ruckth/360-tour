import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { COMMERCE_LIMITS } from '../../shared/commerce';
import { openHandoversForOrder } from './handoverCustody';

/*
 * How many units of each variant an order takes from branch stock. Payment (prepareCommercePayment),
 * line edits (assertRetailQuantity) and the pay panel count it the same way: standalone product rows,
 * package contents (fixed and chosen variants), and nothing for rows already handed over, which have
 * their own movement, or for paid pickups, whose stock is held separately.
 */

type Line = Doc<'orderLines'>;
type PackageContent = Doc<'packageVersions'>['contents'][number];

/** The row a handover belongs to on this order: a recollection names its new row; a moved handover keeps its line. */
export function handoverLineId(handover: Doc<'handovers'>, order: Doc<'orders'>) {
  return (handover.successorOrderId === order._id ? handover.successorLineId : undefined) ?? handover.lineId;
}

/** The variant a package content takes from stock: the fixed one, or the one chosen for this row. */
export function packageContentVariant(line: Pick<Line, 'saleSnapshot' | 'packageChoices'>, content: PackageContent) {
  if (content.kind === 'product') return content.variantId;
  if (content.kind === 'chooseProduct') return (line.saleSnapshot?.chosenVariants ?? line.packageChoices)?.find(choice => choice.contentKey === content.contentKey)?.variantId;
  return undefined;
}

/** Units per variant over the rows; handed-over rows count nothing. */
export function sumStockDemand<V extends { id: Id<'productVariants'> }>(rows: Array<{ handover?: unknown; parts: Array<{ variant?: V; units: number }> }>) {
  const demand = new Map<Id<'productVariants'>, { variant: V; quantity: number }>();
  for (const { parts, handover } of rows) {
    if (handover) continue;
    for (const { variant, units } of parts) {
      if (!variant) continue;
      demand.set(variant.id, { variant, quantity: units + (demand.get(variant.id)?.quantity ?? 0) });
    }
  }
  return demand;
}

/** The order's stock rows before payment, as payment will count them: each row's variants and units. Bounded by the order's own row caps. */
export async function readOrderStockRows(ctx: QueryCtx, order: Doc<'orders'>, lines: Line[]) {
  const handedOver = new Set((await openHandoversForOrder(ctx, order)).map(handover => handoverLineId(handover, order)));
  const versionIds = [...new Set(lines.flatMap(line =>
    line.kind === 'package' && line.packageVersionId && !handedOver.has(line._id) ? [line.packageVersionId] : []))];
  if (versionIds.length > COMMERCE_LIMITS.sale.packageRows) {
    throw new ConvexError({ code: 'package_limit', message: 'This order has too many packages. Split it into two orders.' });
  }
  const versions = new Map((await Promise.all(versionIds.map(id => ctx.db.get(id)))).flatMap(version => version ? [[version._id, version] as const] : []));
  return lines.map(line => {
    const variant = (id: Id<'productVariants'> | undefined) => id ? { id } : undefined;
    let parts: Array<{ contentKey: string; variant?: { id: Id<'productVariants'> }; units: number }> = [];
    // A pickup's stock is held separately (retailRange); it adds nothing here, as at payment.
    if (line.retailRange) return { line, handover: false, parts };
    if (line.kind === 'product') parts = [{ contentKey: 'product', variant: variant(line.variantId), units: line.qty }];
    else if (line.kind === 'package' && line.packageVersionId) {
      parts = (versions.get(line.packageVersionId)?.contents ?? []).flatMap(content => content.kind === 'product' || content.kind === 'chooseProduct'
        ? [{ contentKey: content.contentKey, variant: variant(packageContentVariant(line, content)), units: content.units }] : []);
    }
    return { line, handover: handedOver.has(line._id), parts };
  });
}

/** The order's stock demand per variant before payment, as payment will count it. */
export async function readOrderStockDemand(ctx: QueryCtx, order: Doc<'orders'>, lines: Line[]) {
  const rows = await readOrderStockRows(ctx, order, lines);
  return new Map([...sumStockDemand(rows)].map(([id, { quantity }]) => [id, quantity]));
}
