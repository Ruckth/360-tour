// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { done, shop, type Shop } from '../../convex/testing/customerShops.test-support';
import { resolveCommerceSettings } from '../../convex/commerce/model';
import { insertFixture } from '../../convex/testing/completeFixture.test-support';
import { NOON, TODAY } from '../../convex/testing/customerVisit.test-support';
import { entryCells, entryMoney, entryStatus, entryTitle, joinRows, ownPayments, type About } from '@/components/admin/customer-visit/money/join';
import type { TransactionRow } from '@/components/admin/customers/customer-transactions';

/**
 * The Money tab shows one row for one thing. Over many made-up shops: every row the server sends (and the
 * page showed one by one before) is in exactly one joined row, no figure moves, and every payment and refund
 * is told once.
 */
const modules = import.meta.glob('../../convex/**/*.ts');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const SEEDS = process.env.SHOP ? [Number(process.env.SHOP)] : Array.from({ length: Number(process.env.SHOPS ?? 60) }, (_, index) => index + 1);
const seen: Record<string, number> = {};
const count = (name: string, by = 1) => { seen[name] = (seen[name] ?? 0) + by; };

async function feed(s: Shop, customerId: Id<'customers'>) {
  const rows: TransactionRow[] = [], about = new Map<string, About>();
  let cursor: string | null = null;
  do {
    const page: { rows: TransactionRow[]; next: string | null; partial: boolean; about: About[] } = await s.owner.query(api.pos.customerMoney.transactions, { customerId, cursor, kind: null, today: TODAY });
    expect(page.partial).toBe(false);
    rows.push(...page.rows);
    for (const one of page.about) about.set(one.key, one);
    cursor = page.next;
  } while (cursor);
  return { rows, about };
}

const cents = (value: number) => Math.round(value * 100);
const total = (values: readonly (number | null | undefined)[]) => values.reduce<number>((sum, value) => sum + cents(value ?? 0), 0);

async function check(s: Shop, customerId: Id<'customers'>) {
  const { rows, about } = await feed(s, customerId);
  const entries = joinRows(rows, about);
  // None twice and none lost.
  expect(entries.flatMap((entry) => entry.rows.map((row) => row.key)).sort()).toEqual(rows.map((row) => row.key).sort());
  const money = (list: readonly TransactionRow[]) => list.flatMap((row) => row.kind === 'stay' || row.kind === 'visit' || row.kind === 'bill' || row.kind === 'receipt' ? [row] : []);
  for (const currency of new Set(money(rows).map((row) => row.currency))) {
    const before = money(rows).filter((row) => row.currency === currency);
    const after = entries.map(entryMoney).filter((one) => one?.currency === currency);
    expect(total(after.map((one) => one!.paid))).toBe(total(before.map((row) => row.paid)));
    // What is left on the open bills is what it was; Amount adds only the deposits now shown as Paid beside it.
    const added = total(after.map((one) => one!.amount)) - total(before.map((row) => row.amount));
    expect(added).toBeGreaterThanOrEqual(0);
    expect(added).toBeLessThanOrEqual(total(before.map((row) => row.kind === 'bill' ? row.deposits : 0)));
    if (added > 0) count('open bill with a deposit shown');
  }
  const told: string[] = [];
  for (const entry of entries) {
    const money_ = entryMoney(entry);
    expect(new Set(money(entry.rows).map((row) => row.currency)).size).toBeLessThanOrEqual(1);
    // A deposit counted twice would leave a row paid beyond what it costs.
    if (money_?.amount !== null && money_?.paid !== null && money_) expect(money_.paid! - money_.amount!, JSON.stringify(entry.rows)).toBeLessThanOrEqual(0.001);
    if (entry.rows.length > 1) count('joined');
    if (entry.rows.filter((row) => row.kind === 'receipt' || row.kind === 'bill').length > 1) count('several bills in one row');
    if (money(entry.rows).filter((row) => row.kind === 'visit' || row.kind === 'stay').length > 1) count('several things on one bill');
    const here: string[] = [], dropped: { key: string; amount: number; type: string }[] = [];
    for (const row of money(entry.rows)) {
      const id = row.kind === 'stay' ? row.bookingId : row.kind === 'visit' ? row.appointmentId : row.orderId;
      const { payments } = await s.owner.query(api.pos.customerMoney.payments, { customerId, kind: row.kind, id });
      const own = ownPayments(entry, row, payments);
      here.push(...own.map((payment) => payment.key));
      dropped.push(...payments.filter((payment) => !own.includes(payment)));
    }
    expect(new Set(here).size, 'a payment told twice in one row').toBe(here.length);
    // What a visit or stay leaves to its bill is there: a refund by the same record, payments as the bill's own.
    for (const payment of dropped) {
      if (payment.type === 'refund') expect(here).toContain(payment.key);
      count('left to the bill');
    }
    told.push(...here);
  }
  expect(new Set(told).size, 'a payment told in two rows').toBe(told.length);
  for (const row of rows) {
    if (row.kind === 'receipt' && row.voided) count('voided receipt');
    if (row.kind === 'receipt' && (row.status === 'refunded' || row.status === 'partRefunded')) count('refund');
    if (row.from) count('merged profile');
  }
}

describe('one row for one thing', () => {
  it.each(SEEDS)('shop %i: no row, figure or payment is lost or told twice', async (seed) => {
    const s = await shop(seed, modules, { deposits: true });
    for (const customerId of s.people) await check(s, customerId);
  }, 120_000);

  it('a stay says every way it was paid, the bill that took the rest included, also when that bill isn’t theirs', async () => {
    const s = await shop(1, modules);
    const customerId = await s.owner.mutation(api.pos.customers.createCustomer, { name: 'Ivy Example' });
    const stayId = await s.base.stay('2026-12-01', '2026-12-05', { customerId });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(stayId, { amountPaid: 10000, paymentStatus: 'paid' });
      const paid = { bookingId: stayId, currency: 'THB', status: 'recorded' as const, refunded: 0, recordedBy: 'owner@example.com', effectiveAt: NOON, recordedAt: NOON };
      await ctx.db.insert('bookingPayments', { ...paid, origin: 'manual', amount: 3000, method: 'transfer', idempotencyKey: 'ivy-deposit' });
      // The rest in cash, on a sale with nobody named: its receipt is on no customer's list.
      const orderId = await insertFixture(ctx, 'orders', { orderNumber: 9002, receiptNumber: 9002, status: 'paid', hasItems: true, itemCount: 1, total: 7000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: NOON, updatedAt: NOON, paidAt: NOON });
      await ctx.db.insert('orderPayments', { orderId, method: 'cash', amount: 7000, idempotencyKey: 'ivy-rest', createdBy: 'owner@example.com', createdAt: NOON });
      await ctx.db.insert('bookingPayments', { ...paid, origin: 'pos', amount: 7000, method: 'order', orderId, idempotencyKey: 'ivy-bill' });
    });
    const { rows, about } = await feed(s, customerId);
    const [stay] = rows.filter((row) => row.kind === 'stay');
    expect(about.get(stay.key)?.methods).toEqual(['transfer', 'cash']);
  });

  it('a stay with a deposit and two receipts, a bill of several things and a package session', async () => {
    const s = await shop(1, modules);
    const customerId = await s.owner.mutation(api.pos.customers.createCustomer, { name: 'Eve Example' });
    const visit = await s.base.appointment({ customerId, date: TODAY, time: '08:00' });
    const covered = await s.base.appointment({ customerId, date: '2026-11-09', time: '09:00', status: 'completed' });
    const stayId = await s.base.stay('2026-12-01', '2026-12-05', { customerId });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(stayId, { amountPaid: 3000 });
      await ctx.db.insert('bookingPayments', { bookingId: stayId, origin: 'manual', amount: 3000, currency: 'THB', method: 'transfer', status: 'recorded', refunded: 0, recordedBy: 'owner@example.com', effectiveAt: NOON, recordedAt: NOON, idempotencyKey: 'eve-deposit' });
    });
    const { orderId } = await s.owner.mutation(s.commands.openOrderForLink.openOrderForLink, { appointmentId: visit, customerId });
    await s.owner.mutation(s.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Spa oil', price: 500 } });
    const only = async () => {
      const { rows, about } = await feed(s, customerId);
      return { about, entries: joinRows(rows, about) };
    };
    let found = await only();
    const open = found.entries.find((entry) => entry.rows.some((row) => row.kind === 'bill'))!;
    expect(entryTitle(open, found.about)).toContain('Spa oil');
    expect(open.rows.map((row) => row.kind).sort()).toEqual(['bill', 'visit']);
    expect(entryStatus(open)?.text).toBe('Unpaid');
    await check(s, customerId);
    await s.pay(orderId, 2, 2);
    const stayBill = (await s.owner.mutation(s.commands.openOrderForLink.openOrderForLink, { bookingId: stayId, customerId })).orderId;
    found = await only();
    const owing = found.entries.find((entry) => entry.rows.some((row) => row.kind === 'bill'))!;
    // ฿100 for the stay, ฿30 of it taken before: the row says both, and the ฿70 still to pay is their difference.
    expect(owing.rows.map((row) => row.kind).sort()).toEqual(['bill', 'stay']);
    expect(entryCells(owing)).toEqual({ amount: '฿100', paid: 'Paid ฿30' });
    await check(s, customerId);
    await s.pay(stayBill, 1, 1);
    // The rest of the same stay, taken on a second receipt, part of it given back.
    await s.t.run(async (ctx) => {
      const second = await insertFixture(ctx, 'orders', { orderNumber: 9001, receiptNumber: 9001, status: 'paid', customerId, hasItems: true, itemCount: 1, total: 2000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: NOON, updatedAt: NOON, paidAt: NOON });
      await insertFixture(ctx, 'orderLines', { orderId: second, kind: 'booking', bookingId: stayId, name: 'Late check-out', qty: 1, unitPrice: 2000, currency: 'THB', createdAt: NOON });
      await ctx.db.insert('orderPayments', { orderId: second, method: 'card', amount: 2000, idempotencyKey: 'eve-second', createdBy: 'owner@example.com', createdAt: NOON });
      const paymentId = await ctx.db.insert('bookingPayments', { bookingId: stayId, orderId: second, origin: 'pos', method: 'order', amount: 2000, currency: 'THB', status: 'recorded', refunded: 100, effectiveAt: NOON, recordedAt: NOON, recordedBy: 'owner@example.com' });
      await ctx.db.insert('bookingRefunds', { bookingId: stayId, orderId: second, paymentId, amount: 100, currency: 'THB', method: 'card', reason: 'Not used', context: 'credit', effectiveAt: NOON, recordedAt: NOON, recordedBy: 'owner@example.com', idempotencyKey: 'eve-refund', netBefore: 2000, netAfter: 1900 });
      await ctx.db.patch(stayId, { amountRefunded: 100 });
    });
    // A session of a package, used for a visit.
    const useKey = await s.t.run(async (ctx) => {
      const sold = (await ctx.db.query('orderLines').collect()).at(-1)!;
      const packageId = await ctx.db.insert('packages', { name: 'Spa 10', status: 'active', sort: 0, revision: 0 });
      const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: 'Spa 10', price: 500000, validityDays: 180, allowTransfer: true, contents: [], estimatedSplit: [] });
      const { revision: settingsRevision, ...terms } = resolveCommerceSettings(null);
      for (const key of ['saleSwitches', 'paymentsMode']) delete (terms as Record<string, unknown>)[key];
      const expiresAt = NOON + 100 * 86_400_000;
      const grantId = await ctx.db.insert('sessionGrants', {
        ownerId: customerId, packageVersionId, branchId: s.base.branchId, orderId: sold.orderId, lineId: sold._id, contentKey: 'massage', total: 10, used: 1, paidUnits: 10, goodwillUnits: 0,
        paidShare: 500000, returnedUnits: 0, expiresAt, issuedTerms: { expiresAt, serviceIds: [], allowTransfer: true }, settingsRevision, terms, revision: 1, grantServiceIds: [],
      });
      await ctx.db.patch(covered, { coverage: { grantId, useId: await ctx.db.insert('sessionUses', { grantId, kind: 'use', sourceKey: 'eve-use', actor: 'owner@example.com', guestFact: 'Used', createdAt: NOON, before: { paid: 10, goodwill: 0 }, after: { paid: 9, goodwill: 0 }, activeAppointmentId: covered }) } });
      return (await ctx.db.get(covered))!.coverage!.useId;
    });
    found = await only();
    const session = found.entries.find((entry) => entry.rows.some((row) => row.key === useKey))!;
    expect(session.rows.map((row) => row.kind).sort()).toEqual(['package', 'visit']);
    expect(entryCells(session).amount).toBe('Package');
    expect(entryStatus(session)?.text).toBe('Session used');
    const stay = found.entries.find((entry) => entry.rows.some((row) => row.kind === 'stay'))!;
    expect(stay.rows.filter((row) => row.kind === 'receipt')).toHaveLength(2);
    // ฿100 and ฿20 of receipts; ฿30 before, ฿70 and ฿20 at Checkout, ฿1 of the second given back.
    expect(entryCells(stay)).toEqual({ amount: '฿120', paid: 'Paid ฿119' });
    expect(entryStatus(stay)?.text).toBe('฿1 refunded');
    await check(s, customerId);
  }, 120_000);

  it('met every case', () => {
    console.info(`[money rows] ${JSON.stringify(seen)} ${JSON.stringify(done)}`);
    if (!process.env.SHOP) for (const name of ['joined', 'several bills in one row', 'several things on one bill', 'open bill with a deposit shown', 'left to the bill', 'voided receipt', 'refund', 'merged profile']) expect(seen[name], name).toBeGreaterThan(0);
    for (const name of ['deposit', 'split', 'part payment', 'move a row']) expect(done[name], name).toBeGreaterThan(0);
  });
});
