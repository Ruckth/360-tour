import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { flags } from '../../lib/env';
import { ReadBudgetExceeded, readBudget, readRangeWithinBudget } from '../../lib/readBudget';
import { reportRangeBounds } from '../../shared/marketingReport';
import { zeroCosts, type CustomerHistory, type ProfitLine, type StoredProfitLine } from '../../shared/profitability';
import { refuse } from '../../shared/refuse';
import { resortTodayIso as dayOf } from '../../shared/time';

/**
 * Reads what was earned in a period from its stored rows (`profitLines`, `customerSpaHistory`; made by profitRows). The
 * rows hold what one visit or bill decides; looked up here is what decides over many of them at once, so that no save ever
 * has to change thousands of rows: the cost of a service on a day, entered or back-dated later; whom a customer was
 * merged into by the last day; and whether staff pay is on.
 */
type History = Doc<'customerSpaHistory'>;
type Person = Pick<History, 'name' | 'mergedInto' | 'mergedAt'> & Partial<Pick<History, 'days'>>;
/** Fewer customers than this are read one by one; with more, everyone seen since the first day is read at once. */
const ONE_BY_ONE = 500;

async function readOne<T>(ctx: QueryCtx, read: () => Promise<T | null>) {
  const budget = readBudget(ctx);
  if (!budget.range()) throw new ReadBudgetExceeded();
  const row = await read();
  if (row && !budget.document(row)) throw new ReadBudgetExceeded();
  return row;
}

/** Everyone in `ids` as who they were at `end`, with the visits of all who had been merged into them by then. */
async function customersOf(ctx: QueryCtx, ids: ReadonlySet<Id<'customers'>>, { from, to, end }: { from: string; to: string; end: number }) {
  const known = new Map<Id<'customers'>, Person>(), children = new Map<Id<'customers'>, Id<'customers'>[]>();
  const into = (person: Person | undefined) => person?.mergedInto && person.mergedAt! < end ? person.mergedInto : undefined;
  // Everybody who was ever merged and has visits, or leads to someone who has.
  for (const row of await readRangeWithinBudget(ctx, ctx.db.query('customerSpaHistory').withIndex('by_mergedInto', q => q.gt('mergedInto', undefined)))) {
    known.set(row.customerId, row);
    const kept = into(row);
    if (kept) children.set(kept, [...children.get(kept) ?? [], row.customerId]);
  }
  const keptBy = (id: Id<'customers'>) => {
    let at = id, steps = 0;
    for (let next = into(known.get(at)); next; next = into(known.get(at))) {
      // No merge can lead back to where it began; only a hand could have written that.
      if (steps++ > known.size) refuse('refused', 'Review the customer merge history.');
      at = next;
    }
    return at;
  };
  const kept = new Set([...ids].map(keptBy));
  if (kept.size > ONE_BY_ONE)
    for (const row of await readRangeWithinBudget(ctx, ctx.db.query('customerSpaHistory').withIndex('by_lastDay', q => q.gte('lastDay', from)))) known.set(row.customerId, row);
  await Promise.all([...kept].filter(id => !known.has(id)).map(async id => {
    // Without visits of their own, only others' that were merged into them.
    const row = await readOne(ctx, () => ctx.db.query('customerSpaHistory').withIndex('by_customerId', q => q.eq('customerId', id)).unique())
      ?? await readOne(ctx, () => ctx.db.get(id));
    known.set(id, row ?? { name: 'Deleted customer' });
  }));
  const customers = [...kept].map((id): CustomerHistory => {
    const customer: CustomerHistory = { id, name: known.get(id)!.name, lifetime: 0, firstDay: null };
    for (const own = [id]; own.length;) {
      const next = own.pop()!;
      own.push(...children.get(next) ?? []);
      for (const { day, amount, paid } of known.get(next)?.days ?? []) {
        if (day > to) break;
        customer.lifetime += amount;
        if (paid && (!customer.firstDay || day < customer.firstDay)) customer.firstDay = day;
      }
    }
    return customer;
  });
  return { customers, keptBy };
}

/** The cost of a service on a day, from the schedule in force then. */
async function costsOn(ctx: QueryCtx, lines: readonly StoredProfitLine[], to: string) {
  const services = [...new Set(lines.flatMap(line => line.visit?.basis === 'Historical estimate' ? [line.serviceId as Id<'services'>] : []))];
  const schedules = new Map(await Promise.all(services.map(async id => [id as string, await readRangeWithinBudget(ctx,
    ctx.db.query('serviceCostSchedules').withIndex('by_serviceId_and_from', q => q.eq('serviceId', id).lte('from', to)).order('desc'))] as const)));
  return (serviceId: string, day: string) => {
    const rule = schedules.get(serviceId)?.find(item => item.from <= day);
    return rule ? { staff: rule.staff, materials: rule.materials, tools: rule.tools } : null;
  };
}

export async function profitLinesOf(ctx: QueryCtx, from: string, to: string) {
  const { end } = reportRangeBounds(from, to);
  const rows = await readRangeWithinBudget(ctx, ctx.db.query('profitLines').withIndex('by_day', q => q.gte('day', from).lte('day', to)));
  const counted = rows.flatMap(({ line, ...row }) => line ? [{ ...row, line }] : [])
    // Fees first, then the visits as they were delivered: a renamed service is called as on its last one.
    .sort((a, b) => (a.line.visit?.end ?? 0) - (b.line.visit?.end ?? 0));
  const [{ customers, keptBy }, costOn] = await Promise.all([
    customersOf(ctx, new Set(counted.flatMap(row => row.customerId ? [row.customerId] : [])), { from, to, end }),
    costsOn(ctx, counted.map(row => row.line), to),
  ]);
  const staffPay = flags.staffPay();
  const lines = counted.map(({ sourceId, day, customerId, line: { visit, ...line } }): ProfitLine => {
    if (!visit) return { ...line, day, customerId: null, cost: zeroCosts };
    const delivered = line.kind === 'Service', deliveredOn = dayOf(visit.end);
    const cost = visit.basis === 'Historical estimate' ? costOn(line.serviceId, deliveredOn) : visit.costs ?? zeroCosts;
    // Named as paid by commission only beside the delivery itself, not on a refund in a later period.
    const commission = staffPay && cost && deliveredOn >= from ? visit.commission : undefined;
    return {
      ...line, day, customerId: customerId ? keptBy(customerId) : null, costBasis: commission === undefined ? visit.basis : 'Commission',
      // A later payment changes no profit, so it is never "awaiting cost".
      cost: delivered ? cost && commission !== undefined ? { ...cost, staff: commission } : cost : cost || !line.revenue ? zeroCosts : null,
      ...(delivered && !visit.till ? {
        appointmentId: sourceId as Id<'appointments'>, actualVersion: visit.version ?? 0,
        linkable: visit.linkable, currentCustomer: visit.linkable ? customerId ?? null : null,
      } : {}),
    };
  });
  return { lines, customers, excludedCurrency: rows.length - counted.length };
}
