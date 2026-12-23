// invariant-only: plain Errors here are AI turn and tool plumbing, read by the model rather than a person. User-facing refusals use shared/refuse.
import { HOUR, RateLimiter, type RateLimitConfig } from '@convex-dev/rate-limiter';
import { components } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { getSiteSettingsRow } from '../settings/model';
import { CHAT_REPLY_LIMIT_DEFAULTS, resolveChatReplyLimits } from '../shared/siteSettings';

/** Keep at least 50 replies per shard; small allowances must admit even a single reply. */
export function channelLimitConfig(rate: number): RateLimitConfig {
  return { kind: 'fixed window', rate, period: HOUR, ...(rate >= 500 ? { shards: 10 } : {}) };
}

export const chatLimiter = new RateLimiter(components.rateLimiter, {
  session: { kind: 'fixed window', rate: CHAT_REPLY_LIMIT_DEFAULTS.perChat, period: HOUR },
  global: channelLimitConfig(CHAT_REPLY_LIMIT_DEFAULTS.web),
});

/**
 * The component stores a remaining balance per name, so a non-default allowance gets its own name:
 * a changed limit (or shard layout) never inherits a balance counted under another limit.
 */
function budgetName(base: 'session' | 'global', rate: number, defaultRate: number) {
  return rate === defaultRate ? base : `${base}:${rate}`;
}

/** The two fixed-window budgets a reply spends: one per chat, one per channel. */
async function admissionBudgets(ctx: QueryCtx, sessionId: Id<'conversations'>) {
  const session = await ctx.db.get(sessionId);
  if (!session) throw new Error('Session not found');
  if (session.channel === 'email' || session.channel === 'sms') throw new Error('Staff-owned channels are never answered automatically');
  const limits = resolveChatReplyLimits(await getSiteSettingsRow(ctx));
  const perChat = limits.perChat, channel = limits[session.channel];
  return [
    { name: budgetName('session', perChat, CHAT_REPLY_LIMIT_DEFAULTS.perChat), key: sessionId as string, config: { kind: 'fixed window', rate: perChat, period: HOUR } as RateLimitConfig },
    { name: budgetName('global', channel, CHAT_REPLY_LIMIT_DEFAULTS[session.channel]), key: session.channel as string, config: channelLimitConfig(channel) },
  ];
}

/** Both admissions and the message commit atomically; duplicate retries consume neither. */
export async function consumeChatAdmission(ctx: MutationCtx, sessionId: Id<'conversations'>) {
  for (const budget of await admissionBudgets(ctx, sessionId)) await chatLimiter.limit(ctx, budget.name, { key: budget.key, config: budget.config, throws: true });
}

/**
 * An early draft is an AI call the guest's turn may never use, so drafts have their own allowance, as large as
 * the replies': a chat that keeps typing can at most double the AI calls its limits allow. No room means no draft.
 */
export async function takeDraftBudget(ctx: MutationCtx, sessionId: Id<'conversations'>) {
  const budgets = await admissionBudgets(ctx, sessionId);
  if (!await haveRoom(ctx, budgets)) return false;
  for (const budget of budgets) {
    if (!(await chatLimiter.limit(ctx, `draft-${budget.name}`, { key: budget.key, config: budget.config })).ok) return false;
  }
  return true;
}

/** Whether a reply would be admitted now, without spending anything. */
export async function chatAdmissionOpen(ctx: QueryCtx, sessionId: Id<'conversations'>) {
  return await haveRoom(ctx, await admissionBudgets(ctx, sessionId));
}

async function haveRoom(ctx: QueryCtx, budgets: Awaited<ReturnType<typeof admissionBudgets>>) {
  for (const budget of budgets) {
    if (!(await chatLimiter.check(ctx, budget.name, { key: budget.key, config: budget.config })).ok) return false;
  }
  return true;
}
