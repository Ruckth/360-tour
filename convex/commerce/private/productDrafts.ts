import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { BARCODE_MAX_LENGTH, normalizeBarcode, sameBarcode } from '../../shared/commerce/barcode';
import { MAX_MONEY } from '../../shared/money';
import { catalogueFields, recordCatalogueEdit } from './adjustments';
import { liveBarcodeHolders, requireFreeBarcode } from './stockBarcode';
import { getProductCategory, stockSearchFields } from './stockCatalog';
import { stockError, stockQuantity, stockRead, stockText } from './stockLedger';
import { STOCK_LINE_LIMIT } from './stockOperations';

/** One line of a pasted product list, already read into its columns by the screen. */
export type ProductRow = { name: string; price: number; category?: string; barcode?: string };

const CATEGORIES_READ = 100;
const nameKey = (value: string) => value.normalize('NFKC').trim().toLowerCase();

function checkCount(rows: readonly unknown[]) {
  if (rows.length < 1 || rows.length > STOCK_LINE_LIMIT) stockError('INVALID_STOCK_LINES', 'Paste 1–50 products at a time.');
}

const readCategories = (ctx: QueryCtx) =>
  stockRead(ctx, () => ctx.db.query('productCategories').withIndex('by_parentId_and_sort').take(CATEGORIES_READ));

/** What only the server knows about each row: a product that already has the name, or an item that has the barcode. */
export async function checkProductRows(ctx: QueryCtx, rows: readonly Pick<ProductRow, 'name' | 'barcode'>[]) {
  checkCount(rows);
  return await Promise.all(rows.map(async ({ name, barcode }) => {
    const key = nameKey(stockText(name, 'Product name', 150) ?? '');
    const [named, holders] = await Promise.all([
      key ? stockRead(ctx, () => ctx.db.query('products').withSearchIndex('search_name', q => q.search('name', key)).take(10)) : [],
      normalizeBarcode(barcode) ? liveBarcodeHolders(ctx, normalizeBarcode(barcode).slice(0, BARCODE_MAX_LENGTH)) : [],
    ]);
    const twin = named.find(product => product.status !== 'archived' && nameKey(product.name) === key);
    const holder = holders[0];
    return { nameTaken: twin !== undefined, barcodeOn: holder ? `${holder.product.name} · ${holder.variant.label}` : null };
  }));
}

/**
 * Adds the rows as drafts: one item each, off sale and out of stock lists until somebody puts them on sale. All or
 * none. A category named here that doesn't exist yet is made; the same name in other letters is the same category.
 */
export async function createProductDrafts(ctx: MutationCtx, actor: StaffActor, rows: readonly ProductRow[]) {
  checkCount(rows);
  const categories = new Map((await readCategories(ctx)).map(row => [nameKey(row.name), row._id]));
  const own = new Set<Id<'productVariants'>>();
  const taken: string[] = [];
  const ids: Id<'products'>[] = [];
  for (const row of rows) {
    const name = stockText(row.name, 'Product name', 150, true)!;
    const price = stockQuantity(row.price, 'Price in satang', 0, MAX_MONEY);
    const barcode = normalizeBarcode(row.barcode) || undefined;
    if ((barcode?.length ?? 0) > BARCODE_MAX_LENGTH) stockError('INVALID_STOCK_TEXT', `Barcode must contain at most ${BARCODE_MAX_LENGTH} characters.`);
    if (barcode) {
      if (taken.some(other => sameBarcode(barcode, other))) stockError('DUPLICATE_STOCK_BARCODE', `Barcode "${barcode}" is on two products in this list.`);
      await requireFreeBarcode(ctx, barcode, own);
      taken.push(barcode);
    }
    const categoryId = await categoryNamed(ctx, categories, row.category);
    const product: Pick<Doc<'products'>, 'categoryId' | 'name' | 'status' | 'vatProfile' | 'minPrice' | 'maxPrice' | 'variantCount'> =
      { categoryId, name, vatProfile: 'standard', status: 'draft', minPrice: price, maxPrice: price, variantCount: 1 };
    const variant: Pick<Doc<'productVariants'>, 'label' | 'barcode' | 'price' | 'status'> = { label: 'Standard', barcode, price, status: 'active' };
    const productId = await ctx.db.insert('products', { ...product, options: [], sort: 0, revision: 1 });
    const variantId = await ctx.db.insert('productVariants', { ...variant, ...stockSearchFields(product, variant), productId, optionValueIds: [], revision: 1 });
    own.add(variantId);
    // The history starts with "Created", as for a product typed into its own sheet.
    await recordCatalogueEdit(ctx, actor.email, { targetType: 'product', targetId: productId }, 0, { ...await catalogueFields({}, product), apply: async () => [] });
    await recordCatalogueEdit(ctx, actor.email, { targetType: 'variant', targetId: variantId }, 0, { ...await catalogueFields({}, variant), apply: async () => [] });
    ids.push(productId);
  }
  return ids;
}

async function categoryNamed(ctx: MutationCtx, known: Map<string, Id<'productCategories'>>, named: string | undefined) {
  const name = stockText(named, 'Category', 60);
  if (!name) return await getProductCategory(ctx);
  const found = known.get(nameKey(name));
  if (found) return found;
  if (known.size >= CATEGORIES_READ) stockError('STOCK_CATEGORY_LIMIT', `There are already ${CATEGORIES_READ} categories. Use one of those.`);
  const categoryId = await ctx.db.insert('productCategories', { name, sort: known.size });
  known.set(nameKey(name), categoryId);
  return categoryId;
}
