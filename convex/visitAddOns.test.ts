// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { visitLines } from './marketing/private/profitRows';
import { visitNet } from './shared/staffPay/metrics';
import { appointmentMoney, feeCap } from './shared/appointmentMoney';
import { visitCost, visitReceived } from './shared/serviceAddOns';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { takePayment, type Sale } from './testing/takePayment.test-support';

/** A massage's add-ons are charged: ฿1,200.50 of massage with ฿300.25 hot stones is ฿1,500.75 wherever it is said. */
const modules = import.meta.glob('./**/*.ts');
const MASSAGE = 120050, STONES = 30025, OIL = 9999, BOTH = MASSAGE + STONES;
beforeEach(() => { vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true'); vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const commands = api.pos.commands;

async function setup() {
  const world = await visitWorld(modules);
  const { t, owner, customerId } = world;
  const addOn = (name: string, price: number) => t.run(ctx => ctx.db.insert('serviceAddOns', { name, price, currency: 'THB', durationMin: 15, categories: ['Wellness'], serviceIds: [], status: 'active', createdAt: 1, updatedAt: 1 }));
  const stones = { addOnId: await addOn('Hot stones', STONES), name: 'Hot stones', minutes: 15, price: STONES };
  const oil = { addOnId: await addOn('Warm oil', OIL), name: 'Warm oil', minutes: 0, price: OIL };
  const visit = async (more: Partial<Doc<'appointments'>> = {}) => {
    const id = await world.appointment({ customerId });
    await t.run(ctx => ctx.db.patch(id, { price: MASSAGE, addOns: [stones], serviceDurationMin: 60, ...more }));
    return id;
  };
  const read = (id: Id<'appointments'>) => t.run(async ctx => (await ctx.db.get(id))!);
  const order = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  /** The visit on a bill of its own. */
  const till = async (...ids: Id<'appointments'>[]) => {
    const { orderId } = await owner.mutation(commands.addItem.addItem, { item: { kind: 'extra', name: 'Water', price: 0 } });
    for (const appointmentId of ids) await owner.mutation(commands.attach.attach, { orderId, appointmentId });
    return orderId;
  };
  const row = async (orderId: Id<'orders'>, name: string) => (await order(orderId)).lines.find(line => line.name === name)!;
  let sale = 0;
  const pay = async (orderId: Id<'orders'>, tenders?: Sale['tenders']) => {
    const view = await order(orderId);
    return takePayment(owner, { orderId, idempotencyKey: `sale-attempt-${++sale}`, expectedDue: view.totals.due, expectedRevision: view.order.revision, tenders: tenders ?? [{ method: 'cash', amount: view.totals.due }] });
  };
  const papers = (orderId: Id<'orders'>) => t.run(async ctx => (await ctx.db.query('receiptSnapshots').collect()).filter(paper => paper.orderId === orderId));
  const profit = async (id: Id<'appointments'>) => {
    await t.run(ctx => ctx.db.patch(id, { status: 'completed' }));
    return (await t.run(ctx => visitLines(ctx, id))).reduce((sum, { line }) => sum + (line?.revenue ?? 0), 0);
  };
  /** The money on the visit's page in the guest's own account. */
  const guest = t.withIdentity({ tokenIdentifier: 'https://clerk.test|g', subject: 'g', issuer: 'https://clerk.test', email: 'customer@example.com', emailVerified: true });
  const account = async (id: Id<'appointments'>) => { await guest.mutation(api.pos.guestAccount.claim, {}); return (await guest.query(api.pos.guestAccount.booking, { key: `service:${id}` }))!.money; };
  return { ...world, account, stones, oil, visit, read, order, till, row, pay, papers, profit };
}
type World = Awaited<ReturnType<typeof setup>>;

describe('what a visit costs with its add-ons', () => {
  it('is its price and its add-ons until it is paid, and what was charged after', async () => {
    const base = { price: MASSAGE, addOns: [{ addOnId: 'stones' as Id<'serviceAddOns'>, name: 'Hot stones', minutes: 15, price: STONES }], amountPaid: 0, amountRefunded: 0 };
    expect(visitCost({ ...base, paymentStatus: 'unpaid' })).toBe(BOTH);
    // Paid before add-ons were charged: ฿1,200.50 was all of it, and it never owes the stones.
    const before = { ...base, paymentStatus: 'paid' as const, amountPaid: MASSAGE };
    expect([visitCost(before), visitReceived(before).net]).toEqual([MASSAGE, MASSAGE]);
    const now = { ...before, addOnsBilled: STONES };
    expect([visitCost(now), visitReceived(now).net]).toEqual([BOTH, BOTH]);
    expect(feeCap({ ...base, paymentStatus: 'unpaid' }).most).toBe(BOTH);
  });

  it('is the same in Balance due, To pay, To chase, the booking list and at the till', async () => {
    const s = await setup();
    const bookingId = await s.stay('2026-11-09', '2026-11-12', { customerId: s.customerId });
    await s.t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 10000, paymentStatus: 'paid', stayStatus: 'checked_in' }));
    const id = await s.visit({ bookingId, status: 'completed' });
    const due = async () => (await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.spaDue;
    const unpaid = async () => (await s.owner.query(api.pos.customerHistory.customerUnpaid, { customerId: s.customerId, today: TODAY })).owed;
    const toPay = async () => { const found = await s.owner.query(api.pos.customerMoney.unpaid, { customerId: s.customerId, today: TODAY }); return found.totals.map(total => total.amount); };
    expect([await due(), await unpaid(), await toPay()]).toEqual([BOTH, BOTH, [BOTH]]);
    const { orderId } = await s.owner.mutation(commands.openStayCheckout.openStayCheckout, { bookingId });
    expect((await s.order(orderId)).totals.due).toBe(BOTH);
    expect([await due(), await unpaid(), await toPay()]).toEqual([BOTH, BOTH, [BOTH]]);
    await s.pay(orderId);
    expect([await due(), await unpaid(), await toPay()]).toEqual([0, 0, []]);
    expect(visitCost(await s.read(id))).toBe(BOTH);
  });

  it('never asks again for the add-ons of a visit paid before they were charged', async () => {
    const s = await setup();
    const bookingId = await s.stay('2026-11-09', '2026-11-12', { customerId: s.customerId });
    await s.t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 10000, paymentStatus: 'paid', stayStatus: 'checked_in' }));
    await s.visit({ bookingId, status: 'completed', paymentStatus: 'paid', amountPaid: MASSAGE });
    expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.spaDue).toBe(0);
    expect((await s.owner.query(api.pos.customerHistory.customerUnpaid, { customerId: s.customerId, today: TODAY })).owed).toBe(0);
  });
});

describe('at the till', () => {
  it('gives each add-on its own row under the massage, at its own price', async () => {
    const s = await setup();
    const id = await s.visit();
    await s.t.run(ctx => ctx.db.patch(id, { addOns: [s.stones, s.oil] }));
    const orderId = await s.till(id), view = await s.order(orderId);
    expect(view.lines.slice(1).map(line => [line.unitPrice, line.appointmentId, line.addOnAppointmentId])).toEqual([[MASSAGE, id, undefined], [STONES, undefined, id], [OIL, undefined, id]]);
    expect(view.lines.slice(2).map(line => line.name)).toEqual(['Hot stones', 'Warm oil']);
    expect(view.totals.due).toBe(BOTH + OIL);
    expect(view.lines.every(line => !line.sourceIssue)).toBe(true);
  });

  it('writes what was charged on the visit, on the paper and in the reports, to the satang', async () => {
    const s = await setup();
    const id = await s.visit(), orderId = await s.till(id);
    await s.pay(orderId);
    const visit = await s.read(id);
    expect(visit).toMatchObject({ paymentStatus: 'paid', price: MASSAGE, amountPaid: MASSAGE, addOnsBilled: STONES });
    expect(visitReceived(visit).net).toBe(BOTH);
    const [paper] = await s.papers(orderId);
    expect(paper.lines.map(line => line.amount)).toEqual([0, MASSAGE, STONES]);
    expect(paper.totals.total).toBe(BOTH);
    // Profit and staff pay read it without its VAT, all of it.
    expect(await s.profit(id)).toBe(BOTH - paper.totals.vat);
    expect(visitNet(await s.read(id))).toBe(BOTH - paper.totals.vat);
  });

  it('takes a split bill and a part paid by card', async () => {
    const s = await setup();
    const id = await s.visit(), orderId = await s.till(id);
    await s.pay(orderId, [{ method: 'card', amount: 100000 }, { method: 'cash', amount: BOTH - 100000 }]);
    expect(visitReceived(await s.read(id)).net).toBe(BOTH);
  });

  it('splits a stay bill with the add-on beside its massage', async () => {
    const s = await setup();
    const bookingId = await s.stay('2026-11-09', '2026-11-12', { customerId: s.customerId });
    await s.t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 6000, stayStatus: 'checked_in' }));
    await s.visit({ bookingId, status: 'completed' });
    const { orderId } = await s.owner.mutation(commands.openStayCheckout.openStayCheckout, { bookingId });
    const view = await s.order(orderId);
    // The deposit stays on the villa's own row.
    expect(view.totals).toMatchObject({ deposit: 6000, due: 4000 + BOTH });
    const split = await s.owner.mutation(commands.splitStayPayment.splitStayPayment, { orderId, expectedRevision: view.order.revision, clientKey: 'split-attempt-1' });
    if (split.status !== 'split') throw new Error('not split');
    expect([(await s.order(split.roomOrderId!)).totals.due, (await s.order(split.shopOrderId!)).totals.due]).toEqual([4000, BOTH]);
  });

  it('takes a coupon off both, and the visit keeps what was charged', async () => {
    const s = await setup();
    const { couponId } = await s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'SPA10', scope: 'services', benefit: { kind: 'percent', percent: 1000 } });
    await s.owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
    const id = await s.visit(), orderId = await s.till(id);
    await s.owner.mutation(commands.applyOrderCoupon.applyOrderCoupon, { orderId, code: 'SPA10' });
    const off = Math.round(BOTH / 10), { totals } = await s.order(orderId);
    expect(totals.due).toBe(BOTH - off);
    await s.pay(orderId);
    const visit = await s.read(id), [paper] = await s.papers(orderId);
    expect(visitReceived(visit).net).toBe(BOTH - off);
    expect(paper.totals.total).toBe(BOTH - off);
    expect(visit.addOnsBilled).toBeLessThan(STONES);
    expect(await s.profit(id)).toBe(BOTH - off - paper.totals.vat);
  });

  it('keeps two people on one booking apart', async () => {
    const s = await setup();
    const bookingId = await s.stay('2026-11-09', '2026-11-12', { customerId: s.customerId });
    await s.t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 10000, paymentStatus: 'paid', stayStatus: 'checked_in' }));
    const friend = await s.t.run(ctx => ctx.db.insert('customers', { name: 'Example Friend', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    const mine = await s.visit({ bookingId, status: 'completed' }), theirs = await s.visit({ bookingId, status: 'completed', attendeeId: friend, addOns: [s.oil] });
    const { orderId } = await s.owner.mutation(commands.openStayCheckout.openStayCheckout, { bookingId });
    expect((await s.order(orderId)).totals.due).toBe(BOTH + MASSAGE + OIL);
    const owed = async (customerId: Id<'customers'>) => { const found = await s.owner.query(api.pos.customerMoney.unpaid, { customerId, today: TODAY }); return found.totals.map(total => total.amount); };
    expect([await owed(s.customerId), await owed(friend)]).toEqual([[BOTH], [MASSAGE + OIL]]);
    await s.pay(orderId);
    expect([(await s.read(mine)).addOnsBilled, (await s.read(theirs)).addOnsBilled]).toEqual([STONES, OIL]);
  });

  it('asks staff to bring in the add-ons of a visit on a bill open since before they were charged', async () => {
    const s = await setup();
    const id = await s.visit({ addOns: undefined, status: 'completed' }), orderId = await s.till(id);
    await s.t.run(ctx => ctx.db.patch(id, { addOns: [s.stones] }));
    const line = (await s.order(orderId)).lines.find(row => row.appointmentId)!;
    expect(line.sourceIssue).toMatchObject({ kind: 'changed' });
    await expect(s.pay(orderId)).rejects.toThrow();
    // The debt says all of it already.
    expect((await s.read(id)).paymentStatus).toBe('unpaid');
    await s.owner.mutation(commands.updateSourceLine.updateSourceLine, { lineId: line._id });
    const view = await s.order(orderId);
    expect([view.totals.due, view.lines.some(row => row.sourceIssue)]).toEqual([BOTH, false]);
    await s.pay(orderId);
    expect(visitReceived(await s.read(id)).net).toBe(BOTH);
  });

  it('takes the add-on off the bill with its massage, and not alone', async () => {
    const s = await setup();
    const id = await s.visit(), orderId = await s.till(id);
    await expect(s.owner.mutation(commands.removeLine.removeLine, { lineId: (await s.row(orderId, 'Hot stones'))._id })).rejects.toThrow('goes with');
    const massage = (await s.order(orderId)).lines.find(row => row.appointmentId)!;
    await s.owner.mutation(commands.removeLine.removeLine, { lineId: massage._id });
    expect((await s.order(orderId)).lines.map(line => line.name)).toEqual(['Water']);
  });

  it('drops both when the visit is cancelled, and lets a no-show fee reach the whole price', async () => {
    const s = await setup();
    const id = await s.visit({ start: NOON - 3_600_000, end: NOON }), orderId = await s.till(id);
    await s.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: id, status: 'no_show' });
    expect((await s.order(orderId)).lines.map(line => line.name)).toEqual(['Water']);
    await expect(s.owner.mutation(commands.addAppointmentFee.addAppointmentFee, { appointmentId: id, kind: 'no_show', amount: BOTH + 1 })).rejects.toThrow();
    await s.owner.mutation(commands.addAppointmentFee.addAppointmentFee, { appointmentId: id, kind: 'no_show', amount: BOTH });
  });
});

describe('money back', () => {
  const paid = async () => { const s = await setup(), id = await s.visit(), orderId = await s.till(id); await s.pay(orderId); return { s, id, orderId }; };
  const back = (s: World, orderId: Id<'orders'>, lineId: Id<'orderLines'>, amount: number) => s.owner.mutation(commands.refundLine.refundLine, { orderId, lineId, amount, currency: 'THB', method: 'cash', reason: 'Stones were cold', idempotencyKey: `refund-${lineId}` });

  /** Every kind of receipt gives rows back through Return items, or row by row. */
  const giveBack = async (s: World, orderId: Id<'orders'>, rows: Id<'orderLines'>[]) => {
    const view = await s.order(orderId);
    if (!view.commerce) { for (const id of rows) { const line = view.lines.find(row => row._id === id)!; if (line.appointmentId) { const visit = await s.read(line.appointmentId); await s.owner.mutation(api.services.commands.refundAppointment.refundAppointment, { appointmentId: visit._id, expectedRevision: visit.revision ?? 0, amount: line.net, currency: 'THB', method: 'cash', reason: 'Stones were cold', orderId, idempotencyKey: `refund-${id}` }); } else await back(s, orderId, id, line.net); } return; }
    throw new Error('commerce');
  };

  it('gives the add-on back alone: the massage stays paid, and nothing is owed', async () => {
    const { s, id, orderId } = await paid();
    await giveBack(s, orderId, [(await s.row(orderId, 'Hot stones'))._id]);
    const visit = await s.read(id);
    expect(visit).toMatchObject({ paymentStatus: 'paid', amountPaid: MASSAGE, amountRefunded: 0, addOnsBilled: STONES, addOnsRefunded: STONES });
    expect(visitReceived(visit)).toEqual({ gross: BOTH, refunded: STONES, net: MASSAGE });
    expect(await s.account(id)).toMatchObject({ total: BOTH, paid: MASSAGE, refunded: STONES, owed: 0 });
    const refund = (await s.papers(orderId)).find(paper => paper.kind === 'refund')!, sale = (await s.papers(orderId)).find(paper => paper.kind === 'payment')!;
    expect(refund.lines.map(line => [line.name, line.amount])).toEqual([['Hot stones', STONES]]);
    expect(await s.profit(id)).toBe(MASSAGE - (sale.totals.vat - refund.totals.vat));
    expect(visitNet(await s.read(id))).toBe(MASSAGE - (sale.totals.vat - refund.totals.vat));
  });

  it('gives the massage back with its add-on', async () => {
    const { s, id, orderId } = await paid();
    await giveBack(s, orderId, (await s.order(orderId)).lines.filter(line => line.net > 0).map(line => line._id));
    const visit = await s.read(id);
    expect([visit.paymentStatus, visitReceived(visit).net]).toEqual(['refunded', 0]);
    expect(await s.account(id)).toMatchObject({ paid: 0, refunded: BOTH, owed: 0 });
    const papers = await s.papers(orderId);
    expect(papers.filter(paper => paper.kind === 'refund').reduce((sum, paper) => sum + paper.totals.total, 0)).toBe(BOTH);
    expect(await s.profit(id)).toBe(0);
  });

  it('undoes a payment that never came: the visit asks for all of it again', async () => {
    const { s, id, orderId } = await paid();
    await s.owner.mutation(commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'unreceived-1', reason: 'Nothing received' });
    const visit = await s.read(id);
    expect([visit.paymentStatus, visit.addOnsBilled, visitCost(visit)]).toEqual(['unpaid', undefined, BOTH]);
    expect(await s.account(id)).toMatchObject({ paid: 0, owed: BOTH });
  });
});

describe('on the appointment itself', () => {
  it('takes all of it, and gives it back or undoes it', async () => {
    const s = await setup();
    const id = await s.visit();
    await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId: id, expectedRevision: (await s.read(id)).revision ?? 0, method: 'cash', effectiveAt: Date.now(), idempotencyKey: 'desk-attempt-1' });
    const visit = await s.read(id);
    expect(visit).toMatchObject({ price: MASSAGE, amountPaid: BOTH, addOnsPaid: STONES });
    expect([visitCost(visit), visitReceived(visit).net]).toEqual([BOTH, BOTH]);
    const [paper] = await s.t.run(ctx => ctx.db.query('receiptSnapshots').collect());
    expect(paper.totals.total).toBe(BOTH);
    expect(await s.profit(id)).toBe(BOTH - paper.totals.vat);
    const [payment] = await s.t.run(ctx => ctx.db.query('appointmentPayments').collect());
    await s.owner.mutation(api.services.commands.correctAppointmentPaymentEntry.correctAppointmentPaymentEntry, { appointmentId: id, paymentId: payment._id, action: 'cancel', reason: 'Not received', expectedRevision: (await s.read(id)).revision ?? 0, idempotencyKey: 'desk-correct-1' });
    const undone = await s.read(id);
    expect([undone.paymentStatus, visitCost(undone), undone.addOnsPaid]).toEqual(['unpaid', BOTH, undefined]);
  });
});

it('a price-range visit\'s page in the guest\'s account says what is left of the lowest price, then of the final one', async () => {
  const s = await setup(), LOWEST = 120000, DEPOSIT = 50000, FINAL = 150000;
  const rangeOffer: Doc<'appointments'>['rangeOffer'] = { version: 'v', serviceId: s.massage, serviceSlug: 'm', serviceName: 'Massage', durationMin: 60, start: 1, currency: 'THB', minimum: LOWEST, maximum: 200000, deposit: DEPOSIT, dueNow: DEPOSIT, conditions: '', cancellationPolicy: '' };
  const id = await s.visit({ addOns: undefined, price: LOWEST, rangeOffer });
  const after = async (more: Partial<Doc<'appointments'>>) => { await s.t.run(ctx => ctx.db.patch(id, more)); return (await s.account(id)).owed; };
  expect(await after({})).toBe(LOWEST);
  expect(await after({ amountPaid: DEPOSIT })).toBe(LOWEST - DEPOSIT);
  // Staff take nothing more until the final price is set.
  expect(appointmentMoney(await s.read(id))).toMatchObject({ owed: 0, pendingFinalPrice: true });
  for (const status of ['cancelled', 'no_show'] as const) expect(await after({ status })).toBe(0);
  expect(await after({ status: 'completed', price: FINAL, rangeFinal: { price: FINAL, condition: 'As agreed', by: 'owner@example.com', at: NOON } })).toBe(FINAL - DEPOSIT);
  expect(await after({ amountPaid: FINAL, paymentStatus: 'paid' })).toBe(0);
  expect(await after({ amountRefunded: FINAL, paymentStatus: 'refunded' })).toBe(0);
});
