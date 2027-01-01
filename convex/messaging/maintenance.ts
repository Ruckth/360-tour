import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalMutation } from '../auth/model';
import { flags } from '../lib/env';
import { maintenancePaused } from '../lib/maintenance';
import { chatPhoneFields } from './adminChatMetadata';
import { settleChannelAi } from '../settings/model';
import { CHAT_APPS } from '../shared/siteSettings';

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
/**
 * P2-5 retention. A webhook is redelivered only after a non-200 reply, and `ingress.accept` stores the row before answering 200,
 * so a delivered event is never redelivered. Even so, 14 days is past every retry window: WhatsApp up to 7 days, Messenger and
 * Instagram (Graph) up to 36 hours, LINE undisclosed and off by default.
 */
export const CHANNEL_EVENT_RETENTION_MS = 14 * DAY_MS;
/** `read` and `failed` never change again; `sent` and `delivered` may still get a status, so they are kept longer. */
export const PROVIDER_MESSAGE_FINAL_RETENTION_MS = 30 * DAY_MS;
export const PROVIDER_MESSAGE_RETENTION_MS = 90 * DAY_MS;
export const EVENT_RETENTION_BATCH = 100;
export const PROVIDER_RETENTION_BATCH = 200;
const EVENT_PAGE_BYTES = 4 * 1024 * 1024;

/** One stage per (channel, status) prefix of the existing index; no full table scan. */
const EVENT_STAGES = (['line', 'facebook', 'instagram', 'whatsapp', 'web'] as const)
  .flatMap(channel => (['ignored', 'coalesced'] as const).map(status => ({ channel, status })));

function retentionOn(job: string) {
  if (flags.messagingRetention()) return true;
  console.info(`${job} retention is off (MESSAGING_RETENTION=off)`);
  return false;
}

/**
 * Settings' "last event" for a social channel. Read only when the channel has nothing since the cutoff: otherwise its newest event
 * is newer than the cutoff, so never purgeable, and reading the live tip would conflict with every new webhook.
 */
export async function channelNewest(ctx: MutationCtx, channel: Doc<'channelEvents'>['channel'], cutoff: number) {
  if (channel === 'web') return undefined;
  const recent = await ctx.db.query('channelEvents').withIndex('by_channel_and_createdAt', q => q.eq('channel', channel).gte('createdAt', cutoff)).first();
  if (recent) return undefined;
  return (await ctx.db.query('channelEvents').withIndex('by_channel_and_createdAt', q => q.eq('channel', channel)).order('desc').first())?._id;
}

/**
 * Only plain ignored/coalesced lines with no reply, draft, send, tool result or attachment (guest media lives only there). Kept: a
 * conversation's newest event (its inbox projection) and the one for its latest guest message (staff composer), the channel's
 * newest event, and any event a providerMessages row points to. Session lookups are memoized for the batch.
 */
function purgeCheck(ctx: MutationCtx, newest: Id<'channelEvents'> | undefined) {
  const sessions = new Map<string, Promise<{ head?: Id<'channelEvents'>; projected?: Id<'channelEvents'>; latestGuest?: Id<'messages'> }>>();
  const sessionHeads = (channel: Doc<'channelEvents'>['channel'], sessionId: Id<'conversations'>) => {
    let found = sessions.get(sessionId);
    if (!found) {
      found = Promise.all([
        ctx.db.query('channelEvents').withIndex('by_channel_and_sessionId', q => q.eq('channel', channel).eq('sessionId', sessionId)).order('desc').first(),
        ctx.db.get(sessionId),
      ]).then(([head, session]) => ({ head: head?._id, projected: session?.lastDeliveryStatus?._id, latestGuest: session?.latestGuestMessageId }));
      sessions.set(sessionId, found);
    }
    return found;
  };
  return async (event: Doc<'channelEvents'>) => {
    if (event._id === newest || event.responseText !== undefined || event.staffDraft || event.dispatchState !== undefined
      || event.providerMessageIds?.length || event.toolResults?.length || event.attachments?.length) return false;
    if (!event.sessionId) return true;
    const heads = await sessionHeads(event.channel, event.sessionId);
    if (heads.head === event._id || heads.projected === event._id || (event.userMessageId && heads.latestGuest === event.userMessageId)) return false;
    // providerMessages rows exist only for Meta channels, and always with a conversation.
    if (event.channel === 'line' || event.channel === 'web') return true;
    return !(await ctx.db.query('providerMessages').withIndex('by_channelEventId', q => q.eq('channelEventId', event._id)).first());
  };
}

/** Daily: bounded pages over each stage; each run reschedules itself with its cursor until every stage is done. */
export const purgeChannelEvents = internalMutation({
  args: { stage: v.optional(v.number()), cursor: v.optional(v.union(v.string(), v.null())), cutoff: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (maintenancePaused()) return 0;
    // An app nobody has written to since the release gets its answer written down too, while the old lines are there.
    if (!args.stage && !args.cursor) for (const app of CHAT_APPS) await settleChannelAi(ctx, app);
    if (!retentionOn('channelEvents')) return 0;
    const stage = args.stage ?? 0, cutoff = args.cutoff ?? Date.now() - CHANNEL_EVENT_RETENTION_MS;
    const current = EVENT_STAGES[stage];
    if (!current) return 0;
    const { channel, status } = current;
    // A cursor stays valid because the query, including its cutoff, is identical in every run; protected rows are passed, not rescanned.
    const page = await ctx.db.query('channelEvents')
      .withIndex('by_channel_and_status_and_createdAt', q => q.eq('channel', channel).eq('status', status).lt('createdAt', cutoff))
      .paginate({ numItems: EVENT_RETENTION_BATCH, cursor: args.cursor ?? null, maximumBytesRead: EVENT_PAGE_BYTES });
    const purgeable = purgeCheck(ctx, page.page.length ? await channelNewest(ctx, channel, cutoff) : undefined);
    let deleted = 0;
    for (const event of page.page) {
      if (!(await purgeable(event))) continue;
      await ctx.db.delete(event._id);
      deleted++;
    }
    console.info(`channelEvents retention: ${channel}/${status} scanned ${page.page.length}, deleted ${deleted}`);
    const next = !page.isDone ? { stage, cursor: page.continueCursor, cutoff } : stage + 1 < EVENT_STAGES.length ? { stage: stage + 1, cursor: null, cutoff } : null;
    if (next) await ctx.scheduler.runAfter(0, internal.messaging.maintenance.purgeChannelEvents, next);
    return deleted;
  },
});

/** Daily: provider message ids past their window. Every row in each indexed range is eligible, so deleting advances the range. */
export const purgeProviderMessages = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (maintenancePaused() || !retentionOn('providerMessages')) return 0;
    const now = args.now ?? Date.now();
    let budget = PROVIDER_RETENTION_BATCH;
    for (const [status, window] of [['read', PROVIDER_MESSAGE_FINAL_RETENTION_MS], ['failed', PROVIDER_MESSAGE_FINAL_RETENTION_MS],
      ['delivered', PROVIDER_MESSAGE_RETENTION_MS], ['sent', PROVIDER_MESSAGE_RETENTION_MS]] as const) {
      const rows = await ctx.db.query('providerMessages').withIndex('by_status_and_createdAt', q => q.eq('status', status).lt('createdAt', now - window)).take(budget);
      for (const row of rows) await ctx.db.delete(row._id);
      budget -= rows.length;
      if (!budget) break;
    }
    const deleted = PROVIDER_RETENTION_BATCH - budget;
    console.info(`providerMessages retention: deleted ${deleted}`);
    if (!budget) await ctx.scheduler.runAfter(0, internal.messaging.maintenance.purgeProviderMessages, { now });
    return deleted;
  },
});

const CHAT_FILL_BATCH = 100;
/**
 * One-time fill, started by hand: gives chats saved before it the digits that number search reads by index.
 * Until then they are found as before (among the newest chats, or by the whole number). Safe to run again,
 * from the start or from any cursor.
 * `npx convex run --prod messaging/maintenance:fillChatPhoneSearch '{}'`
 */
export const fillChatPhoneSearch = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ checked: v.number(), written: v.number(), isDone: v.boolean() }),
  handler: async (ctx, { cursor }) => {
    const result = await ctx.db.query('conversations').order('asc').paginate({ numItems: CHAT_FILL_BATCH, cursor: cursor ?? null });
    let written = 0;
    for (const chat of result.page) {
      const fields = chatPhoneFields(chat);
      if (chat.visitorPhoneDigits === fields.visitorPhoneDigits && chat.visitorPhoneLast4 === fields.visitorPhoneLast4) continue;
      await ctx.db.patch(chat._id, fields);
      written++;
    }
    if (!result.isDone) await ctx.scheduler.runAfter(0, internal.messaging.maintenance.fillChatPhoneSearch, { cursor: result.continueCursor });
    return { checked: result.page.length, written, isDone: result.isDone };
  },
});
