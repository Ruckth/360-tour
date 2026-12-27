import { omit } from 'convex-helpers';
import { ConvexError } from 'convex/values';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import { addDays } from '../shared/dates';
import { resortDateTime, resortTodayIso } from '../shared/time';
import { insertFixture } from './completeFixture.test-support';
import { visitWorld } from './customerVisit.test-support';
import { expectSameMissing, expectSameReports, expectStoredRows, random, rangesOf } from './reportCompare.test-support';
import { makeWaiting, reportsOn } from './reports.test-support';
import { takePayment, testTill } from './takePayment.test-support';

/**
 * Random months at a resort through the real commands: bills with services, products, memberships, gift vouchers sold and spent, coupons and seller
 * changes; part refunds, returns, corrected payments, days and payers, voids; stays paid at the desk and on a bill,
 * moved to another villa, cancelled and refunded; visits paid at the desk, corrected and refunded; lines linked to
 * visits; merged customers. After every step the stored rows are made again and compared; every few steps the whole
 * report is compared with the old reader. Invented people and an invented resort.
 */
const FIRST = '2026-11-02', DAYS = 55, STEPS = 120;
const commands = api.pos.commands, stays = api.bookings.commands, visits = api.services.commands;

type Tally = Map<string, { done: number; refused: Map<string, number> }>;
const row = (tally: Tally, name: string) => { const found = tally.get(name) ?? { done: 0, refused: new Map() }; tally.set(name, found); return found; };

export async function history(modules: Record<string, () => Promise<unknown>>, seed: number, tally: Tally) {
  const r = random(20261227 + seed), { int, pick, chance, parts } = r;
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
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, saleSwitches: { ...settings.saleSwitches, products: 'everyone', memberships: 'everyone', vouchers: 'everyone' } });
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
  for (let guest = 0; guest < 3; guest++) await t.run(ctx => ctx.db.insert('customers', { name: `Invented Guest ${guest}`, phone: `08990000${guest}0`, phoneDigits: `08990000${guest}0`, createdBy: 'test', createdAt: 1, updatedAt: 1 }));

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
    const kinds = chance(0.6) ? ['extra', 'service', 'service'] as const : ['extra', 'service', 'product', 'membership'] as const;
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
      const bill = await paidBill();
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

  const names = Object.keys(ACTIONS);
  for (const name of names) row(tally, name);
  let sales = 0, missing = 0;
  for (let step = 1; step <= STEPS; step++) {
    if (chance(0.5) && day < addDays(FIRST, DAYS - 8)) day = addDays(day, int(1, 2));
    vi.setSystemTime(Math.max(Date.now() + 60_000, resortDateTime(day, `${int(10, 23)}:${int(10, 59)}`)));
    day = resortTodayIso(Date.now());
    // Rare ones, that need a row of another step first, get more turns.
    const name = pick([...names, 'link a paid line', 'link a paid line', 'unlink a paid line', 'unlink a paid line', 'correct a visit payment', 'change the seller', 'change the seller', 'pay with a voucher']), where = `seed ${seed}, step ${step}, ${name}`;
    try {
      if (await ACTIONS[name]!() !== false) row(tally, name).done++;
    } catch (error) {
      // The desk refuses some of what chance asks for. What it refused must leave no trace either.
      if (!(error instanceof ConvexError)) throw Object.assign(new Error(where), { cause: error });
      const { refused } = row(tally, name), why = typeof error.data === 'string' ? error.data : (error.data as { message?: string }).message ?? 'refused';
      refused.set(why, (refused.get(why) ?? 0) + 1);
    }
    await later();
    expect(await expectStoredRows(t, where), where).toEqual([]);
    if (step % 16 === 0) {
      sales += await expectSameReports(t, where, rangesOf(r, FIRST, DAYS + 5));
      missing += await expectSameMissing(t, where, ['2026-11', '2026-12']);
    }
  }
  return { sales, missing };
}

/** One test for each seed, and one that everything above really happened. */
export function histories(modules: Record<string, () => Promise<unknown>>, seeds: readonly number[]) {
  const tally: Tally = new Map(), total = { sales: 0, missing: 0 };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubEnv('STAFF_PAY_ENABLED', 'true');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it.each(seeds)('a random season reads the same as before (seed %i)', { timeout: 120_000 }, async seed => {
    const { sales, missing } = await history(modules, seed, tally);
    total.sales += sales; total.missing += missing;
  });
  afterAll(() => {
    if (process.env.REPORT_TALLY) console.log(JSON.stringify([...tally].map(([name, { done, refused }]) => [name, done, Object.fromEntries(refused)]), null, 1), total);
    expect([...tally].filter(([, { done }]) => !done).map(([name]) => name), 'never happened').toEqual([]);
    expect(total.sales).toBeGreaterThan(300);
    expect(total.missing).toBeGreaterThan(20);
  });
}
