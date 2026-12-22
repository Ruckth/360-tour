// invariant-only: plain Errors here are operator tooling and configuration invariants. User-facing refusals use shared/refuse.
import { buildAdminChatMetadataPatch, initialInboxProjection, inboxProjection } from '../messaging/model';
import { internalAction, internalMutation } from '../_generated/server';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { generateConciergeReply, type GenerateConciergeReplyArgs } from '../concierge/model';
import { requireLocalBackend } from './localOnly';
import { cancelStayRecord } from '../bookings/model';
import { cancelAppointmentRecord } from '../services/model';

// Eval-only helpers for the AI booking eval (scripts/ai-booking-eval.ts). They write test conversations and the turn
// calls the paid model, so every handler refuses unless this deployment is a LOCAL backend (production included, they
// deploy everywhere like every function). Internal: run them through the eval against a local or anonymous backend:
//   bun run eval:ai-booking [runs=1] [scenario-filter]
const EVAL = 'The AI booking eval';

export const createSession = internalMutation({
	args: {
		channel: v.union(v.literal('web'), v.literal('whatsapp'), v.literal('facebook'), v.literal('line'), v.literal('instagram')),
		propertySlug: v.optional(v.string()),
		visitorPhone: v.optional(v.string()),
		visitorName: v.optional(v.string())
	},
	handler: async (ctx, args) => {
    requireLocalBackend(EVAL);
    const now = Date.now();
    const fields = {
      channel: args.channel, visitorId: `eval:${args.channel}:${crypto.randomUUID()}`,
      ...(args.propertySlug ? { propertySlug: args.propertySlug } : {}),
      ...(args.visitorPhone ? { visitorPhone: args.visitorPhone } : {}),
      ...(args.visitorName ? { visitorName: args.visitorName } : {}),
      createdAt: now,
    };
    return await ctx.db.insert('conversations', { ...fields, ...initialInboxProjection(now), ...buildAdminChatMetadataPatch(fields) });
  }
});

/** Evaluation transcripts intentionally skip production quotas, alerts and inbox tasks. */
export const writeMessage = internalMutation({
  args: { sessionId: v.id('conversations'), role: v.union(v.literal('user'), v.literal('assistant')), content: v.string() },
  handler: async (ctx, args) => {
    requireLocalBackend(EVAL);
    const session = await ctx.db.get(args.sessionId);
    if (!session?.visitorId?.startsWith('eval:')) throw new Error('Requires an eval session');
    if (args.content.length > 2000 && args.role === 'user') throw new Error('Message is too long');
    if (args.role === 'assistant' && session.aiPaused) return null;
    const timestamp = Date.now();
    const id = await ctx.db.insert('messages', { ...args, timestamp });
    const metadata = buildAdminChatMetadataPatch(session, { messageCount: (session.messageCount ?? 0) + 1, latestMessageAt: Math.max(session.latestMessageAt ?? 0, timestamp) });
    // Eval transcripts skip inbox tasks, but the read projection still follows the transcript's
    // implicit last-guest-message rule.
    const projection = await inboxProjection(ctx, { ...session, ...metadata, inboxState: undefined });
    await ctx.db.patch(args.sessionId, { ...metadata, ...projection });
    return id;
  }
});

type EvalTurn = Awaited<ReturnType<typeof generateConciergeReply>> & {
  toolTrace: NonNullable<GenerateConciergeReplyArgs['toolTrace']>; ms: number; modelRequests: number;
};

/**
 * The reply's own time (without the CLI around it) and its AI rounds, read from the turn's one metrics
 * log line. The eval runs one turn at a time.
 */
async function measureTurn<T>(turn: () => Promise<T>): Promise<{ result: T; ms: number; modelRequests: number }> {
  const info = console.info;
  let modelRequests = 0;
  console.info = (...items: unknown[]) => {
    const line = String(items[0]);
    if (line.startsWith('{"event":"concierge_turn"')) modelRequests = (JSON.parse(line) as { modelRequests: number }).modelRequests;
    info(...items);
  };
  const startedAt = Date.now();
  try {
    const result = await turn();
    return { result, ms: Date.now() - startedAt, modelRequests };
  } finally {
    console.info = info;
  }
}

/** Frees the dates and therapists an eval conversation took, so repeat runs and two versions start alike. */
export const releaseSession = internalMutation({
  args: { sessionId: v.id('conversations') },
  returns: v.null(),
  handler: async (ctx, { sessionId }): Promise<null> => {
    requireLocalBackend(EVAL);
    const session = await ctx.db.get(sessionId);
    if (!session?.visitorId?.startsWith('eval:')) throw new Error('Requires an eval session');
    const bookings = await ctx.db.query('bookings').withIndex('by_chatSession', q => q.eq('chatSessionId', sessionId)).take(20);
    for (const booking of bookings) await cancelStayRecord(ctx, booking, { actor: 'system:ai-eval', reason: 'AI eval cleanup', notifyGuest: false });
    const appointments = await ctx.db.query('appointments').withIndex('by_chatSession', q => q.eq('chatSessionId', sessionId)).take(20);
    for (const appointment of appointments) {
      if (appointment.status === 'booked') await cancelAppointmentRecord(ctx, appointment, { actor: 'system:ai-eval', reason: 'AI eval cleanup' });
    }
    return null;
  }
});

/** One messaging turn like the webhooks' AI path: store the guest message, reply, store the reply. */
export const messagingTurn = internalAction({
	args: { sessionId: v.id('conversations'), userMessage: v.string(), siteUrl: v.optional(v.string()) },
	handler: async (ctx, args): Promise<EvalTurn> => {
		requireLocalBackend(EVAL);
		const session: Doc<'conversations'> | null = await ctx.runQuery(internal.messaging.chat.getSessionInternal, {
			sessionId: args.sessionId
		});
		if (!session?.visitorId?.startsWith('eval:') || session.channel === 'email' || session.channel === 'sms') throw new Error('Requires an eval session');
		await ctx.runMutation(internal.maintenance.chatEval.writeMessage, { sessionId: args.sessionId, role: 'user', content: args.userMessage });
		const toolTrace: NonNullable<GenerateConciergeReplyArgs['toolTrace']> = [];
		const channel = session.channel === 'web' ? 'whatsapp' : session.channel;
		const { result, ms, modelRequests } = await measureTurn(() => generateConciergeReply(ctx, { ...args, channel, bookingFlow: true, toolTrace }, session));
		await ctx.runMutation(internal.maintenance.chatEval.writeMessage, { sessionId: args.sessionId, role: 'assistant', content: result.response });
		return { ...result, toolTrace, ms, modelRequests };
	}
});
