import { readCapped } from './metrics';
import type { Doc, Id } from '../../../_generated/dataModel';
import type { QueryCtx, MutationCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import { flags } from '../../../lib/env';
import { readRangeWithinBudget } from '../../../lib/readBudget';
import { monthOf } from '../../../shared/calendar';
import { apportionMoney } from '../../../shared/commerce/allocation';
import { resortTodayIso } from '../../../shared/time';
import { amountFor, appointmentTarget, deltas, lineTarget, placeMonth, unitsRounded, type CommissionReason } from '../../../shared/staffPay/commission';
import { saleTypeOfLine } from '../../../shared/staffPay/lines';
import { monthWindow } from '../../../shared/staffPay/metrics';
import type { SaleType } from '../../../shared/staffPay/programme';
import { resolveRate } from '../../../shared/staffPay/rates';
import { payPlanAt } from './plans';
import { payProgrammeAt } from './programme';

type Entry = Doc<'commissionEntries'>;
type Line = Doc<'orderLines'>;
type Order = Doc<'orders'>;
type Job = { sourceKey: string; eventAt: number; reason: CommissionReason; actor?: string };
type Source = Pick<Entry, 'label' | 'saleType' | 'paidAt' | 'orderId' | 'lineId' | 'appointmentId'> &
  ReturnType<typeof lineTarget> & { staffId?: Id<'staff'>; itemId?: string; categoryId?: string };

export async function scheduleCommission(ctx: MutationCtx, sourceKey: string, eventAt: number, reason: CommissionReason, actor?: string) {
  if (!flags.staffPay()) return;
  await ctx.scheduler.runAfter(0, internal.services.pay.commission.reconcile, { sourceKey, eventAt, reason, actor });
}

export async function scheduleOrderCommission(
  ctx: MutationCtx,
  orderId: Id<'orders'>,
  eventAt: number,
  reason: CommissionReason,
  actor?: string,
  lineId?: Id<'orderLines'>,
) {
  if (!flags.staffPay()) return;
  if (lineId) {
    await scheduleCommission(ctx, 'line:' + lineId, eventAt, reason, actor);
    return;
  }
  await ctx.scheduler.runAfter(0, internal.services.pay.commission.reconcileOrder, { orderId, eventAt, reason, actor });
}

export function sourceEntries(ctx: Pick<QueryCtx, 'db'>, key: string) {
  return readRangeWithinBudget(ctx, ctx.db.query('commissionEntries').withIndex('by_sourceKey', q => q.eq('sourceKey', key)));
}

export function sourceRule(ctx: QueryCtx, key: string) {
  return ctx.db.query('commissionSourceRules').withIndex('by_sourceKey', q => q.eq('sourceKey', key)).unique();
}

export function orderRows(ctx: QueryCtx, orderId: Id<'orders'>) {
  return readRangeWithinBudget(ctx, ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)));
}

export async function linkedVisit(ctx: QueryCtx, line: Line) {
  if (line.appointmentId || line.kind !== 'service') return line.appointmentId;
  const link = await ctx.db.query('orderLineLinks').withIndex('by_lineId_and_status', q => q.eq('lineId', line._id).eq('status', 'active')).unique();
  return link?.appointmentId;
}

export async function visitSource(ctx: QueryCtx, visit: Doc<'appointments'>): Promise<Source | null> {
  const use = visit.coverage ? await ctx.db.get(visit.coverage.useId) : null;
  const amounts = appointmentTarget(visit, use?.activeAppointmentId === visit._id ? use : null);
  if (!amounts) return null;
  return { ...amounts, staffId: visit.staffId, appointmentId: visit._id, label: visit.serviceNameSnapshot,
    itemId: visit.serviceId, categoryId: (await ctx.db.get(visit.serviceId))?.category };
}

export async function lineSource(ctx: QueryCtx, order: Order, line: Line, draft?: { now: number; sellerId?: Id<'staff'>; packageVatBase?: number }): Promise<Source | null> {
  const saleType = saleTypeOfLine(line);
  const paidAt = draft?.now ?? order.paymentEffectiveAt ?? order.paidAt;
  if (!saleType || paidAt === undefined || (!draft && order.status !== 'paid') || await linkedVisit(ctx, line)) return null;
  let itemId: string | undefined;
  let categoryId: string | undefined;
  let productExempt = false;
  if (line.variantId) {
    const variant = await ctx.db.get(line.variantId);
    const product = variant ? await ctx.db.get(variant.productId) : null;
    itemId = variant?.productId;
    categoryId = product?.categoryId;
    productExempt = product?.vatProfile === 'exempt';
  } else if (line.packageVersionId) itemId = (await ctx.db.get(line.packageVersionId))?.packageId;
  else if (line.serviceId) {
    itemId = line.serviceId;
    categoryId = (await ctx.db.get(line.serviceId))?.category;
  } else itemId = line.membershipPlanId ?? line.stayAddOnId ?? (line.kind === 'voucher' ? 'credit' : undefined);
  const refunds = draft ? [] : await readRangeWithinBudget(ctx, ctx.db.query('orderRefunds').withIndex('by_lineId', q => q.eq('lineId', line._id)));
  const target = lineTarget(line, refunds.reduce((sum, r) => sum + r.amount, 0), draft ? { exempt: productExempt, packageVatBase: draft.packageVatBase } : undefined);
  if (!target.units) return null;
  return { ...target, orderId: order._id, lineId: line._id, saleType, label: line.name, paidAt,
    staffId: saleType === 'service' ? line.staffId : line.sellerId ?? draft?.sellerId, itemId, categoryId };
}

async function loadSource(ctx: QueryCtx, key: string) {
  const [kind, raw, ...extra] = key.split(':');
  if (!raw || extra.length) return null;
  if (kind === 'appointment') {
    const id = ctx.db.normalizeId('appointments', raw);
    if (!id || id !== raw) return null;
    const visit = await ctx.db.get(id);
    return visit && visitSource(ctx, visit);
  }
  const id = kind === 'line' && ctx.db.normalizeId('orderLines', raw);
  if (!id || id !== raw) return null;
  const line = await ctx.db.get(id);
  const order = line && await ctx.db.get(line.orderId);
  return line && order && lineSource(ctx, order, line);
}

/** Entries belonging to the current (unreversed) lifecycle of `saleType`. */
function activeTypeEntries(existing: readonly Entry[], saleType: SaleType) {
  const same = existing.filter(e => e.saleType === saleType);
  let base = 0, amount = 0, units = 0, start = 0;
  for (let i = 0; i < same.length; i++) {
    base += same[i].base;
    amount += same[i].amount;
    units = unitsRounded(units + same[i].units);
    if (base === 0 && amount === 0 && Math.abs(units) <= 1e-8) start = i + 1;
  }
  return same.slice(start);
}

async function planRate(ctx: QueryCtx, source: Source, staffId: Id<'staff'>) {
  const { version, programme } = await payProgrammeAt(ctx, source.paidAt);
  const { groupId } = await payPlanAt(ctx, staffId, resortTodayIso(source.paidAt), programme);
  const { rate, scope } = resolveRate(programme, groupId, source.saleType, source);
  return { programmeVersion: version, groupId, planRate: rate, planScope: scope === 'override' ? 'group' as const : scope };
}

export async function targetsFor(ctx: QueryCtx, source: Source, rule: Doc<'commissionSourceRules'> | null, existing: Entry[]) {
  const shares = rule?.shares ?? (source.staffId ? [{ staffId: source.staffId, bps: 10000 }] : []);
  if (!shares.length) return [];
  const active = activeTypeEntries(existing, source.saleType);
  const firstBatchBase = active.length
    ? active.filter(e => e.eventAt === active[0].eventAt && e.reason === active[0].reason).reduce((sum, e) => sum + e.base, 0)
    : 0;
  const originalBase = Math.max(source.originalBase, firstBatchBase);
  const bases = apportionMoney(source.base, shares.map(s => s.bps));
  const targets = [];
  for (const [index, { staffId, bps }] of shares.entries()) {
    const first = active.find(e => e.staffId === staffId);
    const { planRate: frozen, planScope, groupId, programmeVersion } = first ?? await planRate(ctx, source, staffId);
    const rate = rule?.override ?? frozen;
    const rateScope = rule?.override ? 'override' as const : planScope;
    const base = bases[index];
    const amount = amountFor(rate, source.base, source.qty, bps, originalBase, base);
    targets.push({ staffId, saleType: source.saleType, base, amount, units: source.units * bps / 10000, shareBps: bps,
      rate, rateScope, groupId, programmeVersion, planRate: frozen, planScope });
  }
  return targets;
}

export async function postingMonth(ctx: QueryCtx, at: number) {
  const intended = monthOf(resortTodayIso(at));
  const row = await ctx.db.query('payMonths').withIndex('by_month', q => q.eq('month', intended)).unique();
  return { month: placeMonth(intended, row?.status, monthOf(resortTodayIso())), monthClosed: !!row && row.status !== 'open' };
}

/** Recompute the entire source inside one transaction. A repeated job with the same state has no deltas. */
export async function reconcileSource(ctx: MutationCtx, job: Job) {
  if (!flags.staffPay()) return;
  const { sourceKey, eventAt, reason } = job;
  const existing = await sourceEntries(ctx, sourceKey);
  if (!existing.length && (reason === 'refund' || reason === 'void')) return;
  const source = await loadSource(ctx, sourceKey);
  const targets = source ? await targetsFor(ctx, source, await sourceRule(ctx, sourceKey), existing) : [];
  const changes = deltas(existing, targets);
  if (!changes.length) return;
  const active = source ? activeTypeEntries(existing, source.saleType) : [];
  const paidAt = active[0]?.paidAt ?? source?.paidAt ?? existing[existing.length - 1]!.paidAt;
  const usePayment = ['staff_change', 'seller_change', 'override', 'split'].includes(reason);
  const { month } = await postingMonth(ctx, usePayment ? paidAt : eventAt);
  for (const change of changes) {
    const saleType = change.saleType ?? source!.saleType;
    const matching = existing.filter(e => e.staffId === change.staffId && e.saleType === saleType);
    const firstPrior = matching[0];
    const lastPrior = matching[matching.length - 1];
    const target = targets.find(t => t.staffId === change.staffId && t.saleType === saleType);
    const meta = source && source.saleType === saleType ? source : lastPrior!;
    const { label, orderId, lineId, appointmentId } = meta;
    const { planRate: frozen, planScope, groupId, programmeVersion } = target ?? firstPrior!;
    const { rate, rateScope, shareBps } = target ?? lastPrior!;
    await ctx.db.insert('commissionEntries', { ...job, staffId: change.staffId, base: change.base, units: change.units, amount: change.amount,
      month, paidAt, label, orderId, lineId, appointmentId, saleType, rate, rateScope, planRate: frozen, planScope,
      groupId, programmeVersion, shareBps, createdAt: Date.now() });
  }
}

export async function personEntries(ctx: QueryCtx, staffId: Id<'staff'>, month: string, saleType?: SaleType) {
  const rows = await ctx.db.query('commissionEntries').withIndex('by_staffId_and_month_and_saleType', q => {
    const person = q.eq('staffId', staffId).eq('month', month);
    return saleType ? person.eq('saleType', saleType) : person;
  }).order('desc').take(201);
  return { rows: rows.slice(0, 200), partial: rows.length > 200 };
}

/** A month's commission by person and sale type; `earlier`: what of it corrects bills paid in earlier months, by that month. */
export async function monthCommission(ctx: QueryCtx, month: string) {
  const { rows, cut } = await readCapped(ctx, ctx.db.query('commissionEntries').withIndex('by_month_and_staffId', q => q.eq('month', month)), 10000);
  const noCommission = new Map<Id<'staff'>, number>();
  const sources = new Map<string, { base: number; groupId: string; rate: Entry['rate'] }>();
  const sums = new Map<string, Pick<Entry, 'staffId' | 'saleType' | 'amount' | 'base'>>();
  const earlier = new Map<string, { staffId: Id<'staff'>; month: string; amount: number }>();
  const { from } = monthWindow(month);
  for (const { sourceKey, staffId, saleType, amount, base, groupId, rate, paidAt } of rows) {
    if (paidAt < from && amount) {
      const paidIn = monthOf(resortTodayIso(paidAt)), key = `${staffId}\0${paidIn}`;
      earlier.set(key, { staffId, month: paidIn, amount: (earlier.get(key)?.amount ?? 0) + amount });
    }
    if (groupId === 'none') noCommission.set(staffId, (noCommission.get(staffId) ?? 0) + base);
    const srcKey = `${sourceKey}\0${staffId}\0${saleType}`;
    const prev = sources.get(srcKey);
    sources.set(srcKey, { base: (prev?.base ?? 0) + base, groupId, rate });
    const key = staffId + ':' + saleType;
    const total = sums.get(key) ?? { staffId, saleType, amount: 0, base: 0 };
    total.amount += amount;
    total.base += base;
    sums.set(key, total);
  }
  let rateNone = 0;
  for (const state of sources.values()) {
    if (state.groupId !== 'none' && state.base > 0 && state.rate.kind === 'none') rateNone++;
  }
  return { totals: [...sums.values()], earlier: [...earlier.values()].filter(row => row.amount), partial: cut, noCommission: [...noCommission], rateNone };
}
