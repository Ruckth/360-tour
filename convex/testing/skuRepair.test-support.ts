import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { stockSearchFields } from '../commerce/private/stockCatalog';

/**
 * A small catalogue for duplicate-SKU tests (never deployed: *.test-support files are not Convex modules). Two robes
 * share ROB-019 (one written ' Ｒｏｂ-019 ', so only the normalized SKUs match), and a third variant of the second
 * product shares it too; a towel has its own SKU.
 */
export async function seedDuplicateSku(ctx: MutationCtx) {
  const categoryId = await ctx.db.insert('productCategories', { name: 'General', sort: 0 });
  const product = (name: string, revision: number) => ctx.db.insert('products', {
    categoryId, name, status: 'active', vatProfile: 'standard', options: [], minPrice: 74_900, maxPrice: 74_900, variantCount: 2, sort: 0, revision,
  });
  const robe = await product('Handwoven robe', 3);
  const imported = await product('Robe import', 7);
  const towel = await product('Bath towel', 1);
  const variant = async (productId: Id<'products'>, label: string, sku: string, revision: number) => {
    const owner = (await ctx.db.get(productId))!;
    return await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label, sku, barcode: '885000', price: 74_900, status: 'active', revision,
      ...stockSearchFields(owner, { label, sku, barcode: '885000' }),
    });
  };
  return {
    robe, imported, towel,
    keep: await variant(robe, 'Medium', 'ROB-019', 2),
    dupA: await variant(imported, 'Medium (import)', ' Ｒｏｂ-019 ', 5),
    dupB: await variant(imported, 'Large (import)', 'rob-019', 6),
    towelVariant: await variant(towel, 'White', 'TOW-1', 1),
  };
}

/** A real staffTaskChanges id for history origins (a stored card that never ran). */
export async function insertChangeId(ctx: MutationCtx): Promise<Id<'staffTaskChanges'>> {
  return await ctx.db.insert('staffTaskChanges', {
    kind: 'clear_duplicate_sku', op: 'update', source: 'menu', input: { direction: 'forward', args: {} }, expect: {}, argsDigest: 'test',
    card: { rows: [], undo: { type: 'undoable' } }, requesterTokenIdentifier: 'issuer|owner', requesterEmail: 'owner@example.com',
    status: 'pending', createdAt: 0, expiresAt: 0, outcome: { kind: 'shown', at: 0 },
  });
}
