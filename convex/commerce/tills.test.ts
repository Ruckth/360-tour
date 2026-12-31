// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { readBudget } from '../lib/readBudget';
import schema from '../schema';
import { sha256 } from '../shared/displayTokens';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { assertAttemptPaymentAdmission } from './private/paymentAdmission';

/** Which devices may take payment: each browser is one till, and a retired one never pays again. */
const modules = import.meta.glob('/convex/**/*.ts');
const { acknowledge, list, retire } = api.commerce.tills;
const { getAccess } = api.commerce.settings;
const FIRST = 'till-test-device-first', SECOND = 'till-test-device-second';
const refusal = (code: string) => ({ data: expect.objectContaining({ code }) });

async function fixture() {
  const t = convexTest(schema, modules);
  await t.run(async ctx => {
    const branchIds = [await seedTestBranch(ctx)];
    for (const role of ['manager', 'cashier'] as const) {
      await ctx.db.insert('staffGrants', { branchIds, role, email: `${role}@example.com`, tokenIdentifier: role, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
    }
  });
  const as = (who: string) => t.withIdentity({ email: `${who}@example.com`, tokenIdentifier: who, emailVerified: true });
  return { t, owner: await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' }), manager: as('manager'), cashier: as('cashier') };
}
const admit = (t: Awaited<ReturnType<typeof fixture>>['t'], load?: { tillId: Id<'tills'>; deviceKey?: string }) => t.run(ctx => assertAttemptPaymentAdmission(ctx, load));

it('makes one till per device, however often and by whomever Checkout opens there', async () => {
  const { t, owner, manager, cashier } = await fixture();
  expect((await cashier.query(getAccess, { deviceKey: FIRST })).till).toBeNull();
  const [one, again, other] = await Promise.all([
    cashier.mutation(acknowledge, { deviceKey: FIRST }), manager.mutation(acknowledge, { deviceKey: FIRST }), cashier.mutation(acknowledge, { deviceKey: SECOND }),
  ]);
  expect(again).toEqual(one);
  expect(other.tillId).not.toBe(one.tillId);
  expect((await cashier.query(getAccess, { deviceKey: FIRST })).till).toEqual({ tillId: one.tillId, retired: false });
  // The device's own key is never stored, only its hash.
  const rows = await t.run(ctx => ctx.db.query('tills').collect());
  expect(rows.map(row => row.paymentDeviceHash).sort()).toEqual([await sha256(FIRST), await sha256(SECOND)].sort());
  expect(JSON.stringify(rows)).not.toContain(FIRST);
  expect(await owner.query(list, {})).toEqual({
    tills: [other, one].map(({ tillId }) => ({ tillId, label: `Till ${rows.find(row => row._id === tillId)!.number}`, since: rows.find(row => row._id === tillId)!._creationTime })), more: false,
  });
  await expect(cashier.mutation(acknowledge, { deviceKey: 'too-short' })).rejects.toMatchObject(refusal('TILL_NEEDS_RELOAD'));
});

it('offers only the active branches this person works at, and refuses the rest a product sale', async () => {
  const { t, owner, cashier } = await fixture();
  const { away, closed } = await t.run(async ctx => {
    const away = await seedTestBranch(ctx, 'away');
    const closed = await seedTestBranch(ctx, 'closed');
    await ctx.db.patch(closed, { state: 'archived' });
    return { away, closed };
  });
  const offered = async (who: typeof cashier) => (await who.query(getAccess, { deviceKey: FIRST })).branches.map(branch => branch.branchId);
  const mine = await offered(cashier);
  expect(mine).toHaveLength(1);
  expect(mine).not.toContain(away);
  const all = await offered(owner);
  expect(all).toEqual(expect.arrayContaining([...mine, away]));
  expect(all).not.toContain(closed);
});

it("admits a payment only on the device's own till, in two reads", async () => {
  const { t, cashier } = await fixture();
  const { tillId } = await cashier.mutation(acknowledge, { deviceKey: FIRST });
  const second = await cashier.mutation(acknowledge, { deviceKey: SECOND });
  for (const load of [undefined, { tillId }, { tillId, deviceKey: 'never-seen-device-key-01' }, { tillId, deviceKey: SECOND }, { tillId: second.tillId, deviceKey: FIRST }]) {
    await expect(admit(t, load)).rejects.toMatchObject(refusal('TILL_NEEDS_RELOAD'));
  }
  expect(await t.run(async ctx => {
    const till = await assertAttemptPaymentAdmission(ctx, { tillId, deviceKey: FIRST });
    const { documents, ranges } = readBudget(ctx);
    return { tillId: till._id, documents, ranges };
  })).toEqual({ tillId, documents: 1, ranges: 1 });
});

it('keeps a till that a page of an earlier version already registered', async () => {
  const { t, cashier } = await fixture();
  const tillId = await t.run(async ctx => ctx.db.insert('tills', {
    key: 'payment', paymentDeviceHash: await sha256(FIRST), paymentRollout: { acknowledged: { mode: 'attempts', revision: 0, at: 1 } },
  }));
  expect(await cashier.mutation(acknowledge, { deviceKey: FIRST })).toEqual({ tillId });
  await expect(admit(t, { tillId, deviceKey: FIRST })).resolves.toMatchObject({ _id: tillId });
  // Such a page still sends the till and the rules revision it loaded with.
  expect((await cashier.query(getAccess, { deviceKey: FIRST, tillId, loadedRevision: 0 })).till).toEqual({ tillId, retired: false });
});

it('retires a lost till once its payments are finished, and never lets it pay again', async () => {
  const { t, owner, manager, cashier } = await fixture();
  const { tillId } = await cashier.mutation(acknowledge, { deviceKey: FIRST });
  const kept = await cashier.mutation(acknowledge, { deviceKey: SECOND });
  await expect(cashier.mutation(retire, { tillId, reason: 'Broken iPad' })).rejects.toThrow('Not authorized');
  await expect(cashier.query(list, {})).rejects.toThrow('Not authorized');
  await expect(manager.mutation(retire, { tillId, reason: '  ' })).rejects.toMatchObject(refusal('INVALID_ADJUSTMENT_REASON'));
  const open = await t.run(async ctx => {
    const orderId = await ctx.db.insert('orders', { status: 'draft', orderNumber: 1, currency: 'THB', itemCount: 1, hasItems: true, total: 60000, due: 60000, revision: 1, createdBy: 'cashier', createdAt: 1, updatedAt: 1 });
    return ctx.db.insert('paymentAttempts', {
      orderId, key: 'open', fingerprint: 'open', status: 'collecting', legs: [], owner: 'cashier', tillId, ownerRevision: 1, createdAt: 1, updatedAt: 1,
      reviewedRequest: { revision: 1, due: 60000, customers: [], vouchers: [], businessDate: '2026-11-19', settingsRevision: 0 },
    });
  });
  await expect(manager.mutation(retire, { tillId, reason: 'Broken iPad' })).rejects.toMatchObject(refusal('PAYMENTS_STILL_OPEN'));
  await t.run(ctx => ctx.db.patch('paymentAttempts', open, { status: 'resolved' }));

  await manager.mutation(retire, { tillId, reason: 'Broken iPad' });
  await manager.mutation(retire, { tillId, reason: 'Pressed twice' });
  expect((await owner.query(list, {})).tills.map(till => till.tillId)).toEqual([kept.tillId]);
  expect((await cashier.query(getAccess, { deviceKey: FIRST })).till).toEqual({ tillId, retired: true });
  await expect(cashier.mutation(acknowledge, { deviceKey: FIRST })).rejects.toMatchObject(refusal('TILL_NEEDS_RELOAD'));
  await expect(admit(t, { tillId, deviceKey: FIRST })).rejects.toMatchObject(refusal('TILL_NEEDS_RELOAD'));
  await expect(admit(t, { tillId: kept.tillId, deviceKey: SECOND })).resolves.toMatchObject({ _id: kept.tillId });
  expect(await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'till').eq('entityId', tillId)).collect()))
    .toMatchObject([{ kind: 'till_retired', actor: 'manager@example.com', after: { reason: 'Broken iPad' } }]);
});
