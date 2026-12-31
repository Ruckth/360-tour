import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { internalMutation, staffMutation, staffQuery, type StaffActor } from '../../auth/model';
import { flags } from '../../lib/env';
import { readRangeWithinBudget } from '../../lib/readBudget';
import { orderSellingBranch } from '../../shared/branchTypes';
import { monthOf } from '../../shared/calendar';
import { isIsoDate } from '../../shared/dates';
import { refuse } from '../../shared/refuse';
import { commissionReason, validShares } from '../../shared/staffPay/commission';
import { saleTypeOfLine } from '../../shared/staffPay/lines';
import { lineDates } from '../../shared/staffPay/mine';
import { rateProblem, rateValidator, saleTypeValidator } from '../../shared/staffPay/programme';
import { DAY_MS, resortTodayIso } from '../../shared/time';
import { requirePayOn } from '../private/pay/access';
import { noteCounting } from '../private/pay/counting';
import { billCommission, commissionAlerts, visitBill } from '../private/pay/commissionViews';
import {
  linkedVisit, orderRows, personEntries, postingMonth, reconcileSource, scheduleCommission, scheduleOrderCommission,
  sourceEntries, sourceRule, targetsFor, visitSource,
} from '../private/pay/ledger';

const event = { eventAt: v.number(), reason: commissionReason, actor: v.optional(v.string()) };
export const reconcile = internalMutation({
  args: { sourceKey: v.string(), ...event },
  returns: v.null(),
  handler: async (ctx, args) => {
    await reconcileSource(ctx, args);
    return null;
  },
});

export const reconcileOrder = internalMutation({
  args: { orderId: v.id('orders'), ...event },
  returns: v.null(),
  handler: async (ctx, { orderId, eventAt, reason, actor }) => {
    if (!flags.staffPay()) return null;
    // Give each source its own transaction budget, including a walk-in later linked to a visit.
    for (const line of await orderRows(ctx, orderId)) {
      if (saleTypeOfLine(line)) await scheduleCommission(ctx, 'line:' + line._id, eventAt, reason, actor);
    }
    return null;
  },
});

const SWEEP_PHASES = [
  'orders',
  'orderRefunds',
  'ordersVoided',
  'appointmentsPaid',
  'appointmentsRefunded',
  'appointmentRefunds',
  'appointmentsRestored',
  'sessionUses',
] as const;
const sweepPhaseValidator = v.union(...SWEEP_PHASES.map(phase => v.literal(phase)));

export const sweep = internalMutation({
  args: {
    phase: sweepPhaseValidator,
    cursor: v.union(v.string(), v.null()), since: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { phase, cursor, since }) => {
    if (!flags.staffPay()) return null;
    const now = Date.now();
    const start = since || now - 2 * DAY_MS;
    const opts = { cursor, numItems: 100 };
    const next = async (page: { isDone: boolean; continueCursor: string }) => {
      const idx = SWEEP_PHASES.indexOf(phase);
      if (page.isDone && idx === SWEEP_PHASES.length - 1) return;
      await ctx.scheduler.runAfter(0, internal.services.pay.commission.sweep, {
        phase: page.isDone ? SWEEP_PHASES[idx + 1]! : phase,
        cursor: page.isDone ? null : page.continueCursor, since: start,
      });
    };
    if (phase === 'orders') {
      if (cursor === null) await noteCounting(ctx, start, now);
      const page = await ctx.db.query('orders').withIndex('by_paymentEffectiveAt', q => q.gte('paymentEffectiveAt', start)).paginate(opts);
      for (const order of page.page) {
        const reason = order.status === 'void' ? 'void' : 'resync';
        await scheduleOrderCommission(ctx, order._id, order.voidedAt ?? order.paymentEffectiveAt ?? now, reason);
      }
      await next(page);
    } else if (phase === 'orderRefunds') {
      const startDay = resortTodayIso(start);
      const page = await ctx.db.query('orderRefunds').withIndex('by_businessDate', q => q.gte('businessDate', startDay)).paginate(opts);
      const seen = new Set<string>();
      for (const refund of page.page) {
        if (refund.createdAt < start || seen.has(refund.lineId)) continue;
        seen.add(refund.lineId);
        await scheduleCommission(ctx, 'line:' + refund.lineId, refund.createdAt, 'refund');
      }
      await next(page);
    } else if (phase === 'ordersVoided') {
      const page = await ctx.db.query('orders')
        .withIndex('by_hasItems_and_status_and_updatedAt', q => q.eq('hasItems', true).eq('status', 'void').gte('updatedAt', start))
        .paginate(opts);
      for (const order of page.page) {
        await scheduleOrderCommission(ctx, order._id, order.voidedAt ?? order.updatedAt ?? now, 'void');
      }
      await next(page);
    } else if (phase === 'appointmentsPaid') {
      const page = await ctx.db.query('appointments').withIndex('by_paidAt', q => q.gte('paidAt', start)).paginate(opts);
      for (const visit of page.page) {
        const reason = visit.paymentStatus === 'unpaid' ? 'void' : 'resync';
        await scheduleCommission(ctx, 'appointment:' + visit._id, visit.refundedAt ?? visit.cancelledAt ?? visit.paidAt ?? now, reason);
      }
      await next(page);
    } else if (phase === 'appointmentsRefunded') {
      const page = await ctx.db.query('appointments').withIndex('by_refundedAt', q => q.gte('refundedAt', start)).paginate(opts);
      for (const visit of page.page) {
        await scheduleCommission(ctx, 'appointment:' + visit._id, visit.refundedAt ?? now, 'refund');
      }
      await next(page);
    } else if (phase === 'appointmentRefunds') {
      const page = await ctx.db.query('appointmentRefunds').withIndex('by_recordedAt', q => q.gte('recordedAt', start)).paginate(opts);
      const seen = new Set<string>();
      for (const refund of page.page) {
        if (seen.has(refund.appointmentId)) continue;
        seen.add(refund.appointmentId);
        await scheduleCommission(ctx, 'appointment:' + refund.appointmentId, refund.effectiveAt, 'refund');
      }
      await next(page);
    } else if (phase === 'appointmentsRestored') {
      const page = await ctx.db.query('appointments').withIndex('by_restoredCoverageAt', q => q.gte('restoredCoverageAt', start)).paginate(opts);
      for (const visit of page.page) {
        await scheduleCommission(ctx, 'appointment:' + visit._id, visit.restoredCoverageAt ?? now, 'refund');
      }
      await next(page);
    } else {
      const page = await ctx.db.query('sessionUses').withIndex('by_kind_and_createdAt', q => q.eq('kind', 'use').gte('createdAt', start)).paginate(opts);
      for (const use of page.page) {
        if (use.activeAppointmentId) {
          await scheduleCommission(ctx, 'appointment:' + use.activeAppointmentId, use.createdAt, 'resync');
        }
      }
      await next(page);
    }
    return null;
  },
});

async function readableOrder(ctx: QueryCtx, actor: StaffActor, id: Id<'orders'>) {
  const order = await ctx.db.get(id);
  const branch = orderSellingBranch(order);
  if (!order || (branch && !actor.companyScope && !actor.branchIds.includes(branch))) refuse('ORDER_NOT_FOUND', 'Order not found.');
  return order;
}

async function readableVisit(ctx: QueryCtx, actor: StaffActor, id: Id<'appointments'>) {
  const visit = await ctx.db.get(id);
  if (!visit) refuse('NOT_FOUND', 'Appointment not found.');
  if (!actor.companyScope) {
    const links = await readRangeWithinBudget(ctx, ctx.db.query('orderLineLinks').withIndex('by_appointmentId_and_status', q => q.eq('appointmentId', id).eq('status', 'active')));
    const lines = await readRangeWithinBudget(ctx, ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', id)));
    for (const orderId of new Set([...links, ...lines].map(l => l.orderId))) await readableOrder(ctx, actor, orderId);
  }
  return visit;
}

export const forOrder = staffQuery({
  capability: 'approve', args: { orderId: v.id('orders') },
  handler: async (ctx, { orderId }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    const order = await readableOrder(ctx, ctx.staff, orderId);
    return billCommission(ctx, order, ctx.staff.tokenIdentifier);
  },
});

async function activeStaff(ctx: QueryCtx, id: Id<'staff'>) {
  if ((await ctx.db.get(id))?.status !== 'active') refuse('STAFF_NOT_ACTIVE', 'Choose an active staff member.');
}

export const previewStaffChange = staffQuery({
  capability: 'approve', args: { appointmentId: v.id('appointments'), staffId: v.id('staff') },
  handler: async (ctx, { appointmentId, staffId }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    const visit = await readableVisit(ctx, ctx.staff, appointmentId);
    await activeStaff(ctx, staffId);
    const key = 'appointment:' + appointmentId;
    const source = await visitSource(ctx, visit);
    const entries = await sourceEntries(ctx, key);
    const rule = await sourceRule(ctx, key);
    const splitCleared = Boolean(rule?.shares?.length);
    const nextRule = rule ? { ...rule, shares: undefined } : null;
    const targets = source ? await targetsFor(ctx, { ...source, staffId }, nextRule, entries) : [];
    const fromAmount = splitCleared
      ? entries.reduce((n, e) => n + e.amount, 0)
      : entries.reduce((n, e) => n + (e.staffId === visit.staffId ? e.amount : 0), 0);
    // eslint-disable-next-line convex-queries/no-clock -- pay: the month a visit without a bill would count in
    const at = entries[0]?.paidAt ?? source?.paidAt ?? Date.now();
    return { enabled: true as const,
      from: entries.length ? { staffId: visit.staffId, amount: fromAmount } : null,
      to: { staffId, amount: targets.find(t => t.staffId === staffId)?.amount ?? 0 },
      splitCleared,
      // The bill's own month: when it is closed, `month` names the open month the change counts in instead.
      paidMonth: monthOf(resortTodayIso(at)),
      ...await postingMonth(ctx, at) };
  },
});

const edit = { sourceKey: v.string(), reason: v.string(), expectedRevision: v.number() };
async function setRule(ctx: MutationCtx, actor: StaffActor, args: { sourceKey: string; reason: string; expectedRevision: number },
  patch: Pick<Doc<'commissionSourceRules'>, 'override' | 'shares'>, action: 'override' | 'split') {
  const { sourceKey } = args;
  const reason = args.reason.trim();
  if (!reason || reason.length > 300) refuse('INVALID_REASON', 'Give a reason of 1–300 characters.');
  const [kind, raw, ...extra] = sourceKey.split(':');
  if (!raw || extra.length) refuse('INVALID_SOURCE', 'Choose a sale or appointment.');
  let paid = false;
  if (kind === 'line') {
    const id = ctx.db.normalizeId('orderLines', raw);
    const line = id && await ctx.db.get(id);
    if (!line || id !== raw || !saleTypeOfLine(line) || await linkedVisit(ctx, line))
      refuse('INVALID_SOURCE', 'Choose a sold item or a walk-in service.');
    if (action === 'split' && line.kind !== 'service') refuse('INVALID_SPLIT', 'Only services can be split.');
    const order = await readableOrder(ctx, actor, line.orderId);
    if (order.status !== 'draft' && order.status !== 'paid') refuse('INVALID_SOURCE', 'Choose a draft or paid bill.');
    paid = order.status === 'paid';
  } else if (kind === 'appointment' && action === 'split') {
    const id = ctx.db.normalizeId('appointments', raw);
    if (!id || id !== raw) refuse('INVALID_SOURCE', 'Choose an appointment.');
    const visit = await readableVisit(ctx, actor, id);
    paid = visit.paymentStatus !== 'unpaid';
  } else refuse('INVALID_SOURCE', 'Choose a sold line for an override or a service for a split.');
  const before = await sourceRule(ctx, sourceKey);
  if ((before?.revision ?? 0) !== args.expectedRevision) refuse('STALE_COMMISSION', 'Commission changed. Review it and try again.');
  const now = Date.now();
  const revision = args.expectedRevision + 1;
  const change = { ...patch, reason, revision, updatedAt: now, updatedBy: actor.email };
  if (before) await ctx.db.patch(before._id, change);
  else await ctx.db.insert('commissionSourceRules', { sourceKey, ...change });
  await appendRecordHistory(ctx, { entityType: 'commissionSource', entityId: sourceKey, actor: actor.email, reason,
    kind: action, before: before ?? undefined, after: { ...before, ...change } });
  if (paid) await scheduleCommission(ctx, sourceKey, now, action, actor.email);
  return { revision };
}

export const setOverride = staffMutation({
  capability: 'approve', args: { ...edit, override: v.union(rateValidator, v.null()) },
  handler: async (ctx, args) => {
    requirePayOn();
    const problem = args.override && rateProblem(args.override, 'Commission');
    if (problem) refuse('INVALID_RATE', problem);
    return setRule(ctx, ctx.staff, args, { override: args.override ?? undefined }, 'override');
  },
});

export const setShares = staffMutation({
  capability: 'approve', args: { ...edit, shares: v.union(v.array(v.object({ staffId: v.id('staff'), bps: v.number() })), v.null()) },
  handler: async (ctx, args) => {
    requirePayOn();
    if (args.shares) {
      if (!validShares(args.shares)) refuse('INVALID_SPLIT', 'Choose 2–4 different people, each at least 5%, adding up to 100%.');
      for (const share of args.shares) await activeStaff(ctx, share.staffId);
    }
    return setRule(ctx, ctx.staff, args, { shares: args.shares ?? undefined }, 'split');
  },
});

function checkMonth(month: string) {
  if (!isIsoDate(month + '-01')) refuse('INVALID_MONTH', 'Choose a month.');
}

export const alerts = staffQuery({
  capability: 'manageTeam', args: { month: v.string() },
  handler: async (ctx, { month }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    checkMonth(month);
    return commissionAlerts(ctx, month);
  },
});

export const personLines = staffQuery({
  capability: 'manageTeam', args: { staffId: v.id('staff'), month: v.string(), saleType: v.optional(saleTypeValidator) },
  handler: async (ctx, args) => {
    if (!flags.staffPay()) return { enabled: false as const };
    checkMonth(args.month);
    const { rows, partial } = await personEntries(ctx, args.staffId, args.month, args.saleType);
    // A visit's lines carry no order: name the bill that sold it, read once per visit.
    const bills = new Map<Id<'appointments'>, ReturnType<typeof visitBill>>();
    const billOf = (id: Id<'appointments'>) => {
      const bill = bills.get(id) ?? visitBill(ctx, id);
      bills.set(id, bill);
      return bill;
    };
    const lines = await Promise.all(rows.map(async entry => {
      const order = entry.orderId ? await ctx.db.get(entry.orderId) : entry.appointmentId ? await billOf(entry.appointmentId) : null;
      const visit = entry.appointmentId ? await ctx.db.get(entry.appointmentId) : null;
      return { ...entry, day: resortTodayIso(entry.eventAt), ...lineDates({ ...entry, start: visit?.start }),
        orderId: entry.orderId ?? order?._id,
        receiptNumber: order?.receiptNumber,
        confirmationCode: visit?.confirmationCode };
    }));
    return { enabled: true as const, lines, partial };
  },
});
