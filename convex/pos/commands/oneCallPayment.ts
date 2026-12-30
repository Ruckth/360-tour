import type { RegisteredMutation } from 'convex/server';
import { v } from 'convex/values';
import { api } from '../../_generated/api';
import type { MutationCtx } from '../../_generated/server';
import { staffMutation } from '../../auth/model';
import { everyPartTaken } from '../../shared/orderMath';
import { fundedAmounts } from '../private/creditSpend';
import { roomLeft } from '../private/paperGaps';
import { reviewedStock } from '../private/paymentCommerce';
import type { armPaymentLeg } from './armPaymentLeg';
import { recordPaymentArgs, type recordPaymentLeg } from './recordPaymentLeg';
import type { settlePaymentAttempt } from './settleOrder';
import { startPaymentArgs, type startPaymentAttempt } from './startPaymentAttempt';

/*
 * Two steps of a payment in one call, where the second always follows the first and nobody decides anything between them:
 * start and arm (tap Cash, see what to collect), and record the last part and settle (Confirm, see the receipt). Each step
 * is the command itself, called as a nested mutation with its own arguments, so its checks, retry key, limits, holds and
 * history are the ones it has alone, and the two are saved together.
 *
 * A second step that breaks undoes only itself: what the first one did stays and the answer says so (`null`). The till then
 * asks for the second alone, as it does for a bill too large for both, and hears from it what is wrong. A refusal is an
 * answer, not a break. Older tills, and every payment with something to decide in between, use the commands on their own.
 */

type Answer<Command> = Command extends RegisteredMutation<'public', never, infer Returned> ? Awaited<Returned> : never;

async function orAlone<T>(step: string, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    console.error(`Payment: ${step} was left for its own call`, error instanceof Error ? error.name : 'error');
    return null;
  }
}
/** What the second step may use, so that running out there never undoes the first. */
const within = async (ctx: MutationCtx) => ({ transactionLimits: await roomLeft(ctx) });

/** Claims the bill and puts out its first part: startPaymentAttempt, then armPaymentLeg. */
export const startAndArm = staffMutation({
  capability: 'checkout',
  args: { ...startPaymentArgs, legKey: v.string(), stockReview: v.optional(reviewedStock) },
  handler: async (ctx, { legKey, stockReview, ...args }): Promise<{ started: Answer<typeof startPaymentAttempt>; armed: Answer<typeof armPaymentLeg> | null }> => {
    const started = await ctx.runMutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, args);
    if (started.status !== 'ready' && started.status !== 'resume_required') return { started, armed: null };
    const { attemptId, ownerRevision } = started.attempt, { tillId, tabKey, load } = args;
    const armed = await orAlone('arm', async () => ctx.runMutation(api.pos.commands.armPaymentLeg.armPaymentLeg,
      { attemptId, ownerRevision, tillId, tabKey, load, legKey, stockReview }, await within(ctx)));
    return { started, armed };
  },
});

/**
 * Records a part and, when nothing is left to take, saves the sale: recordPaymentLeg, then settlePaymentAttempt. `settled`
 * is null when a part is still to come, and when only the part could be saved.
 */
export const recordAndSettle = staffMutation({
  capability: 'checkout',
  args: { ...recordPaymentArgs, stockReview: v.optional(reviewedStock), notifyGuest: v.optional(v.boolean()) },
  handler: async (ctx, { stockReview, notifyGuest, ...args }): Promise<{ recorded: Answer<typeof recordPaymentLeg>; settled: Answer<typeof settlePaymentAttempt> | null }> => {
    const recorded = await ctx.runMutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, args);
    if (recorded.status !== 'recorded' || args.outcome !== 'taken' || args.kind === 'give_back') return { recorded, settled: null };
    const { status, reviewedRequest, legs } = recorded.attempt;
    // Sent again after its answer was lost: the sale is saved by now, and settling gives the same receipt.
    const last = status === 'settled' || (status === 'collecting' || status === 'recovering')
      && everyPartTaken({ recovering: status === 'recovering', due: reviewedRequest.due, vouchers: fundedAmounts(reviewedRequest), legs });
    if (!last) return { recorded, settled: null };
    const { attemptId, ownerRevision, tillId, tabKey } = args;
    const settled = await orAlone('settle', async () => ctx.runMutation(api.pos.commands.settleOrder.settlePaymentAttempt,
      { attemptId, ownerRevision, tillId, tabKey, stockReview, notifyGuest }, await within(ctx)));
    return { recorded, settled };
  },
});
