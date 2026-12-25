/** Results links are kept a while after they ran out, so the card can say what was sent, then removed. */
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../auth/model';
import { DAY_MS } from '../shared/time';

const BATCH = 50;
export const LINK_KEPT_MS = 30 * DAY_MS;

export const purgeExpired = internalMutation({
  args: {},
  returns: v.number(),
  handler: async ctx => {
    const rows = await ctx.db.query('resultLinks').withIndex('by_expiresAt', q => q.lt('expiresAt', Date.now() - LINK_KEPT_MS)).take(BATCH);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === BATCH) await ctx.scheduler.runAfter(0, internal.visits.linkCleanup.purgeExpired, {});
    return rows.length;
  },
});
