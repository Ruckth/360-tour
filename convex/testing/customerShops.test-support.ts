import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { resolveCommerceSettings } from '../commerce/model';
import { NOON, TODAY, visitWorld } from './customerVisit.test-support';

/** Many made-up shops whose bills come only from Checkout's own commands, the same shop for the same seed. */
const DEVICE = 'test-payment-device-shop';
const TAB = 'test-payment-tab-shop-aaaa';

/** mulberry32: the same shop for the same seed. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = state + 0x6D2B79F5 >>> 0;
    let t = Math.imul(state ^ state >>> 15, 1 | state);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  const int = (below: number) => Math.floor(next() * below);
  return { int, chance: (share: number) => next() < share, pick: <T>(list: readonly T[]): T | undefined => list[int(list.length)] };
}

export const done: Record<string, number> = {};
export const refused: Record<string, string> = {};
export const totals = { shops: 0, bills: 0, rows: 0 };

/**
 * `deposits`: stays may have money taken before their bill, and bills are settled more often, for a test of
 * the money rows (it draws two more kinds of command, so the same seed makes another shop).
 */
export async function shop(seed: number, modules: Record<string, () => Promise<unknown>>, options: { deposits?: boolean } = {}) {
  const rng = random(seed);
  const base = await visitWorld(modules);
  const { t, owner } = base;
  await t.run(ctx => ctx.db.insert('commerceSettings', {
    key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'attempts',
    saleSwitches: { products: 'off', vouchers: 'off', sessionPackages: 'off', mixedPackages: 'off', memberships: 'everyone' },
  }));
  const { tillId } = await owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey: DEVICE, loadedMode: 'attempts', loadedRevision: 0 });
  const load = { tillId, deviceKey: DEVICE, loadedMode: 'attempts' as const, loadedRevision: 0 };
  const commands = api.pos.commands;
  const doc = <T extends 'orders' | 'bookings' | 'appointments' | 'customers'>(id: Id<T>) => t.run(ctx => ctx.db.get(id));
  const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const openBills = async () => (await t.run(ctx => ctx.db.query('orders').collect())).filter(order => order.status === 'draft' && order.hasItems);
  const anyBill = async () => rng.pick(await openBills());
  const linesOf = (orderId: Id<'orders'>) => t.run(ctx => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect());

  const people: Id<'customers'>[] = [];
  for (const name of ['Ada', 'Bo', 'Cy', 'Di']) people.push(await owner.mutation(api.pos.customers.createCustomer, { name: `${name} Example` }));
  const person = () => rng.pick(people)!;
  const stays: Id<'bookings'>[] = [];
  const visits: Id<'appointments'>[] = [];
  for (let n = rng.int(4) + 1; n > 0; n--) {
    stays.push(await base.stay('2026-11-08', '2026-11-12', rng.chance(0.9) ? { customerId: person() } : {}));
  }
  for (let n = rng.int(6) + 3; n > 0; n--) {
    const kind = rng.pick(['past', 'today', 'future'] as const)!;
    const id = await base.appointment({
      ...(rng.chance(0.85) ? { customerId: person() } : {}), date: kind === 'past' ? '2026-11-09' : kind === 'future' ? '2026-11-11' : TODAY,
      time: `${10 + visits.length}:00`, status: kind === 'past' ? 'completed' : 'booked',
    });
    if (rng.chance(0.35)) await t.run(ctx => ctx.db.patch(id, { bookingId: rng.pick(stays)! }));
    visits.push(id);
  }
  const addOnId = await t.run(ctx => ctx.db.insert('stayAddOns', {
    name: 'BBQ set', description: '', price: 900, currency: 'THB', chargeUnit: 'per_evening', vatProfile: 'standard', noticeHours: 0,
    limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [], requiresConfirmation: false, questionPreferences: {}, status: 'active', revision: 1, createdAt: NOON, updatedAt: NOON,
  }));
  const planId = await owner.mutation(api.pos.memberships.createPlan, { name: 'Gold', price: 3000, durationMonths: 12, discountPercent: 1000, categories: ['services', 'extras'] });
  const { couponId } = await owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'SPA100', benefit: { kind: 'fixed', amount: 100 }, scope: 'services' });
  await owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });

  let keys = 0;
  const startPay = async (orderId: Id<'orders'>, parts: number) => {
    const { order, totals: sum } = await view(orderId);
    const first = parts > 1 ? Math.floor(sum.due / 2) : sum.due;
    const legs = sum.due > 0 ? [first, sum.due - first].filter(amount => amount > 0).map((amount, index) => ({ key: `leg-${keys}-${index}`, method: 'card' as const, amount })) : [];
    return await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey: TAB, load, clientKey: `shop-attempt-${seed}-${++keys}`, expectedRevision: order.revision!, expectedDue: sum.due, businessDate: TODAY,
      customers: order.customerId ? [{ customerId: order.customerId, revision: (await doc(order.customerId))!.revision ?? 0 }] : [], vouchers: [], legs,
    });
  };
  /** Takes the first `taken` parts; all of them settles the bill. */
  const pay = async (orderId: Id<'orders'>, parts: number, taken: number) => {
    const started = await startPay(orderId, parts);
    if (started.status !== 'ready') throw new Error(`not ready: ${started.status} ${JSON.stringify(started).slice(0, 300)}`);
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey: TAB };
    for (const leg of started.attempt.legs.slice(0, taken)) {
      await owner.mutation(commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: leg.key });
      await owner.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: leg.key, outcome: 'taken' });
    }
    if (taken >= started.attempt.legs.length) await owner.mutation(commands.settleOrder.settlePaymentAttempt, attempt);
  };
  const need = <T>(value: T | undefined | null): T => { if (value === undefined || value === null) throw new Error('nothing to act on'); return value; };

  const ops: [string, number, () => Promise<unknown>][] = [
    ['calendar stay', 5, () => owner.mutation(commands.openOrderForLink.openOrderForLink, { bookingId: need(rng.pick(stays)) })],
    ['calendar visit', 6, () => owner.mutation(commands.openOrderForLink.openOrderForLink, { appointmentId: need(rng.pick(visits)) })],
    ['till sale', 2, () => owner.mutation(commands.addItem.addItem, { ...(rng.chance(0.6) ? { customerId: person() } : {}), item: { kind: 'extra', name: 'Spa oil', price: 500 } })],
    ['goods on a bill', 3, async () => owner.mutation(commands.addItem.addItem, { orderId: need(await anyBill())._id, item: { kind: 'extra', name: 'Minibar', price: 300 } })],
    ['fee', 4, async () => {
      const appointmentId = need(rng.pick(visits));
      const status = rng.pick(['no_show', 'cancelled'] as const)!;
      await t.run(ctx => ctx.db.patch(appointmentId, { status }));
      const bill = rng.chance(0.6) ? await anyBill() : undefined;
      return await owner.mutation(commands.addAppointmentFee.addAppointmentFee, { appointmentId, kind: status === 'no_show' ? 'no_show' : 'late_cancellation', amount: 700, ...(bill ? { orderId: bill._id } : {}) });
    }],
    ['trip add-on', 3, async () => {
      const bill = rng.chance(0.4) ? await anyBill() : undefined;
      return await owner.mutation(commands.addItem.addItem, { ...(bill ? { orderId: bill._id } : {}), item: { kind: 'stay_addon', stayAddOnId: addOnId, tripBookingId: need(rng.pick(stays)) } });
    }],
    ['trip link', 2, async () => owner.mutation(commands.linkTripStay.linkTripStay, { orderId: need(await anyBill())._id, tripBookingId: need(rng.pick(stays)) })],
    ['attach', 4, async () => {
      const source = rng.chance(0.3) ? { bookingId: need(rng.pick(stays)) } : { appointmentId: need(rng.pick(visits)) };
      const bill = rng.chance(0.8) ? await anyBill() : undefined;
      return await owner.mutation(commands.attach.attach, { ...(bill ? { orderId: bill._id } : {}), ...source });
    }],
    ['move a row', 3, async () => {
      const from = need(await anyBill());
      const line = need(rng.pick((await linesOf(from._id)).filter(row => row.appointmentId)));
      const to = need(rng.pick((await openBills()).filter(order => order._id !== from._id)));
      await owner.mutation(commands.removeLine.removeLine, { lineId: line._id });
      return await owner.mutation(commands.attach.attach, { orderId: to._id, appointmentId: line.appointmentId! });
    }],
    ['split', 3, async () => {
      const bill = need(rng.pick((await openBills()).filter(order => order.bookingId)));
      const result = await owner.mutation(commands.splitStayPayment.splitStayPayment, { orderId: bill._id, expectedRevision: bill.revision!, clientKey: `split-${seed}-${++keys}` });
      if (result.status !== 'split') throw new Error('not split');
    }],
    ['void', 2, async () => {
      const bill = need(await anyBill());
      if (rng.chance(0.5)) return await owner.mutation(commands.discardOrder.discardOrder, { orderId: bill._id, expectedRevision: bill.revision!, idempotencyKey: `discard-${seed}-${++keys}` });
      await pay(bill._id, 1, 1);
      return await owner.mutation(commands.voidOrder.voidOrder, { orderId: bill._id, reason: 'Entered twice' });
    }],
    ['pay and refund', 2, async () => {
      const bill = need(await anyBill());
      await pay(bill._id, 1, 1);
      if ((await doc(bill._id))!.status !== 'paid') throw new Error('not paid');
      done.paid = (done.paid ?? 0) + 1;
      const line = need((await linesOf(bill._id)).find(row => row.kind === 'extra' && !row.fee));
      await owner.mutation(commands.refundLine.refundLine, { orderId: bill._id, lineId: line._id, amount: line.unitPrice, currency: 'THB', method: 'card', reason: 'Not wanted', idempotencyKey: `refund-${seed}-${++keys}` });
    }],
    ['part payment', 2, async () => pay(need(await anyBill())._id, 2, 1)],
    ['member', 3, async () => {
      const { orderId } = await owner.mutation(api.pos.memberships.addMembershipSale, { customerId: person(), planId });
      await pay(orderId, 1, 1);
    }],
    ['coupon', 3, async () => owner.mutation(commands.applyOrderCoupon.applyOrderCoupon, { orderId: need(await anyBill())._id, code: 'SPA100' })],
    ['payer', 2, async () => owner.mutation(commands.linkCustomer.linkCustomer, { orderId: need(await anyBill())._id, customerId: person() })],
    ['merge', 1, async () => {
      const [from, to] = [people[rng.int(people.length)]!, people[rng.int(people.length)]!];
      if (from === to) throw new Error('same');
      await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: from, destinationId: to, sourceRevision: (await doc(from))!.revision ?? 0, destinationRevision: (await doc(to))!.revision ?? 0, reason: 'Same guest', idempotencyKey: `merge-${seed}-${++keys}` });
      people.splice(people.indexOf(from), 1);
    }],
  ];
  if (options.deposits) ops.push(['settle', 6, async () => {
    await pay(need(await anyBill())._id, 1, 1);
    done.paid = (done.paid ?? 0) + 1;
  }], ['deposit', 6, () => t.run(async ctx => {
    const bookingId = need(rng.pick(stays));
    const stay = need(await ctx.db.get(bookingId));
    if (stay.amountPaid || (await ctx.db.query('orderLines').withIndex('by_bookingId', q => q.eq('bookingId', bookingId)).first())) throw new Error('taken');
    await ctx.db.patch(bookingId, { amountPaid: 3000 });
    await ctx.db.insert('bookingPayments', { bookingId, origin: 'manual', amount: 3000, currency: 'THB', method: 'card', status: 'recorded', refunded: 0, recordedBy: 'owner@example.com', effectiveAt: NOON, recordedAt: NOON, idempotencyKey: `deposit-${seed}-${++keys}` });
  })]);
  const bag = ops.flatMap(([name, weight, run]) => Array.from({ length: weight }, () => [name, run] as const));
  for (let step = 0; step < 28; step++) {
    const [name, run] = rng.pick(bag)!;
    // A command may refuse what was drawn; the shop keeps what it accepted.
    try { await run(); done[name] = (done[name] ?? 0) + 1; } catch (error) { refused[name] = String(error).slice(0, 160); }
  }
  return { t, owner, people, view, openBills, linesOf, doc, commands, pay, base };
}
export type Shop = Awaited<ReturnType<typeof shop>>;
