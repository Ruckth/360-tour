// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { includedVat } from '../shared/orderMath';
import { insertFixture } from '../testing/completeFixture.test-support';
import { NOON } from '../testing/customerVisit.test-support';
import { papersOn, papersWorld, PERSON, secondBranch, TAX_ID } from '../testing/papers.test-support';
import { takePayment } from '../testing/takePayment.test-support';

/** One test for each finding of the papers audit: a paper belongs to its buyer, adds up, and is never made twice. */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../pos/'), load]));
const papers = api.pos.taxDocuments, links = api.pos.receiptLinks;
const setup = () => papersWorld(modules);
beforeEach(papersOn);
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('1. a paper is shown only to someone who may open its own customer', () => {
  it('a bill moved to someone else doesn\'t show them the first person\'s invoice', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]), made = await s.invoice(orderId), bea = await s.other();
    await s.appointment({ customerId: bea });
    await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: bea });
    const desk = await s.person('desk', ['money']);
    expect((await desk.query(papers.list, { customerId: bea, limit: 30, source: { orderId } })).papers).toEqual([]);
    expect((await s.owner.query(papers.list, { customerId: bea, limit: 30, source: { orderId } })).papers).toEqual([]);
    await expect(desk.query(papers.get, { paper: { documentId: made.documentId } })).rejects.toThrow('isn\'t open to you');
    // The first person still has it.
    expect((await s.list(s.owner, { source: { orderId } })).map(paper => paper.number)).toEqual([made.documentNumber]);
  });

  it('a paper of nobody is only for someone who may open every customer', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]], null), snapshotId = await s.pay(orderId);
    await s.t.run(ctx => ctx.db.patch(orderId, { customerId: s.customerId }));
    await s.appointment({ customerId: s.customerId });
    const desk = await s.person('desk', ['money']);
    await expect(s.get({ snapshotId }, desk)).rejects.toThrow('isn\'t open to you');
    expect(await s.list(desk, { source: { orderId } })).toEqual([]);
    expect(await s.list(s.owner, { source: { orderId } })).toHaveLength(1);
  });
});

describe('2. a credit note follows the live tax invoice', () => {
  it('after the payer is corrected: same buyer, on that buyer\'s list, and staff are told to replace it', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]), made = await s.taxInvoice(await s.pay(orderId)), bea = await s.other();
    await s.payer(orderId, bea);
    expect(await s.get(made)).toMatchObject({ payerChanged: { customerId: bea } });
    expect((await s.owner.query(papers.settings, {}))[0].attention).toEqual([expect.objectContaining({ kind: 'payer', number: made.documentNumber })]);
    await s.refund(orderId, 1000);
    expect((await s.list()).filter(paper => paper.kind === 'creditNote')).toMatchObject([{ creditFor: made.documentId, buyer: { name: 'Mali Example' } }]);
    expect((await s.list(s.owner, { customerId: bea })).filter(paper => paper.kind === 'creditNote')).toEqual([]);
  });

  it('replacing it makes it out to the person who paid', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]), made = await s.taxInvoice(await s.pay(orderId)), bea = await s.other();
    await s.payer(orderId, bea);
    const next = await s.owner.mutation(papers.replace, { documentId: made.documentId, expectedRevision: 1, buyer: { person: { name: 'Bea Example', address: '3 Hill Road' } }, language: 'both', reason: 'Someone else paid', operationKey: s.key() });
    expect((await s.list(s.owner, { customerId: bea })).filter(paper => paper.kind === 'taxInvoice').map(paper => paper.number)).toEqual([next.documentNumber]);
    expect((await s.list()).filter(paper => paper.kind === 'taxInvoice').map(paper => [paper.number, paper.status])).toEqual([[made.documentNumber, 'replaced']]);
    expect((await s.owner.query(papers.settings, {}))[0].attention).toEqual([]);
  });
});

it('3. two branches of one company share one series, however the tax ID is typed', async () => {
  const s = await setup(), first = await s.pay(await s.bill([['Oil', 5000]])), second = await s.pay(await s.bill([['Tea', 5000]]));
  await s.taxInvoice(first);
  await s.t.run(async ctx => {
    const branchId = await secondBranch(ctx, s.branchId, { taxId: '0-1055-61000-00-3' });
    await ctx.db.patch(second, { branchId, seller: (await ctx.db.get(branchId))!.issuer });
  });
  expect((await s.taxInvoice(second)).documentNumber).toBe('T2026-00000-000002');
});

it('4. nothing is read from the text of a key: a payment key may end in #1', async () => {
  const s = await setup(), orderId = await s.bill([['Oil', 5000]]), snapshotId = await s.pay(orderId, { idempotencyKey: 'cashier-key#1' });
  await s.taxInvoice(snapshotId);
  expect(await s.get({ snapshotId })).toMatchObject({ status: 'replaced' });
  await expect(s.taxInvoice(snapshotId)).rejects.toThrow('already made');
  await s.refund(orderId, 1000);
  expect((await s.list()).filter(paper => paper.kind === 'creditNote')).toHaveLength(1);
});

describe('5. a failure leaves nothing half written, is on record, and is put right', () => {
  it('a counter that can\'t be written takes the credit note with it; the next night makes both', async () => {
    const s = await setup(), log = vi.spyOn(console, 'error').mockImplementation(() => {}), orderId = await s.bill([['Oil', 5000]]);
    await s.taxInvoice(await s.pay(orderId));
    // Two counters for one series: the read before the write refuses.
    const broken = await s.t.run(async ctx => { const { issuer, year } = (await ctx.db.query('taxDocumentCounters').first())!, double = { issuer, year, kind: 'creditNote' as const, value: 0 }; return [await ctx.db.insert('taxDocumentCounters', double), await ctx.db.insert('taxDocumentCounters', double)]; });
    await s.refund(orderId, 1000);
    await s.refund(orderId, 500);
    expect((await s.order(orderId)).status).toBe('paid');
    expect((await s.documents()).filter(row => row.kind === 'creditNote')).toEqual([]);
    expect((await s.owner.query(papers.settings, {}))[0].attention.map(row => row.kind)).toEqual(['creditNote', 'creditNote']);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Mali|Oil|5000/);
    await s.t.run(async ctx => { for (const id of broken) await ctx.db.delete(id); });
    vi.setSystemTime(NOON + 86_400_000);
    await s.t.mutation(internal.pos.paperJobs.check, {});
    await s.later();
    expect((await s.documents()).filter(row => row.kind === 'creditNote').map(row => row.documentNumber).sort()).toEqual(['CN2026-00000-000001', 'CN2026-00000-000002']);
    expect((await s.owner.query(papers.settings, {}))[0].attention).toEqual([]);
    // Safe to repeat.
    await s.t.mutation(internal.pos.paperJobs.check, {});
    await s.later();
    expect((await s.documents()).filter(row => row.kind === 'creditNote')).toHaveLength(2);
  });

  it('the nightly check makes every kind of copy again, with the same money', async () => {
    const s = await setup();
    await s.pay(await s.bill([['First', 100]]));
    vi.setSystemTime(NOON + 60_000);
    const orderId = await s.bill([['Oil', 33333], ['Tea', 10001, 'exempt']]), voided = await s.bill([['Gone', 700]]);
    await s.pay(orderId); await s.pay(voided);
    await s.refund(orderId, 11111);
    await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId: voided, expectedCorrectionRevision: 0, idempotencyKey: 'void-key-1', reason: 'No money came' });
    const appointmentId = await s.appointment({ customerId: s.customerId }), revision = async (id: Id<'appointments'> | Id<'bookings'>) => (await s.t.run(ctx => ctx.db.get(id)))!.revision ?? 0;
    const visit = await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId, expectedRevision: await revision(appointmentId), method: 'cash', idempotencyKey: s.key() });
    await s.owner.mutation(api.services.commands.refundAppointment.refundAppointment, { appointmentId, expectedRevision: await revision(appointmentId), amount: 333, currency: 'THB', method: 'cash', reason: 'Cut short', idempotencyKey: s.key(), paymentId: visit.paymentId });
    const bookingId = await twoParts(s);
    await s.t.run(ctx => ctx.db.patch(bookingId, { status: 'cancelled' }));
    const [part] = await s.t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).collect());
    await s.owner.mutation(api.bookings.commands.recordRefund.recordRefund, { bookingId, expectedRevision: await revision(bookingId), amount: 1001, currency: 'THB', method: 'cash', reason: 'Ill', idempotencyKey: s.key(), paymentId: part._id });
    await s.later();
    const said = async () => (await s.snapshots()).map(row => JSON.stringify([row.sourceKey.startsWith('correction:') ? 'correction' : row.sourceKey, row.kind, row.totals, row.receiptNumber, row.at, row.tenders, row.lines.map(line => [line.name, line.nameTh, line.amount, line.covered, line.before, line.vatBase]), row.credited, row.original])).sort();
    const before = await said();
    expect(before).toHaveLength(10);
    // All but the very first are lost.
    await s.t.run(async ctx => { for (const row of (await ctx.db.query('receiptSnapshots').collect()).slice(1)) await ctx.db.delete(row._id); });
    vi.setSystemTime(NOON + 80_000_000);
    await s.t.mutation(internal.pos.paperJobs.check, {});
    for (let round = 0; round < 5; round++) await s.later();
    expect(await said()).toEqual(before);
    expect((await s.snapshots()).slice(1).filter(row => row.kind === 'payment').every(row => row.fromRecord === NOON + 80_000_000)).toBe(true);
    // The next night finds nothing to do.
    await s.t.mutation(internal.pos.paperJobs.check, {});
    for (let round = 0; round < 5; round++) await s.later();
    expect(await said()).toEqual(before);
  });

  it.each([[1], [100], [200]])('the copy of a bill of %i rows costs a payment a few reads and one row', async rows => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]);
    const cost = await s.t.run(async ctx => {
      const { keepOrderPayment } = await import('./private/paperSnapshots');
      const order = (await ctx.db.get(orderId))!, [line] = await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect();
      const lines = [...Array(rows).keys()].map(index => ({ ...line, _id: `${line._id}${index}` as Id<'orderLines'>, name: 'Fifty letters of what was sold at the front desk 01', detail: 'Another fifty letters that say a little more here' }));
      const before = await ctx.meta.getTransactionMetrics();
      await keepOrderPayment(ctx, order, { lines, tenders: [{ method: 'cash', amount: 5000 * rows }], receiptNumber: 1, key: 'cost', at: NOON, by: 'owner@example.com', customer: null });
      const after = await ctx.meta.getTransactionMetrics();
      return Object.fromEntries((['documentsRead', 'databaseQueries', 'documentsWritten', 'bytesWritten'] as const).map(what => [what, after[what].used - before[what].used]));
    });
    expect(await s.snapshots()).toMatchObject([{ totals: { total: 5000 * rows } }]);
    expect(cost).toMatchObject({ documentsRead: 2, documentsWritten: 1 });
    // A tenth of what one transaction may write.
    expect(cost.bytesWritten).toBeLessThan(1_600_000);
  });

  it('a payment whose copy failed gets it from the record, marked with the day', async () => {
    const s = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const double = await s.t.run(async ctx => { const ids = []; for (let twice = 0; twice < 2; twice++) ids.push(await ctx.db.insert('paperSettings', { branchId: s.branchId, size: 'a4', language: 'both', invoiceDays: 7, footer: '', payNote: '', revision: 1, updatedAt: 1, updatedBy: 'x' } as never)); return ids; });
    const orderId = await s.bill([['Oil', 5000]]), row = await s.order(orderId);
    await takePayment(s.owner, { orderId, idempotencyKey: 'one-key-1', expectedDue: row.due, expectedRevision: row.revision!, expectedCustomerRevision: 0, notifyGuest: false, tenders: [{ method: 'cash', amount: 5000 }] });
    expect((await s.order(orderId)).status).toBe('paid');
    expect(await s.snapshots()).toEqual([]);
    await s.t.run(async ctx => { for (const id of double) await ctx.db.delete(id); });
    vi.setSystemTime(NOON + 86_400_000);
    await s.t.mutation(internal.pos.paperJobs.check, {});
    await s.later();
    expect(await s.snapshots()).toMatchObject([{ orderId, fromRecord: NOON + 86_400_000, totals: { total: 5000, vat: 327 }, at: NOON, receiptNumber: 'R-000001' }]);
  });
});

it('6. many cancelled credit notes never hide a live one', async () => {
  const s = await setup(), orderId = await s.bill([['Oil', 5000]]), made = await s.taxInvoice(await s.pay(orderId));
  await s.refund(orderId, 1000);
  await s.t.run(async ctx => {
    const rest: Partial<Doc<'taxDocuments'>> = { ...(await ctx.db.query('taxDocuments').order('desc').first())! };
    delete rest._id; delete rest._creationTime;
    for (let index = 0; index < 60; index++) await ctx.db.insert('taxDocuments', { ...rest as Doc<'taxDocuments'>, status: 'cancelled', number: 100 + index, documentNumber: `CN-${index}` });
  });
  expect((await s.get(made)).actions).toMatchObject({ cancel: { ok: false }, replace: { ok: true } });
});

it('7. an invoice has the VAT checkout shows, also for a product without VAT', async () => {
  const s = await setup(), orderId = await s.bill([['Oil', 5000]]);
  await s.t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Books', sort: 0 });
    const productId = await ctx.db.insert('products', { categoryId, name: 'Book', status: 'active', vatProfile: 'exempt', options: [], minPrice: 90000, maxPrice: 90000, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'Book', price: 90000, status: 'active', revision: 0 });
    await insertFixture(ctx, 'orderLines', { orderId, kind: 'product', name: 'Book', currency: 'THB', qty: 1, unitPrice: 90000, createdAt: NOON, variantId });
    await ctx.db.patch(orderId, { total: 95000, due: 95000, itemCount: 2 });
  });
  const { totals } = (await s.owner.query(api.pos.orders.getOrder, { orderId }))!;
  expect((await s.get(await s.invoice(orderId))).totals).toEqual({ total: 95000, vatBase: 5000, exempt: 90000, vat: totals.vat });
});

/** A stay of 10,000 paid in two parts at the desk. */
async function twoParts(s: Awaited<ReturnType<typeof setup>>, first = 3005) {
  const bookingId = await s.stay('2026-11-20', '2026-11-22', { customerId: s.customerId });
  await s.t.run(async ctx => {
    const { recordStayPayment } = await import('../bookings/private/stays');
    for (const amount of [first, undefined]) await recordStayPayment(ctx, bookingId, { origin: 'manual', method: 'cash', actor: 'owner@example.com', paymentLabel: 'admin', notifyGuest: false, ...(amount ? { amount } : {}) });
  });
  return bookingId;
}
it('8. the VAT of the parts is the VAT of the whole', async () => {
  const s = await setup();
  await twoParts(s);
  const parts = await s.snapshots();
  expect(parts.map(row => [row.totals.total, row.totals.vat])).toEqual([[3005, 197], [6995, 457]]);
  expect(parts.reduce((sum, row) => sum + row.totals.vat, 0)).toBe(includedVat(10000));
});

it('9. each part has its own number, and only money that came is "paid before"', async () => {
  const s = await setup();
  await twoParts(s);
  const [first, second] = await s.snapshots();
  expect(first.receiptNumber).toMatch(/^REC-/);
  expect(second.receiptNumber).toBe(`${first.receiptNumber}-2`);
  expect(first.lines[0]).toMatchObject({ amount: 10000, covered: 3005 });
  expect(first.lines[0].before ?? 0).toBe(0);
  expect(second.lines[0]).toMatchObject({ amount: 10000, covered: 6995, before: 3005 });
});

describe('10. an invoice is tied to its bill and buyer', () => {
  it('a cancelled stay closes it: not paid, not to be sent', async () => {
    const s = await setup(), bookingId = await s.stay('2026-11-20', '2026-11-22', { customerId: s.customerId });
    const made = await s.owner.mutation(papers.issue, { customerId: s.customerId, paper: { kind: 'invoice', source: { bookingId }, expectedRevision: 0, dueDate: '2026-11-17' }, buyer: PERSON, language: 'both', operationKey: s.key() });
    expect(await s.get(made)).toMatchObject({ billState: 'open', left: 10000 });
    await s.t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 4000 }));
    expect(await s.get(made)).toMatchObject({ billState: 'partPaid', left: 6000 });
    await s.t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 10000, paymentStatus: 'paid' }));
    expect(await s.get(made)).toMatchObject({ billState: 'paid', left: 0 });
    await s.t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 0, paymentStatus: 'pending', status: 'cancelled' }));
    expect(await s.get(made)).toMatchObject({ billState: 'closed', left: null, actions: { send: { ok: false } } });
    await expect(s.owner.mutation(papers.sendLink, { paper: { documentId: made.documentId }, channel: 'qr', operationKey: s.key() })).rejects.toThrow('changed');
  });
  it('someone else paying the bill doesn\'t pay the first person\'s invoice', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]), made = await s.invoice(orderId);
    await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: await s.other() });
    expect(await s.get(made)).toMatchObject({ billState: 'closed' });
    await s.pay(orderId);
    expect(await s.get(made)).toMatchObject({ billState: 'closed', left: null });
  });
});

/** A bill paid before papers were kept. */
async function oldBill(s: Awaited<ReturnType<typeof setup>>) {
  return s.t.run(async ctx => {
    const at = NOON - 90 * 86_400_000, customer = { name: 'Example Customer', phone: '081 000 0001' };
    const orderId = await insertFixture(ctx, 'orders', { receiptNumber: 41, currency: 'THB', status: 'paid', itemCount: 1, hasItems: true, total: 10000, revision: 1, paidAt: at, createdBy: 'x', createdAt: at, updatedAt: at, settleKey: 'old', customerId: s.customerId, customerSnapshot: customer });
    await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Old oil', currency: 'THB', qty: 1, unitPrice: 10000, createdAt: at });
    await ctx.db.insert('orderPayments', { orderId, method: 'cash', amount: 10000, received: 10500, idempotencyKey: 'old', createdAt: at, createdBy: 'x' } as Doc<'orderPayments'>);
    return orderId;
  });
}
describe('11. a payment older than the copies gets one from the record first', () => {
  it('before a correction, as it was before it', async () => {
    const s = await setup(), orderId = await oldBill(s), bea = await s.other();
    await s.owner.mutation(api.pos.commands.amendOrderPayment.amendOrderPayment, { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'amend-old', reason: 'Paid by card', tenders: [{ method: 'card', amount: 10000 }], customer: { customerId: bea, expectedCustomerRevision: 0 } });
    const [first, fixed] = await s.snapshots();
    expect(first).toMatchObject({ kind: 'payment', fromRecord: NOON, customerId: s.customerId, buyer: { name: 'Example Customer' }, tenders: [{ method: 'cash', amount: 10000, received: 10500 }], receiptNumber: 'R-000041', totals: { total: 10000, vat: 654 } });
    expect(fixed).toMatchObject({ corrects: first._id, customerId: bea, tenders: [{ method: 'card', amount: 10000 }] });
  });
  it('before a refund, and once', async () => {
    const s = await setup(), orderId = await oldBill(s);
    await s.refund(orderId, 3500); await s.refund(orderId, 6500);
    const rows = await s.snapshots();
    expect(rows.map(row => [row.kind, row.totals.total, row.fromRecord !== undefined])).toEqual([['payment', 10000, true], ['refund', 3500, false], ['refund', 6500, false]]);
    expect(rows[2]).toMatchObject({ refundOf: rows[0]._id });
  });
  it('before a void', async () => {
    const s = await setup(), orderId = await oldBill(s);
    await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'void-key-1', reason: 'No money came' });
    expect((await s.list()).map(paper => [paper.kind, paper.status, paper.fromRecord])).toEqual([['receipt', 'cancelled', NOON]]);
  });
});

describe('12. links', () => {
  it('with the tax switch off no tax paper is in lists, links or prints', async () => {
    const s = await setup(), snapshotId = await s.pay(await s.bill([['Oil', 5000]])), made = await s.taxInvoice(snapshotId), paper = { documentId: made.documentId };
    const { secret } = await s.owner.mutation(papers.sendLink, { paper, channel: 'qr', operationKey: s.key() });
    vi.stubEnv('TAX_DOCUMENTS_ENABLED', '');
    expect((await s.list()).map(row => [row.kind, row.status])).toEqual([['receipt', 'issued']]);
    for (const work of [s.get(made), s.owner.mutation(papers.sendLink, { paper, channel: 'qr', operationKey: s.key() }), s.owner.mutation(papers.printed, { paper, copy: 'copy', operationKey: s.key() })]) await expect(work).rejects.toThrow();
    expect(await s.t.query(links.byToken, { token: secret })).toEqual({ state: 'unavailable' });
    expect(await s.t.query(links.paperByToken, { token: secret })).toEqual({ state: 'unavailable' });
  });
  it('a link says kind, number, date and total; the buyer and items come only after the tap, and it can be stopped', async () => {
    const s = await setup(), made = await s.taxInvoice(await s.pay(await s.bill([['Secret oil', 5000]]))), paper = { documentId: made.documentId };
    const { secret } = await s.owner.mutation(papers.sendLink, { paper, channel: 'email', to: 'guest@example.com', operationKey: s.key() });
    const first = await s.t.query(links.byToken, { token: secret });
    expect(first).toMatchObject({ state: 'paper', kind: 'taxInvoice', number: made.documentNumber, at: NOON, total: 5000 });
    expect(JSON.stringify(first)).not.toMatch(/Mali|Secret oil|Hill Road/);
    expect(await s.t.query(links.paperByToken, { token: secret })).toMatchObject({ buyer: { name: 'Mali Example' }, lines: [{ name: 'Secret oil' }] });
    const [sent] = (await s.get(made)).events;
    expect(sent).toMatchObject({ kind: 'sent', to: 'guest@example.com', link: 'open' });
    await s.owner.mutation(papers.stopLink, { paper, linkId: sent.linkId!, operationKey: s.key() });
    expect(await s.t.query(links.byToken, { token: secret })).toEqual({ state: 'unavailable' });
    expect((await s.get(made)).events.map(event => [event.kind, event.link]).sort()).toEqual([['sent', 'stopped'], ['stopped', undefined]]);
  });
});

describe('13. a retry key is for one person, action, subject and content', () => {
  it('the same key with anything else is refused', async () => {
    const s = await setup(), first = await s.pay(await s.bill([['Oil', 5000]])), second = await s.pay(await s.bill([['Tea', 5000]]));
    const made = await s.taxInvoice(first, { operationKey: 'one' });
    expect(await s.taxInvoice(first, { operationKey: 'one' })).toEqual(made);
    await expect(s.taxInvoice(second, { operationKey: 'one' })).rejects.toThrow('This was not saved');
    await expect(s.taxInvoice(first, { operationKey: 'one', buyer: { person: { name: 'Other', address: 'x' } } })).rejects.toThrow('This was not saved');
    await expect(s.owner.mutation(papers.printed, { paper: { snapshotId: first }, copy: 'copy', operationKey: 'one' })).rejects.toThrow('This was not saved');
  });
  it('one key gives one link, and every link and address is on record', async () => {
    const s = await setup(), snapshotId = await s.pay(await s.bill([['Oil', 5000]])), paper = { snapshotId };
    const send = (to: string, operationKey = 'send') => s.owner.mutation(papers.sendLink, { paper, channel: 'email', to, operationKey });
    const lost = await send('a@example.com'), again = await send('a@example.com');
    await expect(send('b@example.com')).rejects.toThrow('This was not saved');
    await send('b@example.com', 'send-2');
    expect(await s.t.run(async ctx => (await ctx.db.query('receiptLinks').collect()).length)).toBe(2);
    expect((await s.get(paper)).events.map(event => event.to).sort()).toEqual(['a@example.com', 'b@example.com']);
    // The answer to the first tap never arrived; its link is the one that now works.
    expect(await s.t.query(links.byToken, { token: lost.secret })).toEqual({ state: 'unavailable' });
    expect(await s.t.query(links.byToken, { token: again.secret })).toMatchObject({ state: 'paper' });
  });
});

describe('what stands on a paper is frozen', () => {
  it('pages papers of one moment one by one, and none is lost', async () => {
    const s = await setup();
    await s.t.run(async ctx => {
      const branch = (await ctx.db.get(s.branchId))!;
      for (const [index, at] of [1, 5, 5, 5, 5].entries()) await ctx.db.insert('receiptSnapshots', { sourceKey: `tie:${index}`, kind: 'payment', customerId: s.customerId, branchId: s.branchId, seller: branch.issuer, lines: [], totals: { total: index, vatBase: 0, exempt: 0, vat: 0 }, tenders: [], currency: 'THB', at, createdAt: NOON });
    });
    const seen: number[] = [], sizes: number[] = [];
    for (let after: string | undefined, round = 0; round < 5; round++) {
      const page = await s.owner.query(papers.list, { customerId: s.customerId, limit: 2, ...(after ? { after } : {}) });
      seen.push(...page.papers.map(paper => paper.totals.total)); sizes.push(page.papers.length);
      if (!page.next) break;
      after = page.next;
    }
    expect([sizes, seen.sort()]).toEqual([[2, 2, 1], [0, 1, 2, 3, 4]]);
  });
  it('the signer\'s name, Thai words, money handed over, and the receipt a tax invoice replaces', async () => {
    const s = await setup();
    const name = (displayName: string) => s.t.run(async ctx => { const row = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'owner@example.com')).unique())!; await ctx.db.patch(row._id, { displayName }); });
    await name('Narin');
    const appointmentId = await s.appointment({ customerId: s.customerId }), { orderId } = await s.owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId });
    await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: orderId as Id<'orders'>, customerId: s.customerId });
    const snapshotId = await s.pay(orderId as Id<'orders'>, { received: 4000 }), made = await s.taxInvoice(snapshotId);
    await name('Changed');
    expect(await s.get({ snapshotId })).toMatchObject({ by: 'Narin', tenders: [{ method: 'cash', amount: 1000, received: 4000 }], lines: [{ name: expect.stringContaining('Thai Massage'), nameTh: expect.stringMatching(/^บริการ: Thai Massage/) }] });
    expect(await s.get(made)).toMatchObject({ by: 'Narin', receiptNumber: 'R-000001', seller: { taxId: TAX_ID } });
  });
});
