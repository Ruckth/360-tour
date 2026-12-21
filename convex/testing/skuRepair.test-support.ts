import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { stockSearchFields } from '../commerce/private/stockCatalog';

/**
 * A small catalogue for duplicate-SKU tests (never deployed: *.test-support files are not Convex modules). Two robes
 * share ROB-019 (one written ' Ｒｏｂ-019 ', so only the normalized SKUs match), and a third variant of the second
 * product shares it too; a towel has its own SKU. dupA is an import the search backfill has not reached, the common
 * real duplicate: it has its SKU but no normalizedSku, searchText, productName or productStatus.
 *
 * `indexAll`: dupA is indexed too. Tests of a name search need it: convex-test's search filter throws on a document
 * without the searched field, where Convex skips that document.
 */
export async function seedDuplicateSku(ctx: MutationCtx, { indexAll = false }: { indexAll?: boolean } = {}) {
  const categoryId = await ctx.db.insert('productCategories', { name: 'General', sort: 0 });
  const product = (name: string, revision: number) => ctx.db.insert('products', {
    categoryId, name, status: 'active', vatProfile: 'standard', options: [], minPrice: 74_900, maxPrice: 74_900, variantCount: 2, sort: 0, revision,
  });
  const robe = await product('Handwoven robe', 3);
  const imported = await product('Robe import', 7);
  const towel = await product('Bath towel', 1);
  const variant = async (productId: Id<'products'>, label: string, sku: string, revision: number, indexed = true) => {
    const owner = (await ctx.db.get(productId))!;
    return await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label, sku, barcode: '885000', price: 74_900, status: 'active', revision,
      ...(indexed ? stockSearchFields(owner, { label, sku, barcode: '885000' }) : {}),
    });
  };
  return {
    robe, imported, towel,
    keep: await variant(robe, 'Medium', 'ROB-019', 2),
    dupA: await variant(imported, 'Medium (import)', ' Ｒｏｂ-019 ', 5, indexAll),
    dupB: await variant(imported, 'Large (import)', 'rob-019', 6),
    towelVariant: await variant(towel, 'White', 'TOW-1', 1),
  };
}

/** `count` more variants of `productId` with `sku`, indexed (a lookup finds them), labelled Holder 0, Holder 1, … */
export async function seedHolders(ctx: MutationCtx, productId: Id<'products'>, sku: string, count: number, status: 'active' | 'archived' = 'active') {
  const owner = (await ctx.db.get(productId))!;
  const ids: Id<'productVariants'>[] = [];
  for (let i = 0; i < count; i += 1) {
    const label = `Holder ${i}`;
    ids.push(await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label, sku, price: 100, status, revision: 1, ...stockSearchFields(owner, { label, sku }),
    }));
  }
  return ids;
}

/** A real staffTaskChanges id for history origins (a stored card that never ran). */
export async function insertChangeId(ctx: MutationCtx): Promise<Id<'staffTaskChanges'>> {
  return await ctx.db.insert('staffTaskChanges', {
    kind: 'clear_duplicate_sku', op: 'update', source: 'menu', input: { direction: 'forward', args: {} }, expect: {}, argsDigest: 'test',
    card: { rows: [], undo: { type: 'undoable' } }, requesterTokenIdentifier: 'issuer|owner', requesterEmail: 'owner@example.com',
    status: 'pending', createdAt: 0, expiresAt: 0, outcome: { kind: 'shown', at: 0 },
  });
}
