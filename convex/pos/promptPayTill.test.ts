// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import { resolveCommerceSettings } from '../commerce/model';
import schema from '../schema';
import { resortTodayIso } from '../shared/time';
import { asTestOwner } from '../testing/staff.test-support';
import { displayOrderState } from './private/displayView';

const modules = import.meta.glob('/convex/**/*.ts');
const { commands } = api.pos;
const DEVICE = 'test-payment-device-aaaa';
const TAB = 'test-payment-tab-aaaaaaaa';
const ACCOUNT = { version: 1, bankName: 'Test Bank', accountName: 'Cove Company Limited', accountNumber: '123-4-56789-0', promptPayId: '0105555123450' };

it('asks for exactly the part that is out, on the till and on the customer display, and only with a saved number', async () => {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const { orderId } = await owner.mutation(commands.addItem.addItem, { item: { kind: 'extra', name: 'Tea', price: 60050 } });
  await t.run((ctx) => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null) }));
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey: DEVICE });
  await t.run(async (ctx) => {
    await ctx.db.patch(tillId, { orderId, leaseId: 'lease' });
    await ctx.db.insert('displayDriverLeases', { tillId, leaseId: 'lease', expiresAt: Date.now() + 60_000 } as never);
  });
  const shown = () => t.run(async (ctx) => (await displayOrderState(ctx, await ctx.db.get(tillId))) as { promptPay?: unknown });
  await expect(owner.query(api.pos.payDesk.promptPayAccount, {})).resolves.toBeNull();

  const order = await t.run((ctx) => ctx.db.get(orderId));
  const load = { tillId, deviceKey: DEVICE };
  const started = await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey: TAB, load, clientKey: 'attempt-a', expectedRevision: order!.revision, expectedDue: 60050,
    businessDate: resortTodayIso(), customers: [], vouchers: [],
    legs: [{ key: 'qr-1', method: 'promptpay', amount: 40001 }, { key: 'cash-1', method: 'cash', amount: 20049 }],
  });
  if (started.status !== 'ready') throw new Error(JSON.stringify(started));
  const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey: TAB };
  await owner.mutation(commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'qr-1' });
  // No number saved: exactly as before.
  expect((await shown()).promptPay).toBeUndefined();

  await t.run((ctx) => ctx.db.insert('siteSettings', { key: 'default', updatedAt: 1, updatedByEmail: 'owner@example.com',
    guestPaymentConfig: { revision: 1, transferAccount: ACCOUNT, updatedAt: 1, updatedByEmail: 'owner@example.com' } }));
  await expect(owner.query(api.pos.payDesk.promptPayAccount, {})).resolves.toEqual({ promptPayId: ACCOUNT.promptPayId, accountName: ACCOUNT.accountName });
  expect((await shown()).promptPay).toEqual({ promptPayId: ACCOUNT.promptPayId, accountName: ACCOUNT.accountName, amount: 40001 });

  await owner.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'qr-1', outcome: 'taken' });
  expect((await shown()).promptPay).toBeUndefined();
});
