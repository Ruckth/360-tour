import { flags } from '../../lib/env';
import { sourceEntries } from './pay/ledger';
import { mergeEligibility, periodCustomerHistory } from './profitHistory';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { ReadBudgetExceeded, readBudget, readRangeWithinBudget } from '../../lib/readBudget';
import { packageTimeline } from './profitPackages';
import { includedServiceVat, revenueRemaining } from '../../shared/serviceVat';
import { profitReceiptReader } from '../../pos/model';
import type { CustomerHistory, DirectCosts, ProfitLine } from '../../shared/profitability';
import { resortTodayIso } from '../../shared/time';
import { refuse } from '../../shared/refuse';

type Visit = Doc<'appointments'>;
const zeroCosts = { staff: 0, materials: 0, tools: 0 };

/** Keep dense or mature scopes out of the synchronous source build before it does per-row work. */
export async function needsPagedProfitSource(ctx: QueryCtx, end: number) {
  const budget = readBudget(ctx);
  if (!budget.range()) throw new ReadBudgetExceeded();
  const probe = await ctx.db.query('appointments')
    .withIndex('by_status_and_end', (q) => q.eq('status', 'completed').lt('end', end))
    .take(1_001);
  for (const visit of probe) if (!budget.document(visit)) throw new ReadBudgetExceeded();
  return probe.length === 1_001;
}

// Share single gets and index ranges across the period and the histories of its active customers.
export async function profitVisits(ctx: QueryCtx, start: number, end: number) {
  const budget = readBudget(ctx);
  const get = budgetedGet(ctx);
  async function lateCollections() {
    if (!budget.range()) throw new ReadBudgetExceeded();
    const probe = await ctx.db.query('appointments').withIndex('by_status_and_end', (q) =>
      q.eq('status', 'completed').lt('end', start),
    ).take(1_001);
    for (const visit of probe) if (!budget.document(visit)) throw new ReadBudgetExceeded();
    if (probe.length < 1_001)
      return probe.filter((visit) => visit.paidAt !== undefined && visit.paidAt >= start && visit.paidAt < end);
    const paidInPeriod = await readRangeWithinBudget(
      ctx, ctx.db.query('appointments').withIndex('by_paidAt', (q) => q.gte('paidAt', start).lt('paidAt', end)),
    );
    return paidInPeriod.filter((visit) => visit.end < start);
  }
  const visits = new Map<Id<'appointments'>, Visit>();
  const [delivered, adjustments, refundedVisits, restores, collections, completedReturns, redemptions] =
    await Promise.all([
      readRangeWithinBudget(
        ctx,
        ctx.db
          .query('appointments')
          .withIndex('by_status_and_end', (q) => q.eq('status', 'completed').gte('end', start).lt('end', end)),
      ),
      readRangeWithinBudget(
        ctx,
        ctx.db
          .query('appointmentRefunds')
          .withIndex('by_effectiveAt', (q) => q.gte('effectiveAt', start).lt('effectiveAt', end)),
      ),
      readRangeWithinBudget(
        ctx,
        ctx.db
          .query('appointments')
          .withIndex('by_refundedAt', (q) => q.gte('refundedAt', start).lt('refundedAt', end)),
      ),
      readRangeWithinBudget(
        ctx,
        ctx.db
          .query('appointments')
          .withIndex('by_restoredCoverageAt', (q) =>
            q.gte('restoredCoverageAt', start).lt('restoredCoverageAt', end),
          ),
      ),
      lateCollections(),
      readRangeWithinBudget(
        ctx,
        ctx.db
          .query('orderReturns')
          .withIndex('by_completedAt', (q) => q.gte('completedAt', start).lt('completedAt', end)),
      ),
      readRangeWithinBudget(
        ctx,
        ctx.db
          .query('sessionUses')
          .withIndex('by_kind_and_createdAt', (q) =>
            q.eq('kind', 'use').gte('createdAt', start).lt('createdAt', end),
          ),
      ),
    ]);
  for (const visit of restores) if (visit.status === 'completed' && visit.end < end) visits.set(visit._id, visit);
  for (const visit of [...delivered, ...collections])
    if (visit.status === 'completed' && visit.end < end) visits.set(visit._id, visit);
  const adjustmentVisitIds = new Set([
    ...completedReturns.flatMap((r) => (r.visitReturns ?? []).filter((v) => v.restore).map((v) => v.appointmentId)),
  ]);
  for (const use of redemptions) {
    const id = use.activeAppointmentId ?? (use.lineId ? (await get(use.lineId))?.appointmentId : undefined);
    if (id) adjustmentVisitIds.add(id);
  }
  for (const id of adjustmentVisitIds) {
    if (visits.has(id)) continue;
    const visit = await get(id);
    if (visit?.status === 'completed' && visit.end < end) visits.set(id, visit);
  }
  for (const visit of refundedVisits)
    if (visit.status === 'completed' && visit.end < end) visits.set(visit._id, visit);
  for (const refund of adjustments) {
    if (visits.has(refund.appointmentId)) continue;
    const visit = await get(refund.appointmentId);
    if (visit && visit.status === 'completed' && visit.end < end) visits.set(visit._id, visit);
  }

  return projectVisitFinance(ctx, start, end, visits);
}

/** Read one disjoint slice of completed visits and project its period evidence and history contributions. */
export async function profitVisitPage(
  ctx: QueryCtx,
  start: number,
  end: number,
  cursor: string | null,
  scan: { from?: number; to: number } = { to: end },
) {
  const budget = readBudget(ctx);
  if (!budget.range()) throw new ReadBudgetExceeded();
  const { page, isDone, continueCursor } = await ctx.db
    .query('appointments')
    .withIndex('by_status_and_end', (q) => {
      const completed = q.eq('status', 'completed');
      return scan.from === undefined ? completed.lt('end', scan.to) : completed.gte('end', scan.from).lt('end', scan.to);
    })
    .paginate({ cursor, numItems: 64, maximumRowsRead: 128, maximumBytesRead: 4 * 1024 * 1024 });
  if (!isDone && (!page.length || continueCursor === cursor)) throw new ReadBudgetExceeded();
  const visits = new Map<Id<'appointments'>, Visit>();
  for (const visit of page) {
    if (!budget.document(visit)) throw new ReadBudgetExceeded();
    visits.set(visit._id, visit);
  }
  return { ...await projectVisitFinance(ctx, start, end, visits, true), cursor: isDone ? null : continueCursor };
}

/**
 * One completed visit's recognized service revenue before VAT over its whole life, by the profit
 * report's rules (projectVisitFinance): the package use or the paid price net of its tax, later
 * package events, and refunds as they reverse revenue and tax (a full refund leaves 0, while the
 * service was still delivered). Null for a visit never paid and with no package use: it recognizes
 * nothing. Reads count against the invocation's read budget.
 */
export async function visitRecognizedRevenue(ctx: QueryCtx, visit: Visit) {
  const receipt = profitReceiptReader(ctx);
  const timeline = await packageTimeline(ctx, visit, receipt);
  if (!timeline && (visit.amountPaid <= 0 || (visit.rangeOffer && (!visit.rangeFinal || visit.paymentStatus === 'unpaid')))) return null;
  const tax = (await receipt.visitTax(visit)) ?? includedServiceVat(visit.price);
  let revenue = (timeline?.earned ?? visit.price - tax) + (timeline?.events ?? []).reduce((sum, event) => sum + event.revenue, 0);
  if (visit.amountRefunded <= 0) return revenue;
  for (const event of await visitRefundRevenue(ctx, visit, tax)) revenue += event.revenue;
  return revenue;
}

async function visitRefundRevenue(ctx: QueryCtx, visit: Visit, tax: number) {
  const refunds = await readRangeWithinBudget(ctx, ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', (q) => q.eq('appointmentId', visit._id)));
  const events = refunds.filter(row => row.status !== 'pending').map(row => ({
    id: String(row._id), at: row.effectiveAt, amount: row.amount,
  }));
  // Pending provider refunds already reserve money in the appointment rollup.
  const unitemized = visit.amountRefunded - refunds.reduce((sum, row) => sum + row.amount, 0);
  if (unitemized > 0) events.push({ id: 'unitemized-refund-' + visit._id, at: visit.refundedAt ?? visit.end, amount: unitemized });
  events.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  // Money collected above the final price is refundable surplus, outside earned revenue and VAT.
  let balance = visit.rangeFinal ? Math.max(visit.price, visit.amountPaid) : visit.price;
  const remaining = (value: number) => revenueRemaining(
    visit.rangeFinal ? Math.max(0, Math.min(visit.price, value)) : value,
    visit.price,
    tax,
  );
  return events.map(event => {
    const revenue = remaining(balance - event.amount) - remaining(balance);
    balance -= event.amount;
    return { ...event, revenue };
  });
}

function budgetedGet(ctx: QueryCtx) {
  const budget = readBudget(ctx);
  return async function get<
    T extends
      | 'appointments'
      | 'sessionUses'
      | 'sessionGrants'
      | 'orderLines'
      | 'customers'
      | 'serviceCostSchedules',
  >(id: Id<T>) {
    if (!budget.range()) throw new ReadBudgetExceeded();
    const doc = await ctx.db.get(id);
    if (doc && !budget.document(doc)) throw new ReadBudgetExceeded();
    return doc;
  };
}

async function projectVisitFinance(
  ctx: QueryCtx,
  start: number,
  end: number,
  visits: Map<Id<'appointments'>, Visit>,
  partialHistory = false,
) {
  const budget = readBudget(ctx);
  const get = budgetedGet(ctx);
  const receipt = profitReceiptReader(ctx);
  const people = new Map<Id<'customers'>, Doc<'customers'>>();
  async function person(id: Id<'customers'>) {
    const cached = people.get(id);
    if (cached) return cached;
    const doc = await get(id);
    if (!doc) refuse('refused', 'A linked attendee is missing. Review the customer record.');
    people.set(id, doc);
    return doc;
  }
  const attendees = new Set<Id<'customers'>>();
  for (const visit of visits.values()) {
    const attendee = visit.attendeeId ?? visit.reportCustomerId;
    if (attendee && visit.currency === 'THB') attendees.add(attendee);
  }
  // For large cohorts, replace thousands of single gets with one bounded scan.
  // The remaining IDs still use exact gets so a partial probe cannot omit an attendee.
  if (attendees.size >= 256) {
    if (!budget.range()) throw new ReadBudgetExceeded();
    const candidates = await ctx.db.query('customers').take(Math.min(4_000, attendees.size * 2));
    for (const customer of candidates) {
      if (!budget.document(customer)) throw new ReadBudgetExceeded();
      if (attendees.has(customer._id)) people.set(customer._id, customer);
    }
  }
  const mergedBy = mergeEligibility(ctx, end);
  async function canonical(id: Id<'customers'>) {
    const seen = new Set<Id<'customers'>>();
    let doc = await person(id);
    while (doc.mergedInto && (await mergedBy(doc))) {
      if (seen.has(doc._id)) refuse('refused', 'Review the customer merge history.');
      seen.add(doc._id);
      doc = await person(doc.mergedInto);
    }
    return doc;
  }

  // Only the attendee identifies a service customer. A payer or a matching name can belong to someone else.
  const customerIds = new Set<Id<'customers'>>();
  for (const attendee of attendees) customerIds.add((await canonical(attendee))._id);
  const histories = new Map<string, CustomerHistory>();
  for (const id of customerIds) {
    histories.set(id, { id, name: (await person(id)).name, lifetime: 0, firstDay: null });
  }
  if (!partialHistory) {
    for (const visit of await periodCustomerHistory(ctx, customerIds, start, mergedBy, people))
      visits.set(visit._id, visit);
  }
  const schedules = new Map<string, Doc<'serviceCostSchedules'>[]>();
  const frozen = new Map<string, Doc<'serviceCostSchedules'>>();
  async function directCosts(visit: Visit, day: string): Promise<DirectCosts | null> {
    if (visit.actualCosts)
      return {
        staff: visit.actualCosts.staff,
        materials: visit.actualCosts.materials,
        tools: visit.actualCosts.tools,
      };
    if (visit.costScheduleId) {
      const rule = frozen.get(visit.costScheduleId) ?? (await get(visit.costScheduleId));
      if (!rule) refuse('refused', 'A recorded service cost version is missing.');
      frozen.set(rule._id, rule);
      return { staff: rule.staff, materials: rule.materials, tools: rule.tools };
    }
    let rules = schedules.get(visit.serviceId);
    if (!rules) {
      rules = await readRangeWithinBudget(
        ctx,
        ctx.db
          .query('serviceCostSchedules')
          .withIndex('by_serviceId_and_from', (q) =>
            q.eq('serviceId', visit.serviceId).lte('from', resortTodayIso(end - 1)),
          )
          .order('desc'),
      );
      schedules.set(visit.serviceId, rules);
    }
    const rule = rules.find((item) => item.from <= day);
    return rule ? { staff: rule.staff, materials: rule.materials, tools: rule.tools } : null;
  }
  const lines: ProfitLine[] = [];
  let excludedCurrency = 0;
  for (const visit of visits.values()) {
    if (visit.currency !== 'THB') {
      if (visit.end >= start) excludedCurrency++;
      continue;
    }
    const day = resortTodayIso(visit.end);
    const timeline = await packageTimeline(ctx, visit, receipt);
    if (!timeline && visit.rangeOffer && !visit.rangeFinal) continue;
    const tax = (await receipt.visitTax(visit)) ?? includedServiceVat(visit.price);
    const earned = timeline?.earned ?? visit.price - tax;
    const paidAt = timeline ? timeline.paidAt : visit.amountPaid > 0 ? visit.paidAt : undefined;
    const attendee = visit.attendeeId ?? visit.reportCustomerId;
    const customerId = attendee ? (await canonical(attendee))._id : null;
    const history = customerId ? histories.get(customerId) : undefined;
    const scheduled = visit.end >= start ? await directCosts(visit, day) : null;
    const entries = flags.staffPay() && !visit.actualCosts && scheduled !== null
      ? await sourceEntries(ctx, 'appointment:' + visit._id) : [];
    const commission = entries.length ? entries.reduce((sum, entry) => sum + entry.amount, 0) : null;
    const base = {
      ref: visit.confirmationCode,
      service: visit.serviceNameSnapshot,
      serviceId: visit.serviceId,
      source: visit.source,
      customerId,
      costBasis: visit.actualCosts
        ? ('Actual' as const)
        : commission !== null && scheduled !== null ? ('Commission' as const) : visit.costScheduleId
          ? ('Scheduled' as const)
          : ('Historical estimate' as const),
    };
    if (history) {
      history.lifetime += earned;
      if (paidAt !== undefined && paidAt < end && earned > 0) {
        const first = resortTodayIso(Math.max(visit.end, paidAt));
        if (!history.firstDay || first < history.firstDay) history.firstDay = first;
      }
    }
    if (visit.end >= start)
      lines.push({
        ...base,
        id: visit._id,
        appointmentId: visit._id,
        currentCustomer: visit.reportCustomerId ?? null,
        actualVersion: visit.actualCosts?.version ?? 0,
        linkable: !visit.attendeeId,
        day,
        kind: 'Service',
        revenue: earned,
        cost: scheduled === null ? null : commission === null ? scheduled : { ...scheduled, staff: commission },
      });
    if (
      paidAt !== undefined &&
      paidAt >= start &&
      paidAt < end &&
      resortTodayIso(paidAt) > day &&
      earned > 0
    )
      lines.push({
        ...base,
        id: 'settlement-' + visit._id,
        day: resortTodayIso(paidAt),
        kind: 'Settlement',
        revenue: 0,
        cost: zeroCosts,
      });
    for (const event of timeline?.events ?? []) {
      if (event.at >= end) continue;
      if (history) {
        history.lifetime += event.revenue;
        if (event.revenue > 0 && (!history.firstDay || resortTodayIso(event.at) < history.firstDay))
          history.firstDay = resortTodayIso(event.at);
      }
      if (event.at >= start && event.revenue)
        lines.push({
          ...base,
          id: event.id,
          day: resortTodayIso(event.at),
          kind: event.kind,
          revenue: event.revenue,
          cost: (await directCosts(visit, day)) ? zeroCosts : null,
        });
    }
    if (visit.amountRefunded <= 0) continue;
    for (const { id, at: refundedAt, revenue } of await visitRefundRevenue(ctx, visit, tax)) {
      const at = Math.max(visit.end, refundedAt);
      if (at >= end || !revenue) continue;
      if (history) history.lifetime += revenue;
      if (at >= start)
        lines.push({
          ...base,
          id,
          day: resortTodayIso(at),
          kind: 'Refund',
          cost: (await directCosts(visit, day)) ? zeroCosts : null,
          revenue,
        });
    }
  }
  return { lines, customers: [...histories.values()], excludedCurrency };
}
