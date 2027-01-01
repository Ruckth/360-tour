// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { commissionSetup, paidAt, resetCommission } from './testing/staffCommission.test-support';

afterEach(resetCommission);

/* Massages sold at the till, with no visit behind them, were delivered too: Profitability counts them on the sale day. */
it('counts paid walk-in massages in December Profitability, and changes no figure in Reports or staff pay', async () => {
  const { t, owner, a, serviceId, walkIn, visit, pay, drain } = await commissionSetup();
  vi.stubEnv('MARKETING_ENABLED', 'true');
  // One appointment, delivered and paid, and two massages sold at the till on 16 December.
  const appointmentId = await visit({ status: 'completed', paymentStatus: 'paid', paidAt, start: paidAt - 7_200_000, end: paidAt - 3_600_000, blockedUntil: paidAt - 3_600_000, amountPaid: 107000, serviceNameSnapshot: 'Massage', attendeeId: undefined });
  await t.run(ctx => ctx.db.insert('appointmentPayments', { appointmentId, amount: 107000, currency: 'THB', method: 'cash', status: 'recorded', origin: 'desk', effectiveAt: paidAt, recordedAt: paidAt, recordedBy: 'owner@example.com', idempotencyKey: 'desk', refunded: 0 }));
  await t.run(ctx => ctx.db.insert('serviceCostSchedules', { serviceId, from: '2026-12-01', staff: 30000, materials: 5000, tools: 0, actor: 'owner@example.com', recordedAt: paidAt }));
  const first = await walkIn(), second = await walkIn();
  await pay(first.orderId);
  await pay(second.orderId);
  await drain();

  const scope = { from: '2026-12-01', to: '2026-12-31', overview: { join: 'and' as const, rules: [] }, additional: { join: 'and' as const, rules: [] }, search: '', category: '', descending: true, page: 0 };
  const profit = await owner.query(api.marketing.profitability.report, { ...scope, metric: 'revenue' });
  const till = profit.detail!.rows.filter(row => row.service === 'Massage');
  // Before this rule: one row, ฿1,000 before VAT. After: the two till massages with it.
  expect(till.map(row => row.amount)).toEqual([100000, 100000, 100000]);

  // Their cost: what the therapist earned on each (฿50 commission) and the service's materials (฿50).
  const gross = await owner.query(api.marketing.profitability.report, { ...scope, metric: 'gross' });
  const costs = gross.detail!.rows.filter(row => row.ref.startsWith('Order #') && row.category !== 'Service');
  expect(costs.filter(row => row.category === 'Staff').map(row => [row.basis, row.amount])).toEqual([['Commission', -5000], ['Commission', -5000]]);
  expect(costs.filter(row => row.category === 'Materials').map(row => row.amount)).toEqual([-5000, -5000]);
  // What Reports and staff pay say for the same month, unchanged by this.
  const sales = await owner.query(api.marketing.report.getReport, { from: '2026-12-01', to: '2026-12-31', basis: 'cash' });
  expect(sales.sales.reduce((sum, sale) => sum + sale.collected, 0)).toBe(321000);
  const pays = await t.run(ctx => ctx.db.query('commissionEntries').withIndex('by_staffId_and_month_and_saleType', q => q.eq('staffId', a).eq('month', '2026-12')).collect());
  expect(pays.reduce((sum, entry) => sum + entry.amount, 0)).toBe(10000);
});

const december = { from: '2026-12-01', to: '2026-12-31', overview: { join: 'and' as const, rules: [] }, additional: { join: 'and' as const, rules: [] }, search: '', category: '', descending: true, page: 0 };
it('a till massage half given back, filled twice, then linked to a visit: counted once, refund taken off', async () => {
  const s = await commissionSetup();
  vi.stubEnv('MARKETING_ENABLED', 'true');
  const sale = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId: s.serviceId } });
  await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: sale.lineId, staffId: s.a });
  await s.pay(sale.orderId);
  await s.drain();
  const lines = () => s.t.run(async ctx => (await ctx.db.query('profitLines').collect()).map(r => [r.day, r.line?.kind, r.line?.revenue, r.line?.visit?.commission]));
  expect((await lines()).filter(l => l[1] === 'Service').reduce((n, l) => n + (l[2] as number), 0)).toBe(100000);
  await s.t.run(ctx => ctx.db.insert('orderRefunds', { orderId: sale.orderId, lineId: sale.lineId, amount: 53500, currency: 'THB', method: 'cash', reason: 'Half', idempotencyKey: 'half', createdBy: 'owner', createdByEmail: 'owner@example.com', createdAt: paidAt, businessDate: '2026-12-17' }));
  await s.t.mutation(internal.marketing.reportRows.remake, { sources: [sale.orderId] });
  expect((await lines()).reduce((n, l) => n + (l[2] as number), 0)).toBe(50000);
  // Filled twice at once, and read while it runs.
  await s.t.mutation(internal.marketing.reportRows.fill, {}); await s.t.mutation(internal.marketing.reportRows.fill, {});
  const during = await s.owner.query(api.marketing.profitability.report, { ...december, metric: 'revenue' }).catch((e: Error) => 'ERR ' + e.message);
  expect(during).toMatchObject({ health: { ready: true } });
  const before = JSON.stringify(await lines());
  await s.drain();
  expect(JSON.stringify(await lines())).toBe(before);
  const v = await s.visit({ status: 'booked' });
  await s.t.run(ctx => ctx.db.insert('orderLineLinks', { orderId: sale.orderId, lineId: sale.lineId, kind: 'appointment', appointmentId: v, amount: 107000, currency: 'THB', status: 'active', effectiveAt: 0, reason: 'Linked', linkedAt: 0, linkedBy: 'test', sequence: 1 }));
  await s.t.mutation(internal.marketing.reportRows.remake, { sources: [sale.orderId] });
  expect((await lines()).filter(l => l[1] === 'Service')).toEqual([]);
});
it('rows of the older rules: Profitability waits for the refill, Reports do not', async () => {
  const s = await commissionSetup();
  vi.stubEnv('MARKETING_ENABLED', 'true');
  const w = await s.walkIn(); await s.pay(w.orderId); await s.drain();
  await s.t.run(async ctx => { const st = (await ctx.db.query('reportState').first())!; await ctx.db.patch(st._id, { profitRules: 1 }); for (const r of await ctx.db.query('profitLines').collect()) await ctx.db.delete(r._id); });
  const read = async () => { const r = await s.owner.query(api.marketing.profitability.report, { ...december, metric: 'revenue' }); return [r.health.ready, r.detail?.rows.length]; };
  const sales = async () => (await s.owner.query(api.marketing.report.getReport, { from: '2026-12-01', to: '2026-12-31', basis: 'cash' })).health.ready;
  expect([await read(), await sales()]).toEqual([[false, 0], true]);
  await s.t.mutation(internal.marketing.reportRows.check, {}); await s.drain();
  expect([await read(), await sales()]).toEqual([[true, 1], true]);
});
