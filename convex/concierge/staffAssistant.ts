import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { staffMutation, staffQuery, type MutationCtx } from '../auth/model';
import { flags } from '../lib/env';
import { refuse } from '../shared/refuse';
import { MAX_MESSAGE_CHARS, TURN_STALE_MS, assistantNotice, howToShown, threadTitle, turnPending } from '../shared/staffAssistant';
import { changeView, viewLookups } from './staffTasks/changes';
import { limitMessage } from './staffTasks/limits';
import { stillShown } from './staffTasks/tools';
import { changeViewValidator } from './staffTasks/validators';

/**
 * Ask AI chat endpoints, owners only (manageTeam), like the card endpoints. A thread belongs to the one person who
 * started it. `send` stores the message and schedules the AI turn (staffAssistantTurn.ts), which can only prepare
 * cards: nothing in the chat runs until the same person presses Confirm on a card.
 */

/** The most threads one page of the Chats list returns ("Show older chats" loads the next). */
const THREADS_PAGE_MAX = 30;
/** A thread shows its latest messages (the model reads only the last 40 anyway). */
const MESSAGES_SHOWN = 100;
const CARDS_SHOWN = 50;

/** When the AI started answering; null once it answered (a turn that never finished is closed after TURN_STALE_MS). */
const pendingSinceValidator = v.union(v.number(), v.null());

const threadSummaryValidator = v.object({
  _id: v.id('staffAssistantThreads'),
  title: v.string(),
  updatedAt: v.number(),
  pendingSince: pendingSinceValidator,
});

const messageViewValidator = v.object({
  _id: v.id('staffAssistantMessages'),
  role: v.union(v.literal('staff'), v.literal('assistant')),
  text: v.string(),
  createdAt: v.number(),
  notice: v.union(assistantNotice, v.null()),
  choices: v.union(v.array(v.string()), v.null()),
  changeId: v.union(v.id('staffTaskChanges'), v.null()),
  /** The guide or page to show with it. The browser leaves out one that is gone, or closed to this person. */
  howTo: v.union(howToShown, v.null()),
});

const threadViewValidator = v.object({
  _id: v.id('staffAssistantThreads'),
  title: v.string(),
  pendingSince: pendingSinceValidator,
  messages: v.array(messageViewValidator),
  changes: v.array(changeViewValidator),
});

/** Whether the chat box is on (ASK_AI_ENABLED). The Tasks menu works either way. */
export const status = staffQuery({
  capability: 'manageTeam',
  args: {},
  returns: v.object({ chatEnabled: v.boolean() }),
  handler: async () => ({ chatEnabled: flags.askAiChat() }),
});

/** The caller's own threads, most recently active first, a page at a time (plain Convex pagination). */
export const threads = staffQuery({
  capability: 'manageTeam',
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(threadSummaryValidator),
  handler: async (ctx, { paginationOpts }) => {
    const result = await ctx.db.query('staffAssistantThreads')
      .withIndex('by_tokenIdentifier_and_updatedAt', q => q.eq('tokenIdentifier', ctx.staff.tokenIdentifier))
      .order('desc')
      .paginate({ ...paginationOpts, numItems: Math.max(1, Math.min(paginationOpts.numItems, THREADS_PAGE_MAX)) });
    return {
      ...result,
      page: result.page.map(row => ({ _id: row._id, title: row.title, updatedAt: row.updatedAt, pendingSince: row.pendingTurn?.startedAt ?? null })),
    };
  },
});

/** One of the caller's threads: its latest messages and the cards made in it (the same view as the card endpoints). */
export const thread = staffQuery({
  capability: 'manageTeam',
  // Text, since the id comes from the page's address: one that is not a chat of this person's answers null.
  args: { threadId: v.string() },
  returns: v.union(threadViewValidator, v.null()),
  handler: async (ctx, args) => {
    const threadId = ctx.db.normalizeId('staffAssistantThreads', args.threadId);
    const row = threadId ? await ctx.db.get(threadId) : null;
    if (!threadId || !row || row.tokenIdentifier !== ctx.staff.tokenIdentifier) return null;
    const messages = await ctx.db.query('staffAssistantMessages')
      .withIndex('by_threadId_and_createdAt', q => q.eq('threadId', threadId)).order('desc').take(MESSAGES_SHOWN);
    const changes = await ctx.db.query('staffTaskChanges')
      .withIndex('by_threadId_and_createdAt', q => q.eq('threadId', threadId)).order('desc').take(CARDS_SHOWN);
    const lookups = viewLookups(ctx, changes);
    return {
      _id: row._id,
      title: row.title,
      pendingSince: row.pendingTurn?.startedAt ?? null,
      messages: messages.reverse().map(message => ({
        _id: message._id, role: message.role, text: message.text, createdAt: message.createdAt,
        notice: message.notice ?? null, choices: message.choices ?? null, changeId: message.changeId ?? null, howTo: message.howTo ? stillShown(ctx.staff, message.howTo) : null,
      })),
      changes: await Promise.all(changes.reverse().map(change => changeView(change, ctx.staff, lookups))),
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

/** Whether `text` is one of the quick replies on the thread's newest message (the AI's question): a tapped chip. */
async function pickedChoice(ctx: MutationCtx, threadId: Id<'staffAssistantThreads'>, text: string) {
  const [latest] = await ctx.db.query('staffAssistantMessages').withIndex('by_threadId_and_createdAt', q => q.eq('threadId', threadId)).order('desc').take(1);
  return latest?.role === 'assistant' && (latest.choices ?? []).some(choice => choice.trim() === text);
}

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
    const fromChoice = thread ? await pickedChoice(ctx, thread._id, text) : false;
    const messageId = await ctx.db.insert('staffAssistantMessages', { threadId, role: 'staff', text, createdAt: now, ...(fromChoice ? { fromChoice } : {}) });
    await ctx.db.patch(threadId, {
      pendingTurn: { messageId, startedAt: now }, updatedAt: now,
      ...(thread?.title ? {} : { title: threadTitle(text) }),
    });
    await ctx.scheduler.runAfter(0, internal.concierge.staffAssistantTurn.run, { threadId, messageId });
    // If the turn never finishes (its action died), close it on the server's own clock, so no browser's clock decides
    // when the chat can be used again. finish does nothing once the turn answered or a newer message took over.
    await ctx.scheduler.runAfter(TURN_STALE_MS, internal.concierge.staffAssistantTurn.finish, { threadId, messageId, notice: 'unavailable' });
    return { threadId, messageId };
  },
});
