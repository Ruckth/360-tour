import { v } from 'convex/values';
import { staffQuery } from '../auth/model';
import { readLowStock, readRequestsWaiting, readStockToday } from './private/stockToday';

const job = { count: v.number(), more: v.boolean() };
const waiting = v.optional(v.object(job));
const due = v.optional(v.object({ ...job, orderId: v.optional(v.id('purchaseOrders')), theirs: v.optional(v.literal(true)) }));

/**
 * Today's Stock line: the jobs waiting at the branch that the signed-in person's roles let them act on, each capped
 * at 9 (`more`: "9+"), with nothing for a job that is empty. Staff without a stock role get `{}`. `today` is the
 * resort's business date (YYYY-MM-DD), so the page asks again when the day changes.
 *
 * Low stock is `lowStock`'s. `requestsToApprove` leaves out the person's own requests, which the list also shows.
 * One delivery due, transfer or count names itself. `deliveriesDue.theirs`: someone else has to receive them all.
 */
export const summary = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), today: v.string() },
  returns: v.object({
    recount: waiting, expiredLots: waiting, deliveriesDue: due,
    transfersArriving: v.optional(v.object({ ...job, transferId: v.optional(v.id('stockTransfers')) })),
    requestsToApprove: waiting, requestsToOrder: waiting, heldDeliveries: waiting,
    countsToReview: v.optional(v.object({ ...job, sessionId: v.optional(v.id('stockCountSessions')) })),
  }),
  handler: (ctx, { branchId, today }) => readStockToday(ctx, ctx.staff, branchId, today),
});

/**
 * The low-stock job on Today's Stock line, for a requester at the branch; null for anyone else or when nothing is low.
 * `{ unknown: true }`: too many reorder points to tell. Its own query because it depends on up to 100 stock levels,
 * which every sale changes, so a sale doesn't rerun the rest of the line.
 */
export const lowStock = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches') },
  returns: v.union(v.null(), v.object(job), v.object({ unknown: v.literal(true) })),
  handler: (ctx, { branchId }) => readLowStock(ctx, ctx.staff, branchId),
});

/** Purchase requests waiting for this approver at the branch (never their own), for the approvals bell. */
export const requestsWaiting = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches') },
  returns: v.union(v.object(job), v.null()),
  handler: (ctx, { branchId }) => readRequestsWaiting(ctx, ctx.staff, branchId),
});
