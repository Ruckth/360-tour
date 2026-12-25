import { HOUR, RateLimiter } from '@convex-dev/rate-limiter';
import { components } from '../../_generated/api';
import type { MutationCtx } from '../../_generated/server';
import type { CustomerActor } from '../../auth/model';

/**
 * Failed tries to name a customer by phone or email, per person. Without it a list without `openAll`
 * could be used to find out who is a customer. Only a try that didn't work counts, and the refusal is
 * returned, never thrown: a thrown error would undo the count.
 */
export const GUESSES_PER_HOUR = 5;
const limiter = new RateLimiter(components.rateLimiter, { customerGuess: { kind: 'fixed window', rate: GUESSES_PER_HOUR, period: HOUR } });

/** When this person may try again, or null while they may. `openAll` searches everyone, so it has no limit. */
export async function guessWait(ctx: MutationCtx, actor: CustomerActor): Promise<number | null> {
  if (actor.permissions.includes('openAll')) return null;
  const status = await limiter.check(ctx, 'customerGuess', { key: actor.tokenIdentifier });
  return status.ok ? null : Date.now() + status.retryAfter;
}

export async function countGuess(ctx: MutationCtx, actor: CustomerActor) {
  if (!actor.permissions.includes('openAll')) await limiter.limit(ctx, 'customerGuess', { key: actor.tokenIdentifier });
}
