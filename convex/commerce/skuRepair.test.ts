// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import schema from '../schema';
import { insertChangeId, seedDuplicateSku } from '../testing/skuRepair.test-support';
import type { Id } from '../_generated/dataModel';
import { checkSkuRestore, clearDuplicateSku, findSkuConflicts, normalizeStockSku, restoreClearedSku, type SkuUndo } from './model';

const modules = import.meta.glob('/convex/**/*.ts');
const OWNER = { tokenIdentifier: 'issuer|owner', email: 'owner@example.com' };
const NONE = { ready: true, conflicts: [] };
type Ctx = Parameters<Parameters<Awaited<ReturnType<typeof setup>>['t']['run']>[0]>[0];

/** More variants than one search read holds: SKU'd imports the search backfill has not reached (no normalizedSku). */
async function seedPendingImports(ctx: Ctx, productId: Id<'products'>, count = 51) {
  for (let i = 0; i < count; i += 1) {
    await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: `Import ${i}`, sku: `IMP-${i}`, price: 100, status: 'active', revision: 1 });
  }
}
/** Variants of `productId` that also have `sku` (indexed, so a lookup finds them). */
async function seedHolders(ctx: Ctx, productId: Id<'products'>, sku: string, count: number) {
  for (let i = 0; i < count; i += 1) {
    await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: `Holder ${i}`, sku, normalizedSku: normalizeStockSku(sku), price: 100, status: 'active', revision: 1 });
  }
}

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(seedDuplicateSku);
  return { t, ...ids };
}

describe('duplicate SKU repair', () => {
  it('finds variants sharing a SKU, by the SKU in any form or by a product name, and nothing for a unique SKU', async () => {
    const { t, keep, dupA, dupB } = await setup();
    const lookup = await t.run(ctx => findSkuConflicts(ctx, OWNER, { sku: '  ＲＯＢ-019' }));
    expect(lookup.ready).toBe(true);
    const bySku = lookup.conflicts;
    expect(bySku).toHaveLength(1);
    expect(bySku[0]).toMatchObject({ more: false });
    expect(bySku[0].variants.map(row => row.variantId).sort()).toEqual([keep, dupA, dupB].sort());
    expect(bySku[0].variants.find(row => row.variantId === dupA)).toMatchObject({
      productName: 'Robe import', variantLabel: 'Medium (import)', sku: ' Ｒｏｂ-019 ', variantRevision: 5, productRevision: 7, variantStatus: 'active',
    });
    const byName = (await t.run(ctx => findSkuConflicts(ctx, OWNER, { query: 'handwoven' }))).conflicts;
    expect(byName.map(conflict => conflict.variants.length)).toEqual([3]);
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { sku: 'TOW-1' }))).toEqual(NONE);
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { query: 'towel' }))).toEqual(NONE);
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { query: '   ' }))).toEqual(NONE);
  });

  it('clears the SKU from the chosen variants as the real actor, with search fields and one product bump each', async () => {
    const { t, keep, dupA, dupB, imported } = await setup();
    const CHANGE = await t.run(insertChangeId);
    const undo = await t.run(ctx => clearDuplicateSku(ctx, OWNER, {
      keepVariantId: keep, clearVariantIds: [dupA, dupB],
      expected: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7, variantRevision: 5 }, { variantId: dupB, sku: 'rob-019', productRevision: 7 }],
    }, { clientKey: `ask-ai:${CHANGE}`, origin: { via: 'askAi', changeId: CHANGE } }));
    expect(undo).toEqual({
      keptBy: [keep],
      products: [{ productId: imported, revisionAfter: 8 }],
      variants: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', revisionAfter: 6 }, { variantId: dupB, sku: 'rob-019', revisionAfter: 7 }],
    });
    const after = await t.run(async ctx => ({
      a: (await ctx.db.get(dupA))!, b: (await ctx.db.get(dupB))!, kept: (await ctx.db.get(keep))!, product: (await ctx.db.get(imported))!,
      history: await ctx.db.query('commerceAdjustments').collect(),
    }));
    for (const variant of [after.a, after.b]) {
      expect(variant.sku).toBeUndefined();
      expect(variant.normalizedSku).toBeUndefined();
      expect(variant.searchText).not.toContain('rob');
      expect(variant.searchText).toContain('885000');
    }
    expect(after.kept).toMatchObject({ sku: 'ROB-019', normalizedSku: 'rob-019', revision: 2 });
    expect(after.product.revision).toBe(8);
    expect(after.history).toHaveLength(3);
    for (const row of after.history) {
      expect(row).toMatchObject({ actor: OWNER.tokenIdentifier, actorLabel: OWNER.email, requesterKey: OWNER.tokenIdentifier, origin: { via: 'askAi', changeId: CHANGE } });
      expect(row.clientKey).toBe(`ask-ai:${CHANGE}:${row.targetType}:${row.targetId}`);
    }
    expect(after.history.find(row => row.targetId === dupA)).toMatchObject({ before: { sku: ' Ｒｏｂ-019 ' }, after: { sku: null }, revisionBefore: 5, revisionAfter: 6 });
    expect(after.history.find(row => row.targetId === imported)).toMatchObject({ before: {}, after: {}, revisionBefore: 7, revisionAfter: 8 });
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { sku: 'ROB-019' }))).toEqual(NONE);
  });

  it('refuses a clear whose SKU or revision moved, or that names the keeper or too many variants', async () => {
    const { t, keep, dupA, towelVariant } = await setup();
    const clear = (over: Partial<Parameters<typeof clearDuplicateSku>[2]>) => t.run(ctx => clearDuplicateSku(ctx, OWNER, {
      keepVariantId: keep, clearVariantIds: [dupA], expected: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7 }], ...over,
    }));
    await expect(clear({ expected: [{ variantId: dupA, sku: 'ROB-019', productRevision: 7 }] })).rejects.toMatchObject({ data: { code: 'STOCK_SKU_CONFLICT_CHANGED' } });
    await expect(clear({ expected: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7, variantRevision: 4 }] })).rejects.toMatchObject({ data: { code: 'STOCK_SKU_CONFLICT_CHANGED' } });
    await expect(clear({ expected: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', productRevision: 6 }] })).rejects.toMatchObject({ data: { code: 'STALE_STOCK_PRODUCT' } });
    await expect(clear({ clearVariantIds: [keep], expected: [{ variantId: keep, sku: 'ROB-019', productRevision: 3 }] })).rejects.toMatchObject({ data: { code: 'STOCK_SKU_CONFLICT_CHANGED' } });
    await expect(clear({ clearVariantIds: [towelVariant], expected: [{ variantId: towelVariant, sku: 'TOW-1', productRevision: 1 }] })).rejects.toMatchObject({ data: { code: 'STOCK_SKU_CONFLICT_CHANGED' } });
    await expect(clear({ clearVariantIds: [] })).rejects.toMatchObject({ data: { code: 'INVALID_SKU_REPAIR' } });
    await expect(clear({ clearVariantIds: [dupA, dupA] })).rejects.toMatchObject({ data: { code: 'INVALID_SKU_REPAIR' } });
    expect(await t.run(ctx => ctx.db.query('commerceAdjustments').collect())).toEqual([]);
  });

  it('puts each SKU back exactly, duplicate included, and returns what clears it again', async () => {
    const { t, keep, dupA, dupB, imported } = await setup();
    const before = await t.run(async ctx => (await ctx.db.get(dupA))!);
    const undo = await t.run(ctx => clearDuplicateSku(ctx, OWNER, {
      keepVariantId: keep, clearVariantIds: [dupA], expected: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7 }],
    }));
    const changeId = await t.run(insertChangeId);
    const redo = await t.run(ctx => restoreClearedSku(ctx, OWNER, undo, { clientKey: `ask-ai:${changeId}`, origin: { via: 'askAi', changeId } }));
    expect(redo).toEqual({ keptBy: [keep, dupB], products: [{ productId: imported, revisionAfter: 9 }], variants: [{ variantId: dupA, sku: null, revisionAfter: 7 }] });
    const restored = await t.run(async ctx => (await ctx.db.get(dupA))!);
    const without = (doc: object) => Object.fromEntries(Object.entries(doc).filter(([key]) => key !== 'revision' && key !== '_creationTime'));
    expect(without(restored)).toEqual(without(before));
    expect(restored.revision).toBe(7);
    expect((await t.run(ctx => findSkuConflicts(ctx, OWNER, { sku: 'rob-019' }))).conflicts[0].variants).toHaveLength(3);
    const history = await t.run(ctx => ctx.db.query('commerceAdjustments').collect());
    expect(history.find(row => row.clientKey === `ask-ai:${changeId}:variant:${dupA}`)).toMatchObject({
      actor: OWNER.tokenIdentifier, before: { sku: null }, after: { sku: ' Ｒｏｂ-019 ' }, origin: { via: 'askAi', changeId },
    });
    // Redo clears it again.
    await t.run(ctx => restoreClearedSku(ctx, OWNER, redo));
    expect((await t.run(async ctx => (await ctx.db.get(dupA))!)).sku).toBeUndefined();
  });

  it('refuses to put a SKU back once its product or variant moved, or another variant has the SKU', async () => {
    const { t, keep, dupA, imported } = await setup();
    const clearA = () => t.run(ctx => clearDuplicateSku(ctx, OWNER, {
      keepVariantId: keep, clearVariantIds: [dupA], expected: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7 }],
    }));
    let undo: SkuUndo = await clearA();
    expect(await t.run(ctx => checkSkuRestore(ctx, undo))).toMatchObject({ ok: true });
    await t.run(ctx => ctx.db.patch(imported, { revision: 9 }));
    expect(await t.run(ctx => checkSkuRestore(ctx, undo))).toEqual({ ok: false, reason: 'changed_since' });
    await expect(t.run(ctx => restoreClearedSku(ctx, OWNER, undo))).rejects.toMatchObject({ data: { code: 'STALE_STOCK_PRODUCT' } });

    const fresh = await setup();
    undo = await fresh.t.run(ctx => clearDuplicateSku(ctx, OWNER, {
      keepVariantId: fresh.keep, clearVariantIds: [fresh.dupA], expected: [{ variantId: fresh.dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7 }],
    }));
    await fresh.t.run(ctx => ctx.db.patch(fresh.dupA, { label: 'Renamed', revision: 7 }));
    expect(await fresh.t.run(ctx => checkSkuRestore(ctx, undo))).toEqual({ ok: false, reason: 'changed_since' });

    // The towel takes ROB-019 after the keeper gave it up: the SKU belongs to a variant outside the repair now.
    const other = await setup();
    undo = await other.t.run(ctx => clearDuplicateSku(ctx, OWNER, {
      keepVariantId: other.keep, clearVariantIds: [other.dupA], expected: [{ variantId: other.dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7 }],
    }));
    await other.t.run(async ctx => {
      await ctx.db.patch(other.keep, { sku: 'ROB-020', normalizedSku: 'rob-020' });
      await ctx.db.patch(other.dupB, { sku: 'ROB-021', normalizedSku: 'rob-021' });
      await ctx.db.patch(other.towelVariant, { sku: 'ROB-019', normalizedSku: 'rob-019' });
    });
    expect(await other.t.run(ctx => checkSkuRestore(ctx, undo))).toEqual({ ok: false, reason: 'sku_taken' });
    await expect(other.t.run(ctx => restoreClearedSku(ctx, OWNER, undo))).rejects.toMatchObject({ data: { code: 'DUPLICATE_STOCK_SKU' } });
  });

  it('refuses to clear a SKU again once the variant that kept it changed its SKU or was archived', async () => {
    const clearBoth = async ({ t, keep, dupA, dupB }: Awaited<ReturnType<typeof setup>>) => {
      const undo = await t.run(ctx => clearDuplicateSku(ctx, OWNER, {
        keepVariantId: keep, clearVariantIds: [dupA, dupB],
        expected: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7 }, { variantId: dupB, sku: 'rob-019', productRevision: 7 }],
      }));
      return await t.run(ctx => restoreClearedSku(ctx, OWNER, undo));
    };
    // The keeper gives ROB-019 up (its SKU and revision, and its product's revision, move on): clearing the others
    // again would leave ROB-019 on no variant.
    const moved = await setup();
    const redo = await clearBoth(moved);
    expect(await moved.t.run(ctx => checkSkuRestore(ctx, redo))).toMatchObject({ ok: true });
    await moved.t.run(async ctx => {
      await ctx.db.patch(moved.keep, { sku: 'ROB-999', normalizedSku: 'rob-999', revision: 3 });
      await ctx.db.patch(moved.robe, { revision: 4 });
    });
    expect(await moved.t.run(ctx => checkSkuRestore(ctx, redo))).toEqual({ ok: false, reason: 'changed_since' });
    await expect(moved.t.run(ctx => restoreClearedSku(ctx, OWNER, redo))).rejects.toMatchObject({ data: { code: 'STALE_STOCK_PRODUCT' } });
    expect(await moved.t.run(async ctx => [(await ctx.db.get(moved.dupA))!.sku, (await ctx.db.get(moved.dupB))!.sku])).toEqual([' Ｒｏｂ-019 ', 'rob-019']);

    for (const archive of ['variant', 'product'] as const) {
      const archived = await setup();
      const again = await clearBoth(archived);
      await archived.t.run(ctx => (archive === 'variant' ? ctx.db.patch(archived.keep, { status: 'archived' }) : ctx.db.patch(archived.robe, { status: 'archived' })));
      expect(await archived.t.run(ctx => checkSkuRestore(ctx, again))).toEqual({ ok: false, reason: 'changed_since' });
    }
    const gone = await setup();
    const lost = await clearBoth(gone);
    await gone.t.run(ctx => ctx.db.delete(gone.keep));
    expect(await gone.t.run(ctx => checkSkuRestore(ctx, lost))).toEqual({ ok: false, reason: 'changed_since' });
  });

  it('sees a new holder of the SKU even when seven or more variants of the repair still have it', async () => {
    const { t, keep, dupA, dupB, robe, towelVariant } = await setup();
    // Seven more variants written exactly 'ROB-019': with the keeper, eight holders sort before 'rob-019'.
    await t.run(ctx => seedHolders(ctx, robe, 'ROB-019', 7));
    const undo = await t.run(ctx => clearDuplicateSku(ctx, OWNER, {
      keepVariantId: keep, clearVariantIds: [dupA, dupB],
      expected: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7 }, { variantId: dupB, sku: 'rob-019', productRevision: 7 }],
    }));
    expect(undo.keptBy).toHaveLength(8);
    expect(await t.run(ctx => checkSkuRestore(ctx, undo))).toMatchObject({ ok: true });
    // The towel takes the SKU as 'rob-019', after all eight in the index.
    await t.run(ctx => ctx.db.patch(towelVariant, { sku: 'rob-019', normalizedSku: 'rob-019' }));
    expect(await t.run(ctx => checkSkuRestore(ctx, undo))).toEqual({ ok: false, reason: 'sku_taken' });
  });

  it('answers "not ready" instead of a list, and refuses to put a SKU back, while imports wait for the search backfill', async () => {
    const { t, keep, dupA, imported } = await setup();
    const undo = await t.run(ctx => clearDuplicateSku(ctx, OWNER, {
      keepVariantId: keep, clearVariantIds: [dupA], expected: [{ variantId: dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7 }],
    }));
    await t.run(ctx => seedPendingImports(ctx, imported));
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { sku: 'ROB-019' }))).toEqual({ ready: false, conflicts: [] });
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { query: 'robe' }))).toEqual({ ready: false, conflicts: [] });
    expect(await t.run(ctx => checkSkuRestore(ctx, undo))).toEqual({ ok: false, reason: 'search_not_ready' });
    await expect(t.run(ctx => restoreClearedSku(ctx, OWNER, undo))).rejects.toMatchObject({ data: { code: 'PRODUCT_SEARCH_NOT_READY' } });
  });
});
