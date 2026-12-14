import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';

/** P1-4: the guest lines a coalesced turn answers, oldest first, for the guards that read the guest's words. */
export async function burstText(ctx: QueryCtx, event: Doc<'channelEvents'>) {
  const through = event.coalescedCount && event.sessionId && event.userMessageId ? await ctx.db.get(event.userMessageId) : null;
  if (!through) return undefined;
  // A burst never spans a sticker or media line; the acknowledgement filter only guards that assumption.
  const lines = (await ctx.db.query('messages')
    .withIndex('by_sessionId_and_role', q => q.eq('sessionId', through.sessionId).eq('role', 'user').lte('_creationTime', through._creationTime))
    .order('desc').take(event.coalescedCount! + 5)).filter(line => !line.ack).slice(0, event.coalescedCount! + 1);
  return lines.reverse().map(line => line.content).join('\n');
}
