import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx } from '../_generated/server';
import { maintenancePaused } from '../lib/maintenance';

export const cleanRateLimits = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (maintenancePaused()) return 0;
    const rows = await ctx.db.query('rateLimits').withIndex('by_expiresAt', q => q.lt('expiresAt', Date.now())).take(100);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === 100) await ctx.scheduler.runAfter(0, internal.messaging.maintenance.cleanRateLimits, {});
  },
});

const DAY_MS = 86_400_000;
/** P2-5 retention. Meta and LINE stop redelivering a webhook long before 14 days, so an event key is no longer needed for dedup. */
export const CHANNEL_EVENT_RETENTION_MS = 14 * DAY_MS;
/** `read` and `failed` never change again; `sent` and `delivered` may still get a status, so they are kept longer. */
export const PROVIDER_MESSAGE_FINAL_RETENTION_MS = 30 * DAY_MS;
export const PROVIDER_MESSAGE_RETENTION_MS = 90 * DAY_MS;
export const RETENTION_BATCH = 200;

/** One stage per (channel, status) prefix of the existing index; no full table scan. */
const EVENT_STAGES = (['line', 'facebook', 'instagram', 'whatsapp', 'web'] as const)
  .flatMap(channel => (['ignored', 'coalesced'] as const).map(status => ({ channel, status })));

/**
 * Only plain ignored/coalesced lines with no reply, draft or send of their own. Kept: a conversation's newest event (its inbox
 * projection) and the one for its latest guest message (staff composer), the channel's newest event (Settings' "last event"),
 * and any event a providerMessages row points to.
 */
async function purgeable(ctx: MutationCtx, event: Doc<'channelEvents'>, channelNewest?: Id<'channelEvents'>) {
  if (event._id === channelNewest || event.responseText !== undefined || event.staffDraft || event.dispatchState !== undefined || event.providerMessageIds?.length) return false;
  if (event.sessionId) {
    const sessionId = event.sessionId;
    const head = await ctx.db.query('channelEvents').withIndex('by_channel_and_sessionId', q => q.eq('channel', event.channel).eq('sessionId', sessionId)).order('desc').first();
    if (head?._id === event._id) return false;
    const session = await ctx.db.get(sessionId);
    if (session?.lastDeliveryStatus?._id === event._id || (event.userMessageId && session?.latestGuestMessageId === event.userMessageId)) return false;
  }
  return !(await ctx.db.query('providerMessages').withIndex('by_channelEventId', q => q.eq('channelEventId', event._id)).first());
}

/** Daily: bounded pages over each stage; each run reschedules itself with its cursor until every stage is done. */
export const purgeChannelEvents = internalMutation({
  args: { stage: v.optional(v.number()), cursor: v.optional(v.union(v.string(), v.null())), cutoff: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (maintenancePaused()) return 0;
    const stage = args.stage ?? 0, cutoff = args.cutoff ?? Date.now() - CHANNEL_EVENT_RETENTION_MS;
    const { channel, status } = EVENT_STAGES[stage];
    // A cursor stays valid because the query, including its cutoff, is identical in every run; protected rows are passed, never rescanned.
    const page = await ctx.db.query('channelEvents')
      .withIndex('by_channel_and_status_and_createdAt', q => q.eq('channel', channel).eq('status', status).lt('createdAt', cutoff))
      .paginate({ numItems: RETENTION_BATCH, cursor: args.cursor ?? null });
    const newest = page.page.length ? await ctx.db.query('channelEvents').withIndex('by_channel_and_createdAt', q => q.eq('channel', channel)).order('desc').first() : null;
    let deleted = 0;
    for (const event of page.page) {
      if (!(await purgeable(ctx, event, newest?._id))) continue;
      await ctx.db.delete(event._id);
      deleted++;
    }
    if (page.page.length) console.info(`channelEvents retention: ${channel}/${status} scanned ${page.page.length}, deleted ${deleted}`);
    const next = !page.isDone ? { stage, cursor: page.continueCursor, cutoff } : stage + 1 < EVENT_STAGES.length ? { stage: stage + 1, cursor: null, cutoff } : null;
    if (next) await ctx.scheduler.runAfter(0, internal.messaging.maintenance.purgeChannelEvents, next);
    return deleted;
  },
});

/** Daily: provider message ids past their window. Every row in each indexed range is eligible, so deleting advances the range. */
export const purgeProviderMessages = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (maintenancePaused()) return 0;
    const now = args.now ?? Date.now();
    let budget = RETENTION_BATCH;
    for (const [status, window] of [['read', PROVIDER_MESSAGE_FINAL_RETENTION_MS], ['failed', PROVIDER_MESSAGE_FINAL_RETENTION_MS],
      ['delivered', PROVIDER_MESSAGE_RETENTION_MS], ['sent', PROVIDER_MESSAGE_RETENTION_MS]] as const) {
      const rows = await ctx.db.query('providerMessages').withIndex('by_status_and_createdAt', q => q.eq('status', status).lt('createdAt', now - window)).take(budget);
      for (const row of rows) await ctx.db.delete(row._id);
      budget -= rows.length;
      if (!budget) break;
    }
    const deleted = RETENTION_BATCH - budget;
    if (deleted) console.info(`providerMessages retention: deleted ${deleted}`);
    if (!budget) await ctx.scheduler.runAfter(0, internal.messaging.maintenance.purgeProviderMessages, { now });
    return deleted;
  },
});
