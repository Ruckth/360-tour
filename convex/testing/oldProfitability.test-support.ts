import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { flags } from '../lib/env';
import { readBudget, ReadBudgetExceeded, readRangeWithinBudget } from '../lib/readBudget';
import { sourceEntries } from '../services/private/pay/ledger';
import { apportionMoney } from '../shared/commerce/allocation';
import { incrementalShare } from '../shared/commerce/returns';
import { prepaidVatBase } from '../shared/tenderProjection';
import { reportRangeBounds } from '../shared/marketingReport';
import { lineNet, lineVatBase } from '../shared/orderMath';
import type { CustomerHistory, DirectCosts, ProfitLine } from '../shared/profitability';
import { refuse } from '../shared/refuse';
import { includedServiceVat, revenueRemaining, serviceReceiptShares, sessionWorth } from '../shared/serviceVat';
import { resortDateTime, resortTodayIso } from '../shared/time';

/**
 * The Profitability report's reader before it had stored rows: it works everything out again from every visit up to the
 * last day, a page at a time. Kept as it was, only to compare the new reader with (reportCompare.test-support); what
 * nothing here uses is left out. It knew no add-ons: `sold` and `addOnMoney` add them, written apart from the app's own rule.
 */

function profitReceiptReader(ctx: QueryCtx) {
  const cache = new Map<Id<'orders'>, Map<Id<'orderLines'>, number>>();
  async function one<T>(read: () => Promise<T | null>) {
    const budget = readBudget(ctx);
    if (!budget.range()) throw new ReadBudgetExceeded();
    const row = await read();
    if (row && !budget.document(row)) throw new ReadBudgetExceeded();
    return row;
  }
  async function tax(line: Doc<'orderLines'>) {
    let table = cache.get(line.orderId);
    if (!table) {
      const rows = await readRangeWithinBudget(
        ctx,
        ctx.db.query('orderLines').withIndex('by_orderId', (q) => q.eq('orderId', line.orderId)),
      );
      const shares = serviceReceiptShares(rows.map((row) => prepaidVatBase(row) ? 0 : row.saleSnapshot?.vatBase ?? lineVatBase(row)));
      table = new Map(rows.map((row, index) => [row._id, shares[index]]));
      cache.set(line.orderId, table);
    }
    return table.get(line._id) ?? 0;
  }
  async function visitTax(visit: Doc<'appointments'>) {
    if (visit.receiptVatShare !== undefined) return visit.receiptVatShare;
    if (!visit.paidBy || !visit.amountPaid) return null;
    const direct = await readRangeWithinBudget(
      ctx,
      ctx.db.query('orderLines').withIndex('by_appointmentId', (q) => q.eq('appointmentId', visit._id)),
    );
    for (const line of direct) {
      const order = await one(() => ctx.db.get(line.orderId));
      if (
        order &&
        (order.status === 'paid' || (order.status === 'void' && !order.voidUnreceived)) &&
        (order.paymentEffectiveAt ?? order.paidAt) === visit.paidAt &&
        (line.saleSnapshot?.paidShare ?? lineNet(line)) === visit.price
      )
        return tax(line);
    }
    const link = await one(() =>
      ctx.db
        .query('orderLineLinks')
        .withIndex('by_appointmentId_and_status', (q) => q.eq('appointmentId', visit._id).eq('status', 'active'))
        .first(),
    );
    const line = link ? await one(() => ctx.db.get(link.lineId)) : null;
    return line ? tax(line) : null;
  }
  return { tax, visitTax };
}

/** Visits whose money the old reader lost: see `paidBeforeInstead` in reportCompare. */
type Counted = ReadonlySet<Id<'appointments'>>;
/**
 * It shared a package from its first session on, as refunds do, so after a part refund what was earned and given back missed
 * the price by a satang, and it knew no VAT at each use (a session's VAT is no part of its bill's). A use that says which session it was counts as the app counts it now, and that is
 * never further than this from what the old rule says. packagesProfit.test.ts holds the new rule by itself.
 */
const SESSION_SATANG = 3;
type UseId = Id<'sessionUses'>;
type Event = { id: string; at: number; revenue: number; kind: 'Refund' | 'Settlement' };
async function packageTimeline(
  ctx: QueryCtx,
  visit: Doc<'appointments'>,
  receipts: ReturnType<typeof profitReceiptReader>,
  counted: Counted,
) {
  if (!visit.coverage && !visit.restoredCoverageAt && !(visit.attendeeId && visit.financialRevision)) return null;
  const uses = new Map<UseId, number | null>();
  if (visit.coverage) uses.set(visit.coverage.useId, null);
  if (visit.restoredCoverageAt || (visit.attendeeId && visit.financialRevision)) {
    // The return quotes are immutable and retain every restored use, even when the same visit
    // is redeemed and restored repeatedly. The appointment only stores its currently active use.
    const lines = await readRangeWithinBudget(
      ctx,
      ctx.db.query('orderLines').withIndex('by_appointmentId', (q) => q.eq('appointmentId', visit._id)),
    );
    for (const orderId of new Set(lines.map((l) => l.orderId))) {
      const returns = await readRangeWithinBudget(
        ctx,
        ctx.db
          .query('orderReturns')
          .withIndex('by_orderId_and_status', (q) => q.eq('orderId', orderId).eq('status', 'completed')),
      );
      for (const item of returns)
        for (const quote of item.visitReturns ?? []) {
          if (quote.appointmentId === visit._id && quote.restore && item.completedAt !== undefined)
            uses.set(quote.restore.useId, item.completedAt);
        }
    }
  }
  if (!uses.size) return null;
  const budget = readBudget(ctx);
  async function get<T extends 'sessionUses' | 'sessionGrants' | 'orderLines'>(id: Id<T>) {
    if (!budget.range()) throw new ReadBudgetExceeded();
    const row = await ctx.db.get(id);
    if (!row) refuse('refused', 'Review the package sale for ' + visit.confirmationCode);
    if (!budget.document(row)) throw new ReadBudgetExceeded();
    return row;
  }
  const entries = [];
  for (const [id, restoredAt] of uses) {
    const use = await get(id);
    if (use.kind !== 'use' || !use.bucket) refuse('refused', 'Review the package use for ' + visit.confirmationCode);
    const grant = await get(use.grantId),
      original = await get(grant.lineId);
    const contents = original.saleSnapshot?.contents ?? [],
      index = contents.findIndex((p) => p.contentKey === grant.contentKey);
    const part = contents[index];
    if (!part) refuse('refused', 'Missing package sale allocation for ' + visit.confirmationCode);
    const receiptShare = part.vatBase
      ? apportionMoney(
          await receipts.tax(original),
          contents.map((p) => p.vatBase),
        )[index]
      : 0;
    const tax =
      part.vatProfile === 'standard' && !part.vatBase ? includedServiceVat(part.paidShare) : receiptShare;
    let revenue =
      use.bucket === 'goodwill'
        ? 0
        : incrementalShare(part.paidShare - tax, {
            unitsSold: part.units,
            unitsBefore: part.units - use.before.paid,
            unitsThrough: part.units - use.after.paid,
          }).amount;
    if (use.unit) {
      const worth = sessionWorth(part, use.unit, part.vatProfile === 'standard' && !part.vatBase ? null : receiptShare), now = worth.share - worth.vat;
      if (Math.abs(now - revenue) > SESSION_SATANG) throw new Error(`A session worth ${now} and not ${revenue}`);
      revenue = now;
    }
    entries.push({ id, createdAt: use.createdAt, creation: use._creationTime, revenue, restoredAt });
  }
  entries.sort((a, b) => a.createdAt - b.createdAt || a.creation - b.creation || a.id.localeCompare(b.id));
  const events: Event[] = [];
  for (const [i, item] of entries.entries()) {
    if (i > 0)
      events.push({
        id: 'redeem-' + item.id,
        at: Math.max(visit.end, item.createdAt),
        revenue: item.revenue,
        kind: 'Settlement',
      });
    if (item.restoredAt !== null)
      events.push({
        id: 'restore-' + item.id,
        at: Math.max(visit.end, item.restoredAt),
        revenue: -item.revenue,
        kind: 'Refund',
      });
  }
  const last = entries[entries.length - 1],
    first = entries[0];
  if (
    last.restoredAt !== null &&
    !visit.coverage &&
    visit.paidAt !== undefined &&
    (visit.paidAt >= last.restoredAt || counted.has(visit._id)) &&
    visit.amountPaid > 0
  ) {
    const tax = (await receipts.visitTax(visit)) ?? includedServiceVat(visit.amountPaid);
    events.push({
      id: 'recollection-' + visit._id,
      at: counted.has(visit._id) ? Math.max(visit.end, visit.paidAt) : visit.paidAt,
      revenue: visit.amountPaid - tax,
      kind: 'Settlement',
    });
  }
  return { earned: first.revenue, paidAt: first.revenue > 0 ? first.createdAt : undefined, events };
}

// Historical customers merged before this field existed retain their immutable merge job.
function mergeEligibility(ctx: QueryCtx, end: number) {
  const dates = new Map<Id<'customers'>, number>();
  return async (row: Doc<'customers'>) => {
    if (!row.mergedInto) return false;
    let at = row.mergedAt ?? dates.get(row._id);
    if (at === undefined) {
      const jobs = await readRangeWithinBudget(
        ctx,
        ctx.db.query('customerMergeJobs').withIndex('by_sourceId', (q) => q.eq('sourceId', row._id)),
      );
      at = jobs.find((j) => j.destinationId === row.mergedInto)?.createdAt ?? row.updatedAt;
      dates.set(row._id, at);
    }
    return at < end;
  };
}

type Visit = Doc<'appointments'>;
const zeroCosts = { staff: 0, materials: 0, tools: 0 };

/** Read one disjoint slice of completed visits and project its period evidence and history contributions. */
async function profitVisitPage(
  ctx: QueryCtx,
  start: number,
  end: number,
  cursor: string | null,
  counted: Counted,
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
  return { ...await projectVisitFinance(ctx, start, end, visits, counted), cursor: isDone ? null : continueCursor };
}

/** The massage with the add-ons that were, or will be, paid in the same payment. */
const sold = (visit: Visit) => visit.price + (visit.paymentStatus === 'unpaid' ? (visit.addOns ?? []).reduce((sum, item) => sum + item.price, 0) : visit.addOnsPaid ?? 0);

/** Add-ons paid on rows of their own: what they earned without VAT, and what each refund of a row took back. */
async function addOnMoney(ctx: QueryCtx, visit: Visit) {
  const gross = visit.addOnsBilled ?? 0, vat = visit.addOnsVat ?? includedServiceVat(gross), net = (kept: number) => revenueRemaining(Math.max(0, kept), gross, vat);
  const refunds = [];
  if (visit.addOnsRefunded) for (const line of await ctx.db.query('orderLines').collect()) if (line.addOnAppointmentId === visit._id) refunds.push(...await ctx.db.query('orderRefunds').withIndex('by_lineId', (q) => q.eq('lineId', line._id)).collect());
  refunds.sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a._creationTime - b._creationTime);
  let kept = gross;
  return { earned: net(gross), events: refunds.map(row => { const before = net(kept); kept -= row.amount; return { id: String(row._id), at: resortDateTime(row.businessDate, '12:00'), revenue: net(kept) - before }; }) };
}

async function visitRefundRevenue(ctx: QueryCtx, visit: Visit, tax: number) {
  const price = sold(visit);
  const refunds = await readRangeWithinBudget(ctx, ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', (q) => q.eq('appointmentId', visit._id)));
  const events = refunds.filter(row => row.status !== 'pending').map(row => ({
    id: String(row._id), at: row.effectiveAt, amount: row.amount,
  }));
  // Pending provider refunds already reserve money in the appointment rollup.
  const unitemized = visit.amountRefunded - refunds.reduce((sum, row) => sum + row.amount, 0);
  if (unitemized > 0) events.push({ id: 'unitemized-refund-' + visit._id, at: visit.refundedAt ?? visit.end, amount: unitemized });
  events.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  // Money collected above the final price is refundable surplus, outside earned revenue and VAT.
  let balance = visit.rangeFinal ? Math.max(price, visit.amountPaid) : price;
  const remaining = (value: number) => revenueRemaining(
    visit.rangeFinal ? Math.max(0, Math.min(price, value)) : value,
    price,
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
  counted: Counted,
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
    const timeline = await packageTimeline(ctx, visit, receipt, counted);
    if (!timeline && visit.rangeOffer && !visit.rangeFinal) continue;
    const tax = (await receipt.visitTax(visit)) ?? includedServiceVat(sold(visit));
    const addOns = await addOnMoney(ctx, visit);
    const earned = (timeline?.earned ?? sold(visit) - tax) + addOns.earned;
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
    for (const { id, at: refundedAt, revenue } of [...visit.amountRefunded > 0 ? await visitRefundRevenue(ctx, visit, tax) : [], ...addOns.events]) {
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

/** Fee rows are separate from delivered appointments, including when both appear on one receipt. */
async function profitFees(ctx: QueryCtx, start: number, end: number): Promise<ProfitLine[]> {
  const receipts = profitReceiptReader(ctx);
  const byPaid = (status: 'paid' | 'void') =>
    readRangeWithinBudget(
      ctx,
      ctx.db
        .query('orders')
        .withIndex('by_status_and_paidAt', (q) => q.eq('status', status).gte('paidAt', start).lt('paidAt', end)),
    );
  const budget = readBudget(ctx);
  const lines: ProfitLine[] = [];
  const feeLines = new Map<Id<'orderLines'>, Doc<'orderLines'>>();
  const feeGroups = new Map<Id<'orders'>, Doc<'orderLines'>[]>();
  // A complete sparse fee probe avoids reading every paid service receipt in the period.
  const probeLimit = 501;
  if (!budget.range()) throw new ReadBudgetExceeded();
  const probe = await ctx.db.query('orderLines')
    .withIndex('by_feeAppointmentId', (q) => q.gt('feeAppointmentId', undefined)).take(probeLimit);
  for (const line of probe) if (!budget.document(line)) throw new ReadBudgetExceeded();
  const sparse = probe.length < probeLimit;
  const orders = new Map<Id<'orders'>, Doc<'orders'>>();
  if (sparse) {
    for (const line of probe) {
      if (!line.fee) continue;
      feeLines.set(line._id, line);
      const group = feeGroups.get(line.orderId) ?? [];
      group.push(line);
      feeGroups.set(line.orderId, group);
    }
    for (const orderId of feeGroups.keys()) {
      if (!budget.range()) throw new ReadBudgetExceeded();
      const order = await ctx.db.get(orderId);
      if (!order) continue;
      if (!budget.document(order)) throw new ReadBudgetExceeded();
      orders.set(order._id, order);
    }
  } else {
    const [paid, voided, corrected] = await Promise.all([
      byPaid('paid'),
      byPaid('void'),
      readRangeWithinBudget(
        ctx,
        ctx.db.query('orders').withIndex('by_paymentEffectiveAt', (q) =>
          q.gte('paymentEffectiveAt', start).lt('paymentEffectiveAt', end),
        ),
      ),
    ]);
    for (const order of [...paid, ...voided, ...corrected]) orders.set(order._id, order);
  }
  const refunds = await readRangeWithinBudget(
    ctx,
    ctx.db.query('orderRefunds').withIndex('by_businessDate', (q) =>
      q.gte('businessDate', resortTodayIso(start)).lte('businessDate', resortTodayIso(end - 1)),
    ),
  );
  function entry(
    line: Doc<'orderLines'>,
    order: Doc<'orders'>,
    id: string,
    day: string,
    revenue: number,
    refund: boolean,
  ) {
    if (!line.fee || order.voidUnreceived || order.currency !== 'THB' || !['paid', 'void'].includes(order.status))
      return;
    lines.push({
      id,
      day,
      ref: 'Order #' + order.orderNumber,
      kind: refund ? 'Refund' : 'Fee',
      service: 'Cancellation and no-show fees',
      serviceId: 'fees',
      source: 'pos',
      customerId: null,
      cost: { staff: 0, materials: 0, tools: 0 },
      revenue,
    });
  }
  for (const order of orders.values()) {
    const at = order.paymentEffectiveAt ?? order.paidAt;
    if (at === undefined || at < start || at >= end || order.voidUnreceived) continue;
    const extras =
      sparse
        ? (feeGroups.get(order._id) ?? [])
        : await readRangeWithinBudget(
            ctx,
            ctx.db
              .query('orderLines')
              .withIndex('by_orderId_and_kind', (q) => q.eq('orderId', order._id).eq('kind', 'extra')),
          );
    for (const line of extras) {
      if (!line.fee) continue;
      feeLines.set(line._id, line);
      const gross = line.saleSnapshot?.paidShare ?? lineNet(line);
      entry(line, order, line._id, resortTodayIso(at), gross - (await receipts.tax(line)), false);
    }
  }
  const refundedLines = new Set(refunds.map((row) => row.lineId));
  for (const id of refundedLines) {
    if (!budget.range()) throw new ReadBudgetExceeded();
    const line = feeLines.get(id) ?? (await ctx.db.get(id));
    if (!line || !budget.document(line)) {
      budget.assert();
      continue;
    }
    if (!line.fee) continue;
    if (!budget.range()) throw new ReadBudgetExceeded();
    const order = orders.get(line.orderId) ?? (await ctx.db.get(line.orderId));
    if (!order || !budget.document(order)) {
      budget.assert();
      continue;
    }
    const history = await readRangeWithinBudget(
      ctx,
      ctx.db.query('orderRefunds').withIndex('by_lineId', (q) => q.eq('lineId', id)),
    );
    history.sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a._creationTime - b._creationTime);
    let balance = line.saleSnapshot?.paidShare ?? lineNet(line);
    const gross = balance,
      vat = await receipts.tax(line);
    const net = (value: number) => revenueRemaining(value, gross, vat);
    for (const row of history) {
      const amount = net(balance - row.amount) - net(balance);
      balance -= row.amount;
      if (row.businessDate >= resortTodayIso(start) && row.businessDate <= resortTodayIso(end - 1))
        entry(line, order, row._id, row.businessDate, amount, true);
    }
  }
  return lines;
}

/** What the paged job put together from its pages (it read them in four lanes at once; one lane reads the same visits). */
export async function oldPagedLines(ctx: QueryCtx, from: string, to: string, counted: Counted = new Set()) {
  const { start, end } = reportRangeBounds(from, to);
  // Each page was a transaction of its own, with its own read budget.
  const lines = await profitFees({ ...ctx }, start, end), customers = new Map<string, CustomerHistory>();
  let excludedCurrency = 0;
  for (let cursor: string | null = null, first = true; first || cursor; first = false) {
    const page = await profitVisitPage({ ...ctx }, start, end, cursor, counted);
    lines.push(...page.lines);
    excludedCurrency += page.excludedCurrency;
    for (const incoming of page.customers) {
      const prior = customers.get(incoming.id);
      if (!prior) customers.set(incoming.id, incoming);
      else {
        prior.lifetime += incoming.lifetime;
        if (incoming.firstDay && (!prior.firstDay || incoming.firstDay < prior.firstDay)) prior.firstDay = incoming.firstDay;
      }
    }
    cursor = page.cursor;
  }
  const attendees = new Set(lines.flatMap(row => row.customerId ? [row.customerId] : []));
  return { lines, excludedCurrency, customers: [...customers.values()].filter(attendee => attendees.has(attendee.id)) };
}
