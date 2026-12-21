import { HOUR, RateLimiter } from '@convex-dev/rate-limiter';
import { components } from '../../_generated/api';
import type { MutationCtx } from '../../_generated/server';
import { refuse } from '../../shared/refuse';

/**
 * Per person (Clerk token identifier), on the app's existing rate-limiter component. Cards the AI prepares have their
 * own budget, so a chat turn (or text injected into one) can never use up the owner's Tasks-menu cards.
 */
export const ASK_AI_LIMITS = { prepares: 10, assistantPrepares: 6, messages: 30 } as const;

const askAiLimiter = new RateLimiter(components.rateLimiter, {
  askAiPrepare: { kind: 'fixed window', rate: ASK_AI_LIMITS.prepares, period: HOUR },
  askAiAssistantPrepare: { kind: 'fixed window', rate: ASK_AI_LIMITS.assistantPrepares, period: HOUR },
  askAiMessage: { kind: 'fixed window', rate: ASK_AI_LIMITS.messages, period: HOUR },
});

async function spend(ctx: MutationCtx, name: 'askAiPrepare' | 'askAiAssistantPrepare' | 'askAiMessage', tokenIdentifier: string, message: string) {
  const status = await askAiLimiter.limit(ctx, name, { key: tokenIdentifier });
  if (!status.ok) refuse('rate_limited', message, { retryAt: Date.now() + status.retryAfter, retryAfter: status.retryAfter });
}

/**
 * One card (a change or an undo), from the Tasks menu or a card's buttons, or (`assistant`) from the AI chat, on its own
 * budget. The refusal carries `retryAt`; nothing is spent when the transaction fails.
 */
export function limitPrepare(ctx: MutationCtx, actor: { tokenIdentifier: string }, source: 'menu' | 'assistant' = 'menu') {
  return source === 'assistant'
    ? spend(ctx, 'askAiAssistantPrepare', actor.tokenIdentifier, 'Too many changes prepared by the AI this hour. Use the Tasks menu or try again later.')
    : spend(ctx, 'askAiPrepare', actor.tokenIdentifier, 'Too many changes prepared this hour. Try again later.');
}

/** One chat message to the assistant (Ask AI chat, PR3). */
export function limitMessage(ctx: MutationCtx, actor: { tokenIdentifier: string }) {
  return spend(ctx, 'askAiMessage', actor.tokenIdentifier, 'Too many messages this hour. Try again later.');
}
