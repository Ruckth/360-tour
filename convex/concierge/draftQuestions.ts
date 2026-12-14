import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { normalizeSuggestedQuestion } from '../shared/chatSuggestions';

/**
 * P2-6: removes the unknown-question record a discarded draft made of `question` in this chat since `since`
 * (the start of the draft's attempt), so only the regenerated turn's record stays. An older record the draft only touched is kept.
 */
export async function dropDraftUnknownQuestion(ctx: MutationCtx, sessionId: Id<'conversations'>, question: string, since: number) {
  const rows = await ctx.db.query('chatUnknownQuestions')
    .withIndex('by_sessionId_and_normalizedQuestion', q => q.eq('sessionId', sessionId).eq('normalizedQuestion', normalizeSuggestedQuestion(question.trim())))
    .take(10);
  for (const row of rows) if (row.status === 'new' && row.createdAt >= since) await ctx.db.delete(row._id);
}
