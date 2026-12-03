// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import type { FunctionArgs } from 'convex/server';
import { api } from './_generated/api';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';
import { resolveCommerceSettings } from './commerce/model';
import { resortTodayIso } from './shared/time';

const modules = import.meta.glob('./**/*.ts');
const first = api.pos.commands.startPaymentAttempt.startPaymentAttempt;
const arm = api.pos.commands.armPaymentLeg.armPaymentLeg;
const record = api.pos.commands.recordPaymentLeg.recordPaymentLeg;
const collect = api.pos.commands.settleOrder.settlePaymentAttempt;
const settleDirect = api.pos.commands.settleOrder.settleOrder;
const rollout = api.commerce.paymentCutover;
const range = { minimum: 10000, maximum: 15000, deposit: 3500, conditions: 'Condition reviewed with the guest' };
const DEVICE = 'test-range-device-aaa1';
const TAB = 'test-range-browser-tab-aaa1';
const tender = { method: 'card' as const, amount: 10000 };

async function setup(kind: 'room' | 'service', mode: 'direct' | 'attempts') {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const { propertyId, serviceId } = await t.run(async ctx => ({
    propertyId: await ctx.db.insert('properties', {
      slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB',
      maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [],
      status: 'active', directDiscountPercent: 0,
    }),
    serviceId: await ctx.db.insert('services', {
      slug: 'massage', name: 'Massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0,
      price: 10000, currency: 'THB', staffIds: [], status: 'active', createdAt: Date.now(), updatedAt: Date.now(),
    }),
  }));
  const item = kind === 'room' ? { kind, propertyId } : { kind, serviceId, durationMin: 60 };
  const newOrder = async () => {
    const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item });
    const order = (await t.run(ctx => ctx.db.get(orderId)))!;
    return { orderId, expectedRevision: order.revision, expectedDue: 10000 };
  };
  const order = await newOrder();
  const switchMode = () => t.run(ctx => kind === 'room'
    ? ctx.db.patch(propertyId, { rangedPrice: range })
    : ctx.db.patch(serviceId, { options: [{ durationMin: 60, price: 10000, rangedPrice: range }, { durationMin: 90, price: 15000 }] }));
  await t.run(ctx => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), paymentsMode: mode }));
  return { t, owner, order, switchMode, newOrder, item };
}

it.each(['room', 'service'] as const)('refuses a stale bare %s in direct settlement and review', async kind => {
  const { t, owner, order, switchMode, item } = await setup(kind, 'direct');
  await switchMode();
  await expect(owner.mutation(api.pos.commands.addItem.addItem, { item })).rejects.toThrow(/ranged pricing|nightly range/);
  await expect(owner.mutation(rollout.openDirectPanel, {
    orderId: order.orderId, panelKey: 'initial-range-panel', deviceKey: DEVICE, tabKey: TAB,
    instruction: { revision: order.expectedRevision, due: order.expectedDue, tenders: [tender] },
  })).rejects.toThrow('now uses ranged pricing');
  await expect(owner.mutation(settleDirect, {
    ...order, idempotencyKey: 'direct-stale-range', tenders: [tender],
  })).rejects.toThrow('now uses ranged pricing');
  expect(await t.run(ctx => ctx.db.query('orderPayments').first())).toBeNull();
});

it('honors a direct instruction saved while the standalone room was still fixed', async () => {
  const { owner, order, switchMode } = await setup('room', 'direct');
  const registration = { panelKey: 'accepted-range-panel', deviceKey: DEVICE, tabKey: TAB };
  const instruction = { revision: order.expectedRevision, due: order.expectedDue, tenders: [tender] };
  const { tillId } = await owner.mutation(rollout.openDirectPanel, { orderId: order.orderId, instruction, ...registration });
  await switchMode();
  await expect(owner.mutation(rollout.instructDirectPanel, { orderId: order.orderId, instruction, tillId, ...registration })).resolves.toBeNull();
  await expect(owner.mutation(settleDirect, {
    ...order, ...registration, tillId, idempotencyKey: 'direct-frozen-rate', tenders: [tender],
  })).resolves.toMatchObject({ replayed: false });
});

it.each(['room', 'service'] as const)('requires current pricing to start or arm a %s attempt and preserves an already instructed price', async kind => {
  const { t, owner, order, switchMode, newOrder } = await setup(kind, 'attempts');
  const { tillId } = await owner.mutation(rollout.acknowledge, { deviceKey: DEVICE, loadedMode: 'attempts', loadedRevision: 0 });
  const load = { tillId, deviceKey: DEVICE, loadedMode: 'attempts' as const, loadedRevision: 0 };
  const request = (cart: typeof order, clientKey: string): FunctionArgs<typeof first> => ({
    ...cart, tillId, tabKey: TAB, load, clientKey, businessDate: resortTodayIso(), customers: [], vouchers: [],
    legs: [{ ...tender, key: 'card-1' }],
  });
  async function start(cart: typeof order, key: string) {
    const result = await owner.mutation(first, request(cart, key));
    if (result.status !== 'ready') throw new Error(JSON.stringify(result));
    return { attemptId: result.attempt.attemptId, ownerRevision: result.attempt.ownerRevision, tillId, tabKey: TAB };
  }
  const accepted = await start(order, 'attempt-instructed');
  const stale = await start(await newOrder(), 'attempt-not-instructed');
  const draft = await newOrder();
  await expect(owner.mutation(arm, { ...accepted, load, legKey: 'card-1' })).resolves.toHaveProperty('status', 'instruct');
  await switchMode();
  const refusal = { status: 'refused', code: kind === 'room' ? 'RANGED_ROOM_DIRECT_SALE' : 'RANGED_SERVICE_DIRECT_SALE' };
  await expect(owner.mutation(first, request(draft, 'attempt-stale-draft'))).resolves.toMatchObject(refusal);
  await expect(owner.mutation(arm, { ...stale, load, legKey: 'card-1' })).resolves.toMatchObject(refusal);
  await expect(owner.mutation(record, { ...accepted, legKey: 'card-1', outcome: 'taken', reference: 'approved' })).resolves.toHaveProperty('status', 'recorded');
  await expect(owner.mutation(collect, accepted)).resolves.toMatchObject({ status: 'settled', replayed: false });
  expect(await t.run(ctx => ctx.db.query('orderPayments').take(2))).toMatchObject([tender]);
});
