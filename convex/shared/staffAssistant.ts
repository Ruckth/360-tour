import { v, type Infer } from 'convex/values';

/**
 * Ask AI chat: pure rules shared by the backend turn and the browser. No server imports.
 * The chat only prepares cards (convex/shared/staffTasks.ts); nothing it says changes anything.
 */

/** One chat message, after trimming. */
export const MAX_MESSAGE_CHARS = 2000;
/** Quick-reply chips the AI may offer with a question, and how long each may be. */
export const MAX_CHOICES = 6;
export const MAX_CHOICE_CHARS = 80;
export const THREAD_TITLE_CHARS = 80;
/**
 * A turn that has not answered after this long reads as finished: the typing dots stop and the person may send again.
 * The turn itself gives up after 25 seconds, so this only matters when it crashed before it could say so.
 */
export const TURN_STALE_MS = 60_000;

/**
 * Whether `messageId`'s turn still owns the thread. A newer message replaces pendingTurn, so an older turn that is still
 * running can no longer prepare a card (it would replace the newer turn's card) or store its reply.
 */
export function ownsThread(thread: { pendingTurn?: { messageId: string } }, messageId: string): boolean {
  return thread.pendingTurn?.messageId === messageId;
}
export const SUPERSEDED_TURN = 'A newer message took over this conversation; this call did not run. Stop and reply briefly.';

/** An answer as it is shown and stored. Cut by code points, so a Thai or emoji character is never split in half. */
export const replyText = (text: string): string => [...text.trim()].slice(0, MAX_MESSAGE_CHARS).join('');

/**
 * Assistant messages the server words by key, so the browser can say them in the viewer's language:
 * unavailable (the model failed or timed out), off (ASK_AI_ENABLED=0), noAccess (the grant was revoked),
 * cardReady (a card was prepared but the model wrote no reply).
 */
export const assistantNotice = v.union(v.literal('unavailable'), v.literal('off'), v.literal('noAccess'), v.literal('cardReady'));
export type AssistantNotice = Infer<typeof assistantNotice>;

/** The staff message a scheduled turn is answering, and when it started. */
export const pendingTurn = v.object({ messageId: v.id('staffAssistantMessages'), startedAt: v.number() });
export type PendingTurn = Infer<typeof pendingTurn>;

export function turnPending(pending: { startedAt: number } | null | undefined, now: number): boolean {
  return pending !== null && pending !== undefined && now - pending.startedAt < TURN_STALE_MS;
}

/** A thread's title from its first message: the first line, spaces collapsed, cut to THREAD_TITLE_CHARS. */
export function threadTitle(text: string): string {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ').trim();
  const chars = [...line];
  return chars.length > THREAD_TITLE_CHARS ? `${chars.slice(0, THREAD_TITLE_CHARS - 1).join('').trimEnd()}…` : line;
}

/** The AI's quick-reply options: trimmed, non-empty, distinct, at most MAX_CHOICES of at most MAX_CHOICE_CHARS. */
export function cleanChoices(options: unknown): string[] {
  if (!Array.isArray(options)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const option of options) {
    if (typeof option !== 'string') continue;
    const text = option.replace(/\s+/g, ' ').trim();
    if (!text || [...text].length > MAX_CHOICE_CHARS || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length === MAX_CHOICES) break;
  }
  return out;
}

/**
 * What show_how_to put under an assistant message, whose text is its answer. `guide` is a guide's ID or "none"; `page` is a
 * menu page's address, only with "none". Plain text, so removing a guide or a page never blocks a release: the chat then
 * shows the answer alone.
 */
export const howToShown = v.object({
  guide: v.string(),
  /** From 1. */
  step: v.optional(v.number()),
  path: v.optional(v.literal('whatIf')),
  share: v.optional(v.literal(true)),
  page: v.optional(v.string()),
});
export type HowToShown = Infer<typeof howToShown>;
export const NO_GUIDE = 'none';
