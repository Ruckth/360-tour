import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { ReportHealth } from '../../shared/marketingReport';
import { orderTitle } from '../../shared/orderMath';
import { PROFIT_RULES, REPORT_RULES, type ReportSource } from '../../shared/reportSources';

/** What the reports say about their stored rows: complete, still being made, not made, or put right. */
export const readState = (ctx: QueryCtx) => ctx.db.query('reportState').first();
type Report = Doc<'reportFixes'>['report'];
/** Every record has this report's rows, made by today's rules. */
export const filled = (state: Doc<'reportState'> | null, report: Report): state is Doc<'reportState'> & { filledAt: number } => state?.filledAt !== undefined && (report === 'profit' ? state.profitRules === PROFIT_RULES : state.rules === REPORT_RULES);

/** What the desk calls it: the bill's number, the stay's code, the visit's service. No names. */
export async function titleOf(ctx: QueryCtx, sourceId: ReportSource): Promise<string> {
  const orderId = ctx.db.normalizeId('orders', sourceId), bookingId = ctx.db.normalizeId('bookings', sourceId), visitId = ctx.db.normalizeId('appointments', sourceId);
  if (orderId) return orderTitle((await ctx.db.get(orderId))?.orderNumber);
  if (bookingId) { const code = (await ctx.db.get(bookingId))?.confirmationCode; return code ? `Stay ${code}` : 'Stay'; }
  return (visitId && (await ctx.db.get(visitId))?.serviceNameSnapshot) || (ctx.db.normalizeId('customers', sourceId) ? 'Customer' : 'Visit');
}

/** Sales and corrections named in a note; all of them are counted. */
const NAMED = 20;
/** Far more than ever wait or fail at once, and still a small read. */
const COUNTED = 500;
export const NOTE_MS = 30 * 86_400_000;
/** What a report must say beside its figures. `titles` only for people who may see which sale it is. */
export async function reportHealth(ctx: QueryCtx, report: Report, titles: boolean): Promise<ReportHealth> {
  const state = await readState(ctx);
  if (!filled(state, report)) return { ready: false, updating: 0, late: [], fixes: [] };
  const [waiting, failed, fixes] = await Promise.all([
    ctx.db.query('reportGaps').withIndex('by_failed', q => q.eq('failed', undefined)).take(COUNTED),
    ctx.db.query('reportGaps').withIndex('by_failed', q => q.gt('failed', undefined)).take(COUNTED),
    ctx.db.query('reportFixes').withIndex('by_report_and_at', q => q.eq('report', report).gte('at', Date.now() - NOTE_MS)).order('desc').take(NAMED + 1),
  ]);
  const title = async (sourceId: ReportSource) => titles ? { title: await titleOf(ctx, sourceId) } : {};
  // Missing sellers are on bills only; visits and fees never on a stay, and a customer's history is Profitability's alone.
  const is = (table: 'orders' | 'bookings' | 'customers', sourceId: ReportSource) => ctx.db.normalizeId(table, sourceId) !== null;
  const counts = (sourceId: ReportSource) => report === 'missingSeller' ? is('orders', sourceId) : !is(report === 'profit' ? 'bookings' : 'customers', sourceId);
  const ownPart = (part: Doc<'reportGaps'>['part']) => part === undefined || (part === 'profit') === (report === 'profit');
  return {
    ready: true, ...(state?.checkedAt !== undefined ? { checkedAt: state.checkedAt } : {}),
    updating: waiting.flatMap(row => row.waiting ?? []).filter(source => !('id' in source) || counts(source.id)).length,
    // Counted for this report first: stays that failed must not hide the bills Month is about.
    late: await Promise.all(failed.flatMap(row => row.failed && ownPart(row.part) && counts(row.failed) ? [row.failed] : []).map((id, index) => index < NAMED ? title(id) : {})),
    fixes: await Promise.all(fixes.map(async ({ sourceId, was, now, at }) => ({ was, now, at, ...await title(sourceId) }))),
  };
}
