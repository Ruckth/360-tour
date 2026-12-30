// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { insertFixture } from '../../convex/testing/completeFixture.test-support';
import schema from '../../convex/schema';
import { emptyFilters } from '../../convex/shared/profitability';
import { commissionSetup, resetCommission } from '../../convex/testing/staffCommission.test-support';
import { onClock, type StockClock } from '../support/stock-clock';
import { seedVisit, visitIdentity } from '../support/visit-seed';
import { reportsOn } from '../../convex/testing/reports.test-support';
import { takePayment } from '../../convex/testing/takePayment.test-support';

/**
 * One full history (sales, stays, visits, deposits, refunds, a return, a void, corrections) and what every table
 * and report says about it. Run on the code before papers existed and after, the dump is the same byte for byte
 * apart from the paper tables; `PAPERS_PARITY_OUT` writes it to a file for that comparison.
 */
const modules = import.meta.glob('/convex/**/*.ts');
afterEach(resetCommission);
const PAPER_TABLES = ['receiptSnapshots', 'taxDocuments', 'taxDocumentCounters', 'paperEvents', 'customerCompanies', 'paperSettings', 'paperRequests', 'paperGaps'];

/** Every table except the papers, and the reports, with ids by table and position. */
async function compare(t: TestConvex<typeof schema>, name: string, reports: Record<string, unknown>) {
  const dump = await t.run(async ctx => {
    const out: Record<string, unknown[]> = {};
    for (const table of Object.keys(schema.tables).sort()) {
      if (!PAPER_TABLES.includes(table)) out[table] = await ctx.db.query(table as 'orders').collect();
    }
    return out;
  });
  // Ids are numbered across tables, so a new table shifts them; codes, secrets and hashes are made from ids or at random.
  const ids = new Map<string, string>();
  for (const [table, rows] of Object.entries(dump)) rows.forEach((item, index) => ids.set((item as { _id: string })._id, `${table}#${index}`));
  const text = JSON.stringify({ reports, dump }, (field, value: unknown) => field === '_creationTime' ? undefined : value, 1)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, 'uuid')
    .replace(/\b\d{5,}[A-Za-z_]+/g, id => ids.get(id) ?? id)
    .replace(/(CONF|INV|REC|SREC)-[A-Z0-9-]+/g, '$1').replace(/\b[0-9a-f]{64}\b/g, 'hash');
  if (process.env.PAPERS_PARITY_OUT) {
    const fs = await vi.importActual<{ writeFileSync: (file: string, text: string) => void }>('node:fs');
    fs.writeFileSync(`${process.env.PAPERS_PARITY_OUT}-${name}.json`, text);
  }
}

it('keeps every total, VAT, value, report and record as it was before papers were written', async () => {
  const clock: StockClock = { now: 0 };
  await onClock(clock, async () => {
    const t = await reportsOn(convexTest(schema, modules));
    await seedVisit(t, clock, 'day');
    const owner = t.withIdentity(visitIdentity('owner'));
    const people = await t.run(ctx => ctx.db.query('customers').collect());
    const customer = (name: string) => people.find(row => row.name.startsWith(name))!;
    const services = await t.run(ctx => ctx.db.query('services').collect());
    let n = 0;
    const key = (label: string) => `parity-${label}-${++n}`;
    const bill = async (items: Array<{ name: string; price: number; qty?: number }>, who?: string) => {
      const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId: services[0]._id } });
      for (const { name, price } of items) await owner.mutation(api.pos.commands.addItem.addItem, { orderId: orderId!, item: { kind: 'extra', name, price } });
      if (who) await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: orderId!, customerId: customer(who)._id });
      return orderId!;
    };
    const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
    const settle = async (orderId: Id<'orders'>, split = false) => {
      const { order } = await view(orderId);
      const payer = order.customerId ? await t.run(ctx => ctx.db.get(order.customerId!)) : null;
      const first = split ? Math.floor(order.due / 3) : order.due;
      await takePayment(owner, {
        orderId, idempotencyKey: key('settle'), expectedDue: order.due, expectedRevision: order.revision!, notifyGuest: false,
        ...(payer ? { expectedCustomerRevision: payer.revision ?? 0 } : {}),
        tenders: [{ method: 'cash', amount: first }, ...(split ? [{ method: 'card' as const, amount: order.due - first }] : [])],
      });
    };
    const refund = async (orderId: Id<'orders'>, line: number, amount: number) => owner.mutation(api.pos.commands.refundLine.refundLine, {
      orderId, lineId: (await view(orderId)).lines[line]._id, amount, currency: 'THB', method: 'cash', reason: 'Not as described', idempotencyKey: key('refund'),
    });

    // A split payment, refunded in odd satang and then to the end of the line.
    const first = await bill([{ name: 'Coconut oil', price: 33333 }, { name: 'Tea', price: 10001 }], 'Somchai');
    await settle(first, true);
    await refund(first, 1, 11111);
    await refund(first, 1, 22222);
    await refund(first, 2, 1);
    // A wrong tender and payer, corrected; a payment that never arrived, voided.
    const second = await bill([{ name: 'Massage oil', price: 45050 }], 'Nicha');
    await settle(second);
    const lin = customer('Lin');
    await owner.mutation(api.pos.commands.amendOrderPayment.amendOrderPayment, {
      orderId: second, expectedCorrectionRevision: 0, idempotencyKey: key('amend'), reason: 'Paid by card', tenders: [{ method: 'card', amount: (await view(second)).order.total }],
      customer: { customerId: lin._id, expectedCustomerRevision: (await t.run(ctx => ctx.db.get(lin._id)))!.revision ?? 0 },
    });
    const third = await bill([{ name: 'Slippers', price: 25000 }], 'Priya');
    await settle(third);
    await owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId: third, expectedCorrectionRevision: 0, idempotencyKey: key('void'), reason: 'No money came' });

    // A visit paid at the desk, corrected, partly refunded.
    const visit = (await t.run(ctx => ctx.db.query('appointments').collect())).filter(row => row.paymentStatus === 'unpaid' && row.status !== 'cancelled')[0];
    const fresh = async () => (await t.run(ctx => ctx.db.get(visit._id)))!.revision ?? 0;
    const { paymentId } = await owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId: visit._id, expectedRevision: await fresh(), method: 'cash', idempotencyKey: key('visit') });
    await owner.mutation(api.services.commands.correctAppointmentPaymentEntry.correctAppointmentPaymentEntry, { appointmentId: visit._id, expectedRevision: await fresh(), paymentId, idempotencyKey: key('fix'), action: 'amend', method: 'transfer', reason: 'Paid by transfer' });
    for (const amount of [33333, 1]) await owner.mutation(api.services.commands.refundAppointment.refundAppointment, { appointmentId: visit._id, expectedRevision: await fresh(), amount, currency: 'THB', method: 'cash', reason: 'Cut short', idempotencyKey: key('visit-refund'), paymentId });

    // The stay with a deposit: balance at the desk, one entry corrected, cancelled with a refund.
    const stay = (await t.run(ctx => ctx.db.query('bookings').collect())).find(row => row.paymentStatus === 'pending' && row.amountPaid > 0)!;
    const booking = async () => (await t.run(ctx => ctx.db.get(stay._id)))!;
    const owed = stay.total - stay.amountPaid;
    const paid = await owner.mutation(api.bookings.commands.recordPayment.recordPayment, { bookingId: stay._id, expectedRevision: (await booking()).revision ?? 0, expectedAmount: owed, method: 'cash', idempotencyKey: key('stay'), notifyGuest: false });
    await owner.mutation(api.bookings.commands.amendPayment.amendPayment, { bookingId: stay._id, paymentId: paid.paymentId, expectedRevision: (await booking()).revision ?? 0, method: 'card', reason: 'Paid by card' });
    await owner.mutation(api.bookings.commands.cancelStay.cancelStay, {
      bookingId: stay._id, expectedRevision: (await booking()).revision ?? 0, notifyGuest: false, reason: 'Guest is ill',
      refund: { amount: 1234567, currency: 'THB', method: 'transfer', reason: 'Goodwill', paymentId: paid.paymentId, idempotencyKey: key('stay-refund') },
    });

    // A product bought before, returned to two methods.
    const returned = await t.run(async ctx => {
      const branchId = (await ctx.db.query('branches').first())!._id;
      const categoryId = await ctx.db.insert('productCategories', { name: 'Gifts', sort: 0 });
      const productId = await ctx.db.insert('products', { categoryId, name: 'Robe', status: 'active', vatProfile: 'standard', options: [], minPrice: 90000, maxPrice: 90000, variantCount: 1, sort: 0, revision: 0 });
      const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'Robe', price: 90000, status: 'active', revision: 0 });
      await ctx.db.insert('stockLevels', { branchId, productId, variantId, onHand: 2, revision: 1 });
      const stockMovementId = await ctx.db.insert('stockMovements', { fingerprint: 'seed', branchId, variantId, delta: -1, before: 3, after: 2, kind: 'sale', sourceKey: 'sale', actor: 'cashier', createdAt: Date.now() });
      const orderId = await insertFixture(ctx, 'orders', { receiptNumber: 900, currency: 'THB', status: 'paid', itemCount: 1, hasItems: true, total: 90000, due: 0, revision: 1, paidAt: Date.now(), createdBy: 'cashier', createdAt: Date.now(), updatedAt: Date.now(), vatVersion: 2 });
      const share = { paidShare: 90000, vatBase: 90000, returnedAmount: 0, returnedUnits: 0, tenderCells: [{ kind: 'external' as const, amount: 90000 }] };
      const lineId = await insertFixture(ctx, 'orderLines', {
        orderId, kind: 'product', name: 'Robe', currency: 'THB', qty: 1, unitPrice: 90000, createdAt: Date.now(), variantId,
        saleSnapshot: { label: 'Robe', settingsRevision: 0, chosenVariants: [], goodwillDiscounts: [], ...share,
          terms: { preserveExpiredPackageValue: true, unusedFullRefundDays: 7, refundDueDays: { cashOrTransfer: 15, card: 45 }, packageValidityDays: 180, voucherValidityDays: 365, allowSessionTransfer: true, packageSplit: 'voucherFaceValue', packageVatTiming: 'atSale', pointsVatTreatment: 'discount', pointsExpiryMonths: 12 },
          contents: [{ contentKey: 'product', label: 'Robe', units: 1, vatProfile: 'standard', stockMovementId, ...share }] },
      });
      await ctx.db.insert('orderPayments', { orderId, method: 'card', amount: 90000, idempotencyKey: 'parity-robe', createdAt: Date.now(), createdBy: 'cashier' });
      return { orderId, lineId };
    });
    let row = await owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId: returned.orderId, parts: [{ kind: 'line', lineId: returned.lineId, units: 1, disposition: 'sellable' }], clientKey: key('return'), reason: 'Wrong size', tillId: 'desk-a',
      expectedRevision: 1, expectedCorrectionRevision: 0, destinations: [{ method: 'card', amount: 60001 }, { method: 'cash', amount: 29999 }],
    });
    for (const destinationKey of ['external:1', 'external:2']) {
      const at = { returnId: row.returnId, tillId: 'desk-a', destinationKey };
      if (destinationKey === 'external:2') row = { ...row, ...await owner.mutation(api.pos.commands.returnItems.arm, { ...at, operatorRevision: row.operatorRevision }) };
      row = { ...row, ...await owner.mutation(api.pos.commands.returnItems.recordPayout, { ...at, operatorRevision: row.operatorRevision, outcome: 'given' }) };
    }
    for (let round = 0; round < 5; round++) { await new Promise(resolve => { setTimeout(resolve, 0); }); await t.finishInProgressScheduledFunctions(); }

    const today = '2026-12-23', page = { numItems: 50, cursor: null };
    const reports: Record<string, unknown> = {
      cash: await owner.query(api.marketing.report.getReport, { from: '2026-11-01', to: today, basis: 'cash' }),
      cohort: await owner.query(api.marketing.report.getReport, { from: '2026-11-01', to: today, basis: 'cohort' }),
      profit: await owner.query(api.marketing.profitability.report, { from: '2026-11-01', to: today, overview: emptyFilters, additional: emptyFilters, search: '', category: '', descending: true, metric: 'revenue', page: 0 }),
      values: await owner.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today, paginationOpts: page }),
      orders: Object.fromEntries(await Promise.all((await t.run(ctx => ctx.db.query('orders').collect())).map(async order => [order._id, await owner.query(api.pos.orders.getOrder, { orderId: order._id })]))),
      visits: await Promise.all((await t.run(ctx => ctx.db.query('appointments').collect())).map(item => owner.query(api.services.admin.getAppointmentFinancials, { appointmentId: item._id }))),
      stays: await Promise.all((await t.run(ctx => ctx.db.query('bookings').collect())).map(item => owner.query(api.bookings.admin.bookingFinancials, { bookingId: item._id }))),
      money: await Promise.all(people.map(item => owner.query(api.pos.customerHistory.customerTransactions, { customerId: item._id, kind: null, today, cursor: null }))),
    };
    await compare(t, 'history', reports);

    // The figures of this scenario as the code before papers gave them.
    const cash = (reports.cash as { events: Array<{ day: string; kind: string; amount: number }> }).events.filter(event => event.day === today);
    // In order of size: the report reads the sales by day, no longer kind by kind.
    expect(cash.map(event => event.kind === 'refund' ? -event.amount : event.amount).sort((a, b) => a - b))
      .toEqual([-1234567, -60001, -33333, -29999, -22222, -11111, -1, -1, 90000, 690000, 733334, 735050, 2940000]);
    // Profitability also counts the two massages sold at the till since (฿6,448.60 each before VAT, convex/profitTill.test).
    expect((reports.profit as { breakdown: Array<{ revenue: number }> }).breakdown.map(item => item.revenue)).toEqual([644860 + 2 * 644860, 420561, 224299]);
    expect((reports.values as { page: Array<{ value: { spend: number } }> }).page.map(item => item.value.spend)).toEqual([7610000, 5600000, 4340000, 3426666, 1840000, 1035050, 690000, 240000]);
    expect((reports.stays as Array<{ money: { net: number } }>).map(item => item.money.net)).toEqual([1840000, 5600000, 3800000, 6440000, 2965433]);
    // And each of today's money events has its own paper, with the same amounts.
    const papers = await t.run(ctx => ctx.db.query('receiptSnapshots').collect());
    expect(papers.map(paper => `${paper.kind}${paper.corrects ? ' corrected' : ''} ${paper.totals.total}`)).toMatchInlineSnapshot(`
      [
        "payment 240000",
        "payment 1840000",
        "payment 690000",
        "payment 690000",
        "payment 690000",
        "payment 240000",
        "payment 150000",
        "payment 690000",
        "payment 240000",
        "payment 150000",
        "payment 150000",
        "payment 5600000",
        "payment 240000",
        "payment 150000",
        "payment 690000",
        "payment 3800000",
        "payment 6440000",
        "payment 733334",
        "refund 11111",
        "refund 22222",
        "refund 1",
        "payment 735050",
        "payment corrected 735050",
        "payment 715000",
        "void corrected 715000",
        "payment 690000",
        "payment corrected 690000",
        "refund 33333",
        "refund 1",
        "payment 2940000",
        "payment corrected 2940000",
        "refund 1234567",
        "payment 90000",
        "refund 90000",
      ]
    `);
  });
}, 120_000);

it('keeps every commission, VAT share and level amount as it was before papers were written', async () => {
  const s = await commissionSetup();
  const sale = await s.walkIn();
  await s.pay(sale.orderId);
  await s.drain();
  await s.owner.mutation(api.pos.commands.refundLine.refundLine, {
    orderId: sale.orderId, lineId: sale.lineId, amount: 33333, currency: 'THB', method: 'cash', reason: 'Cut short', idempotencyKey: 'parity-commission-refund',
  });
  await s.drain();
  const visit = await s.visit();
  const { paymentId } = await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId: visit, expectedRevision: 0, method: 'cash', idempotencyKey: 'parity-visit-pay' });
  for (const [status] of [['arrived'], ['in_service'], ['completed']] as const) await s.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: visit, status });
  await s.drain();
  await s.owner.mutation(api.services.commands.refundAppointment.refundAppointment, {
    appointmentId: visit, expectedRevision: (await s.t.run(ctx => ctx.db.get(visit)))!.revision ?? 0, amount: 10001, currency: 'THB', method: 'cash', reason: 'Goodwill', idempotencyKey: 'parity-visit-refund', paymentId,
  });
  await s.drain();
  expect((await s.rows(sale.sourceKey)).length).toBeGreaterThan(1);
  const rows = [...await s.rows(sale.sourceKey), ...await s.rows(`appointment:${visit}`)];
  await compare(s.t, 'commission', { sale: await s.rows(sale.sourceKey), visit: await s.rows(`appointment:${visit}`) });
  expect(rows.map(row => [row.amount, row.base])).toEqual([[5000, 100000], [-1558, -31152], [5000, 100000], [-467, -9347]]);
}, 60_000);
