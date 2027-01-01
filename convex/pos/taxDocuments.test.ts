// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { CustomerPermission } from '../shared/customerPermissions';
import { includedVat } from '../shared/orderMath';
import { NOON } from '../testing/customerVisit.test-support';
import { COMPANY, papersOn, papersWorld, PERSON, secondBranch, TAX_ID } from '../testing/papers.test-support';

/** Tax invoices, invoices, credit notes, companies, prints, links and settings. */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../pos/'), load]));
const papers = api.pos.taxDocuments, companies = api.pos.customerCompanies, links = api.pos.receiptLinks;

beforeEach(papersOn);
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const setup = (more?: { taxId?: string | null }) => papersWorld(modules, more);

describe('tax invoices', () => {
  it('takes everything from the receipt, once, and the receipt shows as replaced', async () => {
    const s = await setup(), snapshotId = await s.pay(await s.bill([['Oil', 33333], ['Herbal tea', 10001, 'exempt']]));
    expect((await s.list())[0]).toMatchObject({ kind: 'receipt', status: 'issued', actions: { taxInvoice: { ok: true }, print: 'original' } });
    const operationKey = s.key(), made = await s.taxInvoice(snapshotId, { operationKey });
    expect(made.documentNumber).toBe('T2026-00000-000001');
    expect(await s.taxInvoice(snapshotId, { operationKey })).toEqual(made);
    await expect(s.taxInvoice(snapshotId)).rejects.toThrow('T2026-00000-000001 is already made');
    const paper = await s.get(made), receipt = await s.get({ snapshotId });
    expect(paper).toMatchObject({
      kind: 'taxInvoice', status: 'issued', seller: { legalName: 'Bay Resort Co., Ltd.', taxId: TAX_ID }, buyer: { name: 'Mali Example', address: '2 Hill Road' },
      totals: { total: 43334, vatBase: 33333, exempt: 10001, vat: includedVat(33333) }, tenders: [{ method: 'cash', amount: 43334 }], paidAt: NOON,
    });
    expect(paper.lines).toEqual(receipt.lines);
    expect(receipt).toMatchObject({ status: 'replaced', replacedBy: made.documentId });
  });

  it('two people making one at the same time get one paper and one number', async () => {
    const s = await setup(), snapshotId = await s.pay(await s.bill([['Oil', 5000]]));
    const both = await Promise.allSettled([s.taxInvoice(snapshotId), s.taxInvoice(snapshotId)]);
    expect(both.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const ids = [];
    for (const price of [1000, 2000, 3000]) ids.push(await s.pay(await s.bill([['Tea', price]])));
    // Different receipts at the same time: every number once, none skipped.
    const made = await Promise.all(ids.map(id => s.taxInvoice(id)));
    expect(made.map(paper => paper.documentNumber).sort()).toEqual(['T2026-00000-000002', 'T2026-00000-000003', 'T2026-00000-000004']);
  });

  it('a refused paper uses no number, and each kind, branch and year counts by itself', async () => {
    const s = await setup(), first = await s.pay(await s.bill([['Oil', 5000]])), second = await s.pay(await s.bill([['Tea', 5000]]));
    await expect(s.taxInvoice(first, { buyer: { person: { name: 'Mali Example', address: '' } } })).rejects.toThrow('Enter the address');
    expect((await s.taxInvoice(first)).documentNumber).toBe('T2026-00000-000001');
    expect((await s.invoice(await s.bill([['Car', 9000]]))).documentNumber).toBe('INV2026-00000-000001');
    // 31 December 23:30 at the resort is still this year; half an hour later is the next.
    vi.setSystemTime(Date.parse('2026-12-31T17:30:00Z'));
    expect((await s.taxInvoice(second)).documentNumber).toBe('T2027-00000-000001');
  });

  it('no tax invoice without the company\'s own tax ID, without VAT, after a refund or after a void', async () => {
    const s = await setup({ taxId: null }), orderId = await s.bill([['Oil', 5000]]), snapshotId = await s.pay(orderId);
    await expect(s.taxInvoice(snapshotId)).rejects.toThrow('real 13-digit tax ID');
    // The details of the branch arrive later: the receipt from before can still get its tax invoice.
    await s.issuer({ taxId: TAX_ID });
    expect((await s.get({ snapshotId })).actions.taxInvoice).toEqual({ ok: true });
    await s.refund(orderId, 1);
    await expect(s.taxInvoice(snapshotId)).rejects.toThrow('already paid back');
    await expect(s.taxInvoice(await s.pay(await s.bill([['Tea', 700, 'exempt']])))).rejects.toThrow('has no VAT');
    const voided = await s.bill([['Tea', 800]]), gone = await s.pay(voided);
    await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId: voided, expectedCorrectionRevision: 0, idempotencyKey: 'void-key-1', reason: 'No money came' });
    await expect(s.taxInvoice(gone)).rejects.toThrow('cancelled');
  });

  it('a void cancels the tax invoice made from that payment, and its number stays used', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]), made = await s.taxInvoice(await s.pay(orderId));
    await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'void-key-1', reason: 'No money came' });
    expect(await s.get(made)).toMatchObject({ status: 'cancelled', over: { reason: 'No money came' } });
    expect((await s.taxInvoice(await s.pay(await s.bill([['Tea', 5000]])))).documentNumber).toBe('T2026-00000-000002');
  });

  it('two branches with one tax ID and one branch code share one series', async () => {
    const s = await setup(), first = await s.pay(await s.bill([['Oil', 5000]])), second = await s.pay(await s.bill([['Tea', 5000]]));
    await s.taxInvoice(first);
    await s.t.run(async ctx => {
      await ctx.db.patch(second, { branchId: await secondBranch(ctx, s.branchId) });
    });
    expect((await s.taxInvoice(second)).documentNumber).toBe('T2026-00000-000002');
  });
});

describe('fixing', () => {
  it('a replacement keeps the money and both papers; the old one names the new one', async () => {
    const s = await setup(), made = await s.taxInvoice(await s.pay(await s.bill([['Oil', 5000]])));
    const { companyId } = await s.owner.mutation(companies.save, { customerId: s.customerId, companyId: null, expectedRevision: 0, company: COMPANY, archived: false, operationKey: s.key() });
    const args = { documentId: made.documentId, expectedRevision: 1, buyer: { companyId }, language: 'th' as const, reason: 'Company asked for it', operationKey: s.key() };
    const next = await s.owner.mutation(papers.replace, args);
    expect(await s.owner.mutation(papers.replace, args)).toEqual(next);
    expect(next.documentNumber).toBe('T2026-00000-000002');
    expect(await s.get(made)).toMatchObject({ status: 'replaced', replacedBy: next.documentId, over: { reason: 'Company asked for it' }, buyer: { name: 'Mali Example' } });
    expect(await s.get(next)).toMatchObject({ status: 'issued', replaces: made.documentId, replacesNumber: made.documentNumber, buyer: { name: COMPANY.name, taxId: '0105562000015' }, totals: { total: 5000 }, language: 'th' });
    await expect(s.owner.mutation(papers.replace, { ...args, operationKey: s.key() })).rejects.toThrow('changed');
    // Editing the company later changes nothing already given out.
    await s.owner.mutation(companies.save, { customerId: s.customerId, companyId, expectedRevision: 1, company: { ...COMPANY, name: 'New Name Ltd.' }, archived: false, operationKey: s.key() });
    expect((await s.get(next)).buyer!.name).toBe(COMPANY.name);
  });

  it('cancel needs a reason and what the person saw; then the receipt counts again and may get a new one', async () => {
    const s = await setup(), snapshotId = await s.pay(await s.bill([['Oil', 5000]])), made = await s.taxInvoice(snapshotId);
    const cancel = (more: object = {}) => s.owner.mutation(papers.cancel, { documentId: made.documentId, expectedRevision: 1, reason: 'Wrong person', operationKey: 'cancel-1', ...more });
    await expect(cancel({ reason: ' ' })).rejects.toThrow('reason');
    await expect(cancel({ expectedRevision: 0 })).rejects.toThrow('changed');
    expect(await cancel()).toEqual({ revision: 2 });
    expect(await cancel()).toEqual({ revision: 2 });
    expect(await s.get({ snapshotId })).toMatchObject({ status: 'issued', actions: { taxInvoice: { ok: true } } });
    expect((await s.taxInvoice(snapshotId)).documentNumber).toBe('T2026-00000-000002');
  });
});

describe('invoices', () => {
  it('asks for what is left on an open bill, follows it to paid, and allows one at a time', async () => {
    const s = await setup(), orderId = await s.bill([['Car', 9000], ['Herbal tea', 1000, 'exempt']]);
    await s.owner.mutation(papers.saveSettings, { branchId: s.branchId, expectedRevision: 0, size: '80', language: 'both', invoiceDays: 7, footer: 'Thank you', payNote: 'Bank 123', operationKey: s.key() });
    await expect(s.invoice(orderId, { expectedRevision: 99 })).rejects.toThrow('changed');
    for (const dueDate of ['2026-11-09', '2027-11-11', 'soon']) await expect(s.invoice(orderId, { dueDate })).rejects.toThrow('Choose a day');
    const made = await s.invoice(orderId);
    await expect(s.invoice(orderId)).rejects.toThrow('already made');
    expect(await s.get(made)).toMatchObject({ kind: 'invoice', left: 10000, dueDate: '2026-11-17', totals: { total: 10000, vatBase: 9000, exempt: 1000 }, payNote: 'Bank 123', footer: 'Thank you', tenders: [], actions: { replace: { ok: true }, cancel: { ok: true } } });
    await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Water', price: 500 } });
    expect((await s.get(made)).actions.replace).toEqual({ ok: false, why: expect.stringContaining('bill changed') });
    // Closed, it gives way to a new one, which follows the bill to paid.
    const next = await s.invoice(orderId);
    expect(await s.get(made)).toMatchObject({ status: 'cancelled', over: { reason: 'The bill changed' } });
    await s.pay(orderId);
    expect(await s.get(next)).toMatchObject({ left: 0, billState: 'paid', status: 'issued', totals: { total: 10500 }, actions: { replace: { ok: false, why: expect.stringContaining('paid') } } });
    await expect(s.invoice(orderId)).rejects.toThrow('Nothing is left');
  });

  it('for a visit and a stay asks only for the rest, and never for what is on an open bill', async () => {
    const s = await setup(), appointmentId = await s.appointment({ customerId: s.customerId }), bookingId = await s.stay('2026-11-20', '2026-11-22', { customerId: s.customerId });
    await s.t.run(async ctx => { await ctx.db.patch(bookingId, { total: 20000, amountPaid: 5000 }); });
    const make = (source: { appointmentId: Id<'appointments'> } | { bookingId: Id<'bookings'> }) => s.owner.mutation(papers.issue, { customerId: s.customerId, paper: { kind: 'invoice', source, expectedRevision: 0, dueDate: '2026-11-10' }, buyer: PERSON, language: 'en', operationKey: s.key() });
    expect(await s.get(await make({ bookingId }))).toMatchObject({ totals: { total: 15000 }, lines: [{ name: 'Villa', amount: 20000, covered: 15000, part: 'balance' }], left: 15000 });
    const visit = await make({ appointmentId });
    expect(await s.get(visit)).toMatchObject({ totals: { total: 1000, vat: 65 }, left: 1000 });
    await s.owner.mutation(papers.cancel, { documentId: visit.documentId, expectedRevision: 1, reason: 'On the bill now', operationKey: s.key() });
    await s.owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId });
    await s.t.run(ctx => ctx.db.patch(appointmentId, { revision: 0 }));
    await expect(make({ appointmentId })).rejects.toThrow('open bill');
  });
});

describe('credit notes', () => {
  it('each refund gets one by itself, tied to the tax invoice, and they close to the satang', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 33333], ['Herbal tea', 10001, 'exempt']]), made = await s.taxInvoice(await s.pay(orderId));
    await s.refund(orderId, 11111);
    await s.refund(orderId, 10001, 1);
    await s.refund(orderId, 22222);
    const all = (await s.list()).filter(paper => paper.kind === 'creditNote').reverse();
    expect(all.map(paper => [paper.number, paper.totals.total, paper.creditFor])).toEqual([1, 2, 3].map((n, index) => [`CN2026-00000-00000${n}`, [11111, 10001, 22222][index], made.documentId]));
    const invoice = await s.get(made);
    for (const field of ['total', 'vat', 'vatBase', 'exempt'] as const) expect(all.reduce((sum, paper) => sum + paper.totals[field], 0)).toBe(invoice.totals[field]);
    expect(all[0].correction).toMatchObject({ number: made.documentNumber, before: invoice.totals, after: { total: 32223 } });
    expect(all[2].correction!.after).toEqual({ total: 0, vatBase: 0, exempt: 0, vat: 0 });
    expect(all[0]).toMatchObject({ reason: 'Not as described', buyer: { name: 'Mali Example' } });
    // While they stand, the tax invoice can't be cancelled; making it again takes them along.
    expect(invoice).toMatchObject({ refunded: 43334, actions: { replace: { ok: true }, cancel: { ok: false } } });
    // The refund's own paper gives way to the credit note.
    expect((await s.list()).filter(paper => paper.kind === 'refund').every(paper => paper.status === 'replaced')).toBe(true);
  });

  it('a refund made before the tax ID was there gets its credit note later, once', async () => {
    const s = await setup({ taxId: null }), orderId = await s.bill([['Oil', 5000]]);
    await s.pay(orderId);
    await s.refund(orderId, 2000);
    const refund = (await s.list()).find(paper => paper.kind === 'refund')!, refundSnapshotId = (refund.ref as { snapshotId: Id<'receiptSnapshots'> }).snapshotId;
    const make = (operationKey: string) => s.owner.mutation(papers.creditFor, { refundSnapshotId, reason: 'Not as described', operationKey });
    await expect(make('a')).rejects.toThrow('real 13-digit tax ID');
    await s.issuer({ taxId: TAX_ID });
    const made = await make('b');
    expect(await make('b')).toEqual(made);
    await expect(make('c')).rejects.toThrow('already made');
    expect(await s.get(made)).toMatchObject({ kind: 'creditNote', creditFor: null, correction: { number: 'R-000001', before: { total: 5000 }, after: { total: 3000 } } });
    // Cancelled, it can be made again, with a new number.
    await s.owner.mutation(papers.cancel, { documentId: made.documentId, expectedRevision: 1, reason: 'Wrong words', operationKey: s.key() });
    expect((await make('d')).documentNumber).toBe('CN2026-00000-000002');
  });

  it('with tax papers off a refund has its own paper and no number is used', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]);
    vi.stubEnv('TAX_DOCUMENTS_ENABLED', '');
    await s.pay(orderId);
    await s.refund(orderId, 2000);
    const [refund, receipt] = await s.list();
    expect(refund).toMatchObject({ kind: 'refund', status: 'issued', correction: { number: 'R-000001', before: { total: 5000 }, after: { total: 3000 } }, actions: { creditNote: null, taxInvoice: null } });
    expect(receipt).toMatchObject({ kind: 'receipt', refunded: 2000, actions: { taxInvoice: null } });
    expect(await s.t.run(async ctx => [await ctx.db.query('taxDocuments').take(1), await ctx.db.query('taxDocumentCounters').take(1)])).toEqual([[], []]);
  });
});

describe('list', () => {
  it('pages papers of one moment, and reads one bill made before its customer', async () => {
    const s = await setup();
    for (let index = 0; index < 5; index++) await s.pay(await s.bill([[`Tea ${index}`, 1000 + index]]));
    vi.setSystemTime(NOON + 1000);
    await s.pay(await s.bill([['Later', 2000]]));
    const first = await s.owner.query(papers.list, { customerId: s.customerId, limit: 2 });
    expect(first.papers).toHaveLength(2);
    const one = await s.owner.query(papers.list, { customerId: s.customerId, limit: 1 });
    expect([one.papers.length, one.papers[0].totals.total]).toEqual([1, 2000]);
    expect((await s.owner.query(papers.list, { customerId: s.customerId, limit: 9, after: one.next! })).papers).toHaveLength(5);
    // Paid by someone nobody had linked; the customer is known only later.
    const orderId = await s.bill([['Walk-in tea', 3000]], null);
    await s.pay(orderId);
    expect(await s.list(s.owner, { limit: 30 })).toHaveLength(6);
    expect(await s.list(s.owner, { source: { orderId } })).toEqual([]);
    await expect(s.owner.query(papers.list, { customerId: s.customerId, limit: 9, after: 'x' })).rejects.toThrow('Open the list again');
    await s.t.run(ctx => ctx.db.patch(orderId, { customerId: s.customerId }));
    expect(await s.list(s.owner, { source: { orderId } })).toMatchObject([{ kind: 'receipt', totals: { total: 3000 } }]);
  });

  it('shows a corrected payment once as live, a void as cancelled, and never a void as a paper', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]);
    await s.pay(orderId);
    await s.owner.mutation(api.pos.commands.amendOrderPayment.amendOrderPayment, { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'amend-key-1', reason: 'Paid by card', tenders: [{ method: 'card', amount: 5000 }] });
    expect((await s.list()).map(paper => [paper.status, paper.tenders[0].method]).sort()).toEqual([['issued', 'card'], ['replaced', 'cash']]);
    await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId, expectedCorrectionRevision: 1, idempotencyKey: 'void-key-1', reason: 'No money came' });
    expect((await s.list()).map(paper => [paper.status, paper.tenders[0].method, paper.over?.reason]).sort()).toEqual([['cancelled', 'card', 'No money came'], ['replaced', 'cash', 'No money came']]);
  });

  it('stays within a fixed number of reads on a customer with many papers', async () => {
    const s = await setup();
    await s.t.run(async ctx => {
      const branch = (await ctx.db.get(s.branchId))!;
      for (let index = 0; index < 120; index++) await ctx.db.insert('receiptSnapshots', { sourceKey: `many:${index}`, kind: 'payment', customerId: s.customerId, branchId: s.branchId, seller: branch.issuer, lines: [], totals: { total: 0, vatBase: 0, exempt: 0, vat: 0 }, tenders: [], currency: 'THB', at: NOON + index, createdAt: NOON });
    });
    const { papers: page, next } = await s.owner.query(papers.list, { customerId: s.customerId, limit: 500 });
    expect([page.length, typeof next]).toEqual([30, 'string']);
  });
});

describe('who may', () => {
  const away = async (s: Awaited<ReturnType<typeof setup>>) => s.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  it('money makes and shows, refund fixes; neither works for someone who isn\'t here today', async () => {
    const s = await setup(), money = await s.person('money', ['money']), refund = await s.person('refund', ['money', 'refund'] satisfies CustomerPermission[]);
    // `refund` counts only together with `money`: alone it opens no paper.
    const lone = await s.person('lone', ['refund', 'openAll'] satisfies CustomerPermission[]);
    const snapshotId = await s.pay(await s.bill([['Oil', 5000]])), other = await away(s);
    for (const work of [money.query(papers.get, { paper: { snapshotId } }), money.query(papers.list, { customerId: s.customerId, limit: 5 }), s.taxInvoice(snapshotId, {}, money), money.mutation(papers.printed, { paper: { snapshotId }, copy: 'copy', operationKey: 'p' }), money.mutation(papers.sendLink, { paper: { snapshotId }, channel: 'qr', operationKey: 'q' })]) await expect(work).rejects.toThrow('isn\'t open to you');
    await s.appointment({ customerId: s.customerId });
    const made = await s.taxInvoice(snapshotId, {}, money);
    expect((await money.query(papers.get, { paper: { documentId: made.documentId } })).paper.actions).toMatchObject({ cancel: { ok: false }, replace: { ok: false }, send: { ok: true } });
    await expect(money.mutation(papers.cancel, { documentId: made.documentId, expectedRevision: 1, reason: 'x', operationKey: 'c' })).rejects.toThrow('Not authorized');
    await expect(lone.query(papers.get, { paper: { documentId: made.documentId } })).rejects.toThrow('Not authorized');
    await expect(lone.mutation(papers.cancel, { documentId: made.documentId, expectedRevision: 1, reason: 'x', operationKey: 'c' })).rejects.toThrow('Not authorized');
    await expect(refund.mutation(papers.cancel, { documentId: made.documentId, expectedRevision: 1, reason: 'Wrong', operationKey: 'c' })).resolves.toEqual({ revision: 2 });
    // Someone else's receipt under this customer's name.
    await expect(s.owner.mutation(papers.issue, { customerId: other, paper: { kind: 'taxInvoice', snapshotId }, buyer: PERSON, language: 'en', operationKey: 'x' })).rejects.toThrow('isn\'t open to you');
    const orderId = await s.bill([['Tea', 900]]);
    await expect(s.owner.mutation(papers.issue, { customerId: other, paper: { kind: 'invoice', source: { orderId }, expectedRevision: (await s.order(orderId)).revision!, dueDate: '2026-11-10' }, buyer: PERSON, language: 'en', operationKey: 'y' })).rejects.toThrow('isn\'t open to you');
    // A tap of one person is no answer to another.
    await expect(s.taxInvoice(snapshotId, { operationKey: 'mine' })).resolves.toBeTruthy();
    await expect(s.taxInvoice(snapshotId, { operationKey: 'mine' }, money)).rejects.toThrow('This was not saved');
  });

  it('companies belong to their customer', async () => {
    const s = await setup(), other = await away(s);
    const save = (customerId: Id<'customers'>, more: object = {}) => s.owner.mutation(companies.save, { customerId, companyId: null, expectedRevision: 0, company: COMPANY, archived: false, operationKey: 'c1', ...more });
    const { companyId } = await save(s.customerId);
    expect(await save(s.customerId)).toEqual({ companyId, revision: 1 });
    expect(await s.owner.query(companies.list, { customerId: s.customerId })).toEqual([{ id: companyId, name: COMPANY.name, taxId: '0105562000015', branchCode: '00000', address: COMPANY.address, email: COMPANY.email, lastUsedAt: null, revision: 1 }]);
    expect(await s.owner.query(companies.list, { customerId: other })).toEqual([]);
    await expect(save(other, { companyId, expectedRevision: 1, operationKey: 'c2' })).rejects.toThrow('no longer on the list');
    await expect(save(s.customerId, { companyId, operationKey: 'c2' })).rejects.toThrow('changed');
    await expect(save(s.customerId, { company: { ...COMPANY, taxId: '0105562000016' }, operationKey: 'c3' })).rejects.toThrow('not right');
    await save(s.customerId, { companyId, expectedRevision: 1, archived: true, operationKey: 'c4' });
    expect(await s.owner.query(companies.list, { customerId: s.customerId })).toEqual([]);
    await expect(s.taxInvoice(await s.pay(await s.bill([['Oil', 5000]])), { buyer: { companyId } })).rejects.toThrow('no longer on the list');
  });
});

describe('prints and links', () => {
  it('there is one original; later prints are copies, and each is on record', async () => {
    const s = await setup(), snapshotId = await s.pay(await s.bill([['Oil', 5000]])), paper = { snapshotId };
    const print = (copy: 'original' | 'copy', operationKey: string) => s.owner.mutation(papers.printed, { paper, copy, operationKey });
    await print('original', 'p1'); await print('original', 'p1');
    await expect(print('original', 'p2')).rejects.toThrow('already printed');
    await print('copy', 'p3');
    const view = await s.get(paper);
    expect(view.actions.print).toBe('copy');
    expect(view.events.map(event => [event.kind, event.copy]).sort()).toEqual([['printed', 'copy'], ['printed', 'original']]);
    const other = await s.pay(await s.bill([['Tea', 100]]));
    await expect(s.owner.mutation(papers.printed, { paper: { snapshotId: other }, copy: 'copy', operationKey: 'p3' })).rejects.toThrow('This was not saved');
  });

  it('a link opens its own paper only, with nothing about staff or how to reach the customer', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]), snapshotId = await s.pay(orderId), made = await s.taxInvoice(snapshotId);
    const send = (more: object = {}) => s.owner.mutation(papers.sendLink, { paper: { documentId: made.documentId }, channel: 'email', to: ' guest@example.com ', operationKey: 's1', ...more });
    const link = await send(), again = await send();
    expect(link.secret).not.toBe(again.secret);
    expect((await s.get(made)).events).toMatchObject([{ kind: 'sent', channel: 'email', to: 'guest@example.com' }]);
    // One tap, one link: the answer that came last is the one that works.
    expect(await s.t.query(links.paperByToken, { token: link.secret })).toEqual({ state: 'unavailable' });
    for (const seen of [await s.t.query(links.paperByToken, { token: again.secret })]) {
      expect(seen).toMatchObject({ state: 'content', kind: 'taxInvoice', number: made.documentNumber, buyer: { name: 'Mali Example', address: '2 Hill Road' }, totals: { total: 5000 } });
      expect(JSON.stringify(seen)).not.toMatch(/@example\.com|081 000|orderLines|taxDocuments|customers|events|actions/);
    }
    expect(await s.t.run(async ctx => JSON.stringify(await ctx.db.query('receiptLinks').collect()))).not.toContain(again.secret);
    // With the switch off no link to a paper is made or opens; it opens again once it is on.
    vi.stubEnv('GUEST_RECEIPT_LINKS_ENABLED', '');
    await expect(send({ operationKey: 's2' })).rejects.toThrow('switched off');
    expect(await s.t.query(links.byToken, { token: again.secret })).toEqual({ state: 'unavailable' });
    vi.stubEnv('GUEST_RECEIPT_LINKS_ENABLED', 'true');
    expect(await s.t.query(links.byToken, { token: again.secret })).toMatchObject({ state: 'paper' });
    for (const bad of [{ to: 'nobody' }, { channel: 'sms', to: '12' }, { channel: 'email', to: undefined }]) await expect(send({ operationKey: 's3', ...bad })).rejects.toThrow('Check the');
    // A cancelled paper says so on the guest's phone, without the reason.
    await s.owner.mutation(papers.cancel, { documentId: made.documentId, expectedRevision: 1, reason: 'Private reason', operationKey: 'c' });
    const cancelled = await s.t.query(links.paperByToken, { token: again.secret });
    expect(cancelled).toMatchObject({ status: 'cancelled' });
    expect(JSON.stringify(cancelled)).not.toContain('Private reason');
    await expect(send({ operationKey: 's4' })).rejects.toThrow('cancelled');
    vi.setSystemTime(NOON + 366 * 86_400_000);
    expect(await s.t.query(links.byToken, { token: again.secret })).toEqual({ state: 'unavailable' });
  });

  it('one paper has ten links at most', async () => {
    const s = await setup(), paper = { snapshotId: await s.pay(await s.bill([['Oil', 5000]])) };
    for (let index = 0; index < 10; index++) await s.owner.mutation(papers.sendLink, { paper, channel: 'qr', operationKey: `q${index}` });
    await expect(s.owner.mutation(papers.sendLink, { paper, channel: 'qr', operationKey: 'q10' })).rejects.toThrow('10 links');
  });
});

it('settings: one entry per branch the person works at, saved once, with the next numbers', async () => {
  const s = await setup(), setupOnly = await s.person('setup', ['setup']);
  const save = (more: object = {}, client = setupOnly) => client.mutation(papers.saveSettings, { branchId: s.branchId, expectedRevision: 0, size: '80', language: 'en', invoiceDays: 14, footer: ' Thank you ', payNote: '', operationKey: 'k1', ...more });
  expect(await setupOnly.query(papers.settings, {})).toMatchObject([{ size: 'a4', language: 'both', invoiceDays: 7, revision: 0, problem: null, taxOn: true, next: [{ kind: 'invoice', number: 'INV2026-00000-000001' }, { number: 'T2026-00000-000001' }, { number: 'CN2026-00000-000001' }] }]);
  expect(await save()).toEqual({ revision: 1 });
  expect(await save()).toEqual({ revision: 1 });
  await expect(save({ operationKey: 'k2' })).rejects.toThrow('changed');
  for (const invoiceDays of [-1, 1.5, 366]) await expect(save({ operationKey: 'k3', expectedRevision: 1, invoiceDays })).rejects.toThrow('Choose 0 to');
  await expect(save({ operationKey: 'k3', expectedRevision: 1, footer: 'x'.repeat(301) })).rejects.toThrow('at most');
  expect((await setupOnly.query(papers.settings, {}))[0]).toMatchObject({ footer: 'Thank you', size: '80', revision: 1 });
  const elsewhere = await s.t.run(ctx => secondBranch(ctx, s.branchId));
  await expect(save({ branchId: elsewhere, operationKey: 'k4' })).rejects.toThrow('access to this branch');
  // What was set is on the next receipt, and never on an earlier one.
  const snapshotId = await s.pay(await s.bill([['Oil', 5000]]));
  await save({ operationKey: 'k5', expectedRevision: 1, footer: 'Come again' });
  expect((await s.get({ snapshotId })).footer).toBe('Thank you');
});
