import type { QueryCtx } from '../_generated/server';

export async function unknownQuestionQuality(ctx: QueryCtx, since: number) {
  const limit = 100;
  const rows = await ctx.db
    .query('chatUnknownQuestions')
    .withIndex('by_createdAt', (q) => q.gte('createdAt', since))
    .order('desc')
    .take(limit + 1);
  const sample = rows.slice(0, limit);
  return {
    sampled: sample.length,
    capped: rows.length > limit,
    resolvedWithFact: sample.filter(
      (row) => row.status === 'resolved' && row.resolvedFactId,
    ).length,
  };
}
