import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { resortMonth } from '../../shared/commerce/stockMargins';
import { readStockLevel, stockRead } from './stockLedger';
import { costsFromBefore } from './stockValuation';

/*
 * A count made in one month and approved in a later one can be dated the day each line was counted, so it shows in
 * that month's losses and in the value at its end. A line is dated today instead, as every count used to be, when
 * the month's figures are closed or the earlier date would not be true: the stock was corrected or counted again
 * since, a shortage is bigger than what has stayed on the shelf since the count, or the line would be valued at a
 * cost from after the count.
 */

/** Whether a month's figures are closed. The caller supplies it: the month is closed outside the shop. */
export type MonthClosed = (month: string) => Promise<boolean>;

/** A line with more movements than this since it was counted is dated today rather than read further. */
const LATER_MOVEMENTS = 100;
/** The changed lines looked at before approving, to say how many of them will be dated today. */
const PREVIEW_LINES = 30;
/** Movements that say anew how much there is: a count can't be dated back past one of another round. */
const RESTATES = new Set<Doc<'stockMovements'>['kind']>(['count', 'adjust', 'correction', 'lot_adjustment']);

type Counted = { branchId: Id<'branches'>; variantId: Id<'productVariants'> };

/** Reads only: whether what happened to the item since the line was counted still allows that date for `delta`. */
async function historyAllows(ctx: QueryCtx, sessionId: Id<'stockCountSessions'>, line: Counted & { countedAt: number }, delta: number, onHand: number) {
  const later = await stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_variantId_and_branchId_and_createdAt', q =>
    q.eq('variantId', line.variantId).eq('branchId', line.branchId).gt('createdAt', line.countedAt)).take(LATER_MOVEMENTS + 1));
  if (later.length > LATER_MOVEMENTS) return false;
  const others = later.filter(row => row.sourceId !== sessionId);
  if (others.some(row => row.delta !== 0 && RESTATES.has(row.kind))) return false;
  // What came in since wasn't on the shelf when it was counted, so it can't cover a shortage found then.
  const cameIn = others.reduce((sum, row) => sum + Math.max(0, row.delta), 0);
  if (delta < 0 && onHand - cameIn + delta < 0) return false;
  const own = new Set(later.filter(row => row.sourceId === sessionId).map(row => row._id));
  return costsFromBefore(ctx, line, delta, line.countedAt, own);
}

/** What the branch holds of a line's lot, or undefined for a line without one. */
async function lotHolds(ctx: QueryCtx, { branchId, lotId }: Doc<'stockCountLines'>) {
  if (!lotId) return undefined;
  const balance = await stockRead(ctx, () => ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q =>
    q.eq('branchId', branchId).eq('lotId', lotId)).unique());
  return balance?.onHand ?? 0;
}

/**
 * The time a posting line's movement is dated, or undefined for now: the approver asked for the counted day, it was
 * an earlier month than the approval, that month is open and the item's history since allows it.
 */
export async function countedDate(
  ctx: QueryCtx, session: Doc<'stockCountSessions'>, line: Doc<'stockCountLines'>, delta: number, onHand: number, monthClosed: MonthClosed,
) {
  const { countedAt } = line;
  if (!session.datedAsCounted || countedAt === undefined || !delta) return undefined;
  const month = resortMonth(countedAt);
  if (month >= resortMonth(session.approvedAt!) || await monthClosed(month)) return undefined;
  return await historyAllows(ctx, session._id, { ...line, countedAt }, delta, onHand) ? countedAt : undefined;
}

/**
 * What approving now could date back: the latest earlier month lines were counted in, whether it is closed, and of
 * the first `checked` changed lines of it, how many will be dated today all the same. Null when nothing was counted
 * before this month.
 */
export async function countDatingChoice(ctx: QueryCtx, session: Doc<'stockCountSessions'>, monthClosed: MonthClosed, now = Date.now()) {
  const thisMonth = resortMonth(now);
  if (resortMonth(session.startedAt) >= thisMonth) return null;
  const changed = await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_changed', q =>
    q.eq('sessionId', session._id).eq('changed', true)).take(PREVIEW_LINES + 1));
  const lines = changed.slice(0, PREVIEW_LINES).flatMap(line =>
    line.countedAt !== undefined && line.diff && resortMonth(line.countedAt) < thisMonth ? [{ ...line, countedAt: line.countedAt, diff: line.diff }] : []);
  if (!lines.length) return null;
  const month = lines.map(line => resortMonth(line.countedAt)).reduce((latest, each) => each > latest ? each : latest);
  const more = changed.length > PREVIEW_LINES;
  if (await monthClosed(month)) return { month, closed: true, checked: 0, today: 0, more };
  let today = 0;
  /** What earlier lines of the same item will have moved by the time a line posts. */
  const moved = new Map<Id<'productVariants'>, number>();
  for (const line of lines) {
    const level = await readStockLevel(ctx, line.branchId, line.variantId);
    const takes = line.diff < 0 ? await lotHolds(ctx, line) : undefined;
    // Posting takes no more than the lot holds, and dates such a line today.
    const short = takes !== undefined && takes + line.diff < 0;
    const delta = short ? 0 - takes : line.diff;
    const before = moved.get(line.variantId) ?? 0;
    if (short || !await historyAllows(ctx, session._id, line, delta, (level?.onHand ?? 0) + before)) today++;
    moved.set(line.variantId, before + delta);
  }
  return { month, closed: false, checked: lines.length, today, more };
}
