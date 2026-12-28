// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id, TableNames } from './_generated/dataModel';
import { resolveCommerceSettings, writeStockMovement } from './commerce/model';
import schema from './schema';
import { resortDateTime } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

/**
 * One invented day at the till, played through Checkout's own commands: sales, splits, change, tips,
 * coupons, credit, memberships, gift vouchers, stays, refunds, corrections and voids, with repeated
 * presses and two tills at once. The money afterwards must equal the stored day to the satang: every
 * total, VAT share, tender, change, balance and receipt number.
 *
 * SAMPLE_DAY_OUT=<file> also writes every row of the day's ledger, to compare two versions of the code.
 */
const modules = import.meta.glob('./**/*.ts');
const commands = api.pos.commands;
const TODAY = '2026-11-10';
const NOON = resortDateTime(TODAY, '12:00');
const EXPECTED = 'convex/testing/paymentSampleDay.expected.json';
const TILLS = { one: 'sample-day-till-device-one', two: 'sample-day-till-device-two' } as const;
type Leg = { method: 'cash' | 'card' | 'transfer' | 'promptpay'; amount: number; received?: number };
type PayOptions = { date?: string; credit?: number; vouchers?: { voucherId: Id<'vouchers'>; paid: number; goodwill: number }[]; notifyGuest?: boolean };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function openDesk() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner', name: 'Desk Owner' });
  const settings = resolveCommerceSettings(null);
  const seeded = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    await ctx.db.insert('commerceSettings', {
      key: 'default', ...settings,
      saleSwitches: { products: 'everyone', vouchers: 'everyone', sessionPackages: 'everyone', mixedPackages: 'everyone', memberships: 'everyone', credit: 'everyone' },
    });
    const service = (name: string, price: number) => ctx.db.insert('services', {
      slug: name.toLowerCase().replaceAll(' ', '-'), name, description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price, currency: 'THB',
      staffIds: [], status: 'active', createdAt: NOON, updatedAt: NOON,
    });
    const massage = await service('Massage', 123_333), facial = await service('Facial', 89_950);
    const staffId = await ctx.db.insert('staff', { name: 'Example Therapist', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: NOON, updatedAt: NOON });
    const propertyId = await ctx.db.insert('properties', {
      slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 450_050, currency: 'THB', maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 100,
      images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    });
    const addOn = (name: string, price: number, vatProfile: 'standard' | 'exempt') => ctx.db.insert('stayAddOns', {
      name, description: '', price, currency: 'THB', chargeUnit: 'per_evening', vatProfile, noticeHours: 0, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [],
      requiresConfirmation: false, questionPreferences: {}, status: 'active', revision: 1, createdAt: NOON, updatedAt: NOON,
    });
    const bbq = await addOn('BBQ set', 95_555, 'standard'), parkTicket = await addOn('Park ticket', 40_001, 'exempt');
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
    const product = async (name: string, price: number, vatProfile: 'standard' | 'exempt', tracked = false) => {
      const productId = await ctx.db.insert('products', { categoryId, name, status: 'active', vatProfile, options: [], minPrice: price, maxPrice: price, variantCount: 1, sort: 0, revision: 0 });
      const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: name, price, status: 'active', revision: 0 });
      if (tracked) await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: NOON });
      await writeStockMovement(ctx, {
        branchId, variantId, delta: 20, kind: 'opening', actor: 'seed', sourceKey: `opening-${name}`,
        ...(tracked ? { lotReceipt: { code: 'LOT-A', expiresAt: NOON + 20 * 86_400_000 } } : {}),
      });
      return variantId;
    };
    const robe = await product('Robe', 129_099, 'standard'), balm = await product('Balm', 33_333, 'standard', true), book = await product('Book', 25_075, 'exempt');
    const packageId = await ctx.db.insert('packages', { name: 'Gold Wellness', status: 'active', sort: 0, revision: 0 });
    const packageVersionId = await ctx.db.insert('packageVersions', {
      packageId, version: 1, name: 'Gold Wellness', price: 690_010, validityDays: 180, allowTransfer: true, estimatedSplit: [],
      contents: [
        { kind: 'session', contentKey: 'massage', serviceIds: [massage], units: 5 },
        { kind: 'product', contentKey: 'robe', variantId: robe, units: 1 },
        { kind: 'voucher', contentKey: 'gift', faceValue: 50_000 },
      ],
    });
    await ctx.db.patch(packageId, { currentVersionId: packageVersionId });
    return { branchId, massage, facial, staffId, propertyId, bbq, parkTicket, robe, balm, book, packageVersionId };
  });
  const tills = {} as Record<keyof typeof TILLS, Id<'tills'>>;
  for (const [name, deviceKey] of Object.entries(TILLS) as [keyof typeof TILLS, string][]) {
    tills[name] = (await owner.mutation(api.commerce.tills.acknowledge, { deviceKey })).tillId;
  }
  return { t, owner, ...seeded, tills };
}

type Desk = Awaited<ReturnType<typeof openDesk>>;

/** The till: short ways to sell and to take money. Every press is sent twice, as an impatient hand does. */
function till(desk: Desk) {
  const { t, owner, tills } = desk;
  const sales: Record<string, unknown> = {};
  const refusals: Record<string, unknown> = {};
  let keys = 0;
  const key = (name: string) => `sample-${name}-${++keys}`;
  const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const at = (name: keyof typeof TILLS) => ({
    tillId: tills[name], tabKey: `sample-day-tab-of-till-${name}`,
    load: { tillId: tills[name], deviceKey: TILLS[name] },
  });
  const revisionOf = async (customerId: Id<'customers'>) => (await t.run(ctx => ctx.db.get(customerId)))!.revision ?? 0;

  const start = async (orderId: Id<'orders'>, legs: Leg[], options: PayOptions = {}, desk: keyof typeof TILLS = 'one', clientKey = key('attempt')) => {
    const { order, totals } = await view(orderId);
    return {
      ...at(desk), orderId, clientKey, expectedRevision: order.revision!, expectedDue: totals.due, businessDate: options.date ?? TODAY,
      customers: order.customerId ? [{ customerId: order.customerId, revision: await revisionOf(order.customerId) }] : [],
      vouchers: options.vouchers ?? [], ...(options.credit ? { credit: { amount: options.credit } } : {}),
      legs: legs.map(({ method, amount }, index) => ({ key: `leg-${index + 1}`, method, amount })),
    };
  };
  const takeLegs = async (attempt: { attemptId: Id<'paymentAttempts'>; ownerRevision: number; tillId: Id<'tills'>; tabKey: string }, legs: Leg[], desk: keyof typeof TILLS = 'one') => {
    for (const [index, leg] of legs.entries()) {
      const legKey = `leg-${index + 1}`;
      const tendered = leg.method === 'cash' ? { tendered: leg.received ?? leg.amount } : {};
      expect(await owner.mutation(commands.armPaymentLeg.armPaymentLeg, { ...attempt, load: at(desk).load, legKey, ...tendered })).toMatchObject({ status: 'instruct' });
      const taken = { ...attempt, legKey, outcome: 'taken' as const, ...(leg.method === 'cash' ? { received: leg.received ?? leg.amount } : { reference: `slip-${legKey}` }) };
      expect(await owner.mutation(commands.recordPaymentLeg.recordPaymentLeg, taken)).toMatchObject({ status: 'recorded', replayed: false });
      expect(await owner.mutation(commands.recordPaymentLeg.recordPaymentLeg, taken)).toMatchObject({ status: 'recorded', replayed: true });
    }
  };
  const pay = async (orderId: Id<'orders'>, legs: Leg[], options: PayOptions = {}) => {
    const request = await start(orderId, legs, options);
    const opened = await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, request);
    if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
    expect(await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, request)).toMatchObject({ status: 'ready', replayed: true });
    const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId: request.tillId, tabKey: request.tabKey };
    await takeLegs(attempt, legs);
    const settle = { ...attempt, ...(options.notifyGuest === undefined ? {} : { notifyGuest: options.notifyGuest }) };
    const first = await owner.mutation(commands.settleOrder.settlePaymentAttempt, settle);
    expect(first).toMatchObject({ status: 'settled', replayed: false });
    expect(await owner.mutation(commands.settleOrder.settlePaymentAttempt, settle)).toEqual({ ...first, replayed: true });
  };
  const due = async (orderId: Id<'orders'>) => (await view(orderId)).totals.due;
  /** What the receipt says now, in money only. */
  const keep = async (name: string, orderId: Id<'orders'>) => {
    const { order, totals, lines, payments, posRefunds, creditPayments, voucherPayments, paymentRecord } = await view(orderId);
    sales[name] = {
      order: order.orderNumber, receipt: order.receiptNumber ?? null, status: order.status, totals,
      lines: lines.map(line => ({ name: line.name, qty: line.qty, unitPrice: line.unitPrice, ...(line.goodwillDiscount ? { goodwill: line.goodwillDiscount } : {}) })),
      tenders: payments.map(row => ({ method: row.method, amount: row.amount, ...('received' in row && row.received !== undefined ? { received: row.received, change: row.received - row.amount } : {}) })),
      ...(paymentRecord.correctionRevision ? { corrected: paymentRecord.tenders } : {}),
      ...(creditPayments?.length ? { credit: creditPayments.map(row => row.amount) } : {}),
      ...(voucherPayments?.length ? { vouchers: voucherPayments.map(row => row.amount) } : {}),
      ...(posRefunds?.length ? { refunds: posRefunds.map(row => row.amount) } : {}),
      ...(order.returnedTotal ? { returned: order.returnedTotal } : {}),
    };
  };
  const add = async (item: Parameters<typeof addItem>[0]['item'], orderId?: Id<'orders'>, customerId?: Id<'customers'>) => addItem({ item, ...(orderId ? { orderId } : {}), ...(customerId ? { customerId } : {}) });
  const addItem = (args: typeof commands.addItem.addItem['_args']) => owner.mutation(commands.addItem.addItem, args);
  const extra = (name: string, price: number, orderId?: Id<'orders'>, customerId?: Id<'customers'>) => add({ kind: 'extra', name, price }, orderId, customerId);
  const refund = async (orderId: Id<'orders'>, line: number, amount: number, method: Leg['method']) => {
    const args = { orderId, lineId: (await view(orderId)).lines[line]._id, amount, currency: 'THB', method, reason: 'Not as described', idempotencyKey: key('refund') };
    await owner.mutation(commands.refundLine.refundLine, args);
    await owner.mutation(commands.refundLine.refundLine, args);
  };
  const giveBack = async (orderId: Id<'orders'>, parts: typeof commands.returnItems.authorize['_args']['parts']) => {
    const { order, paymentRecord } = await view(orderId);
    const base = { orderId, parts, clientKey: key('return'), reason: 'Guest return', tillId: tills.one, expectedRevision: order.revision!, expectedCorrectionRevision: paymentRecord.correctionRevision };
    const back = await owner.mutation(commands.returnItems.authorize, base);
    for (const claim of back.claims) {
      await owner.mutation(commands.returnItems.recordPayout, { returnId: back.returnId, operatorRevision: back.operatorRevision, tillId: tills.one, destinationKey: claim.key, outcome: 'given' });
    }
  };
  return { sales, refusals, key, view, at, start, takeLegs, pay, due, keep, add, extra, refund, giveBack };
}

/** Rows of every table by name and number, so equal days read the same whatever ids they got. Random codes are left out. */
async function ledger(desk: Desk) {
  const RANDOM = new Set(['_creationTime', 'accessToken', 'code', 'mask', 'token', 'tokenHash', 'codeHash', 'searchText']);
  const SKIP = new Set<string>(['commerceSettings', 'tills', 'staffGrants', 'branches']);
  const tables = Object.keys(schema.tables).filter(name => !SKIP.has(name)).sort() as TableNames[];
  const rows = await desk.t.run(async ctx => {
    const found: [string, Record<string, unknown>[]][] = [];
    for (const name of Object.keys(schema.tables) as TableNames[]) found.push([name, await ctx.db.query(name).collect()]);
    return Object.fromEntries(found);
  });
  const names = new Map<string, string>();
  for (const [table, list] of Object.entries(rows)) for (const [index, row] of list.entries()) names.set(row._id as string, `${table}#${index + 1}`);
  const ids = new RegExp([...names.keys()].sort((a, b) => b.length - a.length).map(id => id.replace(/[^\w]/g, '\\$&')).join('|'), 'g');
  const plain = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(ids, id => names.get(id)!).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'uuid');
    if (Array.isArray(value)) return value.map(plain);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).filter(([field, item]) => !RANDOM.has(field) && item !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([field, item]) => [plain(field), plain(item)]));
    }
    return value;
  };
  return Object.fromEntries(tables.flatMap(name => rows[name]!.length ? [[name, rows[name]!.map(plain)]] : []));
}

async function playDay() {
  const desk = await openDesk();
  const { t, owner, tills } = desk;
  const s = till(desk);
  const customer = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
  const stay = (checkIn: string, checkOut: string, total: number, deposit = 0) => t.run(async ctx => {
    const bookingId = await insertFixture(ctx, 'bookings', {
      propertyId: desk.propertyId, guestName: 'Guest', guestPhone: '0800000000', checkIn, checkOut, guests: 2, nights: 2, subtotal: total, discountAmount: 0, total, currency: 'THB',
      paymentStatus: 'pending', status: 'confirmed', confirmationCode: `STAY-${checkIn}`, createdAt: NOON,
    });
    if (deposit) {
      await ctx.db.patch(bookingId, { amountPaid: deposit });
      await ctx.db.insert('bookingPayments', { bookingId, origin: 'manual', amount: deposit, currency: 'THB', method: 'card', status: 'recorded', refunded: 0, recordedBy: 'owner@example.com', effectiveAt: NOON, recordedAt: NOON, idempotencyKey: `deposit-${checkIn}` });
    }
    return bookingId;
  });
  const visit = (serviceId: Id<'services'>, price: number, time: string, more: { bookingId?: Id<'bookings'>; status?: 'booked' | 'no_show' | 'completed'; attendeeId?: Id<'customers'> } = {}) => t.run(ctx => {
    const start = resortDateTime(TODAY, time);
    return insertFixture(ctx, 'appointments', {
      serviceId, staffId: desk.staffId, start, end: start + 3_600_000, blockedUntil: start + 3_600_000, guestName: 'Guest', guestPhone: '0800000000', price, currency: 'THB',
      status: more.status ?? 'booked', paymentStatus: 'unpaid', source: 'admin', confirmationCode: `VISIT-${time}`, accessToken: 'visit', createdAt: NOON,
      ...(more.bookingId ? { bookingId: more.bookingId } : {}), ...(more.attendeeId ? { attendeeId: more.attendeeId } : {}),
    });
  });
  const { couponId } = await owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'SPA15', benefit: { kind: 'percent', percent: 1500 }, scope: 'services' });
  await owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });

  // Cash with change, three of one item, and a tip sold as its own row.
  const tea = (await s.extra('Tea', 6_667)).orderId;
  await s.extra('Tea', 6_667, tea);
  await s.extra('Tea', 6_667, tea);
  await s.extra('Tip', 5_000, tea);
  await s.pay(tea, [{ method: 'cash', amount: 25_001, received: 100_000 }]);
  await s.keep('cash with change and a tip', tea);

  // Three ways to pay with amounts that don't divide.
  const spa = (await s.add({ kind: 'service', serviceId: desk.massage })).orderId;
  await s.add({ kind: 'service', serviceId: desk.facial }, spa);
  await s.pay(spa, [{ method: 'card', amount: 71_095 }, { method: 'cash', amount: 71_094, received: 80_000 }, { method: 'promptpay', amount: 71_094 }]);
  await s.keep('split three ways', spa);

  // Discounts in percent and in baht, and a price typed by hand.
  const cut = await s.extra('Fruit basket', 33_335);
  await owner.mutation(commands.updateLine.updateLine, { lineId: cut.lineId!, discount: { type: 'percent', value: 1250 } });
  const cutTwo = await s.extra('Flowers', 45_045, cut.orderId);
  await owner.mutation(commands.updateLine.updateLine, { lineId: cutTwo.lineId!, discount: { type: 'amount', value: 5_045 } });
  const typed = await s.add({ kind: 'service', serviceId: desk.facial }, cut.orderId);
  await owner.mutation(commands.overrideLinePrice.overrideLinePrice, { lineId: typed.lineId!, price: 77_777, note: 'Agreed on the phone' });
  await s.pay(cut.orderId, [{ method: 'transfer', amount: await s.due(cut.orderId) }]);
  await s.keep('discounts and a typed price', cut.orderId);

  // A coupon over two services, beside an item it does not cover.
  const offer = (await s.add({ kind: 'service', serviceId: desk.massage })).orderId;
  await s.add({ kind: 'service', serviceId: desk.facial }, offer);
  await s.extra('Water', 1_999, offer);
  await owner.mutation(commands.applyOrderCoupon.applyOrderCoupon, { orderId: offer, code: 'SPA15' });
  await s.pay(offer, [{ method: 'card', amount: await s.due(offer) }]);
  await s.keep('coupon', offer);

  // A stay with a deposit, its massage, and add-ons with and without VAT.
  const villa = await stay('2026-11-09', '2026-11-11', 900_100, 300_033);
  const guest = await customer('Ada Example');
  const room = (await owner.mutation(commands.attach.attach, { bookingId: villa })).orderId;
  await owner.mutation(commands.linkCustomer.linkCustomer, { orderId: room, customerId: guest });
  await owner.mutation(commands.attach.attach, { orderId: room, appointmentId: await visit(desk.massage, 123_333, '10:00') });
  await s.pay(room, [{ method: 'card', amount: 500_000 }, { method: 'cash', amount: (await s.due(room)) - 500_000, received: 300_000 }], { notifyGuest: false });
  await s.keep('stay with deposit and a massage', room);
  const extras = (await s.add({ kind: 'stay_addon', stayAddOnId: desk.bbq, qty: 1, tripBookingId: villa })).orderId;
  await s.add({ kind: 'stay_addon', stayAddOnId: desk.parkTicket, qty: 3 }, extras);
  await s.pay(extras, [{ method: 'promptpay', amount: await s.due(extras) }]);
  await s.keep('stay add-ons with and without VAT', extras);

  // A no-show fee, and a bill where nothing is due.
  const missed = await visit(desk.facial, 89_950, '09:00', { status: 'no_show' });
  const fee = (await owner.mutation(commands.addAppointmentFee.addAppointmentFee, { appointmentId: missed, kind: 'no_show', amount: 44_975 })).orderId;
  await s.pay(fee, [{ method: 'card', amount: 44_975 }]);
  await s.keep('no-show fee', fee);
  const free = await s.extra('Welcome drink', 12_000);
  await owner.mutation(commands.updateLine.updateLine, { lineId: free.lineId!, discount: { type: 'percent', value: 10_000 } });
  await s.pay(free.orderId, []);
  await s.keep('nothing due', free.orderId);

  // Money taken yesterday and entered today.
  const late = (await s.extra('Late supper', 65_432)).orderId;
  await s.pay(late, [{ method: 'cash', amount: 65_432, received: 65_432 }], { date: '2026-11-09' });
  await s.keep('entered a day late', late);

  // Refunds in part and in full, a corrected tender, a void.
  const wrong = (await s.extra('Scarf', 70_007)).orderId;
  await s.extra('Hat', 30_003, wrong);
  await s.pay(wrong, [{ method: 'card', amount: 50_000 }, { method: 'cash', amount: 50_010, received: 50_020 }]);
  await s.refund(wrong, 0, 35_003, 'card');
  await s.refund(wrong, 1, 30_003, 'cash');
  await s.keep('two refunds', wrong);
  const amended = (await s.extra('Dinner', 210_021)).orderId;
  await s.pay(amended, [{ method: 'cash', amount: 210_021, received: 250_000 }]);
  await owner.mutation(commands.amendOrderPayment.amendOrderPayment, {
    orderId: amended, expectedCorrectionRevision: 0, idempotencyKey: s.key('amend'), reason: 'It was half card',
    tenders: [{ method: 'card', amount: 100_000 }, { method: 'cash', amount: 110_021, received: 120_000 }],
  });
  await s.keep('corrected tenders', amended);
  const twice = (await s.extra('Entered twice', 11_111)).orderId;
  await s.pay(twice, [{ method: 'card', amount: 11_111 }]);
  await owner.mutation(commands.voidOrder.voidOrder, { orderId: twice, reason: 'Entered twice' });
  await s.keep('voided', twice);

  // A membership, then a sale at the member's price.
  const member = await customer('Bo Example');
  const planId = await owner.mutation(api.pos.memberships.createPlan, { name: 'Gold', price: 299_900, durationMonths: 12, discountPercent: 1000, categories: ['services', 'extras'] });
  const joining = (await owner.mutation(api.pos.memberships.addMembershipSale, { customerId: member, planId })).orderId;
  await s.pay(joining, [{ method: 'card', amount: 299_900 }]);
  await s.keep('membership sold', joining);
  const memberSale = (await s.add({ kind: 'service', serviceId: desk.massage }, undefined, member)).orderId;
  await s.extra('Oil', 20_005, memberSale);
  await s.pay(memberSale, [{ method: 'card', amount: await s.due(memberSale) }]);
  await s.keep('member price', memberSale);

  // Products: standard, lot-tracked and VAT exempt; one goes back.
  const add = (orderId: Id<'orders'> | undefined, variantId: Id<'productVariants'>, quantity: number, price: number) => owner.mutation(api.pos.retail.add, {
    ...(orderId ? { orderId } : {}), branchId: desk.branchId, variantId, quantity, expectedPrice: price, clientKey: s.key('product'),
  });
  const shop = (await add(undefined, desk.robe, 1, 129_099)).orderId;
  await add(shop, desk.balm, 3, 33_333);
  await add(shop, desk.book, 2, 25_075);
  await s.pay(shop, [{ method: 'card', amount: 200_000 }, { method: 'cash', amount: (await s.due(shop)) - 200_000, received: 100_000 }]);
  await s.giveBack(shop, [{ kind: 'line', lineId: (await s.view(shop)).lines[1]._id, units: 1, disposition: 'sellable' }]);
  await s.keep('products, one returned', shop);

  // Prepaid credit: bought, then spent with a card for the rest.
  const saver = await customer('Cy Example');
  const topUp = (await s.extra('Oil', 20_005, undefined, saver)).orderId;
  await owner.mutation(api.pos.checkoutCredit.addCreditTopUp, { orderId: topUp, amount: 150_000 });
  await s.pay(topUp, [{ method: 'transfer', amount: 170_005 }]);
  await s.keep('credit bought', topUp);
  const spend = (await s.add({ kind: 'service', serviceId: desk.massage }, undefined, saver)).orderId;
  await s.extra('Oil', 20_005, spend);
  await s.pay(spend, [{ method: 'card', amount: 43_338 }], { credit: 100_000 });
  await s.keep('credit spent with a card', spend);

  // A package with sessions, a robe and a gift voucher; then its voucher pays for something else.
  const gold = (await s.extra('Gold Wellness', 690_010, undefined, saver));
  await t.run(ctx => ctx.db.patch(gold.lineId!, { kind: 'package', packageVersionId: desk.packageVersionId }));
  await s.pay(gold.orderId, [{ method: 'card', amount: 690_010 }]);
  await s.keep('package', gold.orderId);
  const voucher = (await t.run(ctx => ctx.db.query('vouchers').collect())).find(row => row.source.kind === 'package')!;
  const gift = (await s.extra('Dinner', 80_080)).orderId;
  const code = (await t.run(ctx => ctx.db.get(voucher.activeCodeId!)))!.code;
  expect(await owner.mutation(api.pos.vouchers.enterCode, { orderId: gift, code })).toMatchObject({ status: 'entered' });
  await s.pay(gift, [{ method: 'cash', amount: 30_080, received: 40_000 }], { vouchers: [{ voucherId: voucher._id, paid: 50_000, goodwill: 0 }] });
  await s.keep('gift voucher and cash', gift);

  // Two tills on one bill: one takes it, and the bill is paid once.
  const race = (await s.extra('One bill, two tills', 99_999)).orderId;
  const [first, second] = [await s.start(race, [{ method: 'card', amount: 99_999 }], {}, 'one'), await s.start(race, [{ method: 'card', amount: 99_999 }], {}, 'two')];
  const answers = [await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, first), await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, second)];
  s.refusals['two tills'] = answers.map(answer => answer.status);
  const [won] = answers;
  if (won.status !== 'ready') throw new Error(JSON.stringify(won));
  const attempt = { attemptId: won.attempt.attemptId, ownerRevision: won.attempt.ownerRevision, tillId: tills.one, tabKey: first.tabKey };
  // The terminal is slow: asked again before it answered, the till says to check it, and never asks for money twice.
  const arm = { ...attempt, load: first.load, legKey: 'leg-1' };
  const armed = [await owner.mutation(commands.armPaymentLeg.armPaymentLeg, arm), await owner.mutation(commands.armPaymentLeg.armPaymentLeg, arm)];
  const early = await owner.mutation(commands.settleOrder.settlePaymentAttempt, attempt);
  const unknown = await owner.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'leg-1', outcome: 'unknown' });
  const answered = await owner.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'leg-1', outcome: 'taken', reference: 'late answer' });
  s.refusals['slow terminal'] = [...armed, early, unknown, answered].map(answer => answer.status);
  await owner.mutation(commands.settleOrder.settlePaymentAttempt, attempt);
  await s.keep('two tills, slow terminal', race);

  // A card part is taken, the next is refused, the bill gets smaller and the difference goes back.
  const broken = await s.extra('Boat trip', 150_015);
  const lunch = await s.extra('Lunch box', 20_020, broken.orderId);
  const plan = await s.start(broken.orderId, [{ method: 'card', amount: 170_035 }]);
  const started = await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, plan);
  if (started.status !== 'ready') throw new Error(JSON.stringify(started));
  const held = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId: plan.tillId, tabKey: plan.tabKey };
  await s.takeLegs(held, [{ method: 'card', amount: 170_035 }]);
  const recovery = commands.recoverPaymentAttempt;
  await owner.mutation(recovery.beginPaymentSwap, { ...held, expectedRevision: plan.expectedRevision });
  await owner.mutation(commands.removeLine.removeLine, { lineId: lunch.lineId!, swapOwner: { tillId: held.tillId, tabKey: held.tabKey } });
  const review = { ...held, expectedRevision: (await s.view(broken.orderId)).order.revision!, customers: [], vouchers: [] };
  s.refusals['smaller bill'] = await owner.mutation(recovery.previewPaymentRecovery, review).then(answer => 'balance' in answer ? answer.balance : answer);
  await owner.mutation(recovery.armPaymentGiveBack, { ...review, load: plan.load, leg: { key: 'back-1', method: 'card', amount: 20_020 } });
  await owner.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...held, kind: 'give_back', legKey: 'back-1', outcome: 'taken' });
  const child = await owner.mutation(recovery.startPaymentRecovery, { ...review, clientKey: s.key('recovery'), legs: [] });
  if (child.status !== 'ready') throw new Error(JSON.stringify(child));
  await owner.mutation(commands.settleOrder.settlePaymentAttempt, { ...held, attemptId: child.attempt.attemptId });
  await s.keep('smaller bill after the card', broken.orderId);

  return { sales: s.sales, refusals: s.refusals, ledger: await ledger(desk) };
}

/** The part of the day kept with the test: money only, so a new field elsewhere doesn't touch it. */
function money({ sales, refusals, ledger: rows }: Awaited<ReturnType<typeof playDay>>) {
  const pick = (table: string, fields: string[]) => ((rows[table] ?? []) as Record<string, unknown>[]).map(row => Object.fromEntries(fields.filter(field => row[field] !== undefined).map(field => [field, row[field]])));
  return {
    sales, refusals,
    papers: (rows.receiptSnapshots as { kind: string; receiptNumber?: string; totals: unknown; tenders: unknown; lines: { name: string; amount: number; vatBase: number }[] }[])
      .map(({ kind, receiptNumber, totals, tenders, lines }) => ({ kind, receiptNumber, totals, tenders, lines: lines.map(({ name, amount, vatBase }) => ({ name, amount, vatBase })) })),
    balances: pick('vouchers', ['faceValue', 'paidBalance', 'goodwillBalance', 'status']),
    sessions: pick('sessionGrants', ['total', 'used', 'paidUnits', 'paidShare']),
    stock: pick('stockLevels', ['onHand']),
    visits: pick('appointments', ['price', 'amountPaid', 'amountRefunded', 'receiptVatShare', 'paymentStatus']),
    stays: pick('bookings', ['total', 'amountPaid', 'amountRefunded', 'paymentStatus']),
  };
}

it('plays the sample day to the same totals, VAT, change, credit and receipt numbers', async () => {
  const day = await playDay();
  const out = process.env.SAMPLE_DAY_OUT;
  if (out) writeFileSync(out, `${JSON.stringify(day, null, 1)}\n`);
  expect(JSON.parse(JSON.stringify(money(day)))).toEqual(JSON.parse(readFileSync(EXPECTED, 'utf8')));
}, 120_000);
