import { ConvexError, type Value } from 'convex/values';

/**
 * Throws a refusal that guests and staff can read. Production redacts a plain `Error` to
 * "Server Error", while a `ConvexError` keeps its data, so every user-facing refusal uses this.
 * `error.message` mirrors the sentence (as `new ConvexError('text')` does), so logs and existing
 * `error.message` checks read the same text.
 *
 * Keep a plain `Error` only for invariants, provider failures and AI-turn plumbing.
 */
export function refuse(code: string, message: string, data?: Record<string, Value>): never {
  const error = new ConvexError({ ...data, code, message });
  error.message = message;
  throw error;
}
