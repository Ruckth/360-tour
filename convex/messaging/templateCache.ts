import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { internalMutation, internalQuery, type ActionCtx, type QueryCtx } from '../auth/model';
import { approvedUtilityTemplates, type UtilityTemplate } from './followUpDelivery';

type Env = Readonly<Record<string, string | undefined>>;

export const TEMPLATE_CACHE_TTL_MS = 15 * 60_000;
/** A larger list is served live rather than stored, keeping the row far under Convex's 1 MiB document limit. */
const MAX_CACHED_BYTES = 256 * 1024;

const businessAccountId = (env: Env) => env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim();
const templateValidator = v.object({ name: v.string(), language: v.string(), text: v.string() });

const row = (ctx: Pick<QueryCtx, 'db'>, businessAccountId: string) => ctx.db.query('whatsappTemplateCache')
  .withIndex('by_businessAccountId', q => q.eq('businessAccountId', businessAccountId)).unique();
/** A list fetched no later than the last invalidation is stale. */
const current = (cache: Doc<'whatsappTemplateCache'>) => cache.invalidatedAt === undefined || cache.fetchedAt > cache.invalidatedAt;

export const read = internalQuery({
  args: { businessAccountId: v.string() },
  handler: async (ctx, args) => {
    const cache = await row(ctx, args.businessAccountId);
    return cache && current(cache) ? { templates: cache.templates, fetchedAt: cache.fetchedAt } : null;
  },
});

/** Keeps the newest list: a read that started before the stored one, or before an invalidation, is dropped. */
export const store = internalMutation({
  args: { businessAccountId: v.string(), templates: v.array(templateValidator), fetchedAt: v.number() },
  handler: async (ctx, args) => {
    const cache = await row(ctx, args.businessAccountId);
    if (!cache) {
      await ctx.db.insert('whatsappTemplateCache', args);
      return;
    }
    if (args.fetchedAt < cache.fetchedAt || (cache.invalidatedAt !== undefined && args.fetchedAt <= cache.invalidatedAt)) return;
    const unchanged = JSON.stringify(cache.templates) === JSON.stringify(args.templates);
    await ctx.db.patch(cache._id, unchanged ? { fetchedAt: args.fetchedAt } : { templates: args.templates, fetchedAt: args.fetchedAt });
  },
});

/**
 * Marks the stored list stale and empties it; the row stays so an older in-flight read cannot restore it.
 * With `fetchedAt` (an oversized read), a list stored by a newer read is kept.
 */
export const invalidate = internalMutation({
  args: { businessAccountId: v.string(), fetchedAt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const cache = await row(ctx, args.businessAccountId);
    if (cache && args.fetchedAt !== undefined && cache.fetchedAt > args.fetchedAt) return;
    const now = Date.now();
    if (cache) await ctx.db.patch(cache._id, { templates: [], invalidatedAt: now });
    else await ctx.db.insert('whatsappTemplateCache', { businessAccountId: args.businessAccountId, templates: [], fetchedAt: 0, invalidatedAt: now });
  },
});

/**
 * Approved utility templates for the configured WhatsApp Business Account: the stored list while it is younger
 * than 15 minutes, otherwise one Graph read that replaces it. `fresh` always reads Graph (sends use it).
 */
export async function utilityTemplates(ctx: ActionCtx, env: Env, options: { fresh?: boolean; fetchTemplates?: typeof approvedUtilityTemplates } = {}): Promise<UtilityTemplate[]> {
  const fetchTemplates = options.fetchTemplates ?? approvedUtilityTemplates;
  const key = businessAccountId(env);
  if (!key) return await fetchTemplates(env);
  if (!options.fresh) {
    const cached = await ctx.runQuery(internal.messaging.templateCache.read, { businessAccountId: key });
    if (cached && Date.now() - cached.fetchedAt < TEMPLATE_CACHE_TTL_MS) return cached.templates;
  }
  const fetchedAt = Date.now();
  const templates = await fetchTemplates(env);
  // An oversized list is served live and clears the stored one, so a smaller stale list is never served.
  // The cache write is best effort: it must never block options or a send.
  await (new TextEncoder().encode(JSON.stringify(templates)).length <= MAX_CACHED_BYTES
    ? ctx.runMutation(internal.messaging.templateCache.store, { businessAccountId: key, templates, fetchedAt })
    : ctx.runMutation(internal.messaging.templateCache.invalidate, { businessAccountId: key, fetchedAt })
  ).catch(() => undefined);
  return templates;
}

/** A send refused because a template is missing, paused or disabled drops the stored list. */
export async function invalidateUtilityTemplates(ctx: ActionCtx, env: Env): Promise<void> {
  const key = businessAccountId(env);
  if (key) await ctx.runMutation(internal.messaging.templateCache.invalidate, { businessAccountId: key });
}
