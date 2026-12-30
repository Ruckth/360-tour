import { ConvexError, type Value } from 'convex/values';

const PLAIN: Record<string, string> = {
  'Not authorized': 'You don’t have access to this. Ask the owner.',
  'Chat desk access required': 'Chats aren’t open to you. Ask the owner.',
};

/** A save made over an older version than the stored one would undo a colleague's change. No version: an older client, which still saves. */
export function refuseOlderSave(stored: number, opened: number | undefined) {
  if (opened !== undefined && opened !== stored) refuse('stale_save', 'Someone else saved this while you had it open, so nothing was saved. Check their change, then save again.');
}

/**
 * Throws a refusal that guests and staff can read. Production redacts a plain `Error` to
 * "Server Error", while a `ConvexError` keeps its data, so every user-facing refusal uses this.
 * `error.message` mirrors the sentence (as `new ConvexError('text')` does), so logs and existing
 * `error.message` checks read the same text.
 *
 * A refusal for missing access is thrown from many places with the log's short words; a person reads one sentence
 * that says whom to ask (PLAIN), and `error.message` keeps the short ones.
 *
 * Keep a plain `Error` only for invariants, provider failures and AI-turn plumbing.
 */
export function refuse(code: string, message: string, data?: Record<string, Value>): never {
  const error = new ConvexError({ ...data, code, message: PLAIN[message] ?? message });
  error.message = message;
  throw error;
}
