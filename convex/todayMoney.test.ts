// @vitest-environment edge-runtime
import { omit } from 'convex-helpers';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { packageDesk } from '../tests/support/package-desk-fixture';
import { NOON } from '../tests/support/voucher-desk-fixture';
import { insertFixture } from './testing/completeFixture.test-support';
import { reportsOn } from './testing/reports.test-support';
import { takePayment } from './testing/takePayment.test-support';
import { resortTodayIso } from './shared/time';

afterEach(() => { vi.useRealTimers(); });

const DAY = 86_400_000;
const today = resortTodayIso(NOON);
const commands = api.pos.commands;

/** A full day at the desk, and what Finance says of it. */
async function day() {
  const s = await packageDesk();
  await reportsOn(s.t);
  const mia = await s.guest('Mia Sample');
  // Yesterday: five massages sold as a package. Its money is yesterday's.
  s.at(NOON - DAY);
  const { grantId } = await s.sellPackage(mia);
  s.at(NOON);

  const pay = async (orderId: Id<'orders'>, tenders: { method: 'cash' | 'card' | 'transfer'; amount: number }[]) => {
    const { order, totals } = await s.view(orderId);
    await takePayment(s.owner, { orderId, idempotencyKey: `day:${orderId}`, expectedRevision: order.revision, expectedDue: totals.due, tenders, effectiveAt: Date.now() });
  };
  const cash = await s.bill(1_000_00);
  await pay(cash, [{ method: 'cash', amount: 1_000_00 }]);
  const card = await s.bill(2_000_00);
  await pay(card, [{ method: 'card', amount: 2_000_00 }]);
  const transfer = await s.bill(3_000_00);
  await pay(transfer, [{ method: 'transfer', amount: 3_000_00 }]);
  const two = await s.bill(900_00);
  await pay(two, [{ method: 'cash', amount: 400_00 }, { method: 'card', amount: 500_00 }]);
  const line = (await s.view(cash)).lines[0]!;
  await s.owner.mutation(commands.refundLine.refundLine, { orderId: cash, lineId: line._id, amount: 250_00, idempotencyKey: 'day-refund-1', currency: 'THB', method: 'cash', reason: 'Shorter' });
  // A bill entered by mistake: no money ever came.
  const mistake = await s.bill(700_00);
  await pay(mistake, [{ method: 'cash', amount: 700_00 }]);
  await s.voidBill(mistake);
  // A massage today on yesterday's package: nothing comes in.
  await s.useOne(grantId, mia);

  // A stay deposit taken by transfer, and one paid online by card (Stripe).
  const bookingId = await s.t.run(async ctx => {
    const propertyId = await ctx.db.insert('properties', {
      slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 4_000_00, currency: 'THB', maxGuests: 4, bedrooms: 1, bathrooms: 1, area: 40,
      images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    });
    return await insertFixture(ctx, 'bookings', {
      propertyId, guestName: 'Ken Sample', guestPhone: '0810000000', guestEmail: 'ken@example.com', accessToken: 'stay', confirmationCode: 'STAY-1', checkIn: today, checkOut: resortTodayIso(NOON + 2 * DAY), status: 'confirmed', currency: 'THB', nights: 2, paymentStatus: 'pending', guests: 2, source: 'admin',
      total: 8_000_00, subtotal: 8_000_00, discountAmount: 0, amountPaid: 1_500_00, createdAt: NOON,
    });
  });
  await s.t.run(async ctx => {
    for (const [method, amount, origin] of [['transfer', 1_000_00, 'manual'], ['stripe', 500_00, 'online']] as const) {
      await ctx.db.insert('bookingPayments', { bookingId, amount, currency: 'THB', method, origin, status: 'recorded', refunded: 0, effectiveAt: NOON, recordedAt: NOON, idempotencyKey: `stay-${origin}`, recordedBy: 'owner@example.com' });
    }
    await ctx.db.patch(bookingId, { paymentStatus: 'paid' });
  });
  // The rest of another stay, paid on a bill at the till in cash.
  const second = await s.t.run(async ctx => {
    const first = (await ctx.db.get(bookingId))!;
    return await ctx.db.insert('bookings', { ...omit(first, ['_id', '_creationTime']), guestName: 'Ann Sample', checkIn: resortTodayIso(NOON + 5 * DAY), checkOut: resortTodayIso(NOON + 7 * DAY), confirmationCode: 'STAY-2', accessToken: 'stay-2', total: 600_00, subtotal: 600_00, amountPaid: 0 });
  });
  const { orderId: stayBill } = await s.owner.mutation(commands.attach.attach, { bookingId: second });
  await pay(stayBill, [{ method: 'cash', amount: 600_00 }]);
  return s;
}

it('adds up one day of money to what Finance says for it and to the receipts it opens', async () => {
  const s = await day();
  const money = (await s.owner.query(api.marketing.report.dayMoney, { day: today, receipts: true }))!;
  // 1,000 + 2,000 + 3,000 + 900 + 600 at the till, 1,500 on the other stay. The voided bill and the package session add nothing.
  expect(money.in).toBe(9_000_00);
  expect(money.out).toBe(250_00);
  expect(Object.fromEntries(money.methods.map(sum => [sum.method, [sum.in, sum.out]]))).toEqual({
    cash: [2_000_00, 250_00], card: [2_500_00, 0], transfer: [4_000_00, 0], stripe: [500_00, 0],
  });
  expect(money.receipts!.reduce((sum, row) => sum + row.in, 0)).toBe(money.in);
  expect(money.receipts!.reduce((sum, row) => sum + row.out, 0)).toBe(money.out);
  expect(money.receipts!.map(row => row.kind).sort()).toEqual(['order', 'order', 'order', 'order', 'stay', 'stay']);

  const finance = await s.owner.query(api.marketing.report.getReport, { from: today, to: today, basis: 'cash' });
  const total = (kind: 'payment' | 'refund') => finance.events.filter(event => event.kind === kind && event.day === today).reduce((sum, event) => sum + event.amount, 0);
  expect([money.in, money.out]).toEqual([total('payment'), total('refund')]);

  // Yesterday holds the package's money, once.
  const yesterday = (await s.owner.query(api.marketing.report.dayMoney, { day: resortTodayIso(NOON - DAY) }))!;
  expect([yesterday.in, yesterday.out, yesterday.receipts]).toEqual([5_400_00, 0, undefined]);
});

it('is for those who may see the company money: not for a cashier or a manager without Marketing', async () => {
  const s = await day();
  for (const who of [s.cashier, s.manager]) await expect(who.query(api.marketing.report.dayMoney, { day: today })).rejects.toThrow();
});
