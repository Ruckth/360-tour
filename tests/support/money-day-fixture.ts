import { omit } from 'convex-helpers';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { resortTodayIso } from '../../convex/shared/time';
import { insertFixture } from '../../convex/testing/completeFixture.test-support';
import { reportsOn } from '../../convex/testing/reports.test-support';
import { takePayment } from '../../convex/testing/takePayment.test-support';
import { packageDesk } from './package-desk-fixture';
import { NOON } from './voucher-desk-fixture';

const DAY = 86_400_000;
const today = resortTodayIso(NOON);
const commands = api.pos.commands;

/**
 * A full day at the till (27 December 2026): bills by every method, a refund, a bill recorded in error, a package used,
 * a stay paid in two ways and one paid on a bill. Yesterday sold the package.
 */
export async function moneyDay() {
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
  return { ...s, payBill: pay, grantId, mia, stays: { online: bookingId, onBill: second } };
}
