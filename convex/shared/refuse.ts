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

/** The sentence a refusal carries: `data.message`, or string `data`. Undefined for anything else. */
export function readRefusalMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('data' in error)) return undefined;
  const data: unknown = error.data;
  if (typeof data === 'string') return data || undefined;
  if (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string') return data.message || undefined;
  return undefined;
}
