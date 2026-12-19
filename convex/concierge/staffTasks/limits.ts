import { HOUR, RateLimiter } from '@convex-dev/rate-limiter';
import { components } from '../../_generated/api';
import type { MutationCtx } from '../../_generated/server';
import { refuse } from '../../shared/refuse';

/** Per person (Clerk token identifier), on the app's existing rate-limiter component. */
export const ASK_AI_LIMITS = { prepares: 10, messages: 30 } as const;

const askAiLimiter = new RateLimiter(components.rateLimiter, {
  askAiPrepare: { kind: 'fixed window', rate: ASK_AI_LIMITS.prepares, period: HOUR },
  askAiMessage: { kind: 'fixed window', rate: ASK_AI_LIMITS.messages, period: HOUR },
});

async function spend(ctx: MutationCtx, name: 'askAiPrepare' | 'askAiMessage', tokenIdentifier: string, message: string) {
  const status = await askAiLimiter.limit(ctx, name, { key: tokenIdentifier });
  if (!status.ok) refuse('rate_limited', message, { retryAt: Date.now() + status.retryAfter, retryAfter: status.retryAfter });
}

/** One card (a change or an undo). The refusal carries `retryAt`; nothing is spent when the transaction fails. */
export function limitPrepare(ctx: MutationCtx, actor: { tokenIdentifier: string }) {
  return spend(ctx, 'askAiPrepare', actor.tokenIdentifier, 'Too many changes prepared this hour. Try again later.');
}

/** One chat message to the assistant (Ask AI chat, PR3). */
export function limitMessage(ctx: MutationCtx, actor: { tokenIdentifier: string }) {
  return spend(ctx, 'askAiMessage', actor.tokenIdentifier, 'Too many messages this hour. Try again later.');
}
