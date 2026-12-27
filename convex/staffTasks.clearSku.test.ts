// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { requireStaff } from './auth/model';
import { SKU_REPAIR_ACTOR } from './commerce/private/adjustments';
import { clearDuplicateSku } from './commerce/private/aiTasks/clearDuplicateSku';
import { clearDuplicateSku as clearSku } from './commerce/private/skuRepair';
import { normalizeStockSku } from './commerce/private/stockCatalog';
import { prepareChange } from './concierge/staffTasks/engine';
import { readOnlyCtx } from './concierge/staffTasks/task';
import type schema from './schema';
import { createHarness } from './testing/harness';
import { seedDuplicateSku, seedHolders } from './testing/skuRepair.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

type T = TestConvex<typeof schema>;
type Seed = Awaited<ReturnType<typeof seedDuplicateSku>>;
const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const MANAGER = { email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'issuer|manager' };
const changes = api.concierge.staffTasks.changes;
const findConflicts = api.commerce.aiTasks.findConflicts;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** dupA is an import the search backfill has not reached; `indexAll` indexes it too (for a name search, see the seed). */
async function setup(options: { indexAll?: boolean } = {}) {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const ids = await t.run(ctx => seedDuplicateSku(ctx, options));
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
/** The edit-log rows one Ask AI change wrote (keys ask-ai:<changeId>:<product|variant>:<id>). */
const keysFor = async (t: T, changeId: Id<'staffTaskChanges'>) => (await history(t)).filter(row => row.clientKey.startsWith(`ask-ai:${changeId}:`));
type Owner = Awaited<ReturnType<typeof setup>>['owner'];
/** A card prepared and confirmed. */
async function confirmed(owner: Owner, req: ReturnType<typeof request>) {
  const card = await owner.mutation(changes.prepare, { request: req });
  await owner.mutation(changes.confirm, { changeId: card.changeId });
  return card;
}
const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });

describe('Ask AI task: clear a duplicate SKU', () => {
  it('shows each variant on the card and writes nothing while it waits', async () => {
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
    expect(await catalogue(t, ids)).toEqual(before);
    expect(await history(t)).toEqual([]);
  });

  it('clears on Confirm as the owner, under its own keys, and a second Confirm runs nothing', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await owner.mutation(changes.prepare, { request: request(ids) });
    expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({
      status: 'confirmed', result: { rows: [{ label: 'skusCleared', value: { type: 'count', count: 2 } }] },
    });
    expect(await t.run(async ctx => [(await ctx.db.get(ids.dupA))!.sku ?? null, (await ctx.db.get(ids.dupB))!.sku ?? null])).toEqual([null, null]);
    const forward = await history(t);
    expect(forward).toHaveLength(3);
    for (const row of forward) expect(row).toMatchObject({ actor: OWNER.tokenIdentifier, actorLabel: OWNER.email, origin: { via: 'askAi', changeId: card.changeId } });
    expect(await keysFor(t, card.changeId)).toHaveLength(3);
    expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'confirmed', replayed: true });
    expect(await history(t)).toHaveLength(3);
  });

  it('Undo puts everything back as it was, and the undo of the undo clears the SKUs again', async () => {
    const { t, owner, ...ids } = await setup();
    const before = await catalogue(t, ids);
    const card = await confirmed(owner, request(ids));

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
    // Equal to before: SKUs, search fields (none on the import), labels, prices and status; only revisions moved on.
    expect(await catalogue(t, ids)).toEqual(before);
    expect(await change(t, card.changeId)).toMatchObject({ undoneBy: undoCard.changeId });
    const back = await keysFor(t, undoCard.changeId);
    expect(back).toHaveLength(3);
    for (const row of back) expect(row).toMatchObject({ actor: OWNER.tokenIdentifier, origin: { via: 'askAi', changeId: undoCard.changeId } });

    const redo = await owner.mutation(changes.prepareUndo, { changeId: undoCard.changeId });
    expect(await owner.mutation(changes.confirm, { changeId: redo.changeId })).toEqual({
      status: 'confirmed', result: { rows: [{ label: 'skusCleared', value: { type: 'count', count: 2 } }] },
    });
    expect(await t.run(async ctx => (await ctx.db.get(ids.dupA))!.sku ?? null)).toBeNull();
    expect(await keysFor(t, redo.changeId)).toHaveLength(3);
  });

  it('goes stale on Confirm when a variant changed after the card was made', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await owner.mutation(changes.prepare, { request: request(ids, [ids.dupA]) });
    await t.run(ctx => ctx.db.patch(ids.dupA, { label: 'Renamed', revision: 6 }));
    expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    expect(await t.run(async ctx => (await ctx.db.get(ids.dupA))!.sku ?? null)).toBe(' Ｒｏｂ-019 ');
    expect(await history(t)).toEqual([]);
  });

  it('refuses a card for variants that do not share the SKU, the keeper itself, more than five, or a SKU over 100 characters', async () => {
    const { t, owner, ...ids } = await setup();
    const prepare = (args: Record<string, unknown>) => owner.mutation(changes.prepare, { request: { kind: 'clear_duplicate_sku', args: { sku: 'ROB-019', keep_variant_id: ids.keep, clear_variant_ids: [ids.dupA], ...args } } as never });
    await expect(prepare({ clear_variant_ids: [ids.towelVariant] })).rejects.toEqual(refusal('sku_conflict_changed'));
    await expect(prepare({ sku: 'TOW-1' })).rejects.toEqual(refusal('sku_conflict_changed'));
    await expect(prepare({ clear_variant_ids: [ids.keep] })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ clear_variant_ids: [] })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ clear_variant_ids: [ids.dupA, ids.dupA] })).rejects.toEqual(refusal('invalid_args'));
    // Six distinct variants that all share the SKU: refused for the count alone.
    const six = await t.run(ctx => seedHolders(ctx, ids.robe, 'ROB-019', 6));
    await expect(prepare({ clear_variant_ids: six })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ clear_variant_ids: six.slice(0, 5) })).resolves.toMatchObject({ changeId: expect.any(String) });
    await expect(prepare({ sku: `ROB-019${' '.repeat(94)}` })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ sku: `ROB-019${' '.repeat(93)}` })).resolves.toMatchObject({ changeId: expect.any(String) });
  });

  it('refuses the undo once the product was edited since, at prepare and at Confirm', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await confirmed(owner, request(ids, [ids.dupA]));
    const undoCard = await owner.mutation(changes.prepareUndo, { changeId: card.changeId });
    await t.run(async ctx => ctx.db.patch(ids.imported, { name: 'Robe import (renamed)', revision: (await ctx.db.get(ids.imported))!.revision + 1 }));
    expect(await owner.mutation(changes.confirm, { changeId: undoCard.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    await expect(owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('changed_since'));
    expect(await t.run(async ctx => (await ctx.db.get(ids.dupA))!.sku ?? null)).toBeNull();
  });

  it('warns before clearing when more than 20 holders would remain and never offers an impossible Undo', async () => {
    const { t, owner, ...ids } = await setup();
    await t.run(ctx => seedHolders(ctx, ids.robe, 'ROB-019', 20));
    const card = await confirmed(owner, request(ids));
    expect(card.card.undo).toEqual({ type: 'irreversible' });
    expect(await owner.query(changes.get, { changeId: card.changeId })).toMatchObject({ status: 'confirmed', undo: null });
    await expect(owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('irreversible'));
  });

  it('requires a fresh card if the last safe group grows beyond the undo limit before Confirm', async () => {
    const { t, owner, ...ids } = await setup();
    await t.run(ctx => seedHolders(ctx, ids.robe, 'ROB-019', 19));
    const card = await owner.mutation(changes.prepare, { request: request(ids) });
    expect(card.card.undo).toEqual({ type: 'undoable' });
    await t.run(ctx => seedHolders(ctx, ids.robe, 'ROB-019', 1));
    expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    expect(await history(t)).toEqual([]);
  });

  it('refuses the undo once another variant has taken the SKU', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await confirmed(owner, request(ids));
    await t.run(async ctx => {
      await ctx.db.patch(ids.keep, { sku: 'ROB-020', normalizedSku: 'rob-020' });
      await ctx.db.patch(ids.towelVariant, { sku: 'ROB-019', normalizedSku: 'rob-019' });
    });
    await expect(owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('sku_taken'));
  });

  it('finds conflicts for the AI and for the Tasks form, read only', async () => {
    const { t, owner, ...ids } = await setup({ indexAll: true });
    const [tool] = clearDuplicateSku.readTools;
    const read = await owner.run(async ctx => await tool.read!(readOnlyCtx(ctx), await requireStaff(ctx, 'manageTeam'), { query: 'robe' }));
    expect(read).toEqual({
      search_ready: true,
      conflicts: [{
        sku: 'ROB-019', more_variants_share_it: false,
        variants: expect.arrayContaining([
          { variant_id: ids.keep, product: 'Handwoven robe', variant: 'Medium', sku: 'ROB-019', archived: false },
          { variant_id: ids.dupA, product: 'Robe import', variant: 'Medium (import)', sku: ' Ｒｏｂ-019 ', archived: false },
        ]),
      }],
    });
    const found = await owner.query(findConflicts, { search: ' rob-019 ' });
    expect(found.ready).toBe(true);
    expect(found.conflicts).toHaveLength(1);
    expect(found.conflicts[0].variants.map(row => row.variantId).sort()).toEqual([ids.keep, ids.dupA, ids.dupB].sort());
    expect(await owner.query(findConflicts, { search: 'TOW-1' })).toEqual({ ready: true, conflicts: [] });
    // By a product name: the robe's SKU and its three variants.
    const byName = await owner.query(findConflicts, { search: 'handwoven' });
    expect(byName.conflicts.map(conflict => [conflict.sku, conflict.variants.length])).toEqual([['ROB-019', 3]]);
    expect(await history(t)).toEqual([]);
  });

  it('marks archived variants, and every variant of an archived product, for the form and the AI', async () => {
    const { t, owner, ...ids } = await setup();
    const [tool] = clearDuplicateSku.readTools;
    const archivedOf = async () => {
      const form = (await owner.query(findConflicts, { search: 'ROB-019' })).conflicts[0].variants;
      const ai = (await owner.run(async ctx => await tool.read!(readOnlyCtx(ctx), await requireStaff(ctx, 'manageTeam'), { sku: 'ROB-019' }))) as {
        conflicts: { variants: { variant_id: string; archived: boolean }[] }[];
      };
      return {
        form: Object.fromEntries(form.map(row => [row.variantId, row.archived])),
        ai: Object.fromEntries(ai.conflicts[0].variants.map(row => [row.variant_id, row.archived])),
      };
    };
    await t.run(ctx => ctx.db.patch(ids.dupA, { status: 'archived' }));
    const variantOnly = { [ids.keep]: false, [ids.dupA]: true, [ids.dupB]: false };
    expect(await archivedOf()).toEqual({ form: variantOnly, ai: variantOnly });
    await t.run(ctx => ctx.db.patch(ids.robe, { status: 'archived' }));
    const withProduct = { [ids.keep]: true, [ids.dupA]: true, [ids.dupB]: false };
    expect(await archivedOf()).toEqual({ form: withProduct, ai: withProduct });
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

    // Bad input is refused with the CLI's own code: a keeper that no longer exists.
    const gone = await setup();
    await gone.t.run(ctx => ctx.db.delete(gone.keep));
    await expect(gone.t.mutation(internal.commerce.stock.clearConflictingSku, args(gone))).rejects.toEqual(refusal('STOCK_SKU_CONFLICT_CHANGED'));
    expect(await history(gone.t)).toEqual([]);
  });

  it('refuses to clear the duplicates again once the variant that kept the SKU changed it', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await confirmed(owner, request(ids));
    const undoCard = await owner.mutation(changes.prepareUndo, { changeId: card.changeId });
    await owner.mutation(changes.confirm, { changeId: undoCard.changeId });
    // The keeper's SKU changes ROB-019 → ROB-999, bumping its revision and its product's.
    await t.run(async ctx => {
      const keep = (await ctx.db.get(ids.keep))!;
      const robe = (await ctx.db.get(ids.robe))!;
      await ctx.db.patch(ids.keep, { sku: 'ROB-999', normalizedSku: 'rob-999', revision: keep.revision + 1 });
      await ctx.db.patch(ids.robe, { revision: robe.revision + 1 });
    });
    await expect(owner.mutation(changes.prepareUndo, { changeId: undoCard.changeId })).rejects.toEqual(refusal('changed_since'));

    // Prepared while the keeper still had it, then the keeper changes before Confirm: stale, nothing cleared.
    const fresh = await setup();
    const first = await confirmed(fresh.owner, request(fresh));
    const back = await fresh.owner.mutation(changes.prepareUndo, { changeId: first.changeId });
    await fresh.owner.mutation(changes.confirm, { changeId: back.changeId });
    const redo = await fresh.owner.mutation(changes.prepareUndo, { changeId: back.changeId });
    await fresh.t.run(ctx => ctx.db.patch(fresh.keep, { sku: 'ROB-999', normalizedSku: 'rob-999' }));
    expect(await fresh.owner.mutation(changes.confirm, { changeId: redo.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    expect(await fresh.t.run(async ctx => [(await ctx.db.get(fresh.dupA))!.sku, (await ctx.db.get(fresh.dupB))!.sku])).toEqual([' Ｒｏｂ-019 ', 'rob-019']);
  });

  it('refuses a manager the lookup and the card, though managers have operations access', async () => {
    const { t } = await setup();
    await t.run(async ctx => {
      const branchId = await seedTestBranch(ctx);
      await ctx.db.insert('staffGrants', { role: 'manager', email: MANAGER.email, tokenIdentifier: MANAGER.tokenIdentifier, branchIds: [branchId], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'system:test' });
    });
    const ids = await t.run(async ctx => {
      const keep = (await ctx.db.query('productVariants').collect()).find(row => row.sku === 'ROB-019')!;
      const others = (await ctx.db.query('productVariants').collect()).filter(row => row._id !== keep._id && normalizeStockSku(row.sku ?? '') === 'rob-019');
      return { keep: keep._id, dupA: others[0]._id, dupB: others[1]._id };
    });
    const manager = t.withIdentity(MANAGER);
    await expect(manager.query(findConflicts, { search: 'ROB-019' })).rejects.toEqual(refusal('not_authorized'));
    // The prepare endpoint is for owners already; the engine refuses a manager's actor too (the task is owner-only).
    await expect(manager.mutation(changes.prepare, { request: request(ids) })).rejects.toEqual(refusal('not_authorized'));
    await expect(manager.run(async ctx => await prepareChange(ctx, await requireStaff(ctx, 'operations'), { ...request(ids), source: 'menu' })))
      .rejects.toEqual(refusal('not_authorized'));
    expect(await t.run(ctx => ctx.db.query('staffTaskChanges').collect())).toEqual([]);
  });

  it('goes stale on Confirm when only a product revision moved, or only the exact SKU spelling changed', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await owner.mutation(changes.prepare, { request: request(ids, [ids.dupA]) });
    await t.run(ctx => ctx.db.patch(ids.imported, { revision: 8 }));
    expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });

    // ' Ｒｏｂ-019 ' → 'ROB-019': still the same SKU once normalized, and the variant revision did not move.
    const spelled = await setup();
    const second = await spelled.owner.mutation(changes.prepare, { request: request(spelled, [spelled.dupA]) });
    await spelled.t.run(ctx => ctx.db.patch(spelled.dupA, { sku: 'ROB-019' }));
    expect(await spelled.owner.mutation(changes.confirm, { changeId: second.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    expect(await history(t)).toEqual([]);
    expect(await history(spelled.t)).toEqual([]);
  });

  it('never lets an archived variant keep the SKU: refused at prepare, and stale if archived before Confirm', async () => {
    const archivedVariant = await setup();
    await archivedVariant.t.run(ctx => ctx.db.patch(archivedVariant.keep, { status: 'archived' }));
    await expect(archivedVariant.owner.mutation(changes.prepare, { request: request(archivedVariant) })).rejects.toEqual(refusal('sku_keeper_archived'));
    const archivedProduct = await setup();
    await archivedProduct.t.run(ctx => ctx.db.patch(archivedProduct.robe, { status: 'archived' }));
    await expect(archivedProduct.owner.mutation(changes.prepare, { request: request(archivedProduct) })).rejects.toEqual(refusal('sku_keeper_archived'));
    // An archived variant may still lose the SKU.
    const loses = await setup();
    await loses.t.run(ctx => ctx.db.patch(loses.dupA, { status: 'archived' }));
    expect((await loses.owner.mutation(changes.prepare, { request: request(loses, [loses.dupA]) })).changeId).toBeTruthy();

    // Archived (status only, no revision bump) between the card and Confirm: the variant, then its product.
    for (const archive of ['variant', 'product'] as const) {
      const { t, owner, ...ids } = await setup();
      const card = await owner.mutation(changes.prepare, { request: request(ids) });
      await t.run(ctx => (archive === 'variant' ? ctx.db.patch(ids.keep, { status: 'archived' }) : ctx.db.patch(ids.robe, { status: 'archived' })));
      expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'sku_keeper_archived' });
      expect(await history(t)).toEqual([]);
    }
    // Any other edit to the keeper or its product between the card and Confirm makes the card stale too.
    for (const bump of ['variant', 'product'] as const) {
      const { t, owner, ...ids } = await setup();
      const card = await owner.mutation(changes.prepare, { request: request(ids) });
      await t.run(ctx => (bump === 'variant' ? ctx.db.patch(ids.keep, { revision: 9 }) : ctx.db.patch(ids.robe, { revision: 9 })));
      expect(await owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    }
  });

  it('tells the form and the AI that search is not ready while imports wait for the backfill, without throwing', async () => {
    const { t, owner, ...ids } = await setup();
    await t.run(async ctx => {
      for (let i = 0; i < 51; i += 1) {
        await ctx.db.insert('productVariants', { productId: ids.imported, optionValueIds: [], label: `Import ${i}`, sku: `IMP-${i}`, price: 100, status: 'active', revision: 1 });
      }
    });
    expect(await owner.query(findConflicts, { search: 'ROB-019' })).toEqual({ ready: false, conflicts: [] });
    const [tool] = clearDuplicateSku.readTools;
    expect(await owner.run(async ctx => await tool.read!(readOnlyCtx(ctx), await requireStaff(ctx, 'manageTeam'), { sku: 'ROB-019' })))
      .toEqual({ search_ready: false, conflicts: [] });
  });

  it('refuses the undo card while imports wait for the backfill, as a refusal and not a crash', async () => {
    const { t, owner, ...ids } = await setup();
    const card = await confirmed(owner, request(ids));
    await t.run(async ctx => {
      for (let i = 0; i < 51; i += 1) {
        await ctx.db.insert('productVariants', { productId: ids.towel, optionValueIds: [], label: `Import ${i}`, sku: `IMP-${i}`, price: 100, status: 'active', revision: 1 });
      }
    });
    await expect(owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('PRODUCT_SEARCH_NOT_READY'));
  });
});
