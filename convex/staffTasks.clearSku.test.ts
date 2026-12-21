// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { requireStaff } from './auth/model';
import { clearDuplicateSku as clearSku } from './commerce/model';
import { SKU_REPAIR_ACTOR } from './commerce/private/adjustments';
import { readOnlyCtx } from './concierge/staffTasks/task';
import { clearDuplicateSku } from './concierge/staffTasks/tasks/clearDuplicateSku';
import type schema from './schema';
import { createHarness } from './testing/harness';
import { seedDuplicateSku } from './testing/skuRepair.test-support';
import { asTestOwner } from './testing/staff.test-support';

type T = TestConvex<typeof schema>;
type Seed = Awaited<ReturnType<typeof seedDuplicateSku>>;
const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const changes = api.concierge.staffTasks.changes;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const ids = await t.run(seedDuplicateSku);
  return { t, owner, ...ids };
}

const request = (ids: Pick<Seed, 'keep' | 'dupA' | 'dupB'>, clear: Id<'productVariants'>[] = [ids.dupA, ids.dupB]) =>
  ({ kind: 'clear_duplicate_sku', args: { sku: 'ROB-019', keep_variant_id: ids.keep, clear_variant_ids: clear } }) as const;

const without = (doc: object, keys: string[]) => Object.fromEntries(Object.entries(doc).filter(([key]) => !keys.includes(key)));
/** The variants and products as the business sees them: everything but the revision counters and system fields. */
const catalogue = (t: T, ids: Seed) => t.run(async ctx => {
  const strip = (doc: object | null) => doc && without(doc, ['_creationTime', 'revision']);
  return {
    variants: await Promise.all([ids.keep, ids.dupA, ids.dupB, ids.towelVariant].map(async id => strip(await ctx.db.get(id)))),
    products: await Promise.all([ids.robe, ids.imported].map(async id => strip(await ctx.db.get(id)))),
  };
});
const change = (t: T, id: Id<'staffTaskChanges'>) => t.run(async ctx => (await ctx.db.get(id))!);
const history = (t: T) => t.run(ctx => ctx.db.query('commerceAdjustments').collect());
const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });

describe('Ask AI task: clear a duplicate SKU', () => {
  it('shows each variant on the card, clears on Confirm as the owner, and Undo puts everything back as it was', async () => {
    const { t, owner, ...ids } = await setup();
    const before = await catalogue(t, ids);
    const card = await owner.mutation(changes.prepare, { request: request(ids) });
    expect(card.card).toEqual({
      undo: { type: 'undoable' },
      rows: [
        { label: 'skuKeptBy', value: { type: 'text', text: 'Handwoven robe · Medium' } },
        { label: 'sku', value: { type: 'sku', sku: 'ROB-019' } },
        { label: 'variant', value: { type: 'text', text: 'Robe import · Medium (import)' } },
        { label: 'sku', before: { type: 'sku', sku: ' Ｒｏｂ-019 ' }, value: { type: 'sku', sku: null } },
        { label: 'variant', value: { type: 'text', text: 'Robe import · Large (import)' } },
        { label: 'sku', before: { type: 'sku', sku: 'rob-019' }, value: { type: 'sku', sku: null } },
      ],
    });
    // Preparing writes nothing.
    expect(await catalogue(t, ids)).toEqual(before);
    expect(await history(t)).toEqual([]);

    expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({
      status: 'confirmed', result: { rows: [{ label: 'skusCleared', value: { type: 'count', count: 2 } }] },
    });
    expect(await t.run(async ctx => [(await ctx.db.get(ids.dupA))!.sku ?? null, (await ctx.db.get(ids.dupB))!.sku ?? null])).toEqual([null, null]);
    const forward = await history(t);
    expect(forward).toHaveLength(3);
    for (const row of forward) {
      expect(row).toMatchObject({ actor: OWNER.tokenIdentifier, actorLabel: OWNER.email, origin: { via: 'askAi', changeId: card.changeId } });
      expect(row.clientKey.startsWith(`ask-ai:${card.changeId}:`)).toBe(true);
    }
    // Confirm again replays; nothing runs twice.
    expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'confirmed', replayed: true });
    expect(await history(t)).toHaveLength(3);

    const undoCard = await owner.mutation(changes.prepareUndo, { changeId: card.changeId });
    expect(undoCard.card.rows).toEqual([
      { label: 'variant', value: { type: 'text', text: 'Robe import · Medium (import)' } },
      { label: 'sku', before: { type: 'sku', sku: null }, value: { type: 'sku', sku: ' Ｒｏｂ-019 ' } },
      { label: 'variant', value: { type: 'text', text: 'Robe import · Large (import)' } },
      { label: 'sku', before: { type: 'sku', sku: null }, value: { type: 'sku', sku: 'rob-019' } },
    ]);
    expect(await owner.mutation(changes.confirm, { changeId: undoCard.changeId })).toEqual({
      status: 'confirmed', result: { rows: [{ label: 'skusRestored', value: { type: 'count', count: 2 } }] },
    });
    // Equal to before: SKUs, search fields, labels, prices and status; only the revision counters moved on.
    expect(await catalogue(t, ids)).toEqual(before);
    expect(await change(t, card.changeId)).toMatchObject({ undoneBy: undoCard.changeId });
    const back = (await history(t)).slice(3);
    expect(back).toHaveLength(3);
    for (const row of back) expect(row).toMatchObject({ actor: OWNER.tokenIdentifier, origin: { via: 'askAi', changeId: undoCard.changeId } });

    // Redo (undo of the undo) clears them again, under its own keys.
    const redo = await owner.mutation(changes.prepareUndo, { changeId: undoCard.changeId });
    expect(await owner.mutation(changes.confirm, { changeId: redo.changeId })).toMatchObject({ status: 'confirmed' });
    expect(await t.run(async ctx => (await ctx.db.get(ids.dupA))!.sku ?? null)).toBeNull();
    expect((await history(t)).filter(row => row.clientKey.startsWith(`ask-ai:${redo.changeId}:`))).toHaveLength(3);
  });

  it('goes stale on Confirm when a variant changed after the card was made', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await owner.mutation(changes.prepare, { request: request(ids, [ids.dupA]) });
    await t.run(ctx => ctx.db.patch(ids.dupA, { label: 'Renamed', revision: 6 }));
    expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    expect(await t.run(async ctx => (await ctx.db.get(ids.dupA))!.sku ?? null)).toBe(' Ｒｏｂ-019 ');
    expect(await history(t)).toEqual([]);
  });

  it('refuses a card for variants that do not share the SKU, the keeper itself, or more than five', async () => {
    const { owner, ...ids } = await setup();
    const prepare = (args: Record<string, unknown>) => owner.mutation(changes.prepare, { request: { kind: 'clear_duplicate_sku', args: { sku: 'ROB-019', keep_variant_id: ids.keep, clear_variant_ids: [ids.dupA], ...args } } as never });
    await expect(prepare({ clear_variant_ids: [ids.towelVariant] })).rejects.toEqual(refusal('sku_conflict_changed'));
    await expect(prepare({ sku: 'TOW-1' })).rejects.toEqual(refusal('sku_conflict_changed'));
    await expect(prepare({ clear_variant_ids: [ids.keep] })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ clear_variant_ids: [] })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ clear_variant_ids: [ids.dupA, ids.dupA] })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ clear_variant_ids: Array.from({ length: 6 }, () => ids.dupA) })).rejects.toEqual(refusal('invalid_args'));
  });

  it('refuses the undo once the product was edited since, at prepare and at Confirm', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await owner.mutation(changes.prepare, { request: request(ids, [ids.dupA]) });
    await owner.mutation(changes.confirm, { changeId: card.changeId });
    const undoCard = await owner.mutation(changes.prepareUndo, { changeId: card.changeId });
    await t.run(async ctx => ctx.db.patch(ids.imported, { name: 'Robe import (renamed)', revision: (await ctx.db.get(ids.imported))!.revision + 1 }));
    expect(await owner.mutation(changes.confirm, { changeId: undoCard.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    await expect(owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('changed_since'));
    expect(await t.run(async ctx => (await ctx.db.get(ids.dupA))!.sku ?? null)).toBeNull();
  });

  it('refuses the undo once another variant has taken the SKU', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await owner.mutation(changes.prepare, { request: request(ids) });
    await owner.mutation(changes.confirm, { changeId: card.changeId });
    await t.run(async ctx => {
      await ctx.db.patch(ids.keep, { sku: 'ROB-020', normalizedSku: 'rob-020' });
      await ctx.db.patch(ids.towelVariant, { sku: 'ROB-019', normalizedSku: 'rob-019' });
    });
    await expect(owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('sku_taken'));
  });

  it('finds conflicts for the AI and for the Tasks form, read only', async () => {
    const { t, owner, ...ids } = await setup();
    const [tool] = clearDuplicateSku.readTools;
    const read = await owner.run(async ctx => await tool.read!(readOnlyCtx(ctx), await requireStaff(ctx, 'manageTeam'), { query: 'robe' }));
    expect(read).toEqual({
      conflicts: [{
        sku: 'ROB-019', more_variants_share_it: false,
        variants: expect.arrayContaining([
          { variant_id: ids.keep, product: 'Handwoven robe', variant: 'Medium', sku: 'ROB-019', archived: false },
          { variant_id: ids.dupA, product: 'Robe import', variant: 'Medium (import)', sku: ' Ｒｏｂ-019 ', archived: false },
        ]),
      }],
    });
    const found = await owner.query(api.concierge.staffTasks.tasks.clearDuplicateSku.findConflicts, { search: ' rob-019 ' });
    expect(found).toHaveLength(1);
    expect(found[0].variants.map(row => row.variantId).sort()).toEqual([ids.keep, ids.dupA, ids.dupB].sort());
    expect(await owner.query(api.concierge.staffTasks.tasks.clearDuplicateSku.findConflicts, { search: 'TOW-1' })).toEqual([]);
    expect(await history(t)).toEqual([]);
  });

  it('runs the same helper as the operator command: the CLI keeps its system actor and keys', async () => {
    // The CLI, and the helper called directly with the system actor, on two identical catalogues.
    const cli = await setup();
    const direct = await setup();
    const args = (ids: Seed) => ({ variantId: ids.dupA, keepVariantId: ids.keep, expectedSku: ' Ｒｏｂ-019 ', expectedProductRevision: 7 });
    await cli.t.mutation(internal.commerce.stock.clearConflictingSku, args(cli));
    await direct.t.run(ctx => clearSku(ctx, SKU_REPAIR_ACTOR, {
      keepVariantId: direct.keep, clearVariantIds: [direct.dupA], expected: [{ variantId: direct.dupA, sku: ' Ｒｏｂ-019 ', productRevision: 7 }],
    }));
    const shape = (rows: Doc<'commerceAdjustments'>[]) => rows.map(row => without(row, ['_id', '_creationTime', 'fingerprint', 'recordedAt']));
    const [cliRows, directRows] = [await history(cli.t), await history(direct.t)];
    expect(shape(cliRows)).toEqual(shape(directRows));
    expect(cliRows.map(row => [row.actor, row.actorLabel, row.targetType, row.clientKey, 'origin' in row])).toEqual([
      ['system:stock-sku-repair', 'Stock SKU repair', 'product', `catalogue:${cli.imported}:8`, false],
      ['system:stock-sku-repair', 'Stock SKU repair', 'variant', `catalogue:${cli.dupA}:6`, false],
    ]);
    expect(await catalogue(cli.t, cli)).toEqual(await catalogue(direct.t, direct));
  });
});
