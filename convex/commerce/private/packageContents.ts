import type { Infer } from 'convex/values';
import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { serviceOptions } from '../../shared/serviceOptions';

/** What a package holds, in the words screens show: each part with its service or product's name now. */

type Contents = Doc<'packageVersions'>['contents'];

const part = { contentKey: v.string(), units: v.number() };
export const packagePart = v.union(
  /** `gone`: the services that can't be booked any more at a length of this part. */
  v.object({ kind: v.literal('session'), ...part, serviceIds: v.array(v.id('services')), services: v.array(v.string()), gone: v.array(v.id('services')), durationMins: v.union(v.null(), v.array(v.number())), referenceUnitPrice: v.union(v.null(), v.number()) }),
  v.object({ kind: v.literal('product'), ...part, variantId: v.id('productVariants'), label: v.string(), gone: v.boolean(), referenceUnitPrice: v.union(v.null(), v.number()) }),
  v.object({ kind: v.literal('chooseProduct'), ...part, productId: v.id('products'), label: v.string(), gone: v.boolean(), variants: v.array(v.object({ variantId: v.id('productVariants'), label: v.string() })), referenceUnitPrice: v.union(v.null(), v.number()) }),
  v.object({ kind: v.literal('voucher'), contentKey: v.string(), faceValue: v.number() }),
);
export type PackagePart = Infer<typeof packagePart>;

type Service = Doc<'services'> | null;
type Lengths = readonly number[] | undefined;
const comesIn = (service: Service, durationMins: Lengths) => !!service && (!durationMins || serviceOptions(service).some(option => durationMins.includes(option.durationMin)));
/** Whether guests can book this service now at a length the part covers. */
const bookable = (service: Service, durationMins: Lengths) => service?.status === 'active' && service.currency === 'THB' && comesIn(service, durationMins);

/** Whether a package with this part can't be sold: none of its services can be booked, or its product is no longer for sale. */
export const partGone = (part: PackagePart) => part.kind !== 'voucher' && (part.kind === 'session' ? part.gone.length === part.serviceIds.length : part.gone);

/**
 * What one session of a part is worth alone: its own price, else that of its first service that can be booked now.
 * Null when none can; `price` is null when that price is a range. `sold`: the package is already with the guest.
 */
export async function sessionWorthAlone(content: Extract<Contents[number], { kind: 'session' }>, read: (id: Id<'services'>) => Promise<Service>, sold = false): Promise<{ price: number | null } | null> {
  for (const id of content.serviceIds) {
    const service = await read(id);
    if (!service || !(sold ? comesIn : bookable)(service, content.durationMins)) continue;
    return { price: content.referenceUnitPrice ?? sessionPrice([service], content.durationMins) };
  }
  return null;
}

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
        const rows = await Promise.all(content.serviceIds.map(service));
        const gone = content.serviceIds.filter((_, index) => !bookable(rows[index], content.durationMins));
        const services = rows.map(row => row?.name ?? (rows.length === 1 ? content.label : undefined) ?? 'Service');
        return { kind: 'session', contentKey, units, serviceIds: content.serviceIds, services, gone, durationMins: content.durationMins ?? null, referenceUnitPrice };
      }
      if (content.kind === 'product') {
        const row = await variant(content.variantId), of = row && await product(row.productId);
        return { kind: 'product', contentKey, units, variantId: content.variantId, label: variantName(row), gone: row?.status !== 'active' || of?.status !== 'active', referenceUnitPrice };
      }
      const [of, options] = await Promise.all([product(content.productId), variants(content.productId)]);
      return {
        kind: 'chooseProduct', contentKey, units, productId: content.productId, label: of?.name ?? 'Product', gone: of?.status !== 'active' || !options.length,
        variants: options.map(row => ({ variantId: row._id, label: row.label })), referenceUnitPrice,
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
