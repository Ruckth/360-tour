// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { receiptTotals } from './pos/private/orderLifecycle';
import { done, refused, shop, totals, type Shop } from './testing/customerShops.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';

/**
 * Many made-up shops whose bills come only from Checkout's own commands, and an oracle that reads every
 * open bill in the database (not the Money tab's lookup) and asks whether the tabs account for it.
 */
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const SEEDS = process.env.SHOP ? [Number(process.env.SHOP)] : Array.from({ length: Number(process.env.SHOPS ?? 60) }, (_, index) => index + 1);
const tabs = async (s: Shop) => new Map(await Promise.all(s.people.map(async id => [id, await s.owner.query(api.pos.customerMoney.unpaid, { customerId: id, today: TODAY })] as const)));

async function oracle(s: Shop) {
  const problems: string[] = [];
  const all = await s.t.run(async ctx => ({
    customers: await ctx.db.query('customers').collect(), bookings: await ctx.db.query('bookings').collect(), appointments: await ctx.db.query('appointments').collect(),
  }));
  const customers = new Map(all.customers.map(row => [row._id, row]));
  const kept = (id: Id<'customers'> | undefined): Id<'customers'> | undefined => {
    const merged = id && customers.get(id)?.mergedInto;
    return merged ? kept(merged) : id;
  };
  const stayOwner = (id: Id<'bookings'>) => kept(all.bookings.find(row => row._id === id)?.customerId);
  const visitOwner = (id: Id<'appointments'>) => { const visit = all.appointments.find(row => row._id === id); return kept(visit?.attendeeId ?? visit?.reportCustomerId); };
  const rowSource = (line: Doc<'orderLines'>) => line.appointmentId ?? line.feeAppointmentId ?? line.bookingId;
  const lists = await tabs(s);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

  for (const order of await s.openBills()) {
    const lines = await s.linesOf(order._id);
    if (!lines.length) continue;
    totals.bills++;
    totals.rows += lines.length;
    const asked = (await s.view(order._id)).totals.due;
    const busy = Boolean(order.activeAttemptId);
    const shown = [...lists].flatMap(([id, list]) => [...list.bills.map(row => ({ ...row, shared: false, whole: row.due })), ...list.otherBills].filter(row => row._id === order._id).map(row => ({ id, row })));
    const label = `bill ${order.orderNumber}`;
    const rowOwner = (line: Doc<'orderLines'>) => line.appointmentId ? visitOwner(line.appointmentId) : line.feeAppointmentId ? visitOwner(line.feeAppointmentId) : line.bookingId ? stayOwner(line.bookingId) : undefined;
    // Goods go with a stay on the bill (a living one first), as in Balance due, else with its visit.
    const stays = [order.bookingId, order.tripBookingId, ...lines.map(line => line.bookingId)].filter(id => id !== undefined);
    const stay = stays.find(id => all.bookings.some(row => row._id === id && row.status !== 'cancelled' && row.paymentStatus !== 'failed')) ?? stays[0];
    const goods = stay ? stayOwner(stay) : order.appointmentId ? visitOwner(order.appointmentId) : lines.filter(rowSource).map(rowOwner)[0];
    const owner = (line: Doc<'orderLines'>) => order.customerId ? kept(order.customerId) : rowSource(line) ? rowOwner(line) : goods;
    const owners = new Set(lines.filter(line => receiptTotals(order, [line]).due !== 0).map(owner).filter(id => id !== undefined));
    if (asked === 0) continue;
    for (const id of owners) if (!shown.some(one => one.id === id)) problems.push(`${label}: ${customers.get(id)!.name} has rows on it and no line on their tab`);
    for (const one of shown) if (!owners.has(one.id)) problems.push(`${label}: on the tab of ${customers.get(one.id)!.name}, who owns nothing on it`);
    if (new Set(shown.map(one => one.id)).size !== shown.length) problems.push(`${label}: twice on one tab`);
    if (!shown.length) continue;
    const whole = shown.filter(one => !one.row.shared);
    if (whole.length) {
      // A whole bill is one tab's; one nobody pays yet is quoted as the tap leaves it.
      if (shown.length > 1) problems.push(`${label}: whole on one tab and also on another`);
      continue;
    }
    const nobody = receiptTotals(order, lines.filter(line => owner(line) === undefined)).due;
    for (const one of shown) {
      const theirs = receiptTotals(order, lines.filter(line => owner(line) === one.id)).due;
      if (one.row.due !== theirs) problems.push(`${label}: part ${one.row.due}, their rows ${theirs}`);
      if (one.row.whole !== asked && !busy) problems.push(`${label}: says ${one.row.whole} is on the bill, Checkout asks ${asked}`);
      const counted = sum(lists.get(one.id)!.totals.map(total => total.amount));
      if (busy && (one.row.state !== 'paying' || counted < 0)) problems.push(`${label}: a payment is in progress and the row says ${one.row.state}`);
    }
    if (sum(shown.map(one => one.row.due)) + nobody !== asked) problems.push(`${label}: parts ${sum(shown.map(one => one.row.due))} + nobody's ${nobody} != ${asked}`);
  }

  // What is offered for tapping is not already on a bill.
  const charged = new Set((await Promise.all((await s.openBills()).map(order => s.linesOf(order._id)))).flat().flatMap(line => [line.appointmentId, line.bookingId]));
  for (const [id, list] of lists) {
    for (const item of list.items) if (!item.elsewhere && charged.has((item.appointmentId ?? item.bookingId)!)) problems.push(`${customers.get(id)!.name}: ${item.title} is offered and already on a bill`);
  }

  // Tapping every button of one tab leaves its total as it said, and the bill Checkout's.
  for (const id of s.people) {
    const before = (await tabs(s)).get(id)!;
    const offered = before.items.filter(item => !item.note && !item.elsewhere);
    let tapped = true;
    for (const item of offered) {
      try { await s.owner.mutation(s.commands.openOrderForLink.openOrderForLink, { ...(item.bookingId ? { bookingId: item.bookingId } : { appointmentId: item.appointmentId! }), customerId: id }); }
      catch { tapped = false; }
    }
    for (const bill of before.otherBills.filter(row => !row.shared && row.state === 'due')) {
      await s.owner.mutation(s.commands.openOrderForLink.openOrderForLink, { orderId: bill._id, customerId: id });
      const asked = (await s.view(bill._id)).totals.due;
      if (!offered.length && asked !== bill.due) problems.push(`bill opened from ${customers.get(id)!.name}: tab ${bill.due}, Checkout ${asked}`);
    }
    const after = (await tabs(s)).get(id)!;
    const amount = (list: typeof before) => sum(list.totals.map(total => total.amount));
    // A bill that has to be looked at in Checkout first isn't in any total, with what is added to it; adding a row re-prices it.
    const blocked = [before, after].some(list => [...list.bills, ...list.otherBills].some(row => row.state !== 'due' && row.state !== 'paying'));
    // A coupon keeps a share on a visit that is over until its row is taken off; adding a row spreads it again.
    const over = new Set(all.appointments.filter(row => row.status === 'no_show' || row.status === 'cancelled' || row.paymentStatus !== 'unpaid').map(row => row._id));
    const spread = (await Promise.all((await s.openBills()).filter(order => order.promotion).map(order => s.linesOf(order._id)))).flat().some(line => line.couponDiscount && line.appointmentId && over.has(line.appointmentId));
    if (tapped && !blocked && !spread && !before.mayBeMore && amount(before) !== amount(after)) problems.push(`${customers.get(id)!.name}: tab said ${amount(before)}, after tapping everything ${amount(after)}`);
  }
  return problems;
}

describe('every open bill is accounted for on the Money tabs', () => {
  it.each(SEEDS)('shop %i', async seed => {
    const s = await shop(seed, modules);
    totals.shops++;
    expect(await oracle(s)).toEqual([]);
  }, 60_000);

  it('ran every kind of command', () => {
    console.info(`[to-pay oracle] ${JSON.stringify(totals)} ${JSON.stringify(done)}`);
    if (!done.void) console.info(refused);
    for (const name of ['calendar stay', 'calendar visit', 'till sale', 'goods on a bill', 'fee', 'trip add-on', 'trip link', 'attach', 'move a row', 'split', 'void', 'pay and refund', 'part payment', 'member', 'coupon', 'payer', 'merge']) {
      expect(done[name], name).toBeGreaterThan(0);
    }
  });
});

describe('the lookup stays inside a query\'s limits', () => {
  it('for 10 merged profiles with 200 stays and 200 visits each, among 300 open bills', async () => {
    // Under 2,500 queries and half of what a query may read.
    const base = await visitWorld(modules, { databaseQueries: 2500, documentsRead: 16_000, bytesRead: 8 * 1024 * 1024 });
    const { t, owner } = base;
    const profiles = [base.customerId];
    for (let index = 1; index < 10; index++) {
      profiles.push(await t.run(ctx => ctx.db.insert('customers', { name: `Merged ${index}`, mergedInto: base.customerId, createdBy: 'test', createdAt: 1, updatedAt: 1 })));
    }
    for (const [profile, customerId] of profiles.entries()) {
      await t.run(async ctx => {
        for (let index = 0; index < 200; index++) {
          const bookingId = await insertFixture(ctx, 'bookings', {
            propertyId: base.propertyId, guestName: 'Guest', guestPhone: '0800000000', checkIn: '2026-11-08', checkOut: '2026-11-12', guests: 1, nights: 1, subtotal: 10000, discountAmount: 0, total: 10000, currency: 'THB',
            paymentStatus: 'pending', status: 'confirmed', confirmationCode: 'VISIT', createdAt: 1, customerId,
          });
          const appointmentId = await insertFixture(ctx, 'appointments', {
            serviceId: base.massage, staffId: base.staffId, start: NOON - 86_400_000, end: NOON - 82_800_000, blockedUntil: NOON - 82_800_000, guestName: 'Guest', guestPhone: '0800000000', attendeeId: customerId,
            price: 1000, currency: 'THB', status: 'completed', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'VISIT', accessToken: 'visit', createdAt: 1,
          });
          if (index >= 30) continue;
          const orderId = await insertFixture(ctx, 'orders', { orderNumber: profile * 1000 + index, status: 'draft', hasItems: true, itemCount: 2, total: 11000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: index, ...(index % 2 ? { bookingId } : {}) });
          await insertFixture(ctx, 'orderLines', { orderId, kind: 'booking', bookingId, name: 'Stay', qty: 1, unitPrice: 10000, currency: 'THB', createdAt: 1 });
          await insertFixture(ctx, 'orderLines', { orderId, kind: 'appointment', appointmentId, name: 'Massage', qty: 1, unitPrice: 1000, currency: 'THB', createdAt: 1 });
        }
      });
    }
    const list = await owner.query(api.pos.customerMoney.unpaid, { customerId: base.customerId, today: TODAY });
    expect(list.mayBeMore).toBe(true);
    expect(list.otherBills.length).toBeGreaterThan(0);
  }, 120_000);
});
