import type { QueryCtx } from '../_generated/server';
import { unknownQuestionQuality } from '../concierge/model';

const DAY = 86_400_000;
const SAMPLE_LIMIT = 24;

function percentile(sorted: number[], fraction: number) {
  return sorted.length ? sorted[Math.ceil(sorted.length * fraction) - 1] : null;
}

export async function readChatQuality(ctx: QueryCtx) {
  const now = Date.now();
  const since = now - 7 * DAY;
  const [sampled, unknowns] = await Promise.all([
    ctx.db.query('channelEvents').withIndex('by_eventType_and_createdAt', q => q.eq('eventType', 'message').gte('createdAt', since)).order('desc').take(SAMPLE_LIMIT * 4),
    unknownQuestionQuality(ctx, since),
  ]);
  // A coalesced line has no turn of its own; the turn that answered it is sampled instead.
  const recent = sampled.filter(event => event.status !== 'coalesced').slice(0, SAMPLE_LIMIT);
  const waits: number[] = [];
  let answered = 0, handoffs = 0, repeated = 0, observedAnswers = 0, duplicateAnswers = 0, uncertain = 0, failed = 0, reviewed = 0, supported = 0;
  for (const event of recent) {
    if (event.dispatchState === 'uncertain' || event.status === 'reconciliation') uncertain++;
    if (event.status === 'failed' || event.dispatchState === 'rejected') failed++;
    if (!event.sessionId || !event.userMessageId || (event.status !== 'replied' && event.sourceType !== 'callback')) continue;
    const start = event.processedAt ?? event.updatedAt;
    if (event.responseOutcome === 'answered') {
      answered++;
      if (event.evidenceReview !== undefined) {
        reviewed++;
        if (event.evidenceReview) supported++;
      }
      if (start + DAY <= now) {
        observedAnswers++;
        const next = await ctx.db.query('messages').withIndex('by_sessionId_and_role_and_timestamp', q =>
        q.eq('sessionId', event.sessionId!).eq('role', 'user').gt('timestamp', start).lte('timestamp', start + DAY)).first();
        if (next) repeated++;
      }
    }
    if (!event.responseOutcome) continue;
    const replies = await ctx.db.query('messages').withIndex('by_replyToMessageId', q => q.eq('replyToMessageId', event.userMessageId)).take(10);
    const accepted = replies.filter(reply => reply.role === 'assistant' && reply.sessionId === event.sessionId);
    const automated = accepted.filter(reply => !reply.source);
    const staff = accepted.find(reply => !!reply.source);
    // A handoff acknowledgment followed by a staff answer is the expected flow.
    if (automated.length > 1 || (event.responseOutcome !== 'needs_staff' && automated.length > 0 && staff)) duplicateAnswers++;
    if (event.responseOutcome === 'needs_staff') {
      handoffs++;
      const firstResponse = accepted.find(reply => !!reply.source && reply.timestamp >= start);
      if (firstResponse) waits.push(firstResponse.timestamp - start);
    }
  }
  waits.sort((a,b) => a-b);
  return { sampled: recent.length, limit: SAMPLE_LIMIT, answered, handoffs, repeated, observedAnswers, duplicateAnswers, uncertain, failed,
    reviewed, supported, completedWaits: waits.length, waitP50: percentile(waits, .5), waitP90: percentile(waits, .9), unknowns };
}
