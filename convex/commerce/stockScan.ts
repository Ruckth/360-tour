import { v } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import { staffMutation, staffQuery } from '../auth/model';
import { BARCODE_MAX_LENGTH, isPrintedNumber, normalizeBarcode } from '../shared/commerce/barcode';
import { catalogueFields, recordCatalogueEdit } from './private/adjustments';
import { requireStockAccess } from './private/stockAccess';
import { activeBarcodeHolders, requireFreeBarcode, requireProductEditor } from './private/stockBarcode';
import { findStockSku, refreshStockSearch } from './private/stockCatalog';
import { stockError, stockRead } from './private/stockLedger';

const branchIdArg = { branchId: v.id('branches') };
const selected = 'selectedBranch' as const;
const itemFields = { variantId: v.id('productVariants'), productName: v.string(), label: v.string() };
const item = (variant: Doc<'productVariants'>, product: Doc<'products'>) => ({ variantId: variant._id, productName: product.name, label: variant.label });

/**
 * What a scanned or typed code means, in the order stock search uses: the item with that SKU, else the items in use
 * with that barcode. A printed EAN or UPC number is a barcode first.
 */
export const find = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, code: v.string() },
  returns: v.array(v.object(itemFields)),
  handler: async (ctx, { branchId, code: typed }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    const code = normalizeBarcode(typed);
    if (!code || code.length > 100) stockError('INVALID_STOCK_TEXT', 'Enter a barcode or SKU of up to 100 characters.');
    const barcoded = async () => (await activeBarcodeHolders(ctx, code)).map(({ variant, product }) => item(variant, product));
    const bySku = async () => {
      const variant = await findStockSku(ctx, code);
      if (!variant || variant.status !== 'active') return [];
      const product = await stockRead(ctx, () => ctx.db.get(variant.productId));
      return product?.status === 'active' ? [item(variant, product)] : [];
    };
    const [first, second] = isPrintedNumber(code) ? [barcoded, bySku] : [bySku, barcoded];
    const found = await first();
    return found.length ? found : await second();
  },
});

/** The item picked for a new barcode, with the barcode it has now. */
export const barcodeOf = staffQuery({
  capability: 'operations', scope: selected,
  args: { ...branchIdArg, variantId: v.id('productVariants') },
  returns: v.union(v.null(), v.object({ ...itemFields, barcode: v.union(v.string(), v.null()) })),
  handler: async (ctx, { branchId, variantId }) => {
    await requireProductEditor(ctx, ctx.staff, branchId);
    const variant = await stockRead(ctx, () => ctx.db.get(variantId));
    const product = variant && await stockRead(ctx, () => ctx.db.get(variant.productId));
    return variant && product ? { ...item(variant, product), barcode: variant.barcode ?? null } : null;
  },
});

/** "Add this barcode to an item": the same permission, duplicate rule and history as saving the product. */
export const setBarcode = staffMutation({
  capability: 'operations', scope: selected,
  args: {
    ...branchIdArg, variantId: v.id('productVariants'), barcode: v.string(),
    /** The barcode the screen showed for the item, so a change made meanwhile is never overwritten unseen. */
    expected: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { branchId, variantId, barcode: typed, expected }) => {
    await requireProductEditor(ctx, ctx.staff, branchId);
    const barcode = normalizeBarcode(typed);
    if (!barcode || barcode.length > BARCODE_MAX_LENGTH) {
      stockError('INVALID_STOCK_TEXT', `Barcode is required and must contain at most ${BARCODE_MAX_LENGTH} characters.`);
    }
    const variant = await stockRead(ctx, () => ctx.db.get(variantId));
    const product = variant && await stockRead(ctx, () => ctx.db.get(variant.productId));
    if (!variant || !product) stockError('STOCK_PRODUCT_NOT_FOUND', 'This product no longer exists.');
    if (product.status === 'archived' || variant.status === 'archived') stockError('STOCK_PRODUCT_ARCHIVED', 'An archived product cannot be edited.');
    if (normalizeBarcode(variant.barcode) === barcode) return null;
    if (normalizeBarcode(variant.barcode) !== normalizeBarcode(expected)) {
      stockError('STALE_STOCK_PRODUCT', 'This item’s barcode changed. Check it and try again.');
    }
    await requireFreeBarcode(ctx, barcode, new Set([variantId]));
    // The product revision moves with it, so an open product editor reviews the change before saving over it.
    await recordCatalogueEdit(ctx, ctx.staff.email, { targetType: 'product', targetId: product._id }, product.revision, {
      before: {}, after: {},
      apply: async ({ revisionAfter }) => {
        await ctx.db.patch(product._id, { revision: revisionAfter });
        return [];
      },
    });
    await recordCatalogueEdit(ctx, ctx.staff.email, { targetType: 'variant', targetId: variantId }, variant.revision, {
      ...await catalogueFields(variant, { barcode }),
      apply: async ({ revisionAfter }) => {
        await ctx.db.patch(variantId, { barcode, revision: revisionAfter });
        await refreshStockSearch(ctx, { ...variant, barcode }, product);
        return [];
      },
    });
    return null;
  },
});
