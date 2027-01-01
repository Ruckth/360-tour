// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import { resolveCommerceSettings } from '../commerce/model';
import schema from '../schema';
import { resortTodayIso } from '../shared/time';
import { asTestOwner } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const { commands, displays } = api.pos;
const DEVICE = 'test-payment-device-aaaa';
const TAB = 'test-payment-tab-aaaaaaaa';
const CLIENT = 'test-client-id-aaaaaaaa';
const LEASE = 'test-lease-id-aaaaaaaaaa';
const ACCOUNT = { version: 1, bankName: 'Test Bank', accountName: 'Cove Company Limited', accountNumber: '123-4-56789-0', promptPayId: '0105555123450' };

/** Through `displays.current` itself: its return check refuses a field it does not know, and the guest then sees no bill. */
it('shows a paired display who to pay and how much while a PromptPay part is asked for', async () => {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  await t.run((ctx) => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null) }));
  await t.run((ctx) => ctx.db.insert('siteSettings', { key: 'default', updatedAt: 1, updatedByEmail: 'owner@example.com',
    guestPaymentConfig: { revision: 1, transferAccount: ACCOUNT, updatedAt: 1, updatedByEmail: 'owner@example.com' } }));
  const { orderId } = await owner.mutation(commands.addItem.addItem, { item: { kind: 'extra', name: 'Tea', price: 60050 } });
  const pairing = await t.mutation(displays.startPairing, {});
  if (pairing.status !== 'pending') throw new Error('pairing');
  await owner.mutation(displays.approveCode, { code: pairing.code, clientId: CLIENT });
  await owner.mutation(displays.showOrder, { orderId, clientId: CLIENT, leaseId: LEASE });
  const shown = () => t.query(displays.current, { token: pairing.token });
  await expect(shown()).resolves.toMatchObject({ state: 'order', due: 60050 });

  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey: DEVICE });
  const load = { tillId, deviceKey: DEVICE };
  const order = await t.run((ctx) => ctx.db.get(orderId));
  const started = await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey: TAB, load, clientKey: 'attempt-a', expectedRevision: order!.revision, expectedDue: 60050,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'qr-1', method: 'promptpay', amount: 60050 }],
  });
  if (started.status !== 'ready') throw new Error(JSON.stringify(started));
  await owner.mutation(commands.armPaymentLeg.armPaymentLeg, { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey: TAB, load, legKey: 'qr-1' });
  await expect(shown()).resolves.toMatchObject({ state: 'order', promptPay: { promptPayId: ACCOUNT.promptPayId, accountName: ACCOUNT.accountName, amount: 60050 } });
  // More than a Thai QR can carry: the bill without a QR.
  const attemptId = started.attempt.attemptId;
  await t.run(async (ctx) => {
    const attempt = (await ctx.db.get(attemptId))!;
    await ctx.db.patch(attemptId, { legs: attempt.legs.map((leg) => ({ ...leg, amount: 100_000_000 })) });
  });
  expect(await shown()).not.toHaveProperty('promptPay');
});
