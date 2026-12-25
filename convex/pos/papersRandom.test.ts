// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { addDays } from '../shared/dates';
import { includedVat, lineBalance } from '../shared/orderMath';
import { insertFixture } from '../testing/completeFixture.test-support';
import { NOON } from '../testing/customerVisit.test-support';
import { papersOn, papersWorld } from '../testing/papers.test-support';

/**
 * 200 random sales from one fixed seed: mixed VAT, discounts, prices paid in parts, part refunds, tax invoices. Every
 * paper adds up to what checkout showed, the parts add up to the whole, and no number is given twice or skipped.
 */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../pos/'), load]));
beforeEach(papersOn);
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

/** The same numbers on every computer and every run. */
function random(seed: number) {
  let state = seed;
  const next = () => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  /** `total` in one to `most` parts, none of them empty. */
  const parts = (total: number, most: number) => {
    const out: number[] = [];
    let left = total;
    for (let count = int(1, most); count > 1 && left > 1; count--) { const part = int(1, left - 1); out.push(part); left -= part; }
    return [...out, left];
  };
  return { int, chance: (of: number) => next() < of, parts };
}
const FIELDS = ['total', 'vatBase', 'exempt', 'vat'] as const;
const sum = (rows: readonly Doc<'receiptSnapshots'>[] | readonly Doc<'taxDocuments'>[], field: typeof FIELDS[number]) => rows.reduce((total, row) => total + row.totals[field], 0);

// Ten small worlds: the test database reads whole tables, so one big one is many times slower.
it.each([[1], [2], [3], [4], [5], [6], [7], [8], [9], [10]])('20 random sales (seed %i) add up, with every number once', async seed => {
  const s = await papersWorld(modules), { t, owner, customerId } = s, { int, chance, parts } = random(20261224 + seed);
  let events = 0, invoiced = 0, credited = 0, split = 0, renewed = 0;
  const of = (field: 'orderId' | 'bookingId', id: Id<'orders'> | Id<'bookings'>) => t.run(async ctx => (field === 'orderId'
    ? await ctx.db.query('receiptSnapshots').withIndex('by_orderId', q => q.eq('orderId', id as Id<'orders'>)).collect()
    : await ctx.db.query('receiptSnapshots').withIndex('by_bookingId', q => q.eq('bookingId', id as Id<'bookings'>)).collect()));
  const instalments = async (bookingId: Id<'bookings'>, amounts: number[]) => t.run(async ctx => {
    const { recordStayPayment } = await import('../bookings/private/stays');
    for (const amount of amounts) await recordStayPayment(ctx, bookingId, { origin: 'manual', method: 'transfer', actor: 'owner@example.com', paymentLabel: 'admin', notifyGuest: false, amount });
  });

  for (let sale = 0; sale < 20; sale++) {
    const stayPrice = int(200, 900_000), byStay = sale % 5 >= 3;
    if (sale % 5 === 4) {
      // A stay paid in parts at the desk, cancelled, and paid back in parts.
      const bookingId = await s.stay(addDays('2026-12-01', sale * 3), addDays('2026-12-01', sale * 3 + 2), { customerId }), amounts = parts(stayPrice, 5);
      await t.run(ctx => ctx.db.patch(bookingId, { total: stayPrice, subtotal: stayPrice }));
      await instalments(bookingId, amounts);
      const paid = await of('bookingId', bookingId);
      expect(paid.map(row => row.totals.total)).toEqual(amounts);
      expect(sum(paid, 'vat')).toBe(includedVat(stayPrice));
      expect(new Set(paid.map(row => row.receiptNumber)).size).toBe(paid.length);
      expect(paid.map(row => row.lines[0].before ?? 0)).toEqual(amounts.map((_, index) => amounts.slice(0, index).reduce((a, b) => a + b, 0)));
      events += amounts.length;
      if (amounts.length > 1) split++;
      if (chance(0.5)) {
        await t.run(ctx => ctx.db.patch(bookingId, { status: 'cancelled' }));
        const payments = await t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).collect()), chosen = int(0, payments.length - 1), back = parts(amounts[chosen], 3);
        for (const amount of back) await owner.mutation(api.bookings.commands.recordRefund.recordRefund, { bookingId, expectedRevision: (await t.run(ctx => ctx.db.get(bookingId)))!.revision ?? 0, amount, currency: 'THB', method: 'cash', reason: 'Cut short', idempotencyKey: s.key(), paymentId: payments[chosen]._id });
        await s.later();
        const refunds = (await of('bookingId', bookingId)).filter(row => row.refundOf === paid[chosen]._id);
        for (const field of FIELDS) expect(sum(refunds, field)).toBe(paid[chosen].totals[field]);
        events += back.length; credited += back.length;
      }
      continue;
    }
    let orderId: Id<'orders'>, before: Doc<'receiptSnapshots'>[] = [];
    if (byStay) {
      // Part of a stay paid at the desk before, the rest on a bill with other things.
      const bookingId = await s.stay(addDays('2026-12-01', sale * 3), addDays('2026-12-01', sale * 3 + 2), { customerId }), [first, ...rest] = parts(stayPrice, 3);
      await t.run(ctx => ctx.db.patch(bookingId, { total: stayPrice, subtotal: stayPrice }));
      const early = rest.length ? [first, ...rest.slice(0, -1)] : [];
      await instalments(bookingId, early);
      ({ orderId } = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId }) as { orderId: Id<'orders'> });
      before = await of('bookingId', bookingId);
      events += early.length;
      if (early.length) split++;
    } else ({ orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'First', price: int(1, 60_000) } }) as { orderId: Id<'orders'> });
    await t.run(async ctx => {
      for (let index = int(0, 7); index > 0; index--) {
        const unitPrice = int(1, 80_000), qty = int(1, 5);
        await insertFixture(ctx, 'orderLines', {
          orderId, kind: 'extra', name: `Item ${index}`, currency: 'THB', qty, unitPrice, createdAt: NOON, ...(chance(0.35) ? { vatProfile: 'exempt' as const } : {}),
          ...(chance(0.4) ? { discount: chance(0.5) ? { type: 'percent' as const, value: int(1, 9999) } : { type: 'amount' as const, value: int(1, unitPrice * qty) } } : {}),
        });
      }
      const lines = await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect();
      await ctx.db.patch(orderId, { customerId, due: lines.reduce((total, line) => total + lineBalance(line), 0), itemCount: lines.reduce((total, line) => total + line.qty, 0) });
    });
    const shown = (await owner.query(api.pos.orders.getOrder, { orderId }))!.totals, vatBefore = sum(before, 'vat');
    if (shown.due > 0 && chance(0.4)) {
      const invoice = await s.get(await s.invoice(orderId));
      expect([invoice.totals.total, invoice.totals.vat]).toEqual([shown.due, shown.vat - vatBefore]);
      invoiced++;
    }
    const snapshotId = await s.pay(orderId), after = (await owner.query(api.pos.orders.getOrder, { orderId }))!, paid = (await t.run(ctx => ctx.db.get(snapshotId)))!;
    events++;
    // What checkout showed before paying, what the staff receipt shows after, and the paper.
    expect([paid.totals.total, paid.totals.vat + vatBefore]).toEqual([shown.due, shown.vat]);
    expect(after.totals.vat).toBe(shown.vat);
    expect(paid.lines.reduce((total, line) => total + (line.covered ?? line.amount), 0)).toBe(shown.due);
    expect(paid.tenders.reduce((total, tender) => total + tender.amount, 0)).toBe(shown.due);
    const made = paid.totals.vat > 0 && chance(0.5) ? await s.taxInvoice(snapshotId) : null;
    if (made) expect((await s.get(made)).totals).toEqual(paid.totals);
    if (byStay) continue;
    // Some lines paid back, one or all, each in parts.
    const all = chance(0.3);
    for (const [index, line] of after.lines.entries()) {
      const owed = paid.lines.find(row => row.key === line._id)!.covered!;
      if (!owed || !all && !chance(0.3)) continue;
      for (const amount of parts(owed, 3)) { await s.refund(orderId, amount, index); events++; credited++; }
    }
    const refunds = (await of('orderId', orderId)).filter(row => row.kind === 'refund');
    if (all && refunds.length) for (const field of FIELDS) expect(sum(refunds, field)).toBe(paid.totals[field]);
    // Every second refunded tax invoice is made again: its notes go with it.
    let live: Id<'taxDocuments'> | undefined = made?.documentId;
    if (made && refunds.length && sale % 2) {
      live = (await owner.mutation(api.pos.taxDocuments.replace, { documentId: made.documentId, expectedRevision: 1, buyer: { person: { name: 'Mali Right', address: '2 Hill Road' } }, language: 'both', reason: 'Wrong name', operationKey: s.key() })).documentId;
      renewed += refunds.length;
    }
    const notes = await t.run(ctx => ctx.db.query('taxDocuments').withIndex('by_source_orderId', q => q.eq('source.orderId', orderId)).collect()).then(rows => rows.filter(row => row.kind === 'creditNote' && row.status === 'issued').sort((a, b) => a.number - b.number));
    for (const field of FIELDS) expect(sum(notes, field)).toBe(sum(refunds, field));
    expect(notes.every(note => note.creditFor === live)).toBe(true);
    // Each starts from what the one before it left.
    let left = paid.totals;
    for (const { correction } of notes) { expect(correction!.before).toEqual(left); left = correction!.after; }
  }

  const [snapshots, documents, gaps] = await Promise.all([s.snapshots(), s.documents(), t.run(ctx => ctx.db.query('paperGaps').collect())]);
  // One paper for each event, and one credit note for each refund.
  expect(snapshots).toHaveLength(events);
  expect(new Set(snapshots.map(row => row.sourceKey)).size).toBe(events);
  expect(documents.filter(row => row.kind === 'creditNote')).toHaveLength(credited + renewed);
  expect(documents.filter(row => row.kind === 'creditNote' && row.status === 'issued')).toHaveLength(credited);
  // A refunded tax invoice leaves its settled debt behind; nothing is left open.
  expect(gaps.filter(gap => gap.state !== 'done')).toEqual([]);
  for (const kind of ['invoice', 'taxInvoice', 'creditNote'] as const) {
    const numbers = documents.filter(row => row.kind === kind).map(row => row.number).sort((a, b) => a - b);
    expect(numbers).toEqual(numbers.map((_, index) => index + 1));
  }
  for (const { totals } of [...snapshots, ...documents]) {
    expect(totals.vatBase + totals.exempt).toBe(totals.total);
    for (const field of FIELDS) expect(totals[field]).toBeGreaterThanOrEqual(0);
  }
  // The mix is really there.
  expect(Math.min(invoiced, credited, split)).toBeGreaterThan(1);
  expect(renewed).toBeGreaterThan(0);
}, 60_000);
