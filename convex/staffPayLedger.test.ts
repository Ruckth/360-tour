// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { monthMetrics } from './services/private/pay/metrics';
import { monthCommission } from './services/private/pay/ledger';
import { profitLinesOf } from './marketing/private/profitFacts';
import { recordAppointmentChange } from './services/private/appointmentChanges';
import { commission, commissionSetup, nextMonth, paidAt, pct, resetCommission } from './testing/staffCommission.test-support';
import { seedTestBranch } from './testing/staff.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { reportsOn } from './testing/reports.test-support';
import { addDays } from './shared/dates';
import { resortTodayIso } from './shared/time';

afterEach(resetCommission);

it('keeps the original rate across later edits, splits, overrides, resets and sweep retries', async () => {
  const s = await commissionSetup();
  const { sourceKey, orderId } = await s.walkIn();
  await s.pay(orderId);
  await s.drain();
  vi.setSystemTime(paidAt + 1000);
  const programme = structuredClone(s.programme);
  programme.groups[0].rates.service = pct(1200);
  await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: 1, expectedInForce: 1, expectedScheduled: [],
    programme, effectiveFrom: '2026-12-16', reason: 'New rates' });
  const sweep = async () => {
    await s.t.mutation(internal.services.pay.commission.sweep, { phase: 'orders', cursor: null, since: 0 });
    await s.drain();
  };
  await sweep();
  expect(await s.rows(sourceKey)).toMatchObject([{ amount: 5000, programmeVersion: 1 }]);
  const edit = { sourceKey, reason: 'Shared service' };
  const split = { ...edit, shares: [{ staffId: s.a, bps: 6000 }, { staffId: s.b, bps: 4000 }], expectedRevision: 0 };
  await s.manager.mutation(commission.setShares, split);
  await s.drain();
  await expect(s.owner.mutation(commission.setShares, split)).rejects.toThrow('Commission changed');
  expect(await s.owner.query(commission.forOrder, { orderId })).toMatchObject({
    totals: [{ staffId: s.a, amount: 3000 }, { staffId: s.b, amount: 4000 }],
  });
  await s.owner.mutation(commission.setOverride, { ...edit, expectedRevision: 1, override: { kind: 'none' } });
  await s.drain();
  expect((await s.rows(sourceKey)).slice(-2).map(r => r.amount)).toEqual([-3000, -4000]);
  await s.owner.mutation(commission.setOverride, { ...edit, expectedRevision: 2, override: null });
  await s.drain();
  await s.owner.mutation(commission.setShares, { ...edit, expectedRevision: 3, shares: null });
  await s.drain();
  const last = await s.rows(sourceKey);
  await sweep();
  expect(await s.rows(sourceKey)).toEqual(last);
  expect(await s.owner.query(commission.forOrder, { orderId })).toMatchObject({ totals: [{ staffId: s.a, amount: 5000 }] });
  expect(await s.t.run(ctx => monthCommission(ctx, '2026-12'))).toMatchObject({ partial: false, totals: expect.arrayContaining([
    { staffId: s.a, saleType: 'service', amount: 5000, base: 100000 },
  ]) });
});

it('moves a backdated refund to the open month and keeps manual costs ahead of commission', async () => {
  const s = await commissionSetup();
  await reportsOn(s.t);
  const id = await s.visit({ paymentStatus: 'paid', status: 'completed', paidAt });
  const key = 'appointment:' + id;
  await s.sync(key);
  const report = () => s.t.run(ctx => profitLinesOf(ctx, resortTodayIso(paidAt), addDays(resortTodayIso(paidAt), 1)));
  // Without a cost schedule, visits stay awaiting cost rather than fabricating zero materials/tools.
  expect((await report()).lines[0]).toMatchObject({ cost: null });
  await s.t.run(ctx => ctx.db.insert('serviceCostSchedules', {
    serviceId: s.serviceId, from: '2026-12-01', staff: 2000, materials: 100, tools: 20, actor: 'owner@example.com', recordedAt: paidAt,
  }));
  expect((await report()).lines[0]).toMatchObject({ costBasis: 'Commission', cost: { staff: 5000, materials: 100, tools: 20 } });
  vi.setSystemTime(nextMonth);
  await s.t.run(async ctx => {
    await ctx.db.insert('payMonths', { month: '2026-12', status: 'closed', revision: 1 });
    await recordAppointmentChange(ctx, (await ctx.db.get(id))!, { amountRefunded: 53500, refundedAt: paidAt + 10000 },
      { actor: 'desk', kind: 'payment', effectiveAt: paidAt + 10000 });
    await ctx.db.patch(id, { actualCosts: { staff: 300, materials: 100, tools: 20, version: 1 } });
  });
  await s.drain();
  expect(await s.rows(key)).toMatchObject([{ amount: 5000 }, { reason: 'refund', amount: -2500, month: '2027-01' }]);
  // A therapist change on a bill from a closed month names both months for the reschedule preview.
  expect(await s.manager.query(commission.previewStaffChange, { appointmentId: id, staffId: s.b }))
    .toMatchObject({ paidMonth: '2026-12', month: '2027-01', monthClosed: true });
  expect((await report()).lines[0]).toMatchObject({ costBasis: 'Actual', cost: { staff: 300, materials: 100, tools: 20 } });
  expect(await s.owner.query(commission.personLines, { staffId: s.a, month: '2027-01', saleType: 'service' }))
    .toMatchObject({ partial: false, lines: [{ amount: -2500, confirmationCode: 'SPA001' }] });
});

it('pays each sale type, records zero rates, flags missing people and feeds seller metrics', async () => {
  const s = await commissionSetup();
  const { orderId, lineIds } = await s.t.run(async ctx => {
    const orderId = await insertFixture(ctx, 'orders', { status: 'paid', receiptNumber: 10, currency: 'THB', itemCount: 8,
      hasItems: true, total: 856000, revision: 1, paidAt, paymentEffectiveAt: paidAt, createdBy: 'guest', createdAt: paidAt, updatedAt: paidAt });
    const membershipPlanId = await ctx.db.insert('membershipPlans', { name: 'Gold', price: 107000, durationMonths: 12,
      discountPercent: 1000, categories: ['services'], createdAt: paidAt, createdBy: 'desk', updatedAt: paidAt });
    const lineIds = [];
    for (const fields of [
      { kind: 'product', sellerId: s.a }, { kind: 'package', sellerId: s.a }, { kind: 'voucher', topUp: true, sellerId: s.a },
      { kind: 'extra', membershipPlanId, sellerId: s.a }, { kind: 'stay_addon', sellerId: s.c },
      { kind: 'service', staffId: s.a }, { kind: 'product' }, { kind: 'service' },
    ] as const) lineIds.push(await insertFixture(ctx, 'orderLines', {
      ...fields, orderId, name: fields.kind, unitPrice: 107000, currency: 'THB', qty: 1, createdAt: paidAt,
    }));
    return { orderId, lineIds };
  });
  await s.t.mutation(internal.services.pay.commission.reconcileOrder, { orderId, reason: 'paid', eventAt: paidAt });
  await s.drain();
  const entries = await s.t.run(ctx => ctx.db.query('commissionEntries').take(20));
  expect(entries.map(e => e.saleType).sort()).toEqual(['package', 'package', 'package', 'product', 'service', 'stayAddon']);
  expect(entries.find(e => e.staffId === s.c)).toMatchObject({ base: 100000, amount: 0 });
  const params = { month: '2026-12' };
  await expect(s.manager.query(commission.alerts, params)).rejects.toThrow('Not authorized');
  expect(await s.owner.query(commission.alerts, params)).toMatchObject({
    missingSeller: [{ lineId: lineIds[6] }], missingTherapist: [{ lineId: lineIds[7] }], noCommission: [{ staffId: s.c, base: 100000 }], partial: false,
  });
  const metrics = await s.t.run(async ctx => monthMetrics(ctx, { staff: (await ctx.db.get(s.a))!, ...params, settings: s.programme.metrics }));
  expect(metrics.values).toMatchObject({ retailSales: 100000, packagesSold: 3, serviceSales: 100000, servicesDone: 1 });

  vi.setSystemTime(nextMonth);
  await s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, { orderId, lineId: lineIds[0], expectedSellerId: s.a,
    sellerId: s.b, reason: 'Correct seller', idempotencyKey: 'seller-change-test' });
  await s.drain();
  expect(await s.rows('line:' + lineIds[0])).toEqual(expect.arrayContaining([
    expect.objectContaining({ staffId: s.a, amount: -5000, reason: 'seller_change', month: '2026-12' }),
    expect.objectContaining({ staffId: s.b, amount: 10000, reason: 'seller_change', month: '2026-12' }),
  ]));
});

it('rejects invalid edits without recording terms, and freezes the underlying plan on an overridden draft', async () => {
  const s = await commissionSetup();
  const { sourceKey, orderId } = await s.walkIn();
  const edit = { sourceKey, reason: 'Promotion', expectedRevision: 0 };
  await expect(s.manager.mutation(commission.setOverride, { ...edit, override: pct(5100) })).rejects.toThrow('0.01');
  await expect(s.manager.mutation(commission.setShares, { ...edit, shares: [{ staffId: s.a, bps: 10000 }] })).rejects.toThrow('2–4');
  await expect(s.manager.mutation(commission.setOverride, { ...edit, override: null, reason: ' ' })).rejects.toThrow('reason');
  await s.manager.mutation(commission.setOverride, { ...edit, override: pct(1500) });
  expect(await s.rows(sourceKey)).toEqual([]);
  await s.pay(orderId);
  await s.drain();
  expect(await s.rows(sourceKey)).toMatchObject([{ amount: 15000, rateScope: 'override' }]);
  await s.manager.mutation(commission.setOverride, { ...edit, override: null, expectedRevision: 1 });
  await s.drain();
  expect((await s.rows(sourceKey)).slice(-1)[0]).toMatchObject({ amount: -10000, rateScope: 'group' });
  await s.manager.mutation(commission.setOverride, { ...edit, override: pct(500), expectedRevision: 2 });
  await s.drain();
  expect(await s.rows(sourceKey)).toHaveLength(2);
  expect(await s.manager.query(commission.forOrder, { orderId })).toMatchObject({
    lines: [{ people: [{ amount: 5000, rate: pct(500), scope: 'override' }] }],
  });
});

it('resolves product and category overrides from the sold variants and enforces the selling branch', async () => {
  const s = await commissionSetup();
  const { categoryId, products, orderId, lineIds } = await s.t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
    const orderId = await insertFixture(ctx, 'orders', { status: 'paid', currency: 'THB', itemCount: 2, hasItems: true,
      total: 214000, revision: 1, paidAt: paidAt + 1000, paymentEffectiveAt: paidAt + 1000, createdBy: 'desk', createdAt: paidAt, updatedAt: paidAt });
    const products = [], lineIds = [];
    for (const name of ['Tea', 'Oil']) {
      const productId = await ctx.db.insert('products', { categoryId, name, status: 'active', vatProfile: 'standard', options: [],
        minPrice: 107000, maxPrice: 107000, variantCount: 1, sort: 0, revision: 0 });
      products.push(productId);
      const variantId = await ctx.db.insert('productVariants', { productId, label: name, price: 107000, status: 'active', optionValueIds: [], revision: 0 });
      lineIds.push(await insertFixture(ctx, 'orderLines', { orderId, kind: 'product', name, unitPrice: 107000,
        currency: 'THB', qty: 1, variantId, sellerId: s.a, createdAt: paidAt }));
    }
    return { categoryId, products, orderId, lineIds };
  });
  const programme = structuredClone(s.programme);
  programme.groups[0].overrides = [
    { scope: 'category', refId: categoryId, saleType: 'product', label: 'Retail', rate: pct(600) },
    { scope: 'item', refId: products[0], saleType: 'product', label: 'Tea', rate: pct(800) },
  ];
  await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: 1, expectedInForce: 1, expectedScheduled: [],
    programme, effectiveFrom: '2026-12-16', reason: 'Special rates' });
  for (const id of lineIds) await s.sync('line:' + id);
  expect(await s.rows('line:' + lineIds[0])).toMatchObject([{ rateScope: 'item', amount: 8000 }]);
  expect(await s.rows('line:' + lineIds[1])).toMatchObject([{ rateScope: 'category', amount: 6000 }]);
  await s.t.run(async ctx => {
    const other = await seedTestBranch(ctx, 'other');
    await ctx.db.patch(orderId, { stockBranchId: other });
  });
  await expect(s.manager.query(commission.forOrder, { orderId })).rejects.toThrow('Order not found');
  await expect(s.manager.mutation(commission.setOverride, { sourceKey: 'line:' + lineIds[0], expectedRevision: 0,
    reason: 'Not my branch', override: pct(1000) })).rejects.toThrow('Order not found');
});

it('ignores refunds on pre-launch sales, skips non-THB visits, links cross-month cleanly, and clears splits on therapist change', async () => {
  const s = await commissionSetup();

  // 1. Pre-launch sale refunded after launch must never create a positive commission row.
  vi.stubEnv('STAFF_PAY_ENABLED', 'false');
  const pre = await s.walkIn();
  await s.pay(pre.orderId);
  await s.drain();
  expect(await s.rows(pre.sourceKey)).toEqual([]);
  vi.stubEnv('STAFF_PAY_ENABLED', 'true');
  await s.owner.mutation(api.pos.commands.refundLine.refundLine, {
    orderId: pre.orderId, lineId: pre.lineId, amount: 53500, method: 'cash',
    currency: 'THB', reason: 'Partial refund after launch', idempotencyKey: 'pre-launch-refund',
  });
  await s.drain();
  expect(await s.rows(pre.sourceKey)).toEqual([]);

  // 2. Non-THB appointment writes no THB commission.
  const usdVisit = await s.visit({ paymentStatus: 'paid', status: 'completed', paidAt, currency: 'USD' });
  await s.sync('appointment:' + usdVisit);
  expect(await s.rows('appointment:' + usdVisit)).toEqual([]);

  // 3. Cross-month link of a paid walk-in lands both the walk-in reversal and appointment credit in the payment month.
  const cross = await s.walkIn();
  await s.pay(cross.orderId);
  await s.drain();
  const visitId = await s.visit();
  vi.setSystemTime(nextMonth);
  await s.owner.mutation(api.pos.commands.linkPaidLine.linkPaidLine, {
    orderId: cross.orderId, lineId: cross.lineId, appointmentId: visitId,
    expectedTargetRevision: 0, expectedCorrectionRevision: 0, idempotencyKey: 'cross-month-link', reason: 'Link in Jan',
  });
  await s.drain();
  expect(await s.rows(cross.sourceKey)).toMatchObject([
    { amount: 5000, month: '2026-12' },
    { amount: -5000, month: '2026-12' },
  ]);
  expect(await s.rows('appointment:' + visitId)).toMatchObject([{ amount: 5000, month: '2026-12' }]);

  // 4. Changing therapist on a split appointment clears the split and credits the new therapist.
  const splitKey = 'appointment:' + visitId;
  await s.manager.mutation(commission.setShares, {
    sourceKey: splitKey, expectedRevision: 0, reason: 'Split',
    shares: [{ staffId: s.a, bps: 6000 }, { staffId: s.b, bps: 4000 }],
  });
  await s.drain();
  expect(await s.manager.query(commission.previewStaffChange, { appointmentId: visitId, staffId: s.b }))
    .toMatchObject({ splitCleared: true, from: { amount: 7000 }, to: { staffId: s.b, amount: 10000 } });
  await s.t.run(async ctx => recordAppointmentChange(ctx, (await ctx.db.get(visitId))!, { staffId: s.b },
    { actor: 'desk', kind: 'rescheduled', effectiveAt: nextMonth + 86400000 * 30 }));
  await s.drain();
  const afterSplitChange = await s.rows(splitKey);
  const netByStaff = new Map<string, number>();
  for (const row of afterSplitChange) netByStaff.set(row.staffId, (netByStaff.get(row.staffId) ?? 0) + row.amount);
  expect(netByStaff.get(s.a)).toBe(0);
  expect(netByStaff.get(s.b)).toBe(10000);
});

// What Pay › Month says about visits paid ahead.
it('counts a visit paid ahead in the month it was paid, not the month it was done', async () => {
  const s = await commissionSetup();
  const appointmentId = await s.visit();
  await s.t.run(ctx => ctx.db.patch(appointmentId, { start: nextMonth, end: nextMonth + 3_600_000 }));
  await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId, expectedRevision: 0, method: 'cash', effectiveAt: paidAt, idempotencyKey: 'paid-ahead-001' });
  await s.drain();
  vi.setSystemTime(nextMonth + 3_600_000);
  await s.t.run(async ctx => recordAppointmentChange(ctx, (await ctx.db.get(appointmentId))!, { status: 'completed' }, { actor: 'desk', kind: 'status' }));
  await s.drain();
  expect((await s.rows('appointment:' + appointmentId)).map(row => row.month)).toEqual(['2026-12']);
});
