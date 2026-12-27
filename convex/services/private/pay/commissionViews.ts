import { includedServiceVat } from '../../../shared/serviceVat';
import type { Doc, Id } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { draftVat } from '../../../commerce/model';
import { reportHealth } from '../../../marketing/model';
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
  const rows = await orderRows(ctx, order._id);
  const packages = draft && (await draftVat(ctx, rows)).packages;
  for (const line of rows) {
    const appointmentId = await linkedVisit(ctx, line);
    const type = appointmentId ? (line.coverage ? 'session' : 'service') : saleTypeOfLine(line);
    if (!type) continue;
    const sourceKey = appointmentId ? 'appointment:' + appointmentId : 'line:' + line._id;
    const rule = await sourceRule(ctx, sourceKey);
    const rows = [];
    if (draft) {
      const sold = packages?.get(line._id);
      let source = await lineSource(ctx, order, line, { ...draft, ...(sold ? { packageVatBase: sold.base + sold.later } : {}) });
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

/** Lines listed for each kind; with more, the page says so. */
const LISTED = 50;
/** Paid lines of the month nobody earns on, oldest first, from their stored rows (./commissionGaps). */
async function missing(ctx: QueryCtx, kind: Doc<'commissionGaps'>['kind'], from: number, to: number) {
  const { rows, cut } = await readCapped(ctx, ctx.db.query('commissionGaps').withIndex('by_kind_and_paidAt', q => q.eq('kind', kind).gte('paidAt', from).lt('paidAt', to)), LISTED);
  return { lines: rows.map(({ orderId, lineId, name, amount, receiptNumber }) => ({ orderId, lineId, name, amount, receiptNumber })), more: cut };
}

export async function commissionAlerts(ctx: QueryCtx, month: string) {
  const { from, to } = monthWindow(month);
  const [summary, health] = await Promise.all([monthCommission(ctx, month), reportHealth(ctx, 'missingSeller', true)]);
  const none = { lines: [], more: false };
  const [sellers, therapists] = health.ready ? await Promise.all([missing(ctx, 'seller', from, to), missing(ctx, 'therapist', from, to)]) : [none, none];
  const unassigned = summary.noCommission.filter(([, base]) => base > 0);
  const noCommission = await Promise.all(unassigned.slice(0, 50).map(async ([staffId, base]) =>
    ({ staffId, name: (await ctx.db.get(staffId))?.name ?? 'Former staff', base })));
  return { enabled: true as const, missingSeller: sellers.lines, moreSellers: sellers.more, missingTherapist: therapists.lines, moreTherapists: therapists.more, health,
    noCommission, rateNone: summary.rateNone, partial: summary.partial || unassigned.length > 50 };
}
