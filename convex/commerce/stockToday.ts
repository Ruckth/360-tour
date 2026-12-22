import { v } from 'convex/values';
import { staffQuery } from '../auth/model';
import { readStockToday } from './private/stockToday';

const job = { count: v.number(), more: v.boolean() };
const waiting = v.optional(v.object(job));

/**
 * Today's Stock line: the jobs waiting at the branch that the signed-in person's roles let them act on, each capped
 * at 9 (`more`: "9+"), with nothing for a job that is empty. Staff without a stock role get `{}`. `today` is the
 * resort's business date (YYYY-MM-DD), so the page asks again when the day changes.
 *
 * `lowStock` is answered only where the branch has at most 9 reorder points; past that it is left out even when
 * items are low. `requestsToApprove` leaves out the person's own requests, which the list also shows.
 */
export const summary = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), today: v.string() },
  returns: v.object({
    recount: waiting, expiredLots: waiting, lowStock: waiting, deliveriesDue: waiting,
    transfersArriving: v.optional(v.object({ ...job, transferId: v.optional(v.id('stockTransfers')) })),
    requestsToApprove: waiting, requestsToOrder: waiting, heldDeliveries: waiting,
    countsToReview: v.optional(v.object({ ...job, sessionId: v.optional(v.id('stockCountSessions')) })),
  }),
  handler: (ctx, { branchId, today }) => readStockToday(ctx, ctx.staff, branchId, today),
});
