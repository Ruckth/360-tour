import { v } from 'convex/values';
import { internalMutation } from '../auth/model';
import { resumeNextPage, resumeWaitingEmail } from './private/aiTasks/resumeWaitingEmail';

/** The Ask AI jobs of this module, listed in convex/aiTasks.ts. */
export const messagingAiTasks = [resumeWaitingEmail];

/** The next page of a long resume, scheduled by the job itself. */
export const continueResume = internalMutation({
  args: { changeId: v.id('staffTaskChanges'), step: v.number() },
  returns: v.null(),
  handler: async (ctx, { changeId, step }) => await resumeNextPage(ctx, changeId, step),
});
