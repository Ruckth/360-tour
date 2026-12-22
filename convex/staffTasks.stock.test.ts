// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest';
import en from '../messages/commerce/en.json';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { StockRoles } from './commerce/private/stockAccess';
import { asTestOwner } from './testing/staff.test-support';
import { addCountStaff, countBase, fakeCountTimers, refusal, seedCountItem } from './testing/stockCount.test-support';

/*
 * The three Ask AI stock tasks through the card endpoints (prepare, Confirm, Undo): each needs the stock role its
 * screen needs at the branch, and none moves stock.
 */

fakeCountTimers();

const text = (value: string) => ({ type: 'text', text: value });
const choice = (value: string) => ({ type: 'choice', choice: value });
const count = (value: number) => ({ type: 'count', count: value });

async function setup(roles: Partial<StockRoles> = { requester: true, lead: true }) {
  const base = await countBase();
  const { t, owner, branchId, otherBranchId } = base;
  const seed = await t.run(async ctx => {
    const ownerGrant = (await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', 'owner')).unique())!;
    for (const branch of [branchId, otherBranchId]) {
      await ctx.db.insert('stockGrants', {
        branchId: branch, staffGrantId: ownerGrant._id, revision: 1, changedBy: 'owner', changedAt: 1,
        roles: { requester: false, approver: false, buyer: false, receiver: false, lead: false, ...roles },
      });
    }
    await addCountStaff(ctx, { email: 'approver@example.com', tokenIdentifier: 'approver', role: 'manager', branchIds: [branchId], roles: { approver: true, requester: true, lead: true } });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
    return { robe: await seedCountItem(ctx, branchId, categoryId, { name: 'Linen robe', sku: 'ROB-019', onHand: 2 }) };
  });
  const prepare = (kind: string, args: Record<string, unknown>) =>
    owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind, args } as never });
  const confirm = (changeId: Id<'staffTaskChanges'>) => owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId });
  const undo = (changeId: Id<'staffTaskChanges'>) => owner.mutation(api.concierge.staffTasks.changes.prepareUndo, { changeId });
  const run = async (kind: string, args: Record<string, unknown>) => {
    const { changeId, card } = await prepare(kind, args);
    return { changeId, card, done: await confirm(changeId) };
  };
  const movements = () => t.run(async ctx => (await ctx.db.query('stockMovements').collect()).length);
  return { ...base, ...seed, prepare, confirm, undo, run, movements };
}

describe('request stock', () => {
  it('saves and sends one request, and Undo takes it back without moving stock', async () => {
    const f = await setup();
    const moved = await f.movements();
    const { changeId, card, done } = await f.run('request_stock', { branch_id: f.branchId, variant_id: f.robe, quantity: 6, note: 'For the weekend' });
    expect(card.rows).toEqual(expect.arrayContaining([
      { label: 'stockItem', value: text('Linen robe · Standard (ROB-019)') }, { label: 'requestedUnits', value: count(6) },
      { label: 'requestGoes', value: choice('forApproval') },
    ]));
    expect(done).toMatchObject({ status: 'confirmed' });
    const [request] = await f.t.run(ctx => ctx.db.query('purchaseRequests').collect());
    expect(request).toMatchObject({ status: 'awaiting_approval', requesterKey: 'owner' });
    const back = await f.undo(changeId);
    // One way: the card must not promise that this Undo can itself be undone.
    expect(back.card.undo).toEqual({ type: 'irreversible' });
    expect((await f.confirm(back.changeId)).status).toBe('confirmed');
    expect((await f.t.run(ctx => ctx.db.query('purchaseRequests').collect())).filter(row => row.status !== 'deleted')).toEqual([]);
    // Taken back for good: there is nothing to redo.
    await expect(f.undo(back.changeId)).rejects.toThrow();
    expect(await f.movements()).toBe(moved);
  });

  it('tells another owner, who has the role too, that only the person who asked can take it back', async () => {
    const f = await setup();
    const { changeId } = await f.run('request_stock', { branch_id: f.branchId, variant_id: f.robe, quantity: 6 });
    const second = await asTestOwner(f.t, { email: 'second-owner@example.com', emailVerified: true, tokenIdentifier: 'owner2' });
    await f.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', 'owner2')).unique())!;
      await ctx.db.insert('stockGrants', { branchId: f.branchId, staffGrantId: grant._id, revision: 1, changedBy: 'owner', changedAt: 1, roles: { requester: true, approver: false, buyer: false, receiver: false, lead: false } });
    });
    await expect(second.mutation(api.concierge.staffTasks.changes.prepareUndo, { changeId })).rejects.toMatchObject(refusal('STOCK_NOT_REQUESTER'));
    expect(en.Commerce.assistant.reasons).toHaveProperty('STOCK_NOT_REQUESTER');
  });

  it('is refused once an approver has decided, and without the requester role', async () => {
    const f = await setup();
    const { changeId } = await f.run('request_stock', { branch_id: f.branchId, variant_id: f.robe, quantity: 6 });
    await f.t.run(async ctx => {
      const request = (await ctx.db.query('purchaseRequests').first())!;
      await ctx.db.patch(request._id, { status: 'approved', revision: request.revision + 1 });
    });
    await expect(f.undo(changeId)).rejects.toMatchObject(refusal('changed_since'));
    const none = await setup({ lead: true });
    await expect(none.prepare('request_stock', { branch_id: none.branchId, variant_id: none.robe, quantity: 1 }))
      .rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  });
});

describe('set a reorder point', () => {
  const point = (f: Awaited<ReturnType<typeof setup>>) => f.t.run(ctx => ctx.db.query('stockReorderPoints').first());

  it('sets it, Undo puts it back, and redo sets it again, without moving stock', async () => {
    const f = await setup();
    const moved = await f.movements();
    const { changeId, card } = await f.run('set_reorder_point', { branch_id: f.branchId, variant_id: f.robe, quantity: 5 });
    expect(card.rows).toContainEqual({ label: 'reorderPoint', before: choice('none'), value: count(5) });
    expect((await point(f))?.quantity).toBe(5);
    const back = await f.undo(changeId);
    await f.confirm(back.changeId);
    expect((await point(f))?.quantity).toBeUndefined();
    const again = await f.undo(back.changeId);
    await f.confirm(again.changeId);
    expect((await point(f))?.quantity).toBe(5);
    expect(await f.movements()).toBe(moved);
  });

  it('refuses the same number, a later change and a person without the lead role', async () => {
    const f = await setup();
    const args = { branch_id: f.branchId, variant_id: f.robe, quantity: 5 };
    const { changeId } = await f.run('set_reorder_point', args);
    await expect(f.prepare('set_reorder_point', args)).rejects.toMatchObject(refusal('reorder_point_unchanged'));
    await f.run('set_reorder_point', { ...args, quantity: 8 });
    await expect(f.undo(changeId)).rejects.toMatchObject(refusal('changed_since'));
    const none = await setup({ requester: true });
    await expect(none.prepare('set_reorder_point', { branch_id: none.branchId, variant_id: none.robe, quantity: 5 }))
      .rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  });
});

describe('draft a transfer', () => {
  const args = (f: Awaited<ReturnType<typeof setup>>) => ({ branch_id: f.branchId, destination_id: f.otherBranchId, variant_id: f.robe, quantity: 2 });
  const transfers = (f: Awaited<ReturnType<typeof setup>>) => f.t.run(ctx => ctx.db.query('stockTransfers').collect());

  it('makes a draft that moves nothing, and Undo cancels it', async () => {
    const f = await setup();
    const moved = await f.movements();
    const { changeId, done } = await f.run('draft_transfer', args(f));
    expect(done).toMatchObject({ status: 'confirmed' });
    expect(await transfers(f)).toMatchObject([{ state: 'draft', originId: f.branchId, destinationId: f.otherBranchId }]);
    const back = await f.undo(changeId);
    expect(back.card.undo).toEqual({ type: 'irreversible' });
    await f.confirm(back.changeId);
    expect(await transfers(f)).toMatchObject([{ state: 'cancelled' }]);
    await expect(f.undo(back.changeId)).rejects.toThrow();
    expect(await f.movements()).toBe(moved);
  });

  it('refuses the same branch twice, a draft someone changed, and a person without the requester role', async () => {
    const f = await setup();
    await expect(f.prepare('draft_transfer', { ...args(f), destination_id: f.branchId })).rejects.toMatchObject(refusal('INVALID_TRANSFER_BRANCHES'));
    const { changeId } = await f.run('draft_transfer', args(f));
    await f.t.run(async ctx => {
      const draft = (await ctx.db.query('stockTransfers').first())!;
      await ctx.db.patch(draft._id, { revision: 1 });
    });
    await expect(f.undo(changeId)).rejects.toMatchObject(refusal('changed_since'));
    const none = await setup({ lead: true });
    await expect(none.prepare('draft_transfer', args(none))).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  });
});

it('gives a manager nothing: Ask AI stays for owners', async () => {
  const f = await setup();
  const manager = f.as('approver@example.com', 'approver');
  await expect(manager.mutation(api.concierge.staffTasks.changes.prepare, {
    request: { kind: 'set_reorder_point', args: { branch_id: f.branchId, variant_id: f.robe, quantity: 3 } } as never,
  })).rejects.toThrow('Not authorized');
});
