// @vitest-environment edge-runtime
import { seedTestBranch, asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api, internal } from './_generated/api';
import { requireStaff } from './auth/model';
import { reportHealth } from './marketing/model';
import schema from './schema';
import { returnedBackfilled } from './pos/private/returnedOrders';
import { adjust, type AdjustmentCommand, type AdjustmentWriter } from './commerce/private/adjustments';

/** Settings › Checkout rules on the server: who may change what, once, with its history. */
const modules = import.meta.glob('./**/*.ts');
const settings = api.commerce.settings;
const refusal = (code: string) => ({ data: expect.objectContaining({ code }) });
const edit = (expectedRevision: number, clientKey: string, reason = 'Announced desk update') =>
  ({ expectedRevision, clientKey, reason });

async function fixture(seedPrimary = true) {
  const t = convexTest(schema, modules);
  await t.run(async ctx => {
    if (seedPrimary) await seedTestBranch(ctx);
    const grant = async (tokenIdentifier: string, role: 'manager' | 'cashier') =>
      ctx.db.insert('staffGrants', { branchIds: [await seedTestBranch(ctx, 'payment-test-desk')],
        role, email: `${tokenIdentifier}@example.com`, tokenIdentifier,
        createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
      });
    await grant('cashier', 'cashier');
    await grant('manager', 'manager');
  });
  const as = (tokenIdentifier: string) => t.withIdentity({
    email: `${tokenIdentifier}@example.com`, tokenIdentifier, emailVerified: true,
  });
  return { t, owner: await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' }), manager: as('manager'), cashier: as('cashier') };
}

it('provisions a fresh resort ready to take payment on its first till', async () => {
  const t = convexTest(schema, modules);
  const primaryBranch = { name: 'Reception', slug: 'main-desk',
    issuer: { legalName: 'Resort Ltd', taxId: '1234', branchCode: '00001', address: 'Main road' } };
  const args = { scenario: 'new-resort' as const, primaryBranch };
  await expect(t.mutation(internal.maintenance.seed.seedAll, { scenario: 'new-resort' })).rejects.toThrow('primary branch profile');
  const result = await t.mutation(internal.maintenance.seed.seedAll, args);
  expect(result.counts).toMatchObject({ branches: 1, commerceSettings: 1, tills: 0, properties: 0, orders: 0, voucherTemplates: 0 });
  const owner = await asTestOwner(t, { email: 'owner@resort.test', emailVerified: true });
  expect(await t.run(ctx => ctx.db.query('branches').first())).toMatchObject({ ...primaryBranch, state: 'active' });
  const deviceKey = 'd'.repeat(40);
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey });
  await owner.mutation(settings.updateRules, { ...edit(1, 'fresh-install-products'), switches: { products: 'everyone' } });
  expect(await owner.query(settings.getAccess, { deviceKey })).toMatchObject({
    till: { tillId, retired: false }, canSell: { products: true }, branches: [{ name: 'Reception' }],
  });
  // A new install needs no list backfill.
  expect(await t.run(ctx => returnedBackfilled(ctx))).toBe(true);
  // Nor do the reports wait for a fill.
  expect(await t.run(ctx => Promise.all((['marketing', 'missingSeller', 'profit'] as const).map(async report => (await reportHealth(ctx, report, false)).ready)))).toEqual([true, true, true]);
  await expect(t.mutation(internal.maintenance.seed.seedAll, args)).rejects.toThrow('empty database');
});

it('resolves dormant defaults without writing any rows', async () => {
  const { t, owner, cashier } = await fixture(false);
  expect(await owner.query(settings.getRules, {})).toMatchObject({
    revision: 0, canEdit: true,
    terms: { unusedFullRefundDays: 7, refundDueDays: { card: 45, cashOrTransfer: 15 }, allowSessionTransfer: true },
    switches: { products: 'off', vouchers: 'off', sessionPackages: 'off', mixedPackages: 'off' },
  });
  expect(await cashier.query(settings.getAccess, {})).toMatchObject({
    settingsRevision: 0, till: null,
    canSell: { products: false, vouchers: false, sessionPackages: false, mixedPackages: false },
  });
  expect(await owner.query(api.commerce.tills.list, {})).toEqual({ tills: [], more: false });
  expect(await t.run(ctx => ctx.db.query('commerceSettings').take(1))).toEqual([]);
  expect(await t.run(ctx => ctx.db.query('branches').withIndex('by_key', q => q.eq('key', 'koh-samui')).take(1))).toEqual([]);
});

it('applies one settings adjustment, replays matching payloads and preserves the audit and revision', async () => {
  const { t, owner } = await fixture();
  const command = { ...edit(0, 'terms', 'Updated refund terms'), terms: { unusedFullRefundDays: 10, allowSessionTransfer: false } };
  const result = await owner.mutation(settings.updateRules, command);
  expect(result).toMatchObject({ status: 'applied', revision: 1 });
  expect(await owner.mutation(settings.updateRules, {
    ...command, terms: { allowSessionTransfer: false, unusedFullRefundDays: 10 },
  })).toEqual(result);
  await expect(owner.mutation(settings.updateRules, { ...command, terms: { unusedFullRefundDays: 11 } }))
    .rejects.toMatchObject(refusal('ADJUSTMENT_KEY_CONFLICT'));
  await expect(owner.mutation(settings.updateRules, { ...command, clientKey: 'other-key' }))
    .rejects.toMatchObject(refusal('STALE_ADJUSTMENT_REVISION'));
  await expect(owner.mutation(settings.updateRules, { ...command, ...edit(1, 'empty-reason', ' ') }))
    .rejects.toMatchObject(refusal('INVALID_ADJUSTMENT_REASON'));
  expect(await owner.query(settings.getRules, {})).toMatchObject({
    revision: 1, terms: { unusedFullRefundDays: 10, allowSessionTransfer: false, packageValidityDays: 180 },
  });
  const { rows, audits } = await t.run(async ctx => ({
    rows: await ctx.db.query('commerceSettings').take(2),
    audits: await ctx.db.query('commerceAdjustments').take(2),
  }));
  expect(rows).toHaveLength(1);
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({
    _id: result.adjustmentId, targetType: 'settings', targetId: rows[0]._id, kind: 'updateSettings',
    actor: 'owner', actorLabel: 'owner@example.com', reasonText: 'Updated refund terms',
    revisionBefore: 0, revisionAfter: 1, before: { unusedFullRefundDays: 7, allowSessionTransfer: true },
    after: { unusedFullRefundDays: 10, allowSessionTransfer: false },
  });
});

it('shows each settings change in the page History with its rules before and after, to owners and managers only', async () => {
  const { owner, manager, cashier } = await fixture();
  await owner.mutation(settings.updateRules, {
    ...edit(0, 'terms', 'Adviser said so'), terms: { refundDueDays: { cashOrTransfer: 15, card: 30 }, allowSessionTransfer: false },
  });
  await owner.mutation(settings.updateRules, { ...edit(1, 'switch'), switches: { products: 'managers' } });
  const { settingsId } = await owner.query(settings.getRules, {});
  expect(settingsId).not.toBeNull();
  const target = { targetType: 'settings' as const, targetId: settingsId! };
  const page = await manager.query(api.commerce.history.staffPage, { target, paginationOpts: { numItems: 20, cursor: null } });
  expect(page.page.map(entry => entry.fact)).toEqual([{ key: 'rulesChanged' }, { key: 'rulesChanged' }]);
  expect(page.page[0].changes).toEqual([{ field: 'saleSwitches.products', before: 'off', after: 'managers' }]);
  expect(page.page[1]).toMatchObject({
    staff: { actorName: 'owner@example.com', reasonText: 'Adviser said so' },
    changes: [
      { field: 'refundDueDays.card', before: 45, after: 30 },
      { field: 'allowSessionTransfer', before: true, after: false },
    ],
  });
  expect((await cashier.query(api.commerce.history.staffPage, { target, paginationOpts: { numItems: 20, cursor: null } })).page).toEqual([]);
});

it('authorizes the field groups before reading or replaying an edit', async () => {
  const { t, owner, manager, cashier } = await fixture();
  const terms = { ...edit(0, 'terms'), terms: { pointsVatTreatment: 'payment' as const } };
  const switches = { ...edit(0, 'switch'), switches: { products: 'managers' as const } };
  // Managers read the rules but can't change D20 rules or sale switches.
  for (const actor of [manager, cashier]) {
    await expect(actor.mutation(settings.updateRules, terms)).rejects.toThrow('Not authorized');
    await expect(actor.mutation(settings.updateRules, switches)).rejects.toThrow('Not authorized');
  }
  await expect(cashier.query(settings.getRules, {})).rejects.toThrow('Not authorized');
  expect(await manager.query(settings.getRules, {})).toMatchObject({ canEdit: false, settingsId: null, revision: 0 });
  expect(await owner.query(settings.getRules, {})).toMatchObject({ canEdit: true });
  await owner.mutation(settings.updateRules, terms);
  await t.run(async ctx => {
    const grant = await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'owner@example.com')).unique();
    await ctx.db.delete(grant!._id);
  });
  await expect(owner.mutation(settings.updateRules, terms)).rejects.toThrow('Not authorized');
});

it('leaves settings edits to the owner and runs target scope before replay', async () => {
  const { t, owner, manager, cashier } = await fixture();
  await owner.mutation(settings.updateRules, { ...edit(0, 'terms'), terms: { unusedFullRefundDays: 10 } });
  const stored = await t.run(ctx => ctx.db.query('commerceSettings').withIndex('by_key', q => q.eq('key', 'default')).unique());
  if (!stored) throw new Error('Missing settings');
  const command: AdjustmentCommand = {
    target: { targetType: 'settings', targetId: stored._id },
    kind: 'updateSettings', input: { unusedFullRefundDays: 10 }, expectedRevision: 0,
    clientKey: 'terms', reasonCode: 'other', reasonText: 'Announced desk update',
  };
  const writer: AdjustmentWriter = {
    assertScope: async () => { throw new Error('Scope denied'); },
    prepare: async () => { throw new Error('Replay should never prepare another edit'); },
  };
  await expect(owner.run(async ctx => adjust(ctx, await requireStaff(ctx, 'checkout'), command, writer))).rejects.toThrow('Scope denied');
  // The former payment switch's own inputs opened this to managers; nothing does now.
  for (const input of [command.input, { paused: true }, { paymentsMode: 'attempts' }] satisfies AdjustmentCommand['input'][]) {
    for (const actor of [manager, cashier]) {
      await expect(actor.run(async ctx => adjust(ctx, await requireStaff(ctx, 'checkout'), { ...command, input }, writer)))
        .rejects.toMatchObject(refusal('ADJUSTMENT_FORBIDDEN'));
    }
  }
});

it('keeps one of two edits saved at once, and replays only that one', async () => {
  const { t, owner } = await fixture();
  const command = (days: number) => ({ ...edit(0, `edit-${days}`), terms: { unusedFullRefundDays: days } });
  const results = await Promise.allSettled([10, 20].map(days => owner.mutation(settings.updateRules, command(days))));
  expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  const winner = results.findIndex(result => result.status === 'fulfilled');
  const days = [10, 20][winner];
  expect(await owner.mutation(settings.updateRules, command(days))).toEqual((results[winner] as PromiseFulfilledResult<unknown>).value);
  await expect(owner.mutation(settings.updateRules, { ...command(days), reason: 'Different reason' })).rejects.toMatchObject(refusal('ADJUSTMENT_KEY_CONFLICT'));
  await expect(owner.mutation(settings.updateRules, command([20, 10][winner]))).rejects.toMatchObject(refusal('STALE_ADJUSTMENT_REVISION'));
  expect(await owner.query(settings.getRules, {})).toMatchObject({ revision: 1, terms: { unusedFullRefundDays: days } });
  expect(await t.run(ctx => ctx.db.query('commerceAdjustments').collect())).toHaveLength(1);
});
