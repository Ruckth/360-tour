// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import { resolveCommerceSettings } from '../commerce/model';
import schema from '../schema';
import { resortTodayIso } from '../shared/time';
import { asTestOwner } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const { commands } = api.pos;
const DEVICE = 'test-payment-device-aaaa';
const TAB = 'test-payment-tab-aaaaaaaa';

it('lists the bills with money pending, oldest first, with the amount, the method and the till', async () => {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner', name: 'Ploy' });
  await t.run((ctx) => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null) }));
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey: DEVICE });
  const load = { tillId, deviceKey: DEVICE };
  const pay = async (name: string, method: 'promptpay' | 'transfer', price: number) => {
    const { orderId } = await owner.mutation(commands.addItem.addItem, { item: { kind: 'extra', name, price } });
    const order = await t.run((ctx) => ctx.db.get(orderId));
    const started = await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey: TAB, load, clientKey: `attempt-${name}`, expectedRevision: order!.revision, expectedDue: price,
      businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: `leg-${name}`, method, amount: price }],
    });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    await owner.mutation(commands.armPaymentLeg.armPaymentLeg, { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey: TAB, load, legKey: `leg-${name}` });
    return orderId;
  };
  await expect(owner.query(api.pos.payDesk.waitingBills, {})).resolves.toEqual([]);
  const first = await pay('Tea', 'promptpay', 120000);
  const second = await pay('Cake', 'transfer', 5050);
  const rows = await owner.query(api.pos.payDesk.waitingBills, {});
  expect(rows).toMatchObject([
    { orderId: first, state: 'waiting', method: 'promptpay', amount: 120000, tillId, who: 'Ploy', mine: true },
    { orderId: second, state: 'waiting', method: 'transfer', amount: 5050 },
  ]);
  expect(rows[0].tillLabel).toMatch(/^Till /);
  expect(rows[0].title).toMatch(/\d/);
  expect(JSON.stringify(rows)).not.toContain('owner@example.com');
});
