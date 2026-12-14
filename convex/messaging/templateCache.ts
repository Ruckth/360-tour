import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation, internalQuery, type ActionCtx } from '../auth/model';
import { approvedUtilityTemplates, type UtilityTemplate } from './followUpDelivery';

type Env = Readonly<Record<string, string | undefined>>;

export const TEMPLATE_CACHE_TTL_MS = 15 * 60_000;
/** A larger list is served live rather than stored, keeping the row far under Convex's 1 MiB document limit. */
const MAX_CACHED_BYTES = 256 * 1024;

const businessAccountId = (env: Env) => env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim();
const templateValidator = v.object({ name: v.string(), language: v.string(), text: v.string() });

export const read = internalQuery({
  args: { businessAccountId: v.string() },
  handler: (ctx, args) => ctx.db.query('whatsappTemplateCache')
    .withIndex('by_businessAccountId', q => q.eq('businessAccountId', args.businessAccountId)).unique(),
});

export const store = internalMutation({
  args: { businessAccountId: v.string(), templates: v.array(templateValidator), fetchedAt: v.number() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query('whatsappTemplateCache')
      .withIndex('by_businessAccountId', q => q.eq('businessAccountId', args.businessAccountId)).unique();
    if (row) await ctx.db.patch(row._id, { templates: args.templates, fetchedAt: args.fetchedAt });
    else await ctx.db.insert('whatsappTemplateCache', args);
  },
});

export const invalidate = internalMutation({
  args: { businessAccountId: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query('whatsappTemplateCache')
      .withIndex('by_businessAccountId', q => q.eq('businessAccountId', args.businessAccountId)).unique();
    if (row) await ctx.db.delete(row._id);
  },
});

/**
 * Approved utility templates for the configured WhatsApp Business Account: the stored list while it is younger
 * than 15 minutes, otherwise one Graph read that replaces it. `fresh` skips the stored list.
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
  if (new TextEncoder().encode(JSON.stringify(templates)).length <= MAX_CACHED_BYTES) {
    await ctx.runMutation(internal.messaging.templateCache.store, { businessAccountId: key, templates, fetchedAt });
  }
  return templates;
}

/** A send refused because a template is missing, paused or disabled drops the stored list. */
export async function invalidateUtilityTemplates(ctx: ActionCtx, env: Env): Promise<void> {
  const key = businessAccountId(env);
  if (key) await ctx.runMutation(internal.messaging.templateCache.invalidate, { businessAccountId: key });
}
