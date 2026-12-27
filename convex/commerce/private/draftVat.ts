import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { draftExemptVariants, readOrderProjection, type DraftVat, type PackageVat } from '../../pos/model';
import { packageContentVariant, packageRules, packageShares, type PackageContent } from '../../shared/commerce';
import { isExemptSaleContent, lineNet, linePrice } from '../../shared/orderMath';
import { sessionWorthAlone } from './packageContents';
import { readCommerceSettings } from './readSettings';

/**
 * The VAT an open bill can't read off its rows: products without VAT, and packages, whose VAT follows from their split
 * and from when it counts. Payment does the same sum (packageShares), so the bill, the guest's display, an invoice and
 * the receipt name one figure. A package payment would refuse as it stands has none yet.
 */
export async function draftVat(ctx: QueryCtx, lines: readonly Doc<'orderLines'>[]): Promise<DraftVat> {
  const rows = lines.filter(line => line.kind === 'package' && !line.saleSnapshot);
  const [exemptVariants, settings] = await Promise.all([draftExemptVariants(ctx, lines), rows.length ? readCommerceSettings(ctx) : null]);
  if (!settings) return { exemptVariants, packages: new Map() };
  const rules = packageRules(settings);
  const seen = new Map<string, Promise<unknown>>();
  const get = <T extends 'packageVersions' | 'services' | 'productVariants' | 'products'>(id: Id<T>) => {
    if (!seen.has(id)) seen.set(id, readOrderProjection(ctx, () => ctx.db.get(id)));
    return seen.get(id) as Promise<Doc<T> | null>;
  };
  async function part(line: Doc<'orderLines'>, content: Doc<'packageVersions'>['contents'][number]): Promise<{ content: PackageContent; vatExempt: boolean } | null> {
    const { contentKey } = content;
    if (content.kind === 'voucher') return { content: { kind: 'voucher', contentKey, face: content.faceValue }, vatExempt: false };
    if (content.kind === 'session') {
      const alone = await sessionWorthAlone(content, get);
      return alone && alone.price !== null ? { content: { kind: 'sessions', contentKey, units: content.units, serviceUnitPrices: [alone.price] }, vatExempt: false } : null;
    }
    const variantId = packageContentVariant(line, content), variant = variantId && await get(variantId), product = variant && await get(variant.productId);
    const price = content.referenceUnitPrice ?? (variant && !variant.rangedPrice ? variant.price : undefined);
    if (!variant || variant.status !== 'active' || product?.status !== 'active' || price === undefined) return null;
    return { content: { kind: 'product', contentKey, quantity: content.units, variantUnitPrice: price }, vatExempt: product.vatProfile === 'exempt' };
  }
  async function packageVat(line: Doc<'orderLines'>): Promise<PackageVat | null> {
    const version = line.packageVersionId ? await get(line.packageVersionId) : null;
    const parts = version && await Promise.all(version.contents.map(content => part(line, content)));
    if (!parts || !parts.every(item => item !== null)) return null;
    const { net, shares } = packageShares({ price: linePrice(line), staffDiscount: line.discount, parts }, rules);
    if (net !== lineNet(line)) return null;
    return {
      base: shares.reduce((sum, share) => sum + share.vatBase, 0),
      exempt: shares.reduce((sum, share, index) => sum + (isExemptSaleContent({ contentKey: parts[index].content.contentKey, vatProfile: parts[index].vatExempt ? 'exempt' : 'standard' }) ? share.paidShare : 0), 0),
      later: shares.reduce((sum, share) => sum + share.deferredVatBase, 0),
    };
  }
  return { exemptVariants, packages: new Map(await Promise.all(rows.map(async line => [line._id, await packageVat(line)] as const))) };
}
