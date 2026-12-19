import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { staffMutation, staffQuery, type MutationCtx } from '../auth/model';
import { flags } from '../lib/env';
import { refuse } from '../shared/refuse';
import { MAX_MESSAGE_CHARS, threadTitle, turnPending } from '../shared/staffAssistant';
import { changeView, nameLookup } from './staffTasks/changes';
import { limitMessage } from './staffTasks/limits';

/**
 * Ask AI chat endpoints, owners only (manageTeam), like the card endpoints. A thread belongs to the one person who
 * started it. `send` stores the message and schedules the AI turn (staffAssistantTurn.ts), which can only prepare
 * cards: nothing in the chat runs until the same person presses Confirm on a card.
 */

const THREADS_SHOWN = 30;
const MESSAGES_SHOWN = 100;
const CARDS_SHOWN = 50;

/** Whether the chat box is on (ASK_AI_ENABLED). The Tasks menu works either way. */
export const status = staffQuery({
  capability: 'manageTeam',
  args: {},
  handler: async () => ({ chatEnabled: flags.askAiChat() }),
});

/** The caller's own threads, most recently active first. */
export const threads = staffQuery({
  capability: 'manageTeam',
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query('staffAssistantThreads')
      .withIndex('by_tokenIdentifier_and_updatedAt', q => q.eq('tokenIdentifier', ctx.staff.tokenIdentifier))
      .order('desc').take(THREADS_SHOWN);
    return rows.map(row => ({ _id: row._id, title: row.title, updatedAt: row.updatedAt, pendingSince: row.pendingTurn?.startedAt ?? null }));
  },
});

/** One of the caller's threads: its latest messages and the cards made in it (the same view as the card endpoints). */
export const thread = staffQuery({
  capability: 'manageTeam',
  args: { threadId: v.id('staffAssistantThreads') },
  handler: async (ctx, { threadId }) => {
    const row = await ctx.db.get(threadId);
    if (!row || row.tokenIdentifier !== ctx.staff.tokenIdentifier) return null;
    const messages = await ctx.db.query('staffAssistantMessages')
      .withIndex('by_threadId_and_createdAt', q => q.eq('threadId', threadId)).order('desc').take(MESSAGES_SHOWN);
    const changes = await ctx.db.query('staffTaskChanges')
      .withIndex('by_threadId_and_createdAt', q => q.eq('threadId', threadId)).order('desc').take(CARDS_SHOWN);
    const nameOf = nameLookup(ctx);
    return {
      _id: row._id,
      title: row.title,
      /** When the AI started answering; the browser stops showing it after TURN_STALE_MS. */
      pendingSince: row.pendingTurn?.startedAt ?? null,
      messages: messages.reverse().map(message => ({
        _id: message._id, role: message.role, text: message.text, createdAt: message.createdAt,
        notice: message.notice ?? null, choices: message.choices ?? null, changeId: message.changeId ?? null,
      })),
      changes: await Promise.all(changes.reverse().map(change => changeView(change, ctx.staff, nameOf))),
    };
  },
});

async function emptyThread(ctx: MutationCtx, tokenIdentifier: string) {
  const [latest] = await ctx.db.query('staffAssistantThreads')
    .withIndex('by_tokenIdentifier_and_updatedAt', q => q.eq('tokenIdentifier', tokenIdentifier)).order('desc').take(1);
  if (!latest || latest.title !== '' || latest.pendingTurn) return null;
  const [message] = await ctx.db.query('staffAssistantMessages').withIndex('by_threadId_and_createdAt', q => q.eq('threadId', latest._id)).take(1);
  const [card] = await ctx.db.query('staffTaskChanges').withIndex('by_threadId_and_createdAt', q => q.eq('threadId', latest._id)).take(1);
  return message || card ? null : latest._id;
}

/** A new thread, for a card from the Tasks menu while no chat is open. Reuses the caller's newest thread while it is still empty. */
export const newThread = staffMutation({
  capability: 'manageTeam',
  args: {},
  returns: v.id('staffAssistantThreads'),
  handler: async (ctx) => {
    const reuse = await emptyThread(ctx, ctx.staff.tokenIdentifier);
    if (reuse) return reuse;
    const now = Date.now();
    return await ctx.db.insert('staffAssistantThreads', { tokenIdentifier: ctx.staff.tokenIdentifier, email: ctx.staff.email, title: '', createdAt: now, updatedAt: now });
  },
});

/**
 * Sends a message to the assistant: one message per turn, 30 an hour. Without `threadId` it starts a thread.
 * The reply arrives in the thread; the turn behind it can only prepare cards.
 */
export const send = staffMutation({
  capability: 'manageTeam',
  args: { threadId: v.optional(v.id('staffAssistantThreads')), text: v.string() },
  returns: v.object({ threadId: v.id('staffAssistantThreads'), messageId: v.id('staffAssistantMessages') }),
  handler: async (ctx, args) => {
    if (!flags.askAiChat()) refuse('ask_ai_off', 'The Ask AI chat is turned off. Use the Tasks menu.');
    const text = args.text.trim();
    if (!text || text.length > MAX_MESSAGE_CHARS) refuse('invalid_message', `Write a message of 1 to ${MAX_MESSAGE_CHARS} characters.`);
    const now = Date.now();
    let thread: Doc<'staffAssistantThreads'> | null = null;
    if (args.threadId) {
      thread = await ctx.db.get(args.threadId);
      if (!thread || thread.tokenIdentifier !== ctx.staff.tokenIdentifier) refuse('not_found', 'Conversation not found.');
      if (turnPending(thread.pendingTurn, now)) refuse('turn_pending', 'Wait for the reply to your last message.');
    }
    await limitMessage(ctx, ctx.staff);
    const threadId: Id<'staffAssistantThreads'> = thread?._id
      ?? await ctx.db.insert('staffAssistantThreads', { tokenIdentifier: ctx.staff.tokenIdentifier, email: ctx.staff.email, title: '', createdAt: now, updatedAt: now });
    const messageId = await ctx.db.insert('staffAssistantMessages', { threadId, role: 'staff', text, createdAt: now });
    await ctx.db.patch(threadId, {
      pendingTurn: { messageId, startedAt: now }, updatedAt: now,
      ...(thread?.title ? {} : { title: threadTitle(text) }),
    });
    await ctx.scheduler.runAfter(0, internal.concierge.staffAssistantTurn.run, { threadId, messageId });
    return { threadId, messageId };
  },
});
