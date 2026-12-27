import type { Infer } from 'convex/values';
import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { serviceOptions } from '../../shared/serviceOptions';

/** What a package holds, in the words screens show: each part with its service or product's name now. */

type Contents = Doc<'packageVersions'>['contents'];

const part = { contentKey: v.string(), units: v.number() };
export const packagePart = v.union(
  v.object({ kind: v.literal('session'), ...part, serviceIds: v.array(v.id('services')), services: v.array(v.string()), durationMins: v.union(v.null(), v.array(v.number())), referenceUnitPrice: v.union(v.null(), v.number()) }),
  v.object({ kind: v.literal('product'), ...part, variantId: v.id('productVariants'), label: v.string(), referenceUnitPrice: v.union(v.null(), v.number()) }),
  v.object({ kind: v.literal('chooseProduct'), ...part, productId: v.id('products'), label: v.string(), variants: v.array(v.object({ variantId: v.id('productVariants'), label: v.string() })), referenceUnitPrice: v.union(v.null(), v.number()) }),
  v.object({ kind: v.literal('voucher'), contentKey: v.string(), faceValue: v.number() }),
);
export type PackagePart = Infer<typeof packagePart>;

/** A product's options a guest may choose from; more than a list holds is far beyond any product. */
const VARIANTS = 50;

/** Reads each service, product and variant once, however many packages name it. */
export function packageReader(ctx: QueryCtx) {
  const once = <K, T>(read: (id: K) => Promise<T>) => {
    const reads = new Map<K, Promise<T>>();
    return (id: K) => {
      let found = reads.get(id);
      if (!found) reads.set(id, (found = read(id)));
      return found;
    };
  };
  const service = once((id: Id<'services'>) => ctx.db.get(id));
  const variant = once((id: Id<'productVariants'>) => ctx.db.get(id));
  const product = once((id: Id<'products'>) => ctx.db.get(id));
  const variants = once(async (id: Id<'products'>) =>
    (await ctx.db.query('productVariants').withIndex('by_productId', q => q.eq('productId', id)).take(VARIANTS)).filter(row => row.status === 'active'));
  const variantName = (row: Doc<'productVariants'> | null, name?: string) => {
    if (!row) return 'Product';
    const productName = name ?? row.productName;
    return !productName || productName === row.label ? row.label : `${productName} · ${row.label}`;
  };
  return {
    service, variant, product, variants, variantName,
    parts: (contents: Contents): Promise<PackagePart[]> => Promise.all(contents.map(async (content): Promise<PackagePart> => {
      if (content.kind === 'voucher') return content;
      const { contentKey, units } = content, referenceUnitPrice = content.referenceUnitPrice ?? null;
      if (content.kind === 'session') {
        const services = await Promise.all(content.serviceIds.map(async id => (await service(id))?.name ?? 'Service'));
        return { kind: 'session', contentKey, units, serviceIds: content.serviceIds, services, durationMins: content.durationMins ?? null, referenceUnitPrice };
      }
      if (content.kind === 'product') {
        return { kind: 'product', contentKey, units, variantId: content.variantId, label: variantName(await variant(content.variantId)), referenceUnitPrice };
      }
      return {
        kind: 'chooseProduct', contentKey, units, productId: content.productId, label: (await product(content.productId))?.name ?? 'Product',
        variants: (await variants(content.productId)).map(row => ({ variantId: row._id, label: row.label })), referenceUnitPrice,
      };
    })),
  };
}

/**
 * What one session is worth alone: the first service that offers a covered length, at that length, as payment values it
 * (pos/private/paymentCommerce). Null when that price is a range, so the package needs a price of its own for it.
 */
export function sessionPrice(services: readonly Doc<'services'>[], durationMins: readonly number[] | undefined): number | null {
  for (const service of services) {
    if (!durationMins) return service.rangedPrice ? null : service.price;
    const shortest = serviceOptions(service).find(option => durationMins.includes(option.durationMin));
    if (!shortest) continue;
    const selected = durationMins.includes(service.durationMin) ? service : shortest;
    return selected.rangedPrice ? null : selected.price;
  }
  return null;
}
