import { v } from 'convex/values';
import { internalMutation } from '../_generated/server';

const TILLS_PER_RUN = 500;

/**
 * Clears what the retired payment switch left on stored rows: the mode and its move on the checkout
 * settings (retiredPaymentSwitchFields), and each till's loaded panel. No code reads any of it. Run once
 * per deployment after this version is live, again with the `next` it answers until that is null; another
 * full run changes nothing. Once it answers all zeros everywhere, the fields can leave the schema.
 * CLI: bun run convex run maintenance/paymentRollout:clear '{"cursor":"<next>"}' (no argument the first time)
 */
export const clear = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.object({ settings: v.number(), tills: v.number(), next: v.union(v.string(), v.null()) }),
  handler: async (ctx, { cursor }) => {
    let settings = 0;
    for (const row of await ctx.db.query('commerceSettings').take(2)) {
      if (row.paymentsMode === undefined && row.cutover === undefined && row.cutoverStartedAt === undefined) continue;
      await ctx.db.patch(row._id, { paymentsMode: undefined, cutover: undefined, cutoverStartedAt: undefined });
      settings++;
    }
    const { page, isDone, continueCursor } = await ctx.db.query('tills').paginate({ numItems: TILLS_PER_RUN, cursor: cursor ?? null });
    let tills = 0;
    for (const { _id, paymentRollout } of page) {
      if (!paymentRollout || !paymentRollout.acknowledged && !paymentRollout.panels) continue;
      const { retired } = paymentRollout;
      await ctx.db.patch(_id, { paymentRollout: retired ? { retired } : undefined });
      tills++;
    }
    return { settings, tills, next: isDone ? null : continueCursor };
  },
});
