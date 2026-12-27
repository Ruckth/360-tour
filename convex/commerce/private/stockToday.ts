import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { reorderAlert } from '../../shared/commerce/stock';
import { isIsoDate } from '../../shared/dates';
import { actorOf } from './purchasingCore';
import { selfReceiptBlocked } from './purchasingReceipts';
import { hasFewerThanTwoLeads, readStockAccess } from './stockAccess';
import { readCountAccess } from './stockCount';
import { lotsInExpiryWindow } from './stockExpiry';
import { readStockLevel, stockError, stockRead } from './stockLedger';

/** Today's jobs show up to this many, then "9+". */
const TODAY_JOB_CAP = 9;
const ROWS = TODAY_JOB_CAP + 1;
/** An approver's own waiting requests the approval count can look past. */
const OWN_REQUESTS = 40;

/** One job waiting: `more` when there are more than `count`. */
type Job = { count: number; more: boolean };

function job(rows: number): Job | undefined {
  return rows > 0 ? { count: Math.min(rows, TODAY_JOB_CAP), more: rows > TODAY_JOB_CAP } : undefined;
}

/**
 * Open orders expected on or before `today` (YYYY-MM-DD), soonest first. An order is open only while units are due
 * (`orderSummary`), and undated orders are left out. The one definition for Today's count and the `due` order list.
 */
export function ordersDueBy(ctx: QueryCtx, branchId: Id<'branches'>, today: string) {
  return ctx.db.query('purchaseOrders').withIndex('by_branchId_and_phase_and_expectedDate', q =>
    q.eq('branchId', branchId).eq('phase', 'open').gt('expectedDate', '').lte('expectedDate', today)).order('asc');
}

/**
 * Deliveries due. `theirs`: this person issued every one of them at a branch that separates receiving, so someone else
 * has to receive them (claimed only when the count is exact). Else one delivery due names its order.
 */
async function deliveriesDue(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>, today: string, policy: { separateReceiving: boolean }):
  Promise<(Job & { orderId?: Id<'purchaseOrders'>; theirs?: true }) | undefined> {
  const orders = await stockRead(ctx, () => ordersDueBy(ctx, branchId, today).take(ROWS));
  const waiting = job(orders.length);
  if (!waiting) return undefined;
  let theirs = policy.separateReceiving && orders.length <= TODAY_JOB_CAP;
  const me = actorOf(staff).actorKey;
  for (let at = 0; theirs && at < orders.length; at++) theirs = await selfReceiptBlocked(ctx, orders[at], me, policy);
  return { ...waiting, ...(theirs ? { theirs: true as const } : orders.length === 1 ? { orderId: orders[0]._id } : {}) };
}

/**
 * Requests waiting for approval that the approver may decide: everyone's but their own. No answer (undefined), never a
 * wrong number, in the unlikely case that 40 of their own are waiting too and hide the rest.
 */
async function requestsToApprove(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>) {
  const me = actorOf(staff).actorKey;
  const own = await stockRead(ctx, () => ctx.db.query('purchaseRequests').withIndex('by_branchId_and_requesterKey_and_status_and_updatedAt', q =>
    q.eq('branchId', branchId).eq('requesterKey', me).eq('status', 'awaiting_approval')).take(OWN_REQUESTS));
  // Room for the own requests in between, so they never hide someone else's.
  const limit = ROWS + own.length;
  const rows = await stockRead(ctx, () => ctx.db.query('purchaseRequests').withIndex('by_branchId_and_status_and_needBySort_and_submittedAt', q =>
    q.eq('branchId', branchId).eq('status', 'awaiting_approval')).order('asc').take(limit));
  const others = rows.filter(request => request.requesterKey !== me).length;
  if (others < ROWS && own.length === OWN_REQUESTS && rows.length === limit) return undefined;
  return job(others);
}

/** Set reorder points checked for one low-stock number, the rows read to find them, and how many at a time. */
const LOW_POINTS = 100;
const POINT_ROWS = 200;
const POINT_BATCH = 10;

/** At or below its reorder point, by the Low stock list's rules. */
async function isLow(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>, quantity: number) {
  const balance = await readStockLevel(ctx, branchId, variantId);
  if (!balance || reorderAlert(balance.onHand, quantity) === null) return false;
  const variant = await stockRead(ctx, () => ctx.db.get(variantId));
  if (variant?.status !== 'active') return false;
  return (variant.productStatus ?? (await stockRead(ctx, () => ctx.db.get(variant.productId)))?.status) === 'active';
}

/**
 * Whether every reorder point of the branch carries its Low stock mark. Points written before the mark
 * do not until `commerce/stockLowMarks:backfill` has run; until then the list checks every point.
 */
export async function lowStockMarked(ctx: QueryCtx, branchId: Id<'branches'>) {
  return !await stockRead(ctx, () => ctx.db.query('stockReorderPoints').withIndex('by_branchId_and_low_and_variantId', q =>
    q.eq('branchId', branchId).eq('low', undefined)).first());
}

/**
 * Items low on stock. Up to 100 marked points (100 set reorder points of 200 rows before the branch is marked) are
 * checked one by one, stopping once more are low than a job shows. Past that with too few low ones found to say "9+",
 * it is `unknown`, never a partial number. Null: none is low.
 */
async function lowStock(ctx: QueryCtx, branchId: Id<'branches'>) {
  const marked = await lowStockMarked(ctx, branchId);
  const limit = marked ? LOW_POINTS : POINT_ROWS;
  const rows = await stockRead(ctx, () => (marked
    ? ctx.db.query('stockReorderPoints').withIndex('by_branchId_and_low_and_variantId', q => q.eq('branchId', branchId).eq('low', true))
    : ctx.db.query('stockReorderPoints').withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId))).take(limit + 1));
  const points = rows.slice(0, limit).flatMap(({ variantId, quantity }) => quantity === undefined ? [] : [{ variantId, quantity }]);
  let low = 0;
  for (let at = 0; low < ROWS && at < Math.min(points.length, LOW_POINTS); at += POINT_BATCH) {
    const batch = points.slice(at, Math.min(at + POINT_BATCH, LOW_POINTS));
    low += (await Promise.all(batch.map(point => isLow(ctx, branchId, point.variantId, point.quantity)))).filter(Boolean).length;
  }
  if (low < ROWS && (points.length > LOW_POINTS || rows.length > limit)) return { unknown: true as const };
  return job(low) ?? null;
}

/** Transfers on their way to the branch, with the transfer itself when there is only one. */
async function transfersArrivingAt(ctx: QueryCtx, branchId: Id<'branches'>) {
  const rows = await stockRead(ctx, () => ctx.db.query('stockTransfers').withIndex('by_destinationId_and_state', q =>
    q.eq('destinationId', branchId).eq('state', 'inTransit')).take(ROWS));
  const waiting = job(rows.length);
  return waiting && { ...waiting, ...(rows.length === 1 ? { transferId: rows[0]._id } : {}) };
}

/**
 * Whether this person may approve a count in review now: `approvalFor`'s answer ("ready" or "confirmSelfApproval") from
 * a few reads. A lead who counted may only as the only active lead, so who else counted never matters here. False where
 * that would take a long read to know.
 */
export async function mayApproveForToday(ctx: QueryCtx, session: Doc<'stockCountSessions'>, staff: StaffActor, owner: boolean) {
  if (owner) return true;
  const counted = await stockRead(ctx, () => ctx.db.query('stockCountEntries').withIndex('by_sessionId_and_actor_and_clientKey', q =>
    q.eq('sessionId', session._id).eq('actor', staff.tokenIdentifier)).first());
  return !counted || hasFewerThanTwoLeads(ctx, session.branchId);
}

/** The branch's count in review, when this person may approve it now. One count is open per branch. */
async function countsToReview(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>, owner: boolean) {
  const open = await stockRead(ctx, () => ctx.db.query('stockCountSessions').withIndex('by_branchId_and_open', q =>
    q.eq('branchId', branchId).eq('open', true)).take(ROWS));
  const mine: Doc<'stockCountSessions'>[] = [];
  for (const session of open) {
    if (session.state === 'review' && await mayApproveForToday(ctx, session, staff, owner)) mine.push(session);
  }
  const waiting = job(mine.length);
  return waiting && { ...waiting, ...(mine.length === 1 ? { sessionId: mine[0]._id } : {}) };
}

/**
 * The Stock jobs waiting at a branch that this person's roles let them act on; a job with nothing waiting is left out.
 * Each count is the one its linked list shows. No stock role: an empty result.
 */
export async function readStockToday(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>, today: string) {
  if (!isIsoDate(today)) stockError('INVALID_DATE', 'Send today as YYYY-MM-DD.');
  const access = await readCountAccess(ctx, staff, branchId);
  const rows = async (read: { take: (count: number) => Promise<unknown[]> }) => job((await stockRead(ctx, () => read.take(ROWS))).length);

  const { db } = ctx;
  const [recount, expiredLots, due, transfersArriving, toApprove, requestsToOrder, heldDeliveries, toReview] = await Promise.all([
    access.receiver ? rows(db.query('stockLevels').withIndex('by_branchId_and_needsRecount', q =>
      q.eq('branchId', branchId).eq('needsRecount', true))) : undefined,
    // The clock, as the expired lots list reads it: a lot can expire at any time of day.
    access.lead ? rows(lotsInExpiryWindow(ctx, branchId, 'expired', Date.now())) : undefined,
    access.receiver ? deliveriesDue(ctx, staff, branchId, today, access.policy) : undefined,
    access.receiver && access.branch.state === 'active' ? transfersArrivingAt(ctx, branchId) : undefined,
    access.approver ? requestsToApprove(ctx, staff, branchId) : undefined,
    access.buyer ? rows(db.query('purchaseRequests').withIndex('by_branchId_and_status_and_fullyOrdered_and_updatedAt', q =>
      q.eq('branchId', branchId).eq('status', 'approved').lt('fullyOrdered', true))) : undefined,
    access.buyer ? rows(db.query('purchaseHolds').withIndex('by_branchId_and_status_and_createdAt', q =>
      q.eq('branchId', branchId).eq('status', 'open'))) : undefined,
    access.canLead ? countsToReview(ctx, staff, branchId, access.owner) : undefined,
  ]);
  return {
    recount, expiredLots, deliveriesDue: due, transfersArriving,
    requestsToApprove: toApprove, requestsToOrder, heldDeliveries, countsToReview: toReview,
  };
}

/** Today's low-stock number, for a requester. */
export async function readLowStock(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>) {
  const access = await readStockAccess(ctx, staff, branchId);
  return access.requester ? lowStock(ctx, branchId) : null;
}

/** The approvals bell's number: the same as Today's "requests to approve". Null: nothing this person may approve. */
export async function readRequestsWaiting(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>) {
  const access = await readStockAccess(ctx, staff, branchId);
  return access.approver ? await requestsToApprove(ctx, staff, branchId) ?? null : null;
}
