import { v } from 'convex/values';
import { internalMutation, maintenancePaused, staffQuery } from '../auth/model';
import { flags } from '../lib/env';
import { ownsThread, replyText } from '../shared/staffAssistant';

/**
 * Ask AI's answer while it is being written: one short-lived row per chat, apart from the messages, so a save re-runs only
 * the small query below and not the whole chat. staffAssistantTurn.finish deletes the row as it stores the reply.
 * In a file of its own because it runs several times per answer: Convex loads all code a function can reach on each call.
 */

/** The words so far. False once nobody waits for them: a newer message took over, or the chat was switched off. */
export const save = internalMutation({
  args: { threadId: v.id('staffAssistantThreads'), messageId: v.id('staffAssistantMessages'), text: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { threadId, messageId, text }) => {
    if (maintenancePaused() || !flags.askAiChat()) return false;
    const thread = await ctx.db.get(threadId);
    if (!thread || !ownsThread(thread, messageId)) return false;
    const words = { threadId, messageId, text: replyText(text) };
    const row = await ctx.db.query('staffAssistantWords').withIndex('by_threadId', q => q.eq('threadId', threadId)).unique();
    if (row) await ctx.db.patch(row._id, words);
    else await ctx.db.insert('staffAssistantWords', words);
    return true;
  },
});

/** What the AI has written so far, for the chat's own owner; empty before the first words and after the reply. */
export const shown = staffQuery({
  capability: 'manageTeam',
  args: { threadId: v.id('staffAssistantThreads') },
  returns: v.string(),
  handler: async (ctx, { threadId }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || thread.tokenIdentifier !== ctx.staff.tokenIdentifier) return '';
    const row = await ctx.db.query('staffAssistantWords').withIndex('by_threadId', q => q.eq('threadId', threadId)).unique();
    return row && ownsThread(thread, row.messageId) ? row.text : '';
  },
});
