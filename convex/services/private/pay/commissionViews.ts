import { includedServiceVat } from '../../../shared/serviceVat';
import type { Doc, Id } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { lineNet, lineVatBase } from '../../../shared/orderMath';
import { saleTypeOfLine } from '../../../shared/staffPay/lines';
import { monthWindow } from '../../../shared/staffPay/metrics';
import type { Rate, SaleType } from '../../../shared/staffPay/programme';
import { staffForLogin } from '../staffLogin';
import { lineSource, linkedVisit, monthCommission, orderRows, sourceEntries, sourceRule, targetsFor } from './ledger';
import { readCapped } from './metrics';

type Person = { staffId: Id<'staff'>; name: string; amount: number };
type Credit = Person & { rate: Rate; scope: Doc<'commissionEntries'>['rateScope'] };
type BillLine = { lineId: Id<'orderLines'>; sourceKey: string; saleType: SaleType; people: Credit[];
  revision: number; shares?: Doc<'commissionSourceRules'>['shares']; override?: Rate };

export async function billCommission(ctx: QueryCtx, order: Doc<'orders'>, tokenIdentifier: string) {
  const lines: BillLine[] = [];
  const totals = new Map<Id<'staff'>, Person>();
  const draft = order.status === 'draft' ? { now: Date.now(), sellerId: (await staffForLogin(ctx, { tokenIdentifier }))?._id } : undefined;
  for (const line of await orderRows(ctx, order._id)) {
    const appointmentId = await linkedVisit(ctx, line);
    const type = appointmentId ? (line.coverage ? 'session' : 'service') : saleTypeOfLine(line);
    if (!type) continue;
    const sourceKey = appointmentId ? 'appointment:' + appointmentId : 'line:' + line._id;
    const rule = await sourceRule(ctx, sourceKey);
    const rows = [];
    if (draft) {
      let source = await lineSource(ctx, order, line, draft);
      if (appointmentId) {
        const visit = await ctx.db.get(appointmentId);
        if (visit) {
          const price = line.coverage?.priceBefore ?? lineNet(line);
          const base = price - includedServiceVat(line.coverage ? price : lineVatBase(line));
          source = { label: line.name, appointmentId, staffId: visit.staffId, paidAt: draft.now, saleType: type,
            itemId: visit.serviceId, categoryId: (await ctx.db.get(visit.serviceId))?.category, base, originalBase: base, units: 1, qty: 1 };
        }
      }
      if (source) rows.push(...await targetsFor(ctx, source, rule, []));
    } else rows.push(...await sourceEntries(ctx, sourceKey));
    const people = new Map<Id<'staff'>, Credit & { units: number; base: number }>();
    for (const row of rows) {
      // A rule can change scope without changing the amount, so it may have no delta row.
      const { staffId, planRate, planScope } = row;
      const prior = people.get(staffId);
      const name = prior?.name ?? totals.get(staffId)?.name ?? (await ctx.db.get(staffId))?.name ?? 'Former staff';
      people.set(staffId, { staffId, name, amount: (prior?.amount ?? 0) + row.amount,
        rate: rule?.override ?? planRate, scope: rule?.override ? 'override' : planScope,
        units: (prior?.units ?? 0) + row.units, base: (prior?.base ?? 0) + row.base });
    }
    const active = [...people.values()].filter(p => p.amount || p.base || Math.abs(p.units) > 1e-8);
    for (const { staffId, name, amount } of active) {
      totals.set(staffId, { staffId, name, amount: (totals.get(staffId)?.amount ?? 0) + amount });
    }
    lines.push({ lineId: line._id, sourceKey, saleType: type, revision: rule?.revision ?? 0,
      shares: rule?.shares, override: rule?.override,
      people: active.map(({ staffId, name, amount, rate, scope }) => ({ staffId, name, amount, rate, scope })) });
  }
  return { enabled: true as const, lines, totals: [...totals.values()] };
}

/** The bill that sold a visit: its linked receipt, else the bill it was checked out on. A paid bill comes before a voided one. */
export async function visitBill(ctx: QueryCtx, appointmentId: Id<'appointments'>): Promise<Doc<'orders'> | null> {
  const links = await ctx.db.query('orderLineLinks')
    .withIndex('by_appointmentId_and_status', q => q.eq('appointmentId', appointmentId).eq('status', 'active')).take(5);
  const lines = await ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', appointmentId)).order('desc').take(10);
  let voided: Doc<'orders'> | null = null;
  for (const orderId of new Set([...links, ...lines].map(row => row.orderId))) {
    const order = await ctx.db.get(orderId);
    if (order?.status === 'paid') return order;
    if (order?.status === 'void') voided ??= order;
  }
  return voided;
}

type Missing = { orderId: Id<'orders'>; lineId: Id<'orderLines'>; name: string; amount: number; receiptNumber?: number };
export async function commissionAlerts(ctx: QueryCtx, month: string) {
  const { from, to } = monthWindow(month);
  const summary = await monthCommission(ctx, month);
  const missingSeller: Missing[] = [], missingTherapist: Missing[] = [];
  const orders = await readCapped(ctx, ctx.db.query('orders').withIndex('by_paymentEffectiveAt',
    q => q.gte('paymentEffectiveAt', from).lt('paymentEffectiveAt', to)), 1000);
  let partial = orders.cut || summary.partial;
  for (const order of orders.rows) {
    if (order.status !== 'paid') continue;
    const lines = await readCapped(ctx, ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', order._id)), 300);
    if (lines.cut) partial = true;
    for (const line of lines.rows) {
      const type = saleTypeOfLine(line);
      if (!type || (type === 'service' ? line.staffId : line.sellerId)) continue;
      const list = type === 'service' ? missingTherapist : missingSeller;
      if (list.length === 50) { partial = true; continue; }
      if (type === 'service') {
        const links = await readCapped(ctx, ctx.db.query('orderLineLinks')
          .withIndex('by_lineId_and_status', q => q.eq('lineId', line._id).eq('status', 'active')), 1);
        if (links.cut) partial = true;
        if (links.cut || links.rows[0]?.appointmentId) continue;
        const rule = await sourceRule(ctx, 'line:' + line._id);
        if (rule?.shares?.length) continue;
      }
      const refunds = await readCapped(ctx, ctx.db.query('orderRefunds').withIndex('by_lineId', q => q.eq('lineId', line._id)), 50);
      if (refunds.cut) partial = true;
      const refunded = refunds.rows.reduce((sum, r) => sum + r.amount, 0);
      const remaining = Math.max(0, (line.saleSnapshot?.paidShare ?? lineNet(line)) - refunded);
      if (remaining <= 0) continue;
      list.push({ orderId: order._id, receiptNumber: order.receiptNumber, lineId: line._id,
        name: line.name, amount: remaining });
    }
  }
  const unassigned = summary.noCommission.filter(([, base]) => base > 0);
  const noCommission = await Promise.all(unassigned.slice(0, 50).map(async ([staffId, base]) =>
    ({ staffId, name: (await ctx.db.get(staffId))?.name ?? 'Former staff', base })));
  return { enabled: true as const, missingSeller, missingTherapist, noCommission, rateNone: summary.rateNone,
    partial: partial || unassigned.length > 50 };
}
