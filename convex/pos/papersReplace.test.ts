// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { CustomerPermission } from '../shared/customerPermissions';
import { NOON } from '../testing/customerVisit.test-support';
import { papersOn, papersWorld } from '../testing/papers.test-support';

/** Second check of the papers: a live tax invoice and its live credit notes always say together what the money says. */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../pos/'), load]));
const papers = api.pos.taxDocuments, links = api.pos.receiptLinks;
beforeEach(papersOn);
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function setup() {
  const s = await papersWorld(modules);
  const at = { now: NOON };
  /** Each step on its own second, so "oldest first" can be seen. */
  const tick = () => vi.setSystemTime(at.now += 1000);
  const live = async (kind: 'taxInvoice' | 'creditNote') => (await s.documents()).filter(row => row.kind === kind && row.status === 'issued').sort((a, b) => a.number - b.number);
  const refund = async (orderId: Id<'orders'>, amount: number) => { tick(); await s.refund(orderId, amount); };
  const cancel = async (documentId: Id<'taxDocuments'>, reason = 'Wrong name') => {
    tick();
    return s.owner.mutation(papers.cancel, { documentId, expectedRevision: (await s.t.run(ctx => ctx.db.get(documentId)))!.revision, reason, operationKey: s.key() });
  };
  const replace = async (documentId: Id<'taxDocuments'>) => {
    tick();
    const next = await s.owner.mutation(papers.replace, { documentId, expectedRevision: (await s.t.run(ctx => ctx.db.get(documentId)))!.revision, buyer: { person: { name: 'Mali Right', address: '2 Hill Road' } }, language: 'both', reason: 'Wrong name', operationKey: s.key() });
    await s.later();
    return next;
  };
  /** What each live credit note says: its invoice, before, after. */
  const notes = async () => (await live('creditNote')).map(row => [row.documentNumber, row.correction!.number, row.correction!.before.total, row.correction!.after.total]);
  const attention = async () => (await s.owner.query(papers.settings, {}))[0].attention;
  const night = async (days = 1) => { vi.setSystemTime(at.now += days * 86_400_000); await s.t.mutation(internal.pos.paperJobs.check, {}); for (let round = 0; round < 6; round++) await s.later(); };
  const refundIds = async () => (await s.snapshots()).filter(row => row.kind === 'refund').map(row => row._id);
  /** Two counters for one series: every new credit note fails until `mend`. */
  const breakNotes = () => s.t.run(async ctx => {
    const { issuer, year } = (await ctx.db.query('taxDocumentCounters').first())!;
    return ctx.db.insert('taxDocumentCounters', { issuer, year, kind: 'creditNote', value: 0 });
  });
  const mend = (id: Id<'taxDocumentCounters'>) => s.t.run(ctx => ctx.db.delete(id));
  const sold = async () => { const orderId = await s.bill([['Oil', 5000]]); return { orderId, made: await s.taxInvoice(await s.pay(orderId)) }; };
  return { ...s, tick, live, refund, cancel, replace, notes, attention, night, refundIds, breakNotes, mend, sold };
}
/** The live notes of the live invoice, oldest first, step from its total down to what is left after the refunds. */
async function addsUp(s: Awaited<ReturnType<typeof setup>>, total: number, refunds: number[]) {
  const [invoice, ...others] = await s.live('taxInvoice'), notes = await s.live('creditNote');
  expect(others).toEqual([]);
  expect(notes.map(row => row.totals.total)).toEqual(refunds);
  let left = invoice.totals;
  for (const row of notes) {
    expect(row).toMatchObject({ creditFor: invoice._id, buyer: invoice.buyer, correction: { number: invoice.documentNumber, before: left } });
    left = row.correction!.after;
  }
  expect(left.total).toBe(total - refunds.reduce((sum, amount) => sum + amount, 0));
  const all = (await s.documents()).filter(row => row.kind === 'creditNote').map(row => row.number).sort((a, b) => a - b);
  expect(all).toEqual(all.map((_, index) => index + 1));
}

describe('replacing a refunded tax invoice', () => {
  it('refund, cancel the note, replace, refund again', async () => {
    const s = await setup(), { orderId, made } = await s.sold();
    await s.refund(orderId, 1000);
    await s.cancel((await s.live('creditNote'))[0]._id);
    const next = await s.replace(made.documentId);
    expect(await s.notes()).toEqual([['CN2026-00000-000002', next.documentNumber, 5000, 4000]]);
    expect(await s.attention()).toEqual([]);
    await s.refund(orderId, 500);
    expect(await s.notes()).toEqual([['CN2026-00000-000002', next.documentNumber, 5000, 4000], ['CN2026-00000-000003', next.documentNumber, 4000, 3500]]);
    await addsUp(s, 5000, [1000, 500]);
    await s.night();
    await addsUp(s, 5000, [1000, 500]);
    expect(await s.attention()).toEqual([]);
  });

  it('two refunds, then one tap replaces the invoice and both notes, and says so first', async () => {
    const s = await setup(), { orderId, made } = await s.sold();
    await s.refund(orderId, 1000);
    await s.refund(orderId, 333);
    const old = await s.live('creditNote');
    expect(await s.get(made)).toMatchObject({ actions: { replace: { ok: true }, cancel: { ok: false } }, renews: [{ number: old[0].documentNumber, total: 1000 }, { number: old[1].documentNumber, total: 333 }] });
    const next = await s.replace(made.documentId);
    await addsUp(s, 5000, [1000, 333]);
    const fresh = await s.live('creditNote');
    expect(fresh.map(row => [row.replaces, row.replacesNumber, row.reason, row.creditFor])).toEqual(old.map(row => [row._id, row.documentNumber, 'Not as described', next.documentId]));
    expect(await s.t.run(async ctx => (await Promise.all(old.map(row => ctx.db.get(row._id)))).map(row => [row!.status, row!.replacedBy]))).toEqual(fresh.map(row => ['replaced', row._id]));
    // The refund's own paper leads to the note that counts.
    expect(await s.get({ snapshotId: (await s.refundIds())[0] })).toMatchObject({ status: 'replaced', replacedBy: fresh[0]._id });
  });

  it('replaced twice', async () => {
    const s = await setup(), { orderId, made } = await s.sold();
    await s.refund(orderId, 1000);
    const second = await s.replace(made.documentId);
    await s.refund(orderId, 700);
    await s.replace(second.documentId);
    await addsUp(s, 5000, [1000, 700]);
    await s.refund(orderId, 3300);
    await addsUp(s, 5000, [1000, 700, 3300]);
    expect(await s.attention()).toEqual([]);
  });

  it('a note cancelled and nothing after: on the list at once and every morning, until one is made', async () => {
    const s = await setup(), { orderId } = await s.sold();
    await s.refund(orderId, 1000);
    const [refundSnapshotId] = await s.refundIds();
    await s.cancel((await s.live('creditNote'))[0]._id);
    for (const days of [0, 1, 5]) {
      if (days) await s.night(days);
      // A person took it back, so a person decides: it isn't made again by itself.
      expect(await s.attention()).toMatchObject([{ kind: 'creditNote', number: 'R-000001', waits: true, paper: { snapshotId: refundSnapshotId } }]);
      expect(await s.live('creditNote')).toEqual([]);
    }
    await s.owner.mutation(papers.creditFor, { refundSnapshotId, reason: 'Not as described', operationKey: s.key() });
    expect(await s.attention()).toEqual([]);
    await addsUp(s, 5000, [1000]);
  });

  it('a person can say, with a reason, that a refund needs none; replacing the invoice asks again', async () => {
    const s = await setup(), { orderId, made } = await s.sold();
    await s.refund(orderId, 1000);
    const [refundSnapshotId] = await s.refundIds(), skip = (reason: string) => s.owner.mutation(papers.skipCredit, { refundSnapshotId, reason, operationKey: s.key() });
    await expect(skip('No need')).rejects.toThrow();
    await s.cancel((await s.live('creditNote'))[0]._id);
    await expect(skip(' ')).rejects.toThrow('reason');
    await skip('Agreed with the accountant');
    await s.night();
    expect([await s.attention(), await s.live('creditNote')]).toEqual([[], []]);
    expect(await s.get({ snapshotId: refundSnapshotId })).toMatchObject({ noCredit: { reason: 'Agreed with the accountant' }, actions: { skipCredit: null, creditNote: { ok: true } } });
    expect((await s.get(made)).renews).toEqual([{ number: null, total: 1000 }]);
    await s.replace(made.documentId);
    await addsUp(s, 5000, [1000]);
    expect((await s.get({ snapshotId: refundSnapshotId })).noCredit).toBeNull();
  });

  it('"before" is what the live notes leave, also when an earlier one is cancelled', async () => {
    const s = await setup(), { orderId, made } = await s.sold();
    await s.refund(orderId, 1000);
    await s.cancel((await s.live('creditNote'))[0]._id);
    await s.refund(orderId, 500);
    expect(await s.notes()).toEqual([['CN2026-00000-000002', made.documentNumber, 5000, 4500]]);
  });

  it('notes that can\'t be made now: the invoice is replaced, they wait on the list, and the night makes them right', async () => {
    const s = await setup(), { orderId, made } = await s.sold();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await s.refund(orderId, 1000);
    await s.refund(orderId, 500);
    const broken = await s.breakNotes(), next = await s.replace(made.documentId);
    expect((await s.live('taxInvoice')).map(row => row._id)).toEqual([next.documentId]);
    expect((await s.attention()).map(row => [row.kind, row.waits])).toEqual([['creditNote', false], ['creditNote', false]]);
    await expect(s.cancel(next.documentId)).rejects.toThrow('credit note');
    await s.night();
    expect(await s.attention()).toHaveLength(2);
    await s.mend(broken);
    await s.night(4);
    await addsUp(s, 5000, [1000, 500]);
    expect(await s.attention()).toEqual([]);
  });

  it('with VAT that doesn\'t divide, the new notes still add up to the invoice', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 33333], ['Tea', 10001, 'exempt']]), made = await s.taxInvoice(await s.pay(orderId));
    await s.refund(orderId, 11111); await s.refund(orderId, 22222);
    s.tick(); await s.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId, lineId: (await s.owner.query(api.pos.orders.getOrder, { orderId }))!.lines[1]._id, amount: 10001, currency: 'THB', method: 'cash', reason: 'Late', idempotencyKey: s.key() });
    await s.later();
    await s.replace(made.documentId);
    await addsUp(s, 43334, [11111, 22222, 10001]);
    expect((await s.live('creditNote')).slice(-1)[0].correction!.after).toEqual({ total: 0, vatBase: 0, exempt: 0, vat: 0 });
  });
});

describe('papers of a bill with no customer', () => {
  it('open, print, send and cancel for someone with every customer and money; found from the bill and the list', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]], null);
    await s.pay(orderId);
    await s.refund(orderId, 1000);
    const [note] = await s.live('creditNote'), paper = { documentId: note._id };
    const desk = await s.person('desk', ['money', 'refund']), all = await s.person('all', ['money', 'openAll', 'refund'] satisfies CustomerPermission[]), noMoney = await s.person('nomoney', ['refund', 'openAll'] satisfies CustomerPermission[]);
    const found = (await all.query(papers.list, { customerId: null, source: { orderId }, limit: 30 })).papers;
    expect(found.map(row => row.kind).sort()).toEqual(['creditNote', 'receipt', 'refund']);
    expect(await all.query(papers.get, { paper })).toMatchObject({ customerId: null, paper: { number: note.documentNumber, buyer: { name: expect.stringContaining('Walk-in') } } });
    await all.mutation(papers.printed, { paper, copy: 'original', operationKey: s.key() });
    const { secret } = await all.mutation(papers.sendLink, { paper, channel: 'qr', operationKey: s.key() });
    expect(await s.t.query(links.byToken, { token: secret })).toMatchObject({ state: 'paper', number: note.documentNumber });
    expect(found.find(row => row.kind === 'receipt')!.actions.taxInvoice).toMatchObject({ ok: false });
    // Nobody else, and nobody's papers only by their bill.
    for (const work of [desk.query(papers.get, { paper }), desk.query(papers.list, { customerId: null, source: { orderId }, limit: 30 }), all.query(papers.list, { customerId: null, limit: 30 }), desk.mutation(papers.cancel, { documentId: note._id, expectedRevision: 1, reason: 'x', operationKey: s.key() })]) await expect(work).rejects.toThrow('isn\'t open to you');
    // `refund` without `money` opens no refund at all.
    await expect(noMoney.mutation(papers.cancel, { documentId: note._id, expectedRevision: 1, reason: 'x', operationKey: s.key() })).rejects.toThrow('Not authorized');
    await all.mutation(papers.cancel, { documentId: note._id, expectedRevision: 1, reason: 'Wrong amount', operationKey: s.key() });
    const [row] = await s.attention();
    expect((await s.owner.query(papers.get, { paper: row.paper! })).paper).toMatchObject({ kind: 'refund', actions: { creditNote: { ok: true }, skipCredit: { ok: true } } });
    // The list says it to anyone who sets up receipts, but opens it only for those who may.
    expect((await (await s.person('setup', ['setup'])).query(papers.settings, {}))[0].attention).toMatchObject([{ kind: 'creditNote', paper: null }]);
  });

  it('a named person\'s paper is never listed as nobody\'s', async () => {
    const s = await setup(), { orderId } = await s.sold();
    expect((await s.owner.query(papers.list, { customerId: null, source: { orderId }, limit: 30 })).papers).toEqual([]);
  });
});

it('a link opens nothing while its customer, or the profile they were merged into, is being erased', async () => {
  const s = await setup(), { made } = await s.sold(), kept = await s.other('Mali Kept');
  const { secret: token } = await s.owner.mutation(papers.sendLink, { paper: { documentId: made.documentId }, channel: 'qr', operationKey: s.key() });
  const seen = async () => [(await s.t.query(links.byToken, { token })).state, (await s.t.query(links.paperByToken, { token })).state];
  const erase = (id: Id<'customers'>, erasingAt: number | undefined) => s.t.run(ctx => ctx.db.patch(id, { erasingAt }));
  expect(await seen()).toEqual(['paper', 'content']);
  await erase(s.customerId, NOON);
  expect(await seen()).toEqual(['unavailable', 'unavailable']);
  await erase(s.customerId, undefined);
  await s.t.run(ctx => ctx.db.patch(s.customerId, { mergedInto: kept }));
  expect(await seen()).toEqual(['paper', 'content']);
  await erase(kept, NOON);
  expect(await seen()).toEqual(['unavailable', 'unavailable']);
});

describe('a new tax invoice after a refund', () => {
  it('is allowed when this payment had one, and its refunds get their notes', async () => {
    const s = await setup(), { orderId, made } = await s.sold();
    await s.refund(orderId, 1000);
    await s.cancel((await s.live('creditNote'))[0]._id);
    await s.cancel(made.documentId);
    const [receipt] = (await s.snapshots()).filter(row => row.kind === 'payment');
    expect(await s.get({ snapshotId: receipt._id })).toMatchObject({ actions: { taxInvoice: { ok: true } }, renews: [{ number: null, total: 1000 }] });
    s.tick();
    await s.taxInvoice(receipt._id);
    await addsUp(s, 5000, [1000]);
    expect(await s.attention()).toEqual([]);
  });

  it('takes over a note made for the plain receipt in between', async () => {
    const s = await setup(), { orderId, made } = await s.sold();
    await s.cancel(made.documentId);
    await s.refund(orderId, 1000);
    expect(await s.notes()).toEqual([['CN2026-00000-000001', 'R-000001', 5000, 4000]]);
    s.tick();
    await s.taxInvoice((await s.snapshots())[0]._id);
    await addsUp(s, 5000, [1000]);
  });

  it('is refused for a payment that never had one, and says what to do', async () => {
    const s = await setup(), orderId = await s.bill([['Oil', 5000]]), snapshotId = await s.pay(orderId);
    await s.refund(orderId, 1000);
    await expect(s.taxInvoice(snapshotId)).rejects.toThrow(/Money was already paid back on this receipt.*Give the customer/);
  });
});

it('a tax invoice can\'t be cancelled while a refund\'s note is still to come', async () => {
  const s = await setup(), { orderId, made } = await s.sold();
  const { lines } = (await s.owner.query(api.pos.orders.getOrder, { orderId }))!;
  // The refund is stored; the job for its note hasn't run.
  await s.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId, lineId: lines[0]._id, amount: 1000, currency: 'THB', method: 'cash', reason: 'Late', idempotencyKey: s.key() });
  await expect(s.cancel(made.documentId)).rejects.toThrow('credit note');
  await s.later();
  await addsUp(s, 5000, [1000]);
});

it.each([['th', 'ลูกค้าทั่วไป'], ['both', 'ลูกค้าทั่วไป / Walk-in customer'], ['en', 'Walk-in customer']] as const)('a credit note in %s calls someone without a name %s', async (language, name) => {
  const s = await setup();
  await s.owner.mutation(papers.saveSettings, { branchId: s.branchId, expectedRevision: 0, size: 'a4', language, invoiceDays: 7, footer: '', payNote: '', operationKey: s.key() });
  const orderId = await s.bill([['Oil', 5000]], null);
  await s.pay(orderId);
  await s.refund(orderId, 1000);
  expect((await s.live('creditNote'))[0].buyer).toEqual({ name });
});
