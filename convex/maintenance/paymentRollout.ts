import { v } from 'convex/values';
import { internalMutation } from '../_generated/server';

const TILLS = 500;

/**
 * Clears what the retired payment switch left on stored rows: the mode and its move on the checkout
 * settings (retiredPaymentSwitchFields), and each till's loaded panel. No code reads any of it. Run once
 * per deployment after this version is live; a second run changes nothing. Once it answers all zeros
 * everywhere, the fields can leave the schema.
 * CLI: bun run convex run maintenance/paymentRollout:clear
 */
export const clear = internalMutation({
  args: {},
  returns: v.object({ settings: v.number(), tills: v.number(), more: v.boolean() }),
  handler: async ctx => {
    let settings = 0;
    for (const row of await ctx.db.query('commerceSettings').take(2)) {
      if (row.paymentsMode === undefined && row.cutover === undefined && row.cutoverStartedAt === undefined) continue;
      await ctx.db.patch(row._id, { paymentsMode: undefined, cutover: undefined, cutoverStartedAt: undefined });
      settings++;
    }
    const rows = await ctx.db.query('tills').take(TILLS + 1);
    let tills = 0;
    for (const { _id, paymentRollout } of rows.slice(0, TILLS)) {
      if (!paymentRollout || !paymentRollout.acknowledged && !paymentRollout.panels) continue;
      const { retired } = paymentRollout;
      await ctx.db.patch(_id, { paymentRollout: retired ? { retired } : undefined });
      tills++;
    }
    return { settings, tills, more: rows.length > TILLS };
  },
});
