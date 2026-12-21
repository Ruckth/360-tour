// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import schema from '../schema';
import { insertChangeId, seedDuplicateSku } from '../testing/skuRepair.test-support';
import { checkSkuRestore, clearDuplicateSku, findSkuConflicts, restoreClearedSku, type SkuUndo } from './model';

const modules = import.meta.glob('/convex/**/*.ts');
const OWNER = { tokenIdentifier: 'issuer|owner', email: 'owner@example.com' };

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(seedDuplicateSku);
  return { t, ...ids };
}

describe('duplicate SKU repair', () => {
  it('finds variants sharing a SKU, by the SKU in any form or by a product name, and nothing for a unique SKU', async () => {
    const { t, keep, dupA, dupB } = await setup();
    const bySku = await t.run(ctx => findSkuConflicts(ctx, OWNER, { sku: '  ＲＯＢ-019' }));
    expect(bySku).toHaveLength(1);
    expect(bySku[0]).toMatchObject({ more: false });
    expect(bySku[0].variants.map(row => row.variantId).sort()).toEqual([keep, dupA, dupB].sort());
    expect(bySku[0].variants.find(row => row.variantId === dupA)).toMatchObject({
      productName: 'Robe import', variantLabel: 'Medium (import)', sku: ' Ｒｏｂ-019 ', variantRevision: 5, productRevision: 7, variantStatus: 'active',
    });
    const byName = await t.run(ctx => findSkuConflicts(ctx, OWNER, { query: 'handwoven' }));
    expect(byName.map(conflict => conflict.variants.length)).toEqual([3]);
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { sku: 'TOW-1' }))).toEqual([]);
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { query: 'towel' }))).toEqual([]);
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { query: '   ' }))).toEqual([]);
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
    expect(await t.run(ctx => findSkuConflicts(ctx, OWNER, { sku: 'ROB-019' }))).toEqual([]);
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
    expect((await t.run(ctx => findSkuConflicts(ctx, OWNER, { sku: 'rob-019' })))[0].variants).toHaveLength(3);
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
});
