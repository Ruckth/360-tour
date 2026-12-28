import { omit } from 'convex-helpers';
import { ConvexError } from 'convex/values';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import { readCommerceReceiptStatus } from '../pos/private/orderLifecycle';
import { orderLines } from '../pos/private/orderLines';
import { addDays } from '../shared/dates';
import { buildServiceRangeOffer } from '../shared/serviceRange';
import { PAY_DEFAULTS, type Group } from '../shared/staffPay/programme';
import { resortDateTime, resortTodayIso } from '../shared/time';
import { insertFixture } from './completeFixture.test-support';
import { visitWorld } from './customerVisit.test-support';
import { expectSameMissing, expectSameProfit, expectSameReports, expectStoredRows, random, rangesOf } from './reportCompare.test-support';
import { makeWaiting, reportsOn } from './reports.test-support';
import { takePayment, testTill } from './takePayment.test-support';

/**
 * Random months at a resort through the real commands: bills with services, products, memberships, gift vouchers sold and spent, coupons and seller
 * changes; part refunds, returns, corrected payments, days and payers, voids; stays paid at the desk and on a bill,
 * moved to another villa, cancelled and refunded; visits paid at the desk, corrected and refunded; lines linked to
 * visits; merged customers. After every step the stored rows are made again and compared; every few steps the whole
 * report is compared with the old reader. Invented people and an invented resort.
 *
 * `visits` is the same resort seen from the spa, for Profitability: visits finished and taken back, on another day or
 * by another therapist; deposits, final prices and fees; packages sold, used, taken off a visit and used again;
 * the visit then paid in money, days before it or after; who came, told later or changed; costs entered for one visit or from a past day on; commission rules.
 */
const FIRST = '2026-11-02', DAYS = 55, STEPS = 120;
export type Focus = 'sales' | 'visits';
const NEEDED: Record<Focus, Record<string, number>> = { sales: { sales: 300, missing: 20 }, visits: { lines: 250, new: 25, refunds: 20, packages: 8, commissions: 25, early: 2, late: 2, months: 0 } };
/** Of the steps above, those that touch a visit. */
const WITH_VISITS = ['sell', 'pay with a voucher', 'refund a line', 'correct a payment', 'void a bill', 'void as never received', 'book a visit', 'pay a visit', 'pay a visit on a bill', 'refund a visit', 'correct a visit payment', 'link a paid line', 'unlink a paid line', 'merge customers', 'sell a gift voucher'];
const commands = api.pos.commands, stays = api.bookings.commands, visits = api.services.commands;

type Tally = Map<string, { done: number; refused: Map<string, number> }>;
const row = (tally: Tally, name: string) => { const found = tally.get(name) ?? { done: 0, refused: new Map() }; tally.set(name, found); return found; };

async function history(modules: Record<string, () => Promise<unknown>>, focus: Focus, seed: number, tally: Tally) {
  const r = random(20261227 + seed + (focus === 'visits' ? 1000 : 0)), { int, pick, chance, parts } = r;
  vi.setSystemTime(resortDateTime(FIRST, '09:00'));
  const world = await visitWorld(modules), { owner, propertyId, branchId, staffId } = world, t = await reportsOn(world.t);
  let n = 0, day = FIRST;
  const key = () => `history-key-of-seed-${seed}-number-${++n}`;
  const later = async () => { for (let round = 0; round < 2; round++) { await new Promise(resolve => { setTimeout(resolve, 0); }); await t.finishInProgressScheduledFunctions(); } await makeWaiting(t); };
  const get = <T extends 'orders' | 'bookings' | 'appointments' | 'customers'>(id: Id<T>) => t.run(async ctx => (await ctx.db.get(id))!) as Promise<Doc<T>>;
  /** A row of a table, if it has one that fits. */
  const one = async <T extends 'orders' | 'bookings' | 'appointments' | 'orderLines' | 'customers' | 'bookingPayments' | 'appointmentPayments' | 'orderLineLinks'>(table: T, fits: (row: Doc<T>) => boolean = () => true) => {
    const rows = (await t.run(ctx => ctx.db.query(table).collect()) as Doc<T>[]).filter(fits);
    return rows.length ? pick(rows) : null;
  };

  const things = await t.run(async ctx => {
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, saleSwitches: { ...settings.saleSwitches, products: 'everyone', memberships: 'everyone', vouchers: 'everyone', sessionPackages: 'everyone', mixedPackages: 'everyone' } });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
    const productId = await ctx.db.insert('products', { categoryId, name: 'Travel pouch', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert('productVariants', { productId, label: 'Blue', sku: 'POUCH', normalizedSku: 'pouch', productName: 'Travel pouch', productStatus: 'active', searchText: 'Travel pouch Blue POUCH', price: 30000, status: 'active', optionValueIds: [], revision: 0 });
    await writeStockMovement(ctx, { branchId, variantId, delta: 500, kind: 'opening', actor: 'seed', sourceKey: 'opening' });
    const villa = omit((await ctx.db.get(propertyId))!, ['_id', '_creationTime']);
    const second = await ctx.db.insert('properties', { ...villa, slug: 'garden', name: 'Garden Villa', pricePerNight: 25000 });
    const seller = await ctx.db.insert('staff', { name: 'Example Seller', role: 'Host', color: '#def', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
    for (const id of [world.massage, world.facial]) await ctx.db.patch(id, { price: id === world.massage ? 107000 : 53300, staffIds: [staffId, seller] });
    const planId = await ctx.db.insert('membershipPlans', { name: 'Gold', price: 300000, durationMonths: 12, discountPercent: 1000, categories: ['services'], createdAt: 1, createdBy: 'owner@example.com', updatedAt: 1 });
    return { variantId, second, seller, planId };
  });
  const campaignId = await owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'November', source: 'print', medium: 'qr' });
  const coupon = async (code: string, scope: 'services' | 'accommodation', amount: number) => {
    const { couponId } = await owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { campaignId, code, benefit: { kind: 'fixed', amount }, scope });
    await owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
    return couponId;
  };
  const spa = await coupon('SPA100', 'services', 10000);
  await coupon('STAY100', 'accommodation', 1500);
  const linkId = await owner.mutation(api.marketing.commands.saveLink.saveLink, { campaignId, couponId: spa, slug: 'spa', name: 'Spa card', destination: { kind: 'home' }, entry: 'qr' });
  await owner.mutation(api.marketing.commands.setLinkStatus.setLinkStatus, { linkId, status: 'active' });
  const touch = { linkId, campaignId, slug: 'spa', campaignName: 'November', source: 'print', medium: 'qr', entry: 'qr' as const };
  for (let guest = 0; guest < (focus === 'visits' ? 7 : 3); guest++) await t.run(ctx => ctx.db.insert('customers', { name: `Invented Guest ${guest}`, phone: `08990000${guest}0`, phoneDigits: `08990000${guest}0`, createdBy: 'test', createdAt: 1, updatedAt: 1 }));

  /** Now, or a time on one of the last days. */
  const when = () => chance(0.3) ? Math.max(resortDateTime(FIRST, '08:00'), Date.now() - int(1, 6) * 86_400_000) : Date.now();
  const revision = async (id: Id<'bookings'> | Id<'appointments'>) => (await get(id as Id<'bookings'>)).revision ?? 0;
  const correction = async (orderId: Id<'orders'>) => ({ orderId, expectedCorrectionRevision: (await get(orderId)).correctionRevision ?? 0, idempotencyKey: key(), reason: 'Entered wrongly' });
  const paidBill = (more: (bill: Doc<'orders'>) => boolean = () => true) => one('orders', bill => bill.status === 'paid' && more(bill));

  async function pay(orderId: Id<'orders'>, voucher?: Doc<'vouchers'>) {
    const bill = await get(orderId), spent = voucher && bill.due ? Math.min(voucher.paidBalance, chance(0.4) ? bill.due : int(1, bill.due)) : 0, rest = bill.due - spent, payer = bill.customerId ? await get(bill.customerId) : null;
    await takePayment(owner, { orderId, idempotencyKey: key(), expectedDue: bill.due, expectedRevision: bill.revision, notifyGuest: false, ...(payer ? { expectedCustomerRevision: payer.revision ?? 0 } : {}),
      ...(spent ? { vouchers: [{ voucherId: voucher!._id, paid: spent, goodwill: 0 }] } : {}),
      tenders: rest ? parts(rest, spent ? 2 : 3).map((amount, index) => ({ method: index ? pick(['card', 'transfer', 'promptpay'] as const) : 'cash' as const, amount })) : [], ...(chance(0.3) ? { effectiveAt: when() } : {}) });
  }
  async function fill(orderId?: Id<'orders'>) {
    let bill = orderId;
    // The desk corrects a bill with products or memberships in other ways, so many bills have none.
    const kinds = focus === 'visits' || chance(0.6) ? ['extra', 'service', 'service'] as const : ['extra', 'service', 'product', 'membership'] as const;
    for (let index = int(1, 3); index > 0; index--) {
      const kind = pick(kinds), customerId = bill ? undefined : chance(0.5) || kind === 'membership' ? (await one('customers', row => !row.mergedInto && !row.archivedAt))!._id : undefined;
      const on = { ...(bill ? { orderId: bill } : {}), ...(customerId ? { customerId } : {}) };
      const { orderId: made, lineId } = kind === 'product' ? await owner.mutation(api.pos.retail.add, { ...(bill ? { orderId: bill } : {}), branchId, variantId: things.variantId, quantity: int(1, 3), expectedPrice: 30000, clientKey: key() })
        : kind === 'membership' ? await owner.mutation(api.pos.memberships.addMembershipSale, { ...on, planId: things.planId })
        : await owner.mutation(commands.addItem.addItem, { ...on, item: kind === 'extra' ? { kind, name: 'Water', price: int(100, 60_000) } : { kind, serviceId: pick([world.massage, world.facial]) } });
      bill = made;
      if (kind === 'service' && chance(0.5)) await owner.mutation(commands.updateLine.updateLine, { lineId, staffId });
      if (kind !== 'extra' && kind !== 'service' && chance(0.5)) await owner.mutation(commands.updateLine.updateLine, { lineId, sellerId: things.seller });
      if (kind !== 'membership' && chance(0.3)) await owner.mutation(commands.updateLine.updateLine, { lineId, discount: chance(0.5) ? { type: 'percent', value: int(1, 9999) } : { type: 'amount', value: int(1, 100) } });
    }
    if (chance(0.3)) await owner.mutation(commands.applyOrderCoupon.applyOrderCoupon, { orderId: bill!, ...(chance(0.5) ? { slug: 'spa' } : { code: 'SPA100' }) }).catch(() => null);
    return bill!;
  }

  /** What can happen. One that has nothing to work on answers false. */
  const ACTIONS: Record<string, () => Promise<unknown>> = {
    'sell': async () => pay(await fill()),
    'sell again': async () => pay(await fill()),
    'sell a gift voucher': async () => {
      const { orderId, lineId } = await owner.mutation(commands.addItem.addItem, { item: { kind: 'extra', name: 'Gift voucher', price: int(1000, 90_000) } });
      await t.run(ctx => ctx.db.patch(lineId, { kind: 'voucher', ...(chance(0.5) ? { sellerId: things.seller } : {}) }));
      if (chance(0.4)) await fill(orderId);
      await pay(orderId);
    },
    'pay with a voucher': async () => {
      const held = (await t.run(ctx => ctx.db.query('vouchers').collect())).filter(row => row.status === 'active' && row.paidBalance > 0);
      if (!held.length) return false;
      const orderId = await fill(), voucher = pick(held);
      // The bill pays only with a voucher whose code staff entered on it.
      await owner.mutation(api.pos.vouchers.enterCode, { orderId, code: (await t.run(ctx => ctx.db.get(voucher.activeCodeId!)))!.code });
      await pay(orderId, voucher);
    },
    'refund a line': async () => {
      const back = await t.run(ctx => ctx.db.query('orderRefunds').collect()), left = (row: Doc<'orderLines'>) => (row.saleSnapshot?.paidShare ?? 0) - back.filter(refund => refund.lineId === row._id).reduce((sum, refund) => sum + refund.amount, 0);
      const line = await one('orderLines', row => (row.kind === 'extra' || row.kind === 'service') && !row.membershipPlanId && left(row) > 0);
      const bill = line && await get(line.orderId);
      if (!line || bill?.status !== 'paid') return false;
      const amount = left(line);
      await owner.mutation(commands.refundLine.refundLine, { orderId: line.orderId, lineId: line._id, amount: chance(0.4) ? amount : int(1, amount), currency: 'THB', method: pick(['cash', 'card']), reason: 'Not as described', idempotencyKey: key() });
    },
    'return a product': async () => {
      const line = await one('orderLines', row => row.kind === 'product'), bill = line && await get(line.orderId);
      if (!line || bill?.status !== 'paid') return false;
      const { load: { tillId } } = await testTill(owner), returns = commands.returnItems;
      const given = await owner.mutation(returns.authorize, { orderId: bill._id, tillId, reason: 'Wrong size', clientKey: key(), expectedRevision: bill.revision, expectedCorrectionRevision: bill.correctionRevision ?? 0, parts: [{ kind: 'line', lineId: line._id, units: 1, disposition: 'sellable' }] });
      vi.setSystemTime(Date.now() + pick([0, 0, 86_400_000]));
      for (const claim of given.claims) await owner.mutation(returns.recordPayout, { returnId: given.returnId, tillId, operatorRevision: given.operatorRevision, destinationKey: claim.key, outcome: 'given' });
    },
    'correct a payment': async () => {
      const bill = await paidBill();
      if (!bill) return false;
      const tenders = await t.run(ctx => ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', bill._id)).collect()), total = tenders.reduce((sum, tender) => sum + tender.amount, 0);
      const what = int(0, 2), customer = await one('customers', row => !row.mergedInto && !row.archivedAt);
      await owner.mutation(commands.amendOrderPayment.amendOrderPayment, { ...await correction(bill._id), ...(what === 0 && total ? { tenders: parts(total, 2).map((amount, index) => ({ method: index ? 'card' as const : 'transfer' as const, amount })) }
        : what === 1 ? { effectiveAt: when() } : { customer: { customerId: chance(0.3) ? null : customer!._id, ...(customer ? { expectedCustomerRevision: customer.revision ?? 0 } : {}) } }) });
    },
    'void a bill': async () => {
      // A bill with a package, a plan or a voucher is returned item by item instead.
      const plain = await t.run(async ctx => (await Promise.all((await ctx.db.query('orders').collect()).map(async bill => await readCommerceReceiptStatus(ctx, bill, await orderLines(ctx, bill._id)) ? [] : [bill._id]))).flat());
      const bill = await paidBill(row => plain.includes(row._id));
      return bill ? owner.mutation(commands.voidOrder.voidOrder, { orderId: bill._id, reason: 'Closed by mistake' }) : false;
    },
    'void as never received': async () => {
      const bill = await paidBill(row => !row.correctionRevision);
      return bill ? owner.mutation(commands.voidUnreceivedOrder.voidUnreceivedOrder, await correction(bill._id)) : false;
    },
    'change the seller': async () => {
      const bill = await paidBill(row => !row.voidUnreceived), line = bill && await one('orderLines', row => row.orderId === bill._id && (row.kind === 'product' || row.membershipPlanId !== undefined));
      return line ? owner.mutation(commands.changePaidSeller.changePaidSeller, { orderId: line.orderId, lineId: line._id, expectedSellerId: line.sellerId ?? null, sellerId: pick([staffId, things.seller].filter(id => id !== line.sellerId)), reason: 'Sold by someone else', idempotencyKey: key() }) : false;
    },
    'share a line': async () => {
      const line = await one('orderLines', row => row.kind === 'service' && !row.staffId), stored = line && await t.run(ctx => ctx.db.query('commissionSourceRules').withIndex('by_sourceKey', q => q.eq('sourceKey', `line:${line._id}`)).unique());
      if (!line || (await get(line.orderId)).status !== 'paid') return false;
      await owner.mutation(api.services.pay.commission.setShares, { sourceKey: `line:${line._id}`, expectedRevision: stored?.revision ?? 0, shares: stored?.shares?.length ? null : [{ staffId, bps: 5000 }, { staffId: things.seller, bps: 5000 }], reason: 'Two therapists' });
    },
    'book a stay': async () => {
      const from = addDays(day, int(1, 40));
      await owner.mutation(stays.createBooking.createBooking, { propertySlug: pick(['villa', 'garden']), guestName: 'Desk Guest', guestPhone: '0899999999', checkIn: from, checkOut: addDays(from, int(1, 3)), guests: 1, confirmed: true, notifyGuest: false,
        ...(chance(0.3) ? { heardFrom: 'friend' as const } : {}), ...(chance(0.2) ? { couponCode: 'STAY100' } : chance(0.2) ? { priceOverride: { total: int(5000, 90_000), reason: 'Agreed' } } : {}) });
    },
    'book on the web': async () => {
      const from = addDays(day, int(1, 40)), startedAt = Date.now() - int(0, 9) * 86_400_000, tracked = chance(0.7);
      await t.run(async ctx => {
        const sessionId = await ctx.db.insert('marketingSessions', { visitorKey: key(), startedAt, landingPath: '/', ...(tracked ? { linkId, campaignId } : {}) });
        await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Web Guest', guestPhone: '0888888888', checkIn: from, checkOut: addDays(from, 1), guests: 1, nights: 1, subtotal: 10000, discountAmount: 0, total: 10000, currency: 'THB', source: 'web',
          paymentStatus: 'pending', status: 'confirmed', confirmationCode: 'WEB', guestEmailsOff: true, createdAt: Date.now(),
          marketingAttribution: { model: 'last_touch_30d@1', evidence: chance(0.8) ? 'tracked' : 'current_link', sessionId, session: { startedAt, ...(tracked ? { linkId, campaignId } : {}) }, ...(tracked ? { last: touch, first: touch } : {}), capturedAt: Date.now() } });
      });
    },
    'say how they heard': async () => {
      const stay = await one('bookings');
      return stay ? owner.mutation(stays.setHeardFrom.setHeardFrom, { bookingId: stay._id, heardFrom: pick([null, 'google', 'friend']) }) : false;
    },
    'pay a stay': async () => {
      const stay = await one('bookings', row => row.status === 'confirmed' && row.total > row.amountPaid - row.amountRefunded);
      return stay ? owner.mutation(stays.recordPayment.recordPayment, { bookingId: stay._id, expectedRevision: stay.revision ?? 0, expectedAmount: stay.total - stay.amountPaid + stay.amountRefunded, method: pick(['cash', 'transfer', 'card'] as const), effectiveAt: when(), idempotencyKey: key(), notifyGuest: false }) : false;
    },
    'pay a stay on a bill': async () => {
      const stay = await one('bookings', row => row.status === 'confirmed' && row.total > row.amountPaid - row.amountRefunded);
      if (!stay) return false;
      const { orderId } = await owner.mutation(commands.openOrderForLink.openOrderForLink, { bookingId: stay._id }) as { orderId: Id<'orders'> };
      if (chance(0.5)) await fill(orderId);
      await pay(orderId);
    },
    'correct a stay payment': async () => {
      const payment = await one('bookingPayments', row => row.origin === 'manual' && row.status === 'recorded');
      if (!payment) return false;
      const at = { bookingId: payment.bookingId, paymentId: payment._id, expectedRevision: await revision(payment.bookingId), reason: 'Entered wrongly' };
      return chance(0.6) ? owner.mutation(stays.amendPayment.amendPayment, { ...at, method: pick(['cash', 'transfer', 'card'] as const), effectiveAt: when() }) : owner.mutation(stays.cancelPayment.cancelPayment, at);
    },
    'change a stay': async () => {
      const stay = await one('bookings', row => row.status === 'confirmed');
      if (!stay) return false;
      const from = addDays(day, int(1, 40)), move = stay.priceOverride ? {} : { propertyId: pick([propertyId, things.second]), checkIn: from, checkOut: addDays(from, int(1, 3)) };
      return owner.mutation(stays.editBooking.editBooking, { bookingId: stay._id, propertyId: stay.propertyId, checkIn: stay.checkIn, checkOut: stay.checkOut, guests: 1, guestName: `Desk Guest ${int(1, 9)}`, guestPhone: stay.guestPhone, expectedRevision: stay.revision ?? 0, notifyGuest: false, ...move });
    },
    'cancel a stay': async () => {
      const stay = await one('bookings', row => row.status === 'confirmed');
      return stay ? owner.mutation(stays.cancelStay.cancelStay, { bookingId: stay._id, expectedRevision: stay.revision ?? 0, reason: 'Plans changed', notifyGuest: false }) : false;
    },
    'refund a stay': async () => {
      const cancelled = new Set((await t.run(ctx => ctx.db.query('bookings').collect())).filter(row => row.status === 'cancelled').map(row => row._id));
      const payment = await one('bookingPayments', row => row.status === 'recorded' && row.amount > row.refunded && (cancelled.has(row.bookingId) || chance(0.1)));
      if (!payment) return false;
      const stay = await get(payment.bookingId);
      return owner.mutation(stays.recordRefund.recordRefund, { bookingId: stay._id, expectedRevision: stay.revision ?? 0, amount: int(1, payment.amount - payment.refunded), currency: 'THB', method: 'cash', reason: 'Cut short', idempotencyKey: key(), effectiveAt: Date.now(), ...(chance(0.7) ? { paymentId: payment._id } : {}) });
    },
    'delete a stay': async () => {
      const stay = await one('bookings', row => row.amountPaid === 0);
      return stay ? owner.mutation(stays.deleteBooking.deleteBooking, { bookingId: stay._id, expectedRevision: stay.revision ?? 0 }) : false;
    },
    'book a visit': async () => {
      const stay = chance(0.4) ? await one('bookings', row => row.status === 'confirmed') : null, id = await world.appointment({ date: day, time: `${int(10, 20)}:00`, serviceId: pick([world.massage, world.facial]) });
      await t.run(ctx => ctx.db.patch(id, { price: 107000, ...(stay ? { bookingId: stay._id } : {}) }));
    },
    'pay a visit': async () => {
      const visit = await one('appointments', row => row.paymentStatus === 'unpaid' && row.status !== 'cancelled');
      return visit ? owner.mutation(visits.markAppointmentPaid.markAppointmentPaid, { appointmentId: visit._id, expectedRevision: visit.revision ?? 0, method: pick(['cash', 'transfer', 'card'] as const), effectiveAt: when(), idempotencyKey: key() }) : false;
    },
    'pay a visit on a bill': async () => {
      const visit = await one('appointments', row => row.paymentStatus === 'unpaid' && row.status !== 'cancelled');
      if (!visit) return false;
      const { orderId } = await owner.mutation(commands.openOrderForLink.openOrderForLink, { appointmentId: visit._id }) as { orderId: Id<'orders'> };
      await pay(orderId);
    },
    'refund a visit': async () => {
      const visit = await one('appointments', row => row.amountPaid > row.amountRefunded);
      if (!visit) return false;
      const paid = await one('appointmentPayments', row => row.appointmentId === visit._id && row.status === 'recorded'), line = await one('orderLines', row => row.appointmentId === visit._id);
      const link = await one('orderLineLinks', row => row.appointmentId === visit._id && row.status === 'active'), orderId = line?.orderId ?? link?.orderId;
      return owner.mutation(visits.refundAppointment.refundAppointment, { appointmentId: visit._id, expectedRevision: visit.revision ?? 0, amount: chance(0.4) ? visit.amountPaid - visit.amountRefunded : int(1, visit.amountPaid - visit.amountRefunded), currency: 'THB', method: pick(['cash', 'card'] as const), reason: 'Went home early', idempotencyKey: key(), effectiveAt: Date.now(), ...(paid ? { paymentId: paid._id } : orderId ? { orderId } : {}) });
    },
    'correct a visit payment': async () => {
      const payment = await one('appointmentPayments', row => row.origin !== 'online' && row.status === 'recorded');
      return payment ? owner.mutation(visits.correctAppointmentPaymentEntry.correctAppointmentPaymentEntry, { appointmentId: payment.appointmentId, paymentId: payment._id, expectedRevision: await revision(payment.appointmentId), idempotencyKey: key(), reason: 'Entered wrongly', ...(chance(0.6) ? { action: 'amend' as const, method: pick(['cash', 'transfer', 'card'] as const), effectiveAt: when() } : { action: 'cancel' as const }) }) : false;
    },
    'link a paid line': async () => {
      const paid = new Set((await t.run(ctx => ctx.db.query('orders').collect())).filter(bill => bill.status === 'paid' && !bill.voidUnreceived).map(bill => bill._id));
      const visit = await one('appointments', row => row.paymentStatus === 'unpaid' && row.status !== 'cancelled'), line = await one('orderLines', row => row.kind === 'service' && !row.appointmentId && row.serviceId === visit?.serviceId && paid.has(row.orderId));
      if (!line || !visit) return false;
      return owner.mutation(commands.linkPaidLine.linkPaidLine, { ...await correction(line.orderId), lineId: line._id, appointmentId: visit._id, expectedTargetRevision: visit.revision ?? 0, notifyGuest: false });
    },
    'unlink a paid line': async () => {
      const link = await one('orderLineLinks', row => row.status === 'active');
      return link ? owner.mutation(commands.unlinkPaidLine.unlinkPaidLine, { ...await correction(link.orderId), linkId: link._id }) : false;
    },
    'merge customers': async () => {
      const [source, destination] = (await t.run(ctx => ctx.db.query('customers').collect())).filter(row => !row.mergedInto && !row.archivedAt);
      if (!source || !destination || !chance(0.3)) return false;
      await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source._id, destinationId: destination._id, sourceRevision: source.revision ?? 0, destinationRevision: destination.revision ?? 0, reason: 'The same guest', idempotencyKey: key() });
    },
    'change a link or coupon': async () => {
      const couponId = spa, paused = (await t.run(ctx => ctx.db.get(couponId)))!.status === 'paused';
      await owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: paused ? 'active' : 'paused' });
    },
  };

  const spaThings = async () => {
    const group = (id: string, bps: number): Group => ({ id, name: id, overrides: [], rates: { service: { kind: 'percent', bps }, product: { kind: 'none' }, package: { kind: 'none' }, session: { kind: 'fixed', amount: 5000 }, stayAddon: { kind: 'none' } } });
    await owner.mutation(api.services.pay.programme.save, { expectedVersion: 0, expectedInForce: 0, expectedScheduled: [], programme: { ...PAY_DEFAULTS, groups: [group('junior', 500), group('senior', 1000), ...PAY_DEFAULTS.groups] }, reason: 'Opening rates' });
    for (const [id, groupId] of [[staffId, 'junior'], [things.seller, 'senior']] as const) await owner.mutation(api.services.pay.plans.set, { staffId: id, expectedLatestRowId: null, change: { group: { groupId } }, effectiveFrom: FIRST, reason: 'Starting plan' });
    return t.run(async ctx => {
      const massage = omit((await ctx.db.get(world.massage))!, ['_id', '_creationTime']);
      const ranged = await ctx.db.insert('services', { ...massage, slug: 'scrub', name: 'Body Scrub', price: 90000, rangedPrice: { minimum: 90000, maximum: 120000, deposit: 30000, conditions: 'Condition decides' } });
      const packageId = await ctx.db.insert('packages', { name: 'Ten massages', status: 'active', sort: 0, revision: 0 });
      const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: 'Ten massages', price: 251900, validityDays: 180, allowTransfer: true, estimatedSplit: [],
        contents: [{ kind: 'session', contentKey: 'massage', serviceIds: [world.massage, world.facial], units: 3 }, { kind: 'product', contentKey: 'pouch', variantId: things.variantId, units: 1 }] });
      await ctx.db.patch(packageId, { currentVersionId: packageVersionId });
      return { ranged, packageVersionId };
    });
  };
  const spaRoom = focus === 'visits' ? await spaThings() : null;
  const customer = async (fits: (row: Doc<'customers'>) => boolean = () => true) => (await one('customers', row => !row.mergedInto && !row.archivedAt && fits(row)))!;
  const visit = (fits: (row: Doc<'appointments'>) => boolean) => one('appointments', fits);
  const seen = (row: { _id: Id<'appointments'>; revision?: number }) => ({ appointmentId: row._id, expectedRevision: row.revision ?? 0 });
  /** Made at the desk for someone known or not, now and then in another currency. */
  const book = async (serviceId: Id<'services'>, more: Partial<Doc<'appointments'>> = {}, who?: Id<'customers'>, date = day) => {
    const id = await world.appointment({ date, time: `${int(10, 20)}:00`, serviceId, ...(who ? { customerId: who } : chance(0.6) ? { customerId: (await customer())._id } : {}) });
    await t.run(async ctx => { const { name, price } = (await ctx.db.get(serviceId))!; await ctx.db.patch(id, { price, serviceNameSnapshot: name, confirmationCode: `SPA${++n}`, createdAt: Date.now(), ...more }); });
    return get(id);
  };
  const payVisit = (found: Doc<'appointments'>, effectiveAt: number) => owner.mutation(visits.markAppointmentPaid.markAppointmentPaid, { ...seen(found), method: pick(['cash', 'transfer', 'card'] as const), effectiveAt, idempotencyKey: key() });
  /** Package sessions that can still be used. */
  const sessions = () => t.run(async ctx => { const out = []; for (const grant of await ctx.db.query('sessionGrants').collect()) if (grant.paidUnits > 0 && !grant.pendingReturnId && !(await ctx.db.get(grant.ownerId))!.mergedInto) out.push(grant); return out; });
  const sessionFits = (row: Doc<'appointments'>) => row.paymentStatus === 'unpaid' && !row.coverage && row.status !== 'cancelled' && row.status !== 'no_show' && row.currency === 'THB' && !row.rangeOffer;
  const takeSession = async (found: Doc<'appointments'>, grant: Doc<'sessionGrants'>) => {
    const { orderId, lineId } = await owner.mutation(commands.addItem.addItem, { customerId: grant.ownerId, item: { kind: 'extra', name: 'Session', price: 1000 } });
    await t.run(async ctx => {
      await ctx.db.patch(lineId, { kind: 'appointment', appointmentId: found._id, staffId: found.staffId, serviceId: found.serviceId, startAt: found.start, durationMin: 60, name: found.serviceNameSnapshot, unitPrice: found.price, catalogUnitPrice: found.price,
        discount: { type: 'amount', value: found.price }, coverage: { grantId: grant._id, attendeeId: grant.ownerId, priceBefore: found.price } });
      await ctx.db.patch(orderId, { total: 0, due: 0 });
    });
    await pay(orderId);
  };
  const giveBack = async (id: Id<'appointments'>) => {
    const found = await get(id), line = await one('orderLines', row => row.appointmentId === id && row.coverage?.useId === found.coverage!.useId), bill = line && await get(line.orderId);
    if (!line || bill?.status !== 'paid') return false;
    const { load: { tillId } } = await testTill(owner);
    await owner.mutation(commands.returnItems.authorize, { orderId: bill._id, tillId, reason: 'Paid in another way', clientKey: key(), expectedRevision: bill.revision, expectedCorrectionRevision: bill.correctionRevision ?? 0, parts: [{ kind: 'restoreSession', lineId: line._id, useId: found.coverage!.useId }] });
  };
  const SPA: typeof ACTIONS = {
    'book for a customer': () => book(pick([world.massage, world.facial]), chance(0.06) ? { currency: 'USD' } : {}),
    'finish a visit': async () => {
      const due = (row: Doc<'appointments'>) => row.status === 'booked' && row.start < Date.now();
      const found = (chance(0.6) ? await visit(row => due(row) && row.paidAt !== undefined && row.paidAt < row.start - 86_400_000) : null) ?? await visit(due);
      return found ? owner.mutation(visits.correctAppointmentStatus.correctAppointmentStatus, { ...seen(found), status: 'completed', reason: 'Went ahead', effectiveAt: Date.now() }) : false;
    },
    'take a finish back': async () => {
      const found = await visit(row => row.status === 'completed');
      return found && chance(0.4) ? owner.mutation(visits.correctAppointmentStatus.correctAppointmentStatus, { ...seen(found), status: pick(['booked', 'arrived'] as const), reason: 'Pressed by mistake', effectiveAt: Date.now() }) : false;
    },
    'nobody came': async () => {
      const found = await visit(row => row.status === 'booked' && row.paymentStatus === 'unpaid' && row.start < Date.now());
      return found ? owner.mutation(visits.correctAppointmentStatus.correctAppointmentStatus, { ...seen(found), status: pick(['no_show', 'cancelled'] as const), reason: 'Not here', effectiveAt: Date.now() }) : false;
    },
    'charge a fee': async () => {
      const found = await visit(row => (row.status === 'no_show' || row.status === 'cancelled') && row.paymentStatus === 'unpaid' && row.currency === 'THB');
      if (!found) return false;
      const { orderId } = await owner.mutation(commands.addAppointmentFee.addAppointmentFee, { appointmentId: found._id, kind: found.status === 'no_show' ? 'no_show' : 'late_cancellation', amount: int(1, found.price) });
      if (chance(0.4)) await fill(orderId);
      await pay(orderId);
    },
    'take a deposit': async () => {
      const service = await t.run(async ctx => (await ctx.db.get(spaRoom!.ranged))!), made = await book(service._id);
      const rangeOffer = buildServiceRangeOffer({ serviceId: service._id, serviceSlug: service.slug, serviceName: service.name, durationMin: 60, start: made.start, currency: 'THB', rangedPrice: service.rangedPrice! });
      await t.run(ctx => ctx.db.patch(made._id, { rangeOffer }));
      await owner.mutation(visits.recordAppointmentDeposit.recordAppointmentDeposit, { ...seen(made), offerVersion: rangeOffer.version, method: pick(['cash', 'card'] as const), idempotencyKey: key() });
    },
    'agree the final price': async () => {
      const found = await visit(row => row.rangeOffer !== undefined && row.amountPaid > 0 && row.status !== 'cancelled' && row.status !== 'no_show' && row.paymentStatus !== 'refunded' && (!row.rangeFinal || chance(0.3)));
      if (!found) return false;
      const price = found.rangeFinal?.price ?? int(90000, 120000);
      return owner.mutation(visits.finalizeAppointmentRange.finalizeAppointmentRange, { ...seen(found), offerVersion: found.rangeOffer!.version, price, condition: 'As agreed', ...(chance(0.5) ? { discount: int((found.rangeFinal?.discount ?? 0) + 1, price) } : {}) });
    },
    'say who came': async () => {
      const found = await visit(row => row.status !== 'cancelled');
      return found ? owner.mutation(visits.setAppointmentAttendee.setAppointmentAttendee, { ...seen(found), customerId: chance(0.25) ? null : (await customer())._id, reason: 'Asked at the desk' }) : false;
    },
    'finance says who came': async () => {
      const found = await visit(row => row.status === 'completed' && !row.attendeeId);
      return found ? owner.mutation(api.marketing.profitability.identifyCustomer, { appointmentId: found._id, expected: found.reportCustomerId ?? null, customerId: found.reportCustomerId && chance(0.3) ? null : (await customer())._id }) : false;
    },
    'enter the costs of a visit': async () => {
      const found = await visit(row => row.status === 'completed' && (!row.actualCosts || chance(0.3)));
      return found ? owner.mutation(api.marketing.profitability.recordVisitCosts, { appointmentId: found._id, version: found.actualCosts?.version ?? 0, staff: int(0, 40_000), materials: int(0, 9000), tools: int(0, 900), reason: 'From the payroll' }) : false;
    },
    'enter costs from a day on': async () => {
      const serviceId = pick([world.massage, world.facial, spaRoom!.ranged]), from = addDays(day, -int(0, 30));
      const now = await t.run(ctx => ctx.db.query('serviceCostSchedules').withIndex('by_serviceId_and_from', q => q.eq('serviceId', serviceId).lte('from', from)).order('desc').first());
      await owner.mutation(api.marketing.profitability.recordCosts, { serviceId, from, expected: now?._id ?? null, reason: 'Counted again', staff: int(0, 40_000), materials: int(0, 9000), tools: int(0, 900) });
    },
    'change what a visit earns': async () => {
      const found = await visit(row => row.paymentStatus === 'paid'), sourceKey = `appointment:${found?._id}`;
      if (!found) return false;
      const rule = await t.run(ctx => ctx.db.query('commissionSourceRules').withIndex('by_sourceKey', q => q.eq('sourceKey', sourceKey)).unique());
      return owner.mutation(api.services.pay.commission.setShares, { sourceKey, expectedRevision: rule?.revision ?? 0, reason: 'Agreed', shares: rule?.shares?.length ? null : [{ staffId, bps: 5000 }, { staffId: things.seller, bps: 5000 }] });
    },
    'move a visit': async () => {
      const found = await visit(row => row.status === 'booked' || row.status === 'completed');
      return found ? owner.mutation(visits.rescheduleAppointment.rescheduleAppointment, { ...seen(found), staffId: found.staffId === staffId ? things.seller : staffId, start: chance(0.5) ? found.start : found.start - int(1, 3) * 86_400_000, historicalReason: 'Written down late' }) : false;
    },
    'sell a package': async () => {
      const { orderId, lineId } = await owner.mutation(commands.addItem.addItem, { customerId: (await customer())._id, item: { kind: 'extra', name: 'Ten massages', price: 251900 } });
      await t.run(ctx => ctx.db.patch(lineId, { kind: 'package', packageVersionId: spaRoom!.packageVersionId, sellerId: things.seller }));
      if (chance(0.3)) await owner.mutation(commands.updateLine.updateLine, { lineId, discount: { type: 'percent', value: int(1, 4000) } });
      if (chance(0.4)) await fill(orderId);
      await pay(orderId);
    },
    'use a session': async () => {
      const grants = await sessions(), found = grants.length ? await visit(row => sessionFits(row) && grants.some(grant => grant.ownerId === row.attendeeId)) ?? await book(pick([world.massage, world.facial]), {}, pick(grants).ownerId) : null;
      return found ? takeSession(found, grants.find(item => item.ownerId === found.attendeeId)!) : false;
    },
    'give a session back': async () => {
      const found = (chance(0.7) ? await visit(row => row.coverage !== undefined && row.status === 'completed') : null) ?? await visit(row => row.coverage !== undefined);
      return found ? giveBack(found._id) : false;
    },
    'change a session of a coming visit into money': async () => {
      const grants = await sessions(), grant = grants.length ? pick(grants) : null;
      if (!grant) return false;
      const made = await book(world.massage, {}, grant.ownerId, addDays(day, int(1, 7)));
      await takeSession(made, grant);
      vi.setSystemTime(Date.now() + 60_000);
      await giveBack(made._id);
      if (chance(0.7)) await payVisit(await get(made._id), Date.now());
    },
    'pay a visit whose session was given back': async () => {
      const found = await visit(row => row.restoredCoverageAt !== undefined && !row.coverage && row.paymentStatus === 'unpaid' && row.status !== 'cancelled');
      return found ? payVisit(found, Date.now()) : false;
    },
    'rename a customer': async () => {
      const { _id, revision, phone } = await customer();
      return owner.mutation(api.pos.customers.updateCustomer, { customerId: _id, expectedRevision: revision ?? 0, name: `Invented Guest ${int(10, 99)}`, ...(phone ? { phone } : {}) });
    },
  };

  const steps: typeof ACTIONS = focus === 'sales' ? ACTIONS : { ...pickKeys(ACTIONS, WITH_VISITS), ...SPA };
  // Rare ones, that need a row of another step first, get more turns.
  const often = focus === 'sales' ? ['link a paid line', 'link a paid line', 'unlink a paid line', 'unlink a paid line', 'correct a visit payment', 'change the seller', 'change the seller', 'pay with a voucher']
    : ['book for a customer', 'book for a customer', 'book for a customer', 'finish a visit', 'finish a visit', 'finish a visit', 'finish a visit', 'pay a visit', 'pay a visit', 'take a deposit', 'agree the final price', 'sell a package', 'use a session', 'use a session', 'use a session', 'give a session back', 'give a session back', 'change a session of a coming visit into money', 'change a session of a coming visit into money', 'change a session of a coming visit into money', 'pay a visit whose session was given back', 'pay a visit whose session was given back', 'pay a visit whose session was given back', 'refund a visit', 'refund a visit', 'say who came', 'charge a fee', 'nobody came', 'sell', 'correct a payment', 'link a paid line', 'link a paid line', 'link a paid line', 'unlink a paid line', 'unlink a paid line', 'unlink a paid line', 'pay a visit on a bill', 'pay a visit on a bill', 'change what a visit earns'];
  const names = Object.keys(steps);
  for (const name of names) row(tally, name);
  // Dealt from a shuffled deck, so that every kind gets its turn in every season.
  let deck: string[] = [];
  const deal = () => { if (!deck.length) deck = [...names, ...often]; return deck.splice(int(0, deck.length - 1), 1)[0]!; };
  const total: Record<string, number> = {};
  const count = (found: Record<string, number>) => { for (const [what, times] of Object.entries(found)) total[what] = (total[what] ?? 0) + times; };
  for (let step = 1; step <= STEPS; step++) {
    if (chance(0.5) && day < addDays(FIRST, DAYS - 8)) day = addDays(day, int(1, 2));
    vi.setSystemTime(Math.max(Date.now() + 60_000, resortDateTime(day, `${int(10, 23)}:${int(10, 59)}`)));
    day = resortTodayIso(Date.now());
    const name = deal(), where = `seed ${seed}, step ${step}, ${name}`;
    try {
      if (await steps[name]!() !== false) row(tally, name).done++;
    } catch (error) {
      // The desk refuses some of what chance asks for. What it refused must leave no trace either.
      if (!(error instanceof ConvexError)) throw Object.assign(new Error(where), { cause: error });
      const { refused } = row(tally, name), why = typeof error.data === 'string' ? error.data : (error.data as { message?: string }).message ?? 'refused';
      refused.set(why, (refused.get(why) ?? 0) + 1);
    }
    await later();
    expect(await expectStoredRows(t, where), where).toEqual([]);
    if (step % 16) continue;
    if (focus === 'sales') {
      count({ sales: await expectSameReports(t, where, rangesOf(r, FIRST, DAYS + 5)) });
      count({ missing: await expectSameMissing(t, where, ['2026-11', '2026-12']) });
    } else count(await expectSameProfit(t, where, [...rangesOf(r, FIRST, DAYS + 5), ...(step === STEPS - STEPS % 16 ? [{ from: '2026-11-01', to: '2026-11-30' }, { from: '2026-12-01', to: '2026-12-31' }] : [])]));
  }
  return total;
}
const pickKeys = <T>(from: Record<string, T>, keys: readonly string[]) => Object.fromEntries(keys.map(name => [name, from[name]!]));

/** One test for each seed, and one that everything above really happened. */
export function histories(modules: Record<string, () => Promise<unknown>>, seeds: readonly number[], focus: Focus = 'sales') {
  const tally: Tally = new Map(), total: Record<string, number> = {};
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubEnv('STAFF_PAY_ENABLED', 'true');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it.each(seeds)('a random season reads the same as before (seed %i)', { timeout: 120_000 }, async seed => {
    for (const [what, times] of Object.entries(await history(modules, focus, seed, tally))) total[what] = (total[what] ?? 0) + times;
  });
  afterAll(() => {
    if (process.env.REPORT_TALLY) console.log(JSON.stringify([...tally].map(([name, { done, refused }]) => [name, done, Object.fromEntries(refused)]), null, 1), total);
    expect([...tally].filter(([, { done }]) => !done).map(([name]) => name), 'never happened').toEqual([]);
    for (const [what, least] of Object.entries(NEEDED[focus])) expect(total[what], what).toBeGreaterThan(least);
  });
}
