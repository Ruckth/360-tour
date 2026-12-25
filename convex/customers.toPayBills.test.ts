// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { resolveCommerceSettings } from './commerce/model';
import { insertFixture } from './testing/completeFixture.test-support';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';

/**
 * Bills without a payer on the Money tab: who may be put on one, what each tab says of it, and that the
 * tab's figures are Checkout's. Amounts in satang: a stay is 10,000 and a massage 1,000.
 */
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type Source = { bookingId?: Id<'bookings'>; appointmentId?: Id<'appointments'>; orderId?: Id<'orders'> };
async function world() {
  const base = await visitWorld(modules);
  const { t, owner } = base;
  const a = base.customerId;
  const b = await t.run(ctx => ctx.db.insert('customers', { name: 'Second Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  const toPay = (customerId: Id<'customers'>) => owner.query(api.pos.customerMoney.unpaid, { customerId, today: TODAY });
  const open = async (source: Source, customerId?: Id<'customers'>) =>
    (await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { ...source, ...(customerId ? { customerId } : {}) })).orderId;
  const bill = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const payerOf = async (orderId: Id<'orders'>) => (await t.run(ctx => ctx.db.get(orderId)))!.customerId;
  const goods = (orderId: Id<'orders'>, price = 500) => owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Minibar', price } });
  const stay = (customerId: Id<'customers'> = a) => base.stay('2026-11-08', '2026-11-12', { customerId });
  const massage = async (customerId: Id<'customers'>, bookingId?: Id<'bookings'>) => {
    const id = await base.appointment({ customerId, status: 'completed' });
    if (bookingId) await t.run(ctx => ctx.db.patch(id, { bookingId }));
    return id;
  };
  const splitMode = () => t.run(ctx => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'attempts' }));
  const coupon = async () => {
    const { couponId } = await owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'SPA100', benefit: { kind: 'fixed', amount: 100 }, scope: 'services' });
    await owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
    return couponId;
  };
  return { ...base, a, b, toPay, open, bill, payerOf, goods, stay2: stay, massage, splitMode, coupon };
}
type World = Awaited<ReturnType<typeof world>>;

const rowsOf = async (s: World, orderId: Id<'orders'>) => {
  const lists = await Promise.all([s.toPay(s.a), s.toPay(s.b)]);
  const rows = lists.flatMap(list => [...list.bills, ...list.otherBills]).filter(row => row._id === orderId);
  return { count: rows.length, sum: rows.reduce((sum, row) => sum + row.due, 0) };
};

describe('who goes on a bill', () => {
  it('does not put a guest on the stay\'s bill, and each tab has its own part', async () => {
    const s = await world();
    const bookingId = await s.stay2();
    const appointmentId = await s.massage(s.b, bookingId);
    const orderId = await s.open({ bookingId });
    const theirs = await s.toPay(s.b);
    expect(theirs.items).toMatchObject([{ appointmentId, owed: 1000, shared: true, note: null }]);
    expect(theirs.totals).toEqual([{ currency: 'THB', amount: 1000 }]);
    expect(await s.open({ appointmentId }, s.b)).toBe(orderId);
    expect((await s.bill(orderId)).totals.due).toBe(11000);
    expect(await s.payerOf(orderId)).toBeUndefined();
    expect((await s.toPay(s.a)).otherBills).toMatchObject([{ _id: orderId, due: 10000, shared: true }]);
    expect((await s.toPay(s.b)).otherBills).toMatchObject([{ _id: orderId, due: 1000, shared: true }]);
    // Nor by opening it as a bill, from either tab.
    await s.open({ orderId }, s.a);
    await s.open({ orderId }, s.b);
    expect(await s.payerOf(orderId)).toBeUndefined();
  });

  it('puts nobody on a new bill for a visit inside somebody else\'s stay', async () => {
    const s = await world();
    const appointmentId = await s.massage(s.b, await s.stay2());
    const orderId = await s.open({ appointmentId }, s.b);
    expect(await s.payerOf(orderId)).toBeUndefined();
    expect((await s.toPay(s.b)).otherBills).toMatchObject([{ _id: orderId, due: 1000 }]);
  });

  it('opens the bill of an archived customer without a payer', async () => {
    const s = await world();
    const appointmentId = await s.massage(s.a);
    await s.t.run(ctx => ctx.db.patch(s.a, { archivedAt: 1 }));
    const orderId = await s.open({ appointmentId }, s.a);
    expect(await s.payerOf(orderId)).toBeUndefined();
    expect((await s.toPay(s.a)).otherBills).toMatchObject([{ _id: orderId, due: 1000, shared: false }]);
  });
});

describe('goods on their stays\' and visits\' bills', () => {
  it('lists goods on a paid stay\'s bill, and puts the customer on it', async () => {
    const s = await world();
    const bookingId = await s.stay2();
    await s.t.run(ctx => ctx.db.patch(bookingId, { paymentStatus: 'paid', amountPaid: 10000 }));
    const orderId = await s.open({ bookingId });
    await s.goods(orderId);
    expect(await s.toPay(s.a)).toMatchObject({ items: [], otherBills: [{ _id: orderId, due: 500 }], totals: [{ currency: 'THB', amount: 500 }] });
    await s.open({ orderId }, s.a);
    expect(await s.payerOf(orderId)).toBe(s.a);
    expect((await s.toPay(s.a)).bills).toMatchObject([{ _id: orderId, due: 500 }]);
  });

  it('counts an unpaid stay with its minibar, and both bills after a split', async () => {
    const s = await world();
    await s.splitMode();
    const bookingId = await s.stay2();
    const orderId = await s.open({ bookingId });
    await s.goods(orderId);
    expect((await s.toPay(s.a)).totals).toEqual([{ currency: 'THB', amount: 10500 }]);
    const split = await s.owner.mutation(api.pos.commands.splitStayPayment.splitStayPayment, { orderId, expectedRevision: (await s.bill(orderId)).order.revision, clientKey: 'split-one' });
    expect(split).toMatchObject({ status: 'split' });
    const list = await s.toPay(s.a);
    expect(list.otherBills.map(row => row.due).sort((x, y) => x - y)).toEqual([500, 10000]);
    expect(list.totals).toEqual([{ currency: 'THB', amount: 10500 }]);
  });

  it('finds a goods bill still on a merged profile', async () => {
    const s = await world();
    const merged = await s.t.run(ctx => ctx.db.insert('customers', { name: 'Merged Example', mergedInto: s.a, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    const orderId = await s.t.run(async ctx => {
      const id = await insertFixture(ctx, 'orders', { customerId: merged, status: 'draft', hasItems: true, itemCount: 1, total: 500, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: NOON, updatedAt: NOON });
      await insertFixture(ctx, 'orderLines', { orderId: id, kind: 'extra', name: 'Minibar', qty: 1, unitPrice: 500, currency: 'THB', createdAt: 1 });
      return id;
    });
    expect(await s.toPay(s.a)).toMatchObject({ otherBills: [{ _id: orderId, due: 500 }], totals: [{ currency: 'THB', amount: 500 }] });
  });
});

describe('rows are found however they got on a bill', () => {
  const feeOn = async (s: World, customerId: Id<'customers'>, orderId?: Id<'orders'>) => {
    const appointmentId = await s.appointment({ customerId, status: 'no_show' });
    return (await s.owner.mutation(api.pos.commands.addAppointmentFee.addAppointmentFee, { appointmentId, kind: 'no_show', amount: 700, ...(orderId ? { orderId } : {}) })).orderId;
  };

  it('puts a guest\'s no-show fee on the stay\'s bill on the guest\'s tab', async () => {
    const s = await world();
    const orderId = await s.open({ bookingId: await s.stay2() });
    await feeOn(s, s.b, orderId);
    expect((await s.toPay(s.a)).otherBills).toMatchObject([{ _id: orderId, due: 10000, whole: 10700, shared: true }]);
    expect(await s.toPay(s.b)).toMatchObject({ otherBills: [{ _id: orderId, due: 700, whole: 10700, shared: true }], totals: [{ currency: 'THB', amount: 700 }] });
  });

  it('puts a guest\'s visit of tomorrow on the stay\'s bill on the guest\'s tab', async () => {
    const s = await world();
    const orderId = await s.open({ bookingId: await s.stay2() });
    const appointmentId = await s.appointment({ customerId: s.b, date: '2026-11-11' });
    await s.owner.mutation(api.pos.commands.attach.attach, { orderId, appointmentId });
    expect((await s.toPay(s.b)).otherBills).toMatchObject([{ _id: orderId, due: 1000, shared: true }]);
  });

  it('lists a fee that started its own bill', async () => {
    const s = await world();
    const orderId = await feeOn(s, s.b);
    expect(await s.toPay(s.b)).toMatchObject({ otherBills: [{ _id: orderId, due: 700 }], totals: [{ currency: 'THB', amount: 700 }] });
  });

  it('lists a stay add-on sold at the till for a paid stay', async () => {
    const s = await world();
    const bookingId = await s.stay2();
    await s.t.run(ctx => ctx.db.patch(bookingId, { paymentStatus: 'paid', amountPaid: 10000 }));
    const stayAddOnId = await s.t.run(ctx => ctx.db.insert('stayAddOns', {
      name: 'BBQ set', description: '', price: 900, currency: 'THB', chargeUnit: 'per_evening', vatProfile: 'standard', noticeHours: 0,
      limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [], requiresConfirmation: false, questionPreferences: {}, status: 'active', revision: 1, createdAt: NOON, updatedAt: NOON,
    }));
    const { orderId } = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'stay_addon', stayAddOnId, tripBookingId: bookingId } });
    expect(await s.toPay(s.a)).toMatchObject({ otherBills: [{ _id: orderId, due: 900 }], totals: [{ currency: 'THB', amount: 900 }] });
  });

  it('quotes two debts that go on one coupon bill together', async () => {
    const s = await world();
    await s.coupon();
    const bookingId = await s.stay2();
    const first = await s.massage(s.a, bookingId);
    const orderId = await s.open({ appointmentId: first }, s.a);
    await s.owner.mutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon, { orderId, code: 'SPA100' });
    const more = [await s.massage(s.a, bookingId), await s.massage(s.a, bookingId)];
    const said = (await s.toPay(s.a)).totals[0]!.amount;
    for (const appointmentId of more) await s.owner.mutation(api.pos.commands.attach.attach, { orderId, appointmentId });
    const list = await s.toPay(s.a);
    expect(said).toBe(list.totals[0]!.amount);
  });

  it('leaves a shared bill with a payment in progress out of the total', async () => {
    const s = await world();
    await s.splitMode();
    const device = { deviceKey: 'test-payment-device-bills', loadedMode: 'attempts' as const, loadedRevision: 0 };
    const { tillId } = await s.owner.mutation(api.commerce.paymentCutover.acknowledge, device);
    const bookingId = await s.stay2();
    const orderId = await s.open({ bookingId });
    await s.open({ appointmentId: await s.massage(s.b, bookingId) });
    const { order, totals } = await s.bill(orderId);
    const tab = { tillId, tabKey: 'test-payment-tab-bills-aaa' };
    const started = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId, ...tab, load: { tillId, ...device }, clientKey: 'part-of-shared', expectedRevision: order.revision!, expectedDue: totals.due, businessDate: TODAY,
      customers: [{ customerId: s.b, revision: 0 }], vouchers: [], legs: [{ key: 'one', method: 'card', amount: 5000 }, { key: 'two', method: 'card', amount: 6000 }],
    });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, ...tab };
    await s.owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...attempt, load: { tillId, ...device }, legKey: 'one' });
    await s.owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'one', outcome: 'taken' });
    expect(await s.toPay(s.b)).toMatchObject({ otherBills: [{ _id: orderId, state: 'paying', whole: 6000, shared: true }], totals: [], mayBeMore: true });
  });

  it('says there may be more when the shared bill a visit would go on is blocked', async () => {
    const s = await world();
    const bookingId = await s.stay2();
    const orderId = await s.open({ bookingId });
    await s.t.run(ctx => ctx.db.patch(bookingId, { total: 12000 }));
    await s.massage(s.b, bookingId);
    expect((await s.toPay(s.b)).mayBeMore).toBe(true);
    expect(orderId).toBeDefined();
  });
});

/** Made-up bills. Each is built afresh for every button either tab offers on it. */
const BILLS: [string, (s: World) => Promise<unknown>][] = [
  ['shared: the stay\'s bill, a guest\'s massage not on it yet', async s => { const stay = await s.stay2(); await s.massage(s.b, stay); await s.open({ bookingId: stay }); }],
  ['shared: both on it, with goods', async s => { const stay = await s.stay2(); const visit = await s.massage(s.b, stay); const id = await s.open({ bookingId: stay }); await s.open({ appointmentId: visit }); await s.goods(id); }],
  ['their own stay and massage', async s => { const stay = await s.stay2(); await s.massage(s.a, stay); await s.open({ bookingId: stay }); }],
  ['goods on a paid stay', async s => { const stay = await s.stay2(); await s.t.run(ctx => ctx.db.patch(stay, { paymentStatus: 'paid', amountPaid: 10000 })); await s.goods(await s.open({ bookingId: stay })); }],
  ['a part-paid stay with goods', async s => { const stay = await s.stay2(); await s.t.run(ctx => ctx.db.patch(stay, { amountPaid: 2500 })); await s.goods(await s.open({ bookingId: stay })); }],
  ['split: room and goods apart', async s => {
    await s.splitMode();
    const id = await s.open({ bookingId: await s.stay2() });
    await s.goods(id);
    await s.owner.mutation(api.pos.commands.splitStayPayment.splitStayPayment, { orderId: id, expectedRevision: (await s.bill(id)).order.revision, clientKey: 'split-one' });
  }],
  ['a coupon on a massage\'s bill', async s => { await s.coupon(); const id = await s.open({ appointmentId: await s.massage(s.a) }); await s.owner.mutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon, { orderId: id, code: 'SPA100' }); }],
  ['a voided bill before this one', async s => {
    const visit = await s.massage(s.a);
    await s.t.run(async ctx => {
      const orderId = await insertFixture(ctx, 'orders', { status: 'void', hasItems: true, itemCount: 1, total: 1000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
      await insertFixture(ctx, 'orderLines', { orderId, kind: 'appointment', appointmentId: visit, name: 'Thai Massage', qty: 1, unitPrice: 1000, currency: 'THB', createdAt: 1 });
    });
  }],
  ['a merged profile\'s massage', async s => {
    const merged = await s.t.run(ctx => ctx.db.insert('customers', { name: 'Merged Example', mergedInto: s.a, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    await s.goods(await s.open({ appointmentId: await s.massage(merged) }));
  }],
  ['a walk-in bill with two people\'s massages and goods', async s => {
    const first = await s.massage(s.a), second = await s.massage(s.b);
    const id = await s.open({ appointmentId: first });
    await s.owner.mutation(api.pos.commands.attach.attach, { orderId: id, appointmentId: second });
    await s.goods(id);
  }],
  ['no bill at all', async s => { await s.massage(s.a); await s.stay2(); }],
];

describe.each(BILLS)('%s', (_name, build) => {
  const made = async () => { const s = await world(); await build(s); return s; };
  /** Every button both tabs offer: a bill, or a stay or visit not on one. */
  const buttons = async (s: World) => (await Promise.all((['a', 'b'] as const).map(async who => {
    const list = await s.toPay(s[who]);
    return [
      ...[...list.bills, ...list.otherBills].map(row => ({ who, source: { orderId: row._id } as Source, owed: 0 })),
      ...list.items.filter(item => !item.note && !item.elsewhere).map(item => ({ who, source: (item.bookingId ? { bookingId: item.bookingId } : { appointmentId: item.appointmentId! }) as Source, owed: item.owed! })),
    ];
  }))).flat();

  it('asks in Checkout what the tab says, and the parts add up', async () => {
    const offered = (await buttons(await made())).length;
    expect(offered).toBeGreaterThan(0);
    for (let index = 0; index < offered; index++) {
      const s = await made();
      const { who, source, owed } = (await buttons(s))[index];
      const before = new Map<Id<'orders'>, number>();
      for (const order of await s.t.run(ctx => ctx.db.query('orders').take(20))) before.set(order._id, (await rowsOf(s, order._id)).sum);
      const orderId = await s.open(source, s[who]);
      const asked = (await s.bill(orderId)).totals.due;
      expect(asked, `${who} ${JSON.stringify(source)}`).toBe(owed + (before.get(orderId) ?? 0));
      const after = await rowsOf(s, orderId);
      // Both people's rows of it, or the one person's who is on it, come to the whole bill.
      expect(after.sum, `after ${who} ${JSON.stringify(source)}`).toBe(asked);
    }
  });
});

describe('paying a bill opened from the tab', () => {
  /** The whole database afterwards: value, points, coupon and affiliate credit are all in it. */
  async function paid(how: 'tab' | 'calendar') {
    const s = await world();
    const couponId = await s.coupon();
    const campaignId = await s.owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
    const affiliateId = await s.owner.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: 'Partner', slug: 'partner', campaignId, contactEmail: 'partner@example.com' });
    await s.owner.mutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus, { affiliateId, status: 'active' });
    await s.owner.mutation(api.marketing.commands.assignCoupon.assignCoupon, { affiliateId, couponId });
    const appointmentId = await s.massage(s.a);
    const orderId = await s.open({ appointmentId });
    await s.owner.mutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon, { orderId, code: 'SPA100' });
    if (how === 'tab') await s.open({ appointmentId }, s.a);
    else await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: s.a });
    const { order, totals } = await s.bill(orderId);
    await s.owner.mutation(api.pos.commands.settleOrder.settleOrder, {
      orderId, idempotencyKey: 'paid-either-way', expectedRevision: order.revision!, expectedDue: totals.due,
      expectedCustomerRevision: (await s.t.run(ctx => ctx.db.get(s.a)))!.revision ?? 0, tenders: [{ method: 'cash', amount: totals.due }],
    });
    const tables = await s.t.run(async ctx => {
      const out: Record<string, unknown[]> = {};
      for (const table of Object.keys(schema.tables).sort()) out[table] = await ctx.db.query(table as 'orders').collect();
      return out;
    });
    // Codes and hashes are random; creation times count up inside one database.
    return JSON.stringify(tables, (key, value: unknown) => key === '_creationTime' ? undefined : value)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, 'uuid').replace(/\b[0-9a-f]{64}\b/g, 'hash');
  }

  it('leaves what paying from the calendar with the same payer leaves', async () => {
    const [tab, calendar] = [await paid('tab'), await paid('calendar')];
    expect(tab).toContain('affiliateCredits');
    expect(JSON.parse(tab)).toEqual(JSON.parse(calendar));
    expect((JSON.parse(tab) as { affiliateCredits: unknown[] }).affiliateCredits).toHaveLength(1);
  });
});
