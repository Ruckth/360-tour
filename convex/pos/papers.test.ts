// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { includedVat } from '../shared/orderMath';
import { TAX_ID } from '../testing/papers.test-support';
import { insertFixture } from '../testing/completeFixture.test-support';
import { command, destination, give, setup as returnSetup, soldProduct } from '../../tests/support/return-items-fixture';
import { NOON, visitWorld } from '../testing/customerVisit.test-support';

/** Every way money comes in or goes back writes one frozen paper, whatever the switches say. */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../pos/'), load]));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function setup() {
  const world = await visitWorld(modules), { t, owner } = world;
  let n = 0;
  const key = (label: string) => `paper-${label}-${++n}`;
  const papers = () => t.run(ctx => ctx.db.query('receiptSnapshots').collect());
  const brief = async () => (await papers()).map(row => [row.kind, row.corrects ? 'corrects' : row.refundOf ? 'refunds' : 'first', row.totals.total, row.totals.vat, row.tenders.map(tender => `${tender.method} ${tender.amount}`).join(' + ')]);
  const bill = async (items: Array<{ name: string; price: number; exempt?: boolean }>, customerId?: Id<'customers'>) => {
    let orderId: Id<'orders'> | undefined;
    for (const { name, price, exempt } of items) {
      ({ orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { ...(orderId ? { orderId } : {}), item: { kind: 'extra', name, price } }) as { orderId: Id<'orders'> });
      if (exempt) await t.run(async ctx => {
        const row = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId!)).order('desc').first())!;
        await ctx.db.patch(row._id, { vatProfile: 'exempt' });
      });
    }
    if (customerId) await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: orderId!, customerId });
    return orderId!;
  };
  const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const settleArgs = async (orderId: Id<'orders'>, tenders?: Array<{ method: 'cash' | 'card' | 'transfer'; amount: number }>) => {
    const { order } = await view(orderId), payer = order.customerId ? await t.run(ctx => ctx.db.get(order.customerId!)) : null;
    return {
      orderId, idempotencyKey: key('settle'), expectedDue: order.due, expectedRevision: order.revision!, notifyGuest: false,
      ...(payer ? { expectedCustomerRevision: payer.revision ?? 0 } : {}), tenders: tenders ?? [{ method: 'cash' as const, amount: order.due }],
    };
  };
  const settle = async (...args: Parameters<typeof settleArgs>) => { const input = await settleArgs(...args); await owner.mutation(api.pos.commands.settleOrder.settleOrder, input); return input; };
  const refund = async (orderId: Id<'orders'>, line: number, amount: number, more: { key?: string } = {}) => owner.mutation(api.pos.commands.refundLine.refundLine, {
    orderId, lineId: (await view(orderId)).lines[line]._id, amount, currency: 'THB', method: 'cash', reason: 'Not as described', idempotencyKey: more.key ?? key('refund'),
  });
  const revision = async (id: Id<'appointments'> | Id<'bookings'>) => (await t.run(ctx => ctx.db.get(id)))!.revision ?? 0;
  return { ...world, key, papers, brief, bill, view, settle, settleArgs, refund, revision };
}

it('one bill = one receipt with every way to pay, the lines, and VAT only on what has VAT', async () => {
  const s = await setup();
  await s.t.run(async ctx => { const branch = (await ctx.db.get(s.branchId))!; await ctx.db.patch(s.branchId, { issuer: { ...branch.issuer, taxId: TAX_ID } }); });
  const orderId = await s.bill([{ name: 'Oil', price: 33333 }, { name: 'Tax-free tea', price: 10001, exempt: true }], s.customerId);
  const input = await s.settle(orderId, [{ method: 'cash', amount: 10000 }, { method: 'card', amount: 33334 }]);
  const [paper, ...more] = await s.papers();
  expect(more).toEqual([]);
  const { order, totals } = await s.view(orderId);
  expect(paper).toMatchObject({
    kind: 'payment', orderId, customerId: s.customerId, branchId: s.branchId, seller: { taxId: TAX_ID }, buyer: { name: 'Example Customer', phone: '081 000 0001', email: 'customer@example.com' },
    totals: { total: 43334, vatBase: 33333, exempt: 10001, vat: includedVat(33333) }, tenders: [{ method: 'cash', amount: 10000 }, { method: 'card', amount: 33334 }],
    receiptNumber: `R-${String(order.receiptNumber).padStart(6, '0')}`, by: 'owner@example.com', at: NOON,
  });
  // The same VAT as the receipt staff and guests already see.
  expect(paper.totals.vat).toBe(totals.vat);
  expect(paper.lines.map(line => [line.name, line.amount, line.covered, line.vatProfile, line.vatBase])).toEqual([['Oil', 33333, 33333, 'standard', 33333], ['Tax-free tea', 10001, 10001, 'exempt', 0]]);
  // The same tap again writes nothing more.
  await s.owner.mutation(api.pos.commands.settleOrder.settleOrder, input);
  expect(await s.papers()).toHaveLength(1);
  // A rename, a new price or new company details never reach the paper.
  await s.t.run(async ctx => { const branch = (await ctx.db.get(s.branchId))!; await ctx.db.patch(s.branchId, { issuer: { ...branch.issuer, legalName: 'Another Company' } }); await ctx.db.patch(s.customerId, { name: 'Changed Name' }); });
  expect((await s.papers())[0]).toEqual(paper);
});

it('two people paying the same bill at once get one payment and one receipt', async () => {
  const s = await setup(), orderId = await s.bill([{ name: 'Oil', price: 5000 }]);
  const inputs = [await s.settleArgs(orderId), await s.settleArgs(orderId)];
  const results = await Promise.allSettled(inputs.map(input => s.owner.mutation(api.pos.commands.settleOrder.settleOrder, input)));
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(await s.brief()).toEqual([['payment', 'first', 5000, 327, 'cash 5000']]);
});

it('part refunds of a bill each get a paper, and together they are the receipt to the satang', async () => {
  const s = await setup(), orderId = await s.bill([{ name: 'Oil', price: 33333 }, { name: 'Tea', price: 10001 }], s.customerId);
  await s.settle(orderId);
  const again = s.key('same');
  await s.refund(orderId, 0, 11111, { key: again });
  await s.refund(orderId, 0, 11111, { key: again });
  for (const [line, amount] of [[1, 3333], [0, 22222], [1, 6668]]) await s.refund(orderId, line, amount);
  const [paid, ...back] = await s.papers();
  expect(back.map(row => row.totals.total)).toEqual([11111, 3333, 22222, 6668]);
  for (const field of ['total', 'vatBase', 'vat', 'exempt'] as const) expect(back.reduce((sum, row) => sum + row.totals[field], 0)).toBe(paid.totals[field]);
  for (const row of back) expect(row).toMatchObject({ kind: 'refund', refundOf: paid._id, original: { number: paid.receiptNumber, at: paid.at, totals: paid.totals }, reason: 'Not as described', customerId: s.customerId });
  expect(back[3].credited).toEqual(paid.lines.map(line => ({ key: line.key, amount: line.amount, vatBase: line.vatBase })));
});

it('a corrected payment gets a new paper and a void too; the first one never changes', async () => {
  const s = await setup(), orderId = await s.bill([{ name: 'Oil', price: 45050 }]);
  await s.settle(orderId);
  const [first] = await s.papers();
  await s.owner.mutation(api.pos.commands.amendOrderPayment.amendOrderPayment, {
    orderId, expectedCorrectionRevision: 0, idempotencyKey: s.key('amend'), reason: 'Paid by card', tenders: [{ method: 'card', amount: 45050 }], customer: { customerId: s.customerId, expectedCustomerRevision: 0 },
  });
  await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId, expectedCorrectionRevision: 1, idempotencyKey: s.key('void'), reason: 'No money came' });
  expect(await s.brief()).toEqual([
    ['payment', 'first', 45050, 2947, 'cash 45050'], ['payment', 'corrects', 45050, 2947, 'card 45050'], ['void', 'corrects', 45050, 2947, 'card 45050'],
  ]);
  const [same, amended, voided] = await s.papers();
  expect(same).toEqual(first);
  expect(amended).toMatchObject({ corrects: first._id, turn: 1, buyer: { name: 'Example Customer' }, customerId: s.customerId, reason: 'Paid by card' });
  expect(voided).toMatchObject({ corrects: first._id, turn: 2, reason: 'No money came' });
});

it('a visit paid at the desk, corrected and paid back in parts', async () => {
  const s = await setup(), appointmentId = await s.appointment({ customerId: s.customerId });
  await s.t.run(ctx => ctx.db.patch(appointmentId, { price: 100000 }));
  const input = { appointmentId, expectedRevision: await s.revision(appointmentId), method: 'cash' as const, idempotencyKey: s.key('visit') };
  const { paymentId } = await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, input);
  await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, input);
  await s.owner.mutation(api.services.commands.correctAppointmentPaymentEntry.correctAppointmentPaymentEntry, { appointmentId, expectedRevision: await s.revision(appointmentId), paymentId, idempotencyKey: s.key('fix'), action: 'amend', method: 'transfer', reason: 'Paid by transfer' });
  for (const amount of [33333, 66667]) await s.owner.mutation(api.services.commands.refundAppointment.refundAppointment, { appointmentId, expectedRevision: await s.revision(appointmentId), amount, currency: 'THB', method: 'cash', reason: 'Cut short', idempotencyKey: s.key('refund'), paymentId });
  expect(await s.brief()).toEqual([
    ['payment', 'first', 100000, 6542, 'cash 100000'], ['payment', 'corrects', 100000, 6542, 'transfer 100000'],
    ['refund', 'refunds', 33333, 2181, 'cash 33333'], ['refund', 'refunds', 66667, 4361, 'cash 66667'],
  ]);
  expect((await s.papers())[0]).toMatchObject({ appointmentId, customerId: s.customerId, lines: [{ name: 'Thai Massage', detail: '2026-11-10 14:00' }] });
});

const RANGE = { minimum: 90000, maximum: 120000, deposit: 30000, conditions: 'Oil as chosen.' };
/** A visit with a price range: a deposit first, the rest once the price is known. */
async function ranged() {
  const s = await setup(), appointmentId = await s.appointment({ customerId: s.customerId });
  await s.t.run(async ctx => {
    const visit = (await ctx.db.get(appointmentId))!;
    await ctx.db.patch(s.massage, { rangedPrice: RANGE });
    const offer = { version: 'v1', serviceId: s.massage, serviceSlug: 'thai-massage', serviceName: 'Thai Massage', durationMin: 60, start: visit.start, currency: 'THB', ...RANGE, dueNow: 30000, cancellationPolicy: '' };
    await ctx.db.patch(appointmentId, { rangeOffer: offer, price: 90000, holdExpiresAt: NOON + 3_600_000 });
  });
  const checkout = (kind: 'deposit' | 'balance', amount: number) => s.t.run(async ctx => {
    const visit = (await ctx.db.get(appointmentId))!, sessionId = `cs_${kind}`;
    await ctx.db.insert('serviceStripeCheckoutAttempts', { appointmentId, sessionId, attempt: 0, kind, amount, currency: 'THB', offerVersion: visit.rangeOffer!.version, serviceId: visit.serviceId, start: visit.start, durationMin: 60, expiresAt: NOON + 3_600_000 } as Doc<'serviceStripeCheckoutAttempts'>);
    await ctx.db.patch(appointmentId, { stripeCheckoutSessionId: sessionId });
  });
  const capture = (kind: 'deposit' | 'balance', amount: number) => s.t.mutation(internal.services.payments.stripe.receiveCheckout, { appointmentId, sessionId: `cs_${kind}`, amountTotal: amount, currency: 'thb', paymentIntentId: `pi_${kind}` });
  const finish = async () => s.t.run(async ctx => { await ctx.db.patch(appointmentId, { price: 105000, rangeFinal: { price: 105000, condition: 'Oil', at: NOON, by: 'x' } }); });
  return { ...s, appointmentId, checkout, capture, finish };
}

it('a visit deposit and its balance paid online are two receipts, and Stripe refunds get papers once', async () => {
  const s = await ranged();
  await s.checkout('deposit', 30000);
  for (let twice = 0; twice < 2; twice++) await s.capture('deposit', 30000);
  await s.finish();
  await s.checkout('balance', 75000);
  for (let twice = 0; twice < 2; twice++) await s.capture('balance', 75000);
  const refund = (amountRefunded: number) => s.t.mutation(internal.services.payments.stripe.recordRefund, { paymentIntentId: 'pi_balance', chargeId: 'ch_balance', eventId: `evt_${amountRefunded}`, eventCreated: NOON / 1000 - 60, currency: 'thb', amount: 75000, amountRefunded, refunds: [] });
  for (const total of [10001, 10001, 75000]) await refund(total);
  expect(await s.brief()).toEqual([
    ['payment', 'first', 30000, 1963, 'stripe 30000'], ['payment', 'first', 75000, 4906, 'stripe 75000'],
    ['refund', 'refunds', 10001, 654, 'stripe 10001'], ['refund', 'refunds', 64999, 4252, 'stripe 64999'],
  ]);
  const [deposit, balance] = await s.papers();
  // Together the VAT of the whole price.
  expect(deposit.totals.vat + balance.totals.vat).toBe(includedVat(105000));
  expect([deposit.receiptNumber, balance.receiptNumber]).toEqual(['VISIT', expect.stringMatching(/^SREC-/)]);
  expect(deposit.lines).toMatchObject([{ part: 'deposit', amount: 30000, covered: 30000 }]);
  expect(balance.lines).toMatchObject([{ part: 'balance', amount: 105000, covered: 75000, before: 30000, vatBase: 75000 }]);
});

it('a visit deposit taken at the desk is a deposit receipt', async () => {
  const s = await setup();
  await s.t.run(async ctx => { await ctx.db.patch(s.massage, { rangedPrice: RANGE, staffIds: [s.staffId] }); await ctx.db.patch(s.staffId, { workingHours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '09:00', end: '18:00' })) }); });
  const visit = await s.owner.mutation(api.services.commands.createAppointment.createAppointment, { serviceId: s.massage, staffId: s.staffId, start: NOON + 5 * 86_400_000, durationMin: 60, guestName: 'Mali Example', guestPhone: '+66810000001' });
  const input = { appointmentId: visit.appointmentId, expectedRevision: 0, offerVersion: visit.rangeOffer!.version, method: 'card' as const, idempotencyKey: s.key('deposit') };
  for (let twice = 0; twice < 2; twice++) await s.owner.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, input);
  expect(await s.brief()).toEqual([['payment', 'first', 30000, 1963, 'card 30000']]);
  expect((await s.papers())[0]).toMatchObject({ lines: [{ part: 'deposit' }], buyer: { name: 'Mali Example' } });
});

it('money a visit could not take is for staff to sort out, not on a paper', async () => {
  const s = await ranged();
  await s.checkout('deposit', 30000);
  await s.capture('deposit', 29999);
  expect(await s.t.run(ctx => ctx.db.query('serviceStripeCaptureReviews').collect())).toHaveLength(1);
  expect(await s.papers()).toEqual([]);
});

it('a stay: deposit, rest, a corrected entry, and a cancellation that pays money back', async () => {
  const s = await setup(), bookingId = await s.stay('2026-11-20', '2026-11-22', { customerId: s.customerId });
  await s.t.run(async ctx => { await ctx.db.patch(bookingId, { total: 1_000_000, subtotal: 1_000_000 }); });
  const pay = async (amount: number) => s.owner.mutation(api.bookings.commands.recordPayment.recordPayment, { bookingId, expectedRevision: await s.revision(bookingId), expectedAmount: amount, method: 'cash', idempotencyKey: s.key('stay'), notifyGuest: false });
  const paid = await pay(1_000_000);
  await s.owner.mutation(api.bookings.commands.amendPayment.amendPayment, { bookingId, paymentId: paid.paymentId!, expectedRevision: await s.revision(bookingId), method: 'card', reason: 'Paid by card' });
  await s.owner.mutation(api.bookings.commands.cancelStay.cancelStay, {
    bookingId, expectedRevision: await s.revision(bookingId), notifyGuest: false, reason: 'Guest is ill', refund: { amount: 123457, currency: 'THB', method: 'transfer', reason: 'Goodwill', paymentId: paid.paymentId!, idempotencyKey: s.key('refund') },
  });
  await s.owner.mutation(api.bookings.commands.recordRefund.recordRefund, { bookingId, expectedRevision: await s.revision(bookingId), amount: 876543, currency: 'THB', method: 'cash', reason: 'The rest', idempotencyKey: s.key('refund'), paymentId: paid.paymentId! });
  expect(await s.brief()).toEqual([
    ['payment', 'first', 1_000_000, 65421, 'cash 1000000'], ['payment', 'corrects', 1_000_000, 65421, 'card 1000000'],
    ['refund', 'refunds', 123457, 8077, 'transfer 123457'], ['refund', 'refunds', 876543, 57344, 'cash 876543'],
  ]);
  expect((await s.papers())[0]).toMatchObject({ bookingId, customerId: s.customerId, lines: [{ name: 'Villa', detail: '2026-11-20 → 2026-11-22' }] });
});

it('a cancelled stay entry leaves a void, not a receipt that still counts', async () => {
  const s = await setup(), bookingId = await s.stay('2026-11-20', '2026-11-22');
  const paid = await s.owner.mutation(api.bookings.commands.recordPayment.recordPayment, { bookingId, expectedRevision: await s.revision(bookingId), expectedAmount: 10000, method: 'cash', idempotencyKey: s.key('stay'), notifyGuest: false });
  await s.owner.mutation(api.bookings.commands.cancelPayment.cancelPayment, { bookingId, paymentId: paid.paymentId!, expectedRevision: await s.revision(bookingId), reason: 'No money came' });
  expect((await s.brief()).map(row => row.slice(0, 3))).toEqual([['payment', 'first', 10000], ['void', 'corrects', 10000]]);
});

/** A stay paid by Stripe checkout. */
async function onlineStay(more: Partial<Doc<'bookings'>> = {}) {
  const s = await setup(), bookingId = await s.stay('2026-11-20', '2026-11-22', { customerId: s.customerId });
  await s.t.run(async ctx => {
    await ctx.db.patch(bookingId, { status: 'pending', stripeCheckoutSessionId: 'cs_stay', stripeCheckoutExpiresAt: NOON + 3_600_000, stripeCheckoutAmount: 10000, ...more });
    const stay = (await ctx.db.get(bookingId))!;
    await ctx.db.insert('stripeCheckoutAttempts', { bookingId, sessionId: 'cs_stay', attempt: 0, amount: 10000, currency: 'THB', propertyId: stay.propertyId, checkIn: stay.checkIn, checkOut: stay.checkOut, expiresAt: NOON + 3_600_000, ...(stay.rangeOffer ? { rangeOfferVersion: stay.rangeOffer.version } : {}) } as Doc<'stripeCheckoutAttempts'>);
  });
  const capture = (amountTotal = 10000) => s.t.mutation(internal.bookings.payments.stripe.receiveCheckout, { bookingId, sessionId: 'cs_stay', amountTotal, currency: 'thb', paymentIntentId: 'pi_stay' });
  return { ...s, bookingId, capture };
}

it('a stay paid online and refunded at Stripe, however often Stripe tells us', async () => {
  const s = await onlineStay();
  await s.capture(); await s.capture();
  const refund = (amountRefunded: number) => s.t.mutation(internal.bookings.payments.stripe.recordRefund, { paymentIntentId: 'pi_stay', chargeId: 'ch_stay', eventId: `evt_${amountRefunded}`, eventCreated: NOON / 1000 - 60, currency: 'thb', amount: 10000, amountRefunded, refunds: [] });
  for (const total of [3333, 3333, 10000, 5000]) await refund(total);
  expect(await s.brief()).toEqual([
    ['payment', 'first', 10000, 654, 'stripe 10000'], ['refund', 'refunds', 3333, 218, 'stripe 3333'], ['refund', 'refunds', 6667, 436, 'stripe 6667'],
  ]);
});

it('a stay paid with PromptPay on the gateway\'s page says PromptPay, not card', async () => {
  const s = await onlineStay();
  await s.t.run(async ctx => { const attempt = (await ctx.db.query('stripeCheckoutAttempts').first())!; await ctx.db.patch(attempt._id, { method: 'promptpay' }); });
  await s.capture();
  expect((await s.brief()).map(row => row[4])).toEqual(['promptpay 10000']);
});

it('a deposit that came for nights already sold still gets its receipt', async () => {
  const offer = { version: 'v1', propertyName: 'Villa', propertySlug: 'villa', checkIn: '2026-11-20', checkOut: '2026-11-22', nights: 2, currency: 'THB', minimum: 5000, maximum: 9000, deposit: 10000, minimumTotal: 10000, maximumTotal: 18000, dueNow: 10000, conditions: '', termsVersion: '1', cancellationPolicy: '', directDiscountPercent: 0 };
  const s = await onlineStay({ status: 'cancelled', cancelledBy: 'system:expiry', cancelledAt: NOON, rangeOffer: offer, rangeReview: { version: 'v1', locale: 'en', acceptedAt: NOON } });
  await s.t.run(ctx => ctx.db.patch(s.propertyId, { rangedPrice: { minimum: 5000, maximum: 9000, deposit: 10000, conditions: '' } } as Partial<Doc<'properties'>>));
  await s.stay('2026-11-20', '2026-11-22');
  await s.capture();
  expect(await s.brief()).toEqual([['payment', 'first', 10000, 654, 'stripe 10000']]);
  expect((await s.papers())[0].lines).toMatchObject([{ part: 'deposit' }]);
});

it('money a stay could not take is for staff to sort out, not on a paper', async () => {
  const s = await onlineStay();
  await s.capture(9999);
  expect(await s.t.run(ctx => ctx.db.query('stripeCaptureReviews').collect())).toHaveLength(1);
  expect(await s.papers()).toEqual([]);
});

it('a visit and a stay paid on one bill have the bill\'s receipt only, and their refunds name it', async () => {
  const s = await setup(), appointmentId = await s.appointment({ customerId: s.customerId });
  await s.t.run(ctx => ctx.db.patch(appointmentId, { price: 90001 }));
  const { orderId } = await s.owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId });
  await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Tea', price: 5000 } });
  await s.settle(orderId);
  expect(await s.papers()).toHaveLength(1);
  await s.owner.mutation(api.services.commands.refundAppointment.refundAppointment, { appointmentId, expectedRevision: await s.revision(appointmentId), amount: 40000, currency: 'THB', method: 'cash', reason: 'Cut short', idempotencyKey: s.key('refund'), orderId });
  const [paid, back] = await s.papers();
  expect(paid.totals.total).toBe(95001);
  expect(back).toMatchObject({ kind: 'refund', refundOf: paid._id, orderId, appointmentId, totals: { total: 40000 }, original: { number: paid.receiptNumber } });
  expect(back.lines).toMatchObject([{ name: paid.lines[0].name, amount: 40000 }]);
});

it('a refund of a payment older than the papers names its receipt, and earlier refunds are counted once', async () => {
  const s = await setup();
  const { orderId, lineId } = await s.t.run(async ctx => {
    const at = NOON - 90 * 86_400_000;
    const orderId = await insertFixture(ctx, 'orders', { receiptNumber: 41, currency: 'THB', status: 'paid', itemCount: 1, hasItems: true, total: 10000, revision: 1, paidAt: at, createdBy: 'x', createdAt: at, updatedAt: at, vatVersion: 2 });
    const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Old oil', currency: 'THB', qty: 1, unitPrice: 10000, createdAt: at });
    await ctx.db.insert('orderPayments', { orderId, method: 'cash', amount: 10000, idempotencyKey: 'old', createdAt: at, createdBy: 'x' });
    await ctx.db.insert('orderRefunds', { orderId, lineId, amount: 4000, currency: 'THB', reason: 'Before', idempotencyKey: 'old-refund', createdBy: 'x', createdByEmail: 'x@example.com', createdAt: at, businessDate: '2026-08-12', method: 'cash' });
    return { orderId, lineId };
  });
  await s.refund(orderId, 0, 3500);
  await s.refund(orderId, 0, 2500);
  const papers = await s.papers();
  expect(papers.map(row => [row.kind, row.totals.total, row.totals.vat, row.credited![0].amount])).toEqual([['payment', 10000, 654, 4000], ['refund', 3500, 229, 7500], ['refund', 2500, 163, 10000]]);
  expect(papers[0]).toMatchObject({ fromRecord: NOON, receiptNumber: 'R-000041', tenders: [{ method: 'cash', amount: 10000 }] });
  expect(papers[1]).toMatchObject({ original: { number: 'R-000041', totals: { total: 10000, vat: 654 } }, lines: [{ key: lineId, name: 'Old oil' }] });
  expect(papers.slice(1).map(row => row.refundOf)).toEqual([papers[0]._id, papers[0]._id]);
});

it('one finished return = one paper, however many ways it was paid back, and none before it is finished', async () => {
  const { t, owner } = await returnSetup();
  const goods = await t.run(ctx => soldProduct(ctx, 10001));
  let row = await owner.mutation(command.authorize, { ...goods.args, destinations: [{ method: 'card', amount: 6667 }, { method: 'cash', amount: 3334 }] });
  const papers = () => t.run(ctx => ctx.db.query('receiptSnapshots').collect());
  row = { ...row, ...await owner.mutation(command.recordPayout, give(row)) };
  expect(await papers()).toEqual([]);
  row = { ...row, ...await owner.mutation(command.arm, destination(row, 'desk-a', 'external:2')) };
  const last = give(row, 'desk-a', 'external:2');
  for (let twice = 0; twice < 2; twice++) await owner.mutation(command.recordPayout, last);
  // The sale is older than the copies here, so its own comes first, from the record.
  const [sale, paper, ...more] = await papers();
  expect(more).toEqual([]);
  expect(sale).toMatchObject({ kind: 'payment', fromRecord: expect.any(Number), totals: { total: 10001 } });
  expect(paper).toMatchObject({
    kind: 'refund', refundOf: sale._id, sourceKey: `refund:return:${row.returnId}`, totals: { total: 10001, vat: includedVat(10001) }, reason: 'Guest return',
    tenders: [{ method: 'card', amount: 6667 }, { method: 'cash', amount: 3334 }], lines: [{ key: goods.lineId, amount: 10001 }], original: { number: 'R-000100', totals: { total: 10001 } },
  });
});

it('a return on an old sale whose copy and note were both lost is made again from its own rows, never guessed', async () => {
  const { t, owner } = await returnSetup(), log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const branch = (await t.run(ctx => ctx.db.query('branches').first()))!, before = Date.now();
  // Papers were kept since after this sale, so the sale has none.
  const goods = await t.run(async ctx => {
    const sold = await soldProduct(ctx, 10001);
    await ctx.db.insert('receiptSnapshots', { sourceKey: 'first', kind: 'payment', branchId: branch._id, seller: branch.issuer, lines: [], totals: { total: 0, vatBase: 0, exempt: 0, vat: 0 }, tenders: [], currency: 'THB', at: before, createdAt: before });
    await ctx.db.patch(sold.orderId, { paidAt: before - 90 * 86_400_000 });
    return sold;
  });
  const row = await owner.mutation(command.authorize, { ...goods.args, destinations: [{ method: 'cash', amount: 10001 }] });
  await owner.mutation(command.recordPayout, give(row));
  const made = () => t.run(async ctx => (await ctx.db.query('receiptSnapshots').collect()).slice(1).map(paper => [paper.kind, paper.totals, paper.lines.map(line => [line.key, line.amount, line.vatBase]), paper.credited ?? null]));
  const first = await made();
  expect(first).toMatchObject([['payment', { total: 10001 }, [[goods.lineId, 10001, 10001]], null], ['refund', { total: 10001, vat: includedVat(10001) }, [[goods.lineId, 10001, 10001]], [{ amount: 10001 }]]]);
  const lose = () => t.run(async ctx => { for (const paper of (await ctx.db.query('receiptSnapshots').collect()).slice(1)) await ctx.db.delete(paper._id); });
  const night = async () => { await t.mutation(internal.pos.paperJobs.check, {}); for (let round = 0; round < 30; round++) { await new Promise(resolve => { setTimeout(resolve, 0); }); await t.finishInProgressScheduledFunctions(); } };
  await lose();
  await night();
  expect(await made()).toEqual(first);
  // Its rows can't be read either: on the list, and no paper.
  await lose();
  await t.run(async ctx => { for (const back of await ctx.db.query('orderRefunds').collect()) await ctx.db.delete(back._id); });
  await night();
  expect((await made()).filter(([kind]) => kind === 'refund')).toEqual([]);
  expect(await t.run(async ctx => (await ctx.db.query('paperGaps').collect()).map(gap => [gap.kind, gap.state]))).toEqual([['copy', 'retry']]);
  expect(log).toHaveBeenCalled();
});

it('a paper that can\'t be stored never stops the money, and the log names no one', async () => {
  const s = await setup(), log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await s.t.run(async ctx => { for (let twice = 0; twice < 2; twice++) await ctx.db.insert('paperSettings', { branchId: s.branchId, size: 'a4', language: 'both', invoiceDays: 7, footer: '', payNote: '', revision: 1, updatedAt: 1, updatedBy: 'x' }); });
  const orderId = await s.bill([{ name: 'Private oil', price: 5000 }]);
  await s.settle(orderId);
  expect((await s.view(orderId)).order.status).toBe('paid');
  expect(await s.papers()).toEqual([]);
  expect(log.mock.calls).toEqual([['Papers: orderPayment not kept', 'Error']]);
});

it('a voucher code never stands on a paper in full', async () => {
  const s = await setup(), orderId = await s.bill([{ name: 'Gift GV-ABCD-EFGH', price: 5000 }]);
  await s.settle(orderId);
  expect((await s.papers())[0].lines[0].name).toBe('Gift GV-••••-EFGH');
});
