import { changeCoupon } from './private/aiTasks/changeCoupon';
import { createCoupon } from './private/aiTasks/createCoupon';
import { makeTrackingLink } from './private/aiTasks/makeTrackingLink';
import { recordAdSpend } from './private/aiTasks/recordAdSpend';

/** The Ask AI jobs of this module, listed in convex/aiTasks.ts. */
export const marketingAiTasks = [createCoupon, changeCoupon, recordAdSpend, makeTrackingLink];
