// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const stock = api.commerce.stock;

async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const manager = t.withIdentity({ email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'manager' });
  const branchId = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx, 'beach-shop');
    await ctx.db.insert('staffGrants', {
      role: 'manager', branchIds: [branchId], email: 'manager@example.com', tokenIdentifier: 'manager',
      createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    });
    return branchId;
  });
  const history = () => t.run(ctx => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stockBranchPolicy').eq('entityId', branchId)).collect());
  const unlockBlock = () => t.run(async ctx => {
    const policy = await ctx.db.query('stockBranchPolicies').withIndex('by_branch', q => q.eq('branchId', branchId)).unique();
    await ctx.db.patch(policy!._id, { blockUnlockedAt: Date.now() });
  });
  return { t, owner, manager, branchId, history, unlockBlock };
}

const refusal = (code: string) => ({ data: expect.objectContaining({ code }) as unknown });

it('starts every branch in Warn and lets only the owner change the mode', async () => {
  const { owner, manager, branchId } = await fixture();
  await expect(owner.query(stock.access, { branchId })).resolves.toMatchObject({
    sellMode: 'warn', blockUnlocked: false, canChangeMode: true, policyRevision: 0,
  });
  await expect(manager.query(stock.access, { branchId })).resolves.toMatchObject({ sellMode: 'warn', canChangeMode: false });
  await expect(manager.mutation(stock.setStockMode, { branchId, sellMode: 'off', reason: 'Stocktake later', expectedRevision: 0 }))
    .rejects.toThrow('Not authorized');
});

it('refuses Block until a whole-branch count unlocks it, and names the branch', async () => {
  const { owner, branchId, history, unlockBlock } = await fixture();
  await expect(owner.mutation(stock.setStockMode, { branchId, sellMode: 'block', expectedRevision: 0 }))
    .rejects.toMatchObject({ data: { code: 'stock_mode_locked', message: 'Count the whole beach-shop before using Block.' } });
  expect(await history()).toHaveLength(0);

  // Off first creates the policy row; then a count (seeded here) unlocks Block.
  expect(await owner.mutation(stock.setStockMode, { branchId, sellMode: 'off', reason: 'Opening week', expectedRevision: 0 })).toBe(1);
  await unlockBlock();
  await expect(owner.query(stock.access, { branchId })).resolves.toMatchObject({ sellMode: 'off', blockUnlocked: true, policyRevision: 1 });
  expect(await owner.mutation(stock.setStockMode, { branchId, sellMode: 'block', expectedRevision: 1 })).toBe(2);
  await expect(owner.query(stock.access, { branchId })).resolves.toMatchObject({ sellMode: 'block' });
});

it('needs a reason to loosen, not to tighten, and writes one history row per change', async () => {
  const { owner, branchId, history, unlockBlock } = await fixture();
  await expect(owner.mutation(stock.setStockMode, { branchId, sellMode: 'off', expectedRevision: 0 }))
    .rejects.toMatchObject({ data: { code: 'reason_required', message: 'Choose a reason first.' } });
  await expect(owner.mutation(stock.setStockMode, { branchId, sellMode: 'off', reason: '   ', expectedRevision: 0 }))
    .rejects.toMatchObject(refusal('reason_required'));
  expect(await owner.mutation(stock.setStockMode, { branchId, sellMode: 'off', reason: ' Shelves not counted yet ', expectedRevision: 0 })).toBe(1);
  // Tightening needs no reason.
  expect(await owner.mutation(stock.setStockMode, { branchId, sellMode: 'warn', expectedRevision: 1 })).toBe(2);
  // Saving the mode it already has changes nothing.
  expect(await owner.mutation(stock.setStockMode, { branchId, sellMode: 'warn', expectedRevision: 2 })).toBe(2);
  await unlockBlock();
  expect(await owner.mutation(stock.setStockMode, { branchId, sellMode: 'block', expectedRevision: 2 })).toBe(3);
  await expect(owner.mutation(stock.setStockMode, { branchId, sellMode: 'warn', expectedRevision: 3 }))
    .rejects.toMatchObject(refusal('reason_required'));
  expect(await owner.mutation(stock.setStockMode, { branchId, sellMode: 'warn', reason: 'Busy weekend', expectedRevision: 3 })).toBe(4);

  const rows = await history();
  expect(rows.map(row => [row.kind, row.before, row.after, row.reason, row.actor])).toEqual([
    ['sell_mode_changed', { sellMode: 'warn' }, { sellMode: 'off' }, 'Shelves not counted yet', 'owner@example.com'],
    ['sell_mode_changed', { sellMode: 'off' }, { sellMode: 'warn' }, undefined, 'owner@example.com'],
    ['sell_mode_changed', { sellMode: 'warn' }, { sellMode: 'block' }, undefined, 'owner@example.com'],
    ['sell_mode_changed', { sellMode: 'block' }, { sellMode: 'warn' }, 'Busy weekend', 'owner@example.com'],
  ]);
});

it('refuses a stale revision and shares the purchasing policy row without touching it', async () => {
  const { t, owner, branchId, history } = await fixture();
  await owner.mutation(stock.setBranchPolicy, { branchId, directOrder: true, directReceipt: false, overReceiptTolerancePct: 5, expectedRevision: 0 });
  await expect(owner.mutation(stock.setStockMode, { branchId, sellMode: 'off', reason: 'Opening week', expectedRevision: 0 }))
    .rejects.toMatchObject({ data: { code: 'STALE_STOCK_POLICY', message: 'This branch policy changed. Reload and try again.' } });
  expect(await history()).toHaveLength(0);
  expect(await owner.mutation(stock.setStockMode, { branchId, sellMode: 'off', reason: 'Opening week', expectedRevision: 1 })).toBe(2);
  // The purchasing save keeps the mode, and its stale revision is refused the same way.
  await expect(owner.mutation(stock.setBranchPolicy, { branchId, directOrder: false, directReceipt: false, expectedRevision: 1 }))
    .rejects.toMatchObject(refusal('STALE_STOCK_POLICY'));
  await owner.mutation(stock.setBranchPolicy, { branchId, directOrder: false, directReceipt: true, expectedRevision: 2 });
  const policy = await t.run(ctx => ctx.db.query('stockBranchPolicies').withIndex('by_branch', q => q.eq('branchId', branchId as Id<'branches'>)).unique());
  expect(policy).toMatchObject({ sellMode: 'off', directOrder: false, directReceipt: true, overReceiptTolerancePct: 5, revision: 3 });
});

it('names the branch in the locked refusal data, for the client copy', async () => {
  const { owner, branchId } = await fixture();
  await expect(owner.mutation(stock.setStockMode, { branchId, sellMode: 'block', expectedRevision: 0 }))
    .rejects.toMatchObject({ data: { code: 'stock_mode_locked', branchName: 'beach-shop' } });
});

it('shows stock mode history to the owner and to stock roles at that branch only', async () => {
  const { t, owner, branchId } = await fixture();
  await owner.mutation(stock.setStockMode, { branchId, sellMode: 'off', reason: 'Opening week', expectedRevision: 0 });
  const roles = { requester: true, approver: false, buyer: false, receiver: false, lead: false };
  const otherBranchId = await t.run(async ctx => {
    const otherBranchId = await seedTestBranch(ctx, 'hill-shop');
    for (const [email, stockAt] of [['elsewhere@example.com', otherBranchId], ['here@example.com', branchId]] as const) {
      const staffGrantId = await ctx.db.insert('staffGrants', {
        role: 'manager', branchIds: [branchId, otherBranchId], email, tokenIdentifier: email,
        createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
      });
      await ctx.db.insert('stockGrants', { staffGrantId, branchId: stockAt, roles, revision: 1, changedBy: 'owner', changedAt: 1 });
    }
    return otherBranchId;
  });
  const read = (who: { query: typeof owner.query }, entityId?: string) =>
    who.query(api.settings.recordHistory.list, { entityType: 'stockBranchPolicy', entityId, paginationOpts: { numItems: 10, cursor: null } });
  const elsewhere = t.withIdentity({ email: 'elsewhere@example.com', emailVerified: true, tokenIdentifier: 'elsewhere@example.com' });
  const here = t.withIdentity({ email: 'here@example.com', emailVerified: true, tokenIdentifier: 'here@example.com' });

  await expect(read(owner, branchId)).resolves.toMatchObject({ page: [{ reason: 'Opening week', actor: 'owner@example.com' }] });
  await expect(read(here, branchId)).resolves.toMatchObject({ page: [{ reason: 'Opening week' }] });
  // A stock role at another branch, or operations access without one, isn't enough.
  await expect(read(elsewhere, branchId)).rejects.toThrow();
  await expect(read(elsewhere, otherBranchId)).resolves.toMatchObject({ page: [] });
  // Every branch's history at once stays with the owner.
  await expect(read(here)).rejects.toThrow();
  await expect(read(owner)).resolves.toMatchObject({ page: [{ reason: 'Opening week' }] });
});
