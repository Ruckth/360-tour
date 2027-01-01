import { v, type Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { staffMutation, staffQuery } from '../auth/model';
import { readBudget, reserveWrites } from '../lib/readBudget';
import { COMMERCE_LIMITS, isVoucherAmount, PACKAGE_SALE, packageSwitch, splitPackagePrice, type PackageContent } from '../shared/commerce';
import { MAX_PRICE } from '../shared/orderMath';
import { refuse } from '../shared/refuse';
import { serviceOptions } from '../shared/serviceOptions';
import { containsVoucherCode } from '../shared/voucherCode';
import { catalogueFields, catalogueRevision, recordCatalogueEdit } from './private/adjustments';
import { packagePart, packageReader, sessionPrice } from './private/packageContents';
import { readCommerceSettings } from './private/readSettings';
import { saleSwitch } from './validators';

/**
 * Packages for sale (Staff bookings › Packages & vouchers): sessions, products and a gift voucher for one price.
 * Owners and managers make them, also while selling is off. Every change is a new version: a sold package keeps the
 * version it was sold with, so a change is only ever for later sales. The cheapest shows first.
 */
const reference = { referenceUnitPrice: v.optional(v.number()) };
const contentInput = v.union(
  v.object({ kind: v.literal('session'), units: v.number(), serviceIds: v.array(v.id('services')), durationMins: v.array(v.number()), ...reference }),
  v.object({ kind: v.literal('product'), units: v.number(), variantId: v.id('productVariants'), ...reference }),
  v.object({ kind: v.literal('chooseProduct'), units: v.number(), productId: v.id('products'), ...reference }),
  v.object({ kind: v.literal('voucher'), faceValue: v.number() }),
);
type Contents = Doc<'packageVersions'>['contents'];

export const packages = staffQuery({
  capability: 'operations',
  args: {},
  returns: v.object({
    selling: v.object({ sessionPackages: saleSwitch, mixedPackages: saleSwitch }), canTurnOn: v.boolean(), defaultDays: v.number(), passOnAllowed: v.boolean(),
    /** Whether packages sold now keep the money of sessions left at the end (Checkout rules). */
    keepsExpiredValue: v.boolean(),
    /** How a package's price is shared over its parts now (Checkout rules). */
    packageSplit: v.union(v.literal('voucher_face_value'), v.literal('relative_standalone')),
    packages: v.array(v.object({
      packageId: v.id('packages'), name: v.string(), price: v.number(), days: v.number(), allowTransfer: v.boolean(), onSale: v.boolean(), revision: v.number(),
      switch: v.union(v.literal('sessionPackages'), v.literal('mixedPackages')), parts: v.array(packagePart),
      /** What one product of each part costs alone now, to show how the price is shared; null for the other parts and for a price range. */
      alone: v.array(v.union(v.null(), v.number())),
    })),
  }),
  handler: async ctx => {
    const [settings, rows] = await Promise.all([
      readCommerceSettings(ctx), ctx.db.query('packages').withIndex('by_status_and_sort').take(PACKAGE_SALE.products),
    ]);
    const read = packageReader(ctx);
    const alone = async (part: Contents[number]) => {
      const row = part.kind === 'product' ? await read.variant(part.variantId) : part.kind === 'chooseProduct' ? (await read.variants(part.productId))[0] : null;
      return row && !row.rangedPrice ? row.price : null;
    };
    const list = (await Promise.all(rows.map(async row => {
      const version = row.currentVersionId ? await ctx.db.get(row.currentVersionId) : null;
      return version ? {
        packageId: row._id, name: version.name, price: version.price, days: version.validityDays, allowTransfer: version.allowTransfer,
        onSale: row.status === 'active', revision: row.revision, switch: packageSwitch(version.contents), parts: await read.parts(version.contents), alone: await Promise.all(version.contents.map(alone)),
      } : null;
    }))).filter(row => row !== null);
    const { sessionPackages, mixedPackages } = settings.saleSwitches;
    return {
      selling: { sessionPackages, mixedPackages }, canTurnOn: ctx.staff.capabilities.settings, defaultDays: settings.packageValidityDays,
      passOnAllowed: settings.allowSessionTransfer, keepsExpiredValue: settings.preserveExpiredPackageValue,
      packageSplit: settings.packageSplit === 'normalPrice' ? 'relative_standalone' as const : 'voucher_face_value' as const,
      packages: list.sort((a, b) => Number(b.onSale) - Number(a.onSale) || a.price - b.price),
    };
  },
});

const MOST_SERVICES = 200, MOST_FOUND = 10;
const price = v.union(v.null(), v.number());

/** Services a package's sessions can be for, with their lengths. `price` is null where the price is a range. */
export const packageServices = staffQuery({
  capability: 'operations',
  args: {},
  returns: v.array(v.object({ serviceId: v.id('services'), name: v.string(), durationMin: v.number(), options: v.array(v.object({ durationMin: v.number(), price })) })),
  handler: async ctx => (await ctx.db.query('services').take(MOST_SERVICES)).filter(service => service.status === 'active' && service.currency === 'THB').map(service => ({
    serviceId: service._id, name: service.name, durationMin: service.durationMin,
    options: serviceOptions(service).map(option => ({ durationMin: option.durationMin, price: option.rangedPrice ? null : option.price })),
  })).sort((a, b) => a.name.localeCompare(b.name)),
});

/** Products to put in a package, by name. */
export const packageProducts = staffQuery({
  capability: 'operations',
  args: { search: v.string() },
  returns: v.array(v.object({ productId: v.id('products'), name: v.string(), variants: v.array(v.object({ variantId: v.id('productVariants'), label: v.string(), price })) })),
  handler: async (ctx, args) => {
    const term = args.search.trim().slice(0, 120);
    const found = term ? await ctx.db.query('products').withSearchIndex('search_name', q => q.search('name', term).eq('status', 'active')).take(MOST_FOUND)
      : await ctx.db.query('products').withIndex('by_status_and_sort', q => q.eq('status', 'active')).take(MOST_FOUND);
    const read = packageReader(ctx);
    return (await Promise.all(found.map(async product => ({
      productId: product._id, name: product.name,
      variants: (await read.variants(product._id)).map(row => ({ variantId: row._id, label: row.label, price: row.rangedPrice ? null : row.price })),
    })))).filter(product => product.variants.length);
  },
});

const wrong = (message: string): never => refuse('PACKAGE_CONTENT', message);

/** Checks each part against what is for sale now, and says what it is worth alone (payment values it the same way). */
async function reviewContents(ctx: QueryCtx, input: Infer<typeof contentInput>[]) {
  if (!input.length) wrong('Add at least one session.');
  if (input.length > COMMERCE_LIMITS.package.contents) wrong(`A package holds at most ${COMMERCE_LIMITS.package.contents} things.`);
  if (!input.some(content => content.kind !== 'voucher')) wrong('Add a session or a product. A gift voucher alone is sold as a voucher.');
  if (input.filter(content => content.kind === 'voucher').length > 1) wrong('Put the voucher value together in one gift voucher.');
  if (input.filter(content => content.kind === 'chooseProduct').length > COMMERCE_LIMITS.package.choosableProducts) {
    wrong(`The guest can choose at most ${COMMERCE_LIMITS.package.choosableProducts} products.`);
  }
  const read = packageReader(ctx);
  const contents: Contents = [], values: PackageContent[] = [], labels: string[] = [];
  for (const [index, content] of input.entries()) {
    const contentKey = `part-${index + 1}`;
    if (content.kind === 'voucher') {
      if (!isVoucherAmount(content.faceValue)) wrong('Enter a whole voucher amount from ฿100 to ฿20,000.');
      contents.push({ kind: 'voucher', contentKey, faceValue: content.faceValue });
      values.push({ kind: 'voucher', contentKey, face: content.faceValue });
      labels.push('Gift voucher');
      continue;
    }
    const { units, referenceUnitPrice } = content;
    const most = content.kind === 'session' ? PACKAGE_SALE.maxUnits : COMMERCE_LIMITS.productQuantity;
    if (!Number.isSafeInteger(units) || units < 1 || units > most) wrong(`Enter 1–${most} of each.`);
    if (referenceUnitPrice !== undefined && (!Number.isSafeInteger(referenceUnitPrice) || referenceUnitPrice < 1 || referenceUnitPrice > MAX_PRICE)) wrong('Enter a price for one.');
    const own = referenceUnitPrice === undefined ? {} : { referenceUnitPrice };
    if (content.kind === 'session') {
      const serviceIds = [...new Set(content.serviceIds)], durationMins = [...new Set(content.durationMins)].sort((a, b) => a - b);
      if (!serviceIds.length || serviceIds.length > COMMERCE_LIMITS.servicesPerGrant) wrong(`Choose 1–${COMMERCE_LIMITS.servicesPerGrant} services for the sessions.`);
      if (!durationMins.length) wrong('Choose how long a session is.');
      const services: Doc<'services'>[] = [];
      for (const id of serviceIds) {
        const service = await read.service(id);
        if (service?.status !== 'active' || service.currency !== 'THB') return wrong(`${service?.name ?? 'A service'} is no longer offered.`);
        const offered = new Set(serviceOptions(service).map(option => option.durationMin));
        if (!durationMins.some(minutes => offered.has(minutes))) wrong(`${service.name} isn't offered at this length.`);
        services.push(service);
      }
      const alone = referenceUnitPrice ?? sessionPrice(services, durationMins);
      if (alone === null) return wrong(`${services[0].name} has a price range. Enter what one session is worth.`);
      const label = services.map(service => service.name).join(' / ');
      contents.push({ kind: 'session', contentKey, label, units, serviceIds, durationMins, ...own });
      values.push({ kind: 'sessions', contentKey, units, serviceUnitPrices: serviceIds.map(() => alone) });
      labels.push(label);
      continue;
    }
    const fixed = content.kind === 'product' ? await read.variant(content.variantId) : null;
    const productId = content.kind === 'product' ? fixed?.productId : content.productId;
    const product = productId ? await read.product(productId) : null;
    const options = content.kind === 'product' ? (fixed?.status === 'active' ? [fixed] : []) : product ? await read.variants(product._id) : [];
    if (product?.status !== 'active' || !options.length) return wrong(`${product?.name ?? 'A product'} is no longer for sale.`);
    if (referenceUnitPrice === undefined && options.some(option => option.rangedPrice)) wrong(`${product.name} has a price range. Enter what one is worth.`);
    contents.push(content.kind === 'product' ? { kind: 'product', contentKey, units, variantId: content.variantId, ...own } : { kind: 'chooseProduct', contentKey, units, productId: content.productId, ...own });
    values.push({ kind: 'product', contentKey, quantity: units, variantUnitPrice: referenceUnitPrice ?? options[0].price, chooseAtSale: content.kind === 'chooseProduct' });
    labels.push(content.kind === 'product' ? read.variantName(fixed, product.name) : product.name);
  }
  return { contents, values, labels };
}

/** The same parts as the version holds, as a screen sends them back. */
const sameContents = (held: Contents, sent: readonly Infer<typeof contentInput>[]) => {
  const said = (parts: readonly (Contents[number] | Infer<typeof contentInput>)[]) => JSON.stringify(parts.map(part => part.kind === 'voucher' ? [part.kind, part.faceValue]
    : [part.kind, part.units, part.referenceUnitPrice, part.kind === 'session' ? [part.serviceIds, part.durationMins] : part.kind === 'product' ? part.variantId : part.productId]));
  return said(held) === said(sent);
};

/** Makes a package, or changes one (`packageId` with the revision the screen showed). What was sold before stays as it was. */
export const savePackage = staffMutation({
  capability: 'operations',
  args: {
    packageId: v.optional(v.id('packages')), expectedRevision: v.optional(v.number()),
    name: v.string(), price: v.number(), days: v.number(), allowTransfer: v.boolean(), onSale: v.boolean(), contents: v.array(contentInput),
  },
  returns: v.object({ packageId: v.id('packages'), revision: v.number() }),
  handler: async (ctx, { packageId, expectedRevision, price, days, allowTransfer, onSale, ...args }) => {
    const name = args.name.trim();
    if (!name || name.length > PACKAGE_SALE.nameMax) refuse('PACKAGE_NAME', `Enter a name of 1–${PACKAGE_SALE.nameMax} characters.`);
    if (containsVoucherCode(name)) refuse('PACKAGE_NAME', 'Keep voucher codes out of the name.');
    if (!Number.isSafeInteger(price) || price < 100 || price % 100 || price > MAX_PRICE) refuse('PACKAGE_PRICE', 'Enter a price in whole baht.');
    if (!Number.isSafeInteger(days) || days < 1 || days > PACKAGE_SALE.maxDays) refuse('PACKAGE_DAYS', `Enter 1–${PACKAGE_SALE.maxDays} days.`);
    const previous = packageId ? await ctx.db.get(packageId) : null;
    if (packageId && !previous) refuse('PACKAGE_MISSING', 'This package is no longer in the list.');
    const before = previous?.currentVersionId ? await ctx.db.get(previous.currentVersionId) : null;
    const revision = previous ? catalogueRevision({ targetType: 'package', targetId: previous._id }, previous, expectedRevision) : 0;
    // History shows the fields by these names. Each part keeps its name, for when the service or product is gone.
    const named = (parts: Contents, names: string[]) => parts.map((part, index) => ({ ...part, label: names[index] }));
    const old = before ? await packageReader(ctx).parts(before.contents) : [];
    const oldNames = old.map(part => part.kind === 'voucher' ? 'Gift voucher' : part.kind === 'session' ? part.services.join(' / ') : part.label);
    // Off sale and nothing else is always possible, also when a service or product inside is gone.
    const asBefore = before && !onSale && name === before.name && price === before.price && days === before.validityDays && allowTransfer === before.allowTransfer && sameContents(before.contents, args.contents);
    const { contents, values, labels } = asBefore ? { contents: before.contents, values: null, labels: oldNames } : await reviewContents(ctx, args.contents);
    const voucherValue = contents.reduce((sum, content) => sum + (content.kind === 'voucher' ? content.faceValue : 0), 0);
    if (price <= voucherValue) refuse('PACKAGE_PRICE', 'The price has to be more than the gift voucher inside.');
    const settings = await readCommerceSettings(ctx);
    const { shares } = !values ? { shares: [] } : splitPackagePrice({ price, contents: values }, { packageSplit: settings.packageSplit === 'normalPrice' ? 'relative_standalone' : 'voucher_face_value' });
    const status = onSale ? 'active' as const : 'archived' as const;
    if (onSale && previous?.status !== 'active') {
      const active = await ctx.db.query('packages').withIndex('by_status_and_sort', q => q.eq('status', 'active')).take(PACKAGE_SALE.onSale);
      if (active.length >= PACKAGE_SALE.onSale) refuse('PACKAGE_LIMIT', `At most ${PACKAGE_SALE.onSale} packages can be on sale. Take one off sale first.`);
    }
    if (!previous && (await ctx.db.query('packages').take(PACKAGE_SALE.products)).length >= PACKAGE_SALE.products) {
      refuse('PACKAGE_LIMIT', `The list holds ${PACKAGE_SALE.products} packages. Change one you no longer sell.`);
    }
    const change = await catalogueFields(
      before && previous ? { name: before.name, price: before.price, validityDays: before.validityDays, allowTransfer: before.allowTransfer, onSale: previous.status === 'active', contents: named(before.contents, oldNames) } : {},
      { name, price, validityDays: days, allowTransfer, onSale, contents: named(contents, labels) },
    );
    if (previous && !Object.keys(change.after).length) return { packageId: previous._id, revision };
    readBudget(ctx).assert();
    reserveWrites(ctx, 1);
    const id = previous?._id ?? await ctx.db.insert('packages', { name, status, sort: price, revision: 0 });
    // Taking one off sale changes nothing it holds, so its version stays.
    const sameTerms = before && Object.keys(change.after).every(field => field === 'onSale');
    await recordCatalogueEdit(ctx, ctx.staff.email, { targetType: 'package', targetId: id }, revision, {
      ...change,
      apply: async ({ revisionAfter }) => {
        reserveWrites(ctx, 2);
        const currentVersionId = sameTerms ? before._id : await ctx.db.insert('packageVersions', {
          packageId: id, version: (before?.version ?? 0) + 1, name, price, validityDays: days, allowTransfer, contents,
          estimatedSplit: shares.map(share => ({ contentKey: share.contentKey, amount: share.paidShare })),
        });
        await ctx.db.patch(id, { name, status, sort: price, currentVersionId, revision: revisionAfter });
        return [];
      },
    });
    return { packageId: id, revision: revision + 1 };
  },
});
