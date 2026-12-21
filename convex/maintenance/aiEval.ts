import { v } from 'convex/values';
import { internalMutation } from '../_generated/server';
import { requireLocalBackend } from './localOnly';
import { cancelAiEvalBookings, cleanupAiEvalData, seedAiEvalData } from './seeds/aiEvalData';

// AI-EVAL test data for exercising the AI concierge (scripts/ai-booking-eval.ts). It adds and removes test staff,
// services, facts, date blocks and bookings, so every handler refuses unless this deployment is a LOCAL backend.
// Internal: run via the CLI with it pointed at a local or anonymous backend:
//   bun run convex run maintenance/aiEval:seed
//   bun run convex run maintenance/aiEval:cancelTestBookings
//   bun run convex run maintenance/aiEval:cleanup '{"confirm":"AI-EVAL"}'
const FIXTURES = 'AI-EVAL fixture administration';

export const seed = internalMutation({
	args: {},
	handler: async (ctx) => {
		requireLocalBackend(FIXTURES);
		return await seedAiEvalData(ctx);
	}
});

export const cancelTestBookings = internalMutation({
	args: {},
	handler: async (ctx) => {
		requireLocalBackend(FIXTURES);
		return await cancelAiEvalBookings(ctx);
	}
});

export const cleanup = internalMutation({
	args: { confirm: v.literal('AI-EVAL') },
	handler: async (ctx) => {
		requireLocalBackend(FIXTURES);
		return await cleanupAiEvalData(ctx);
	}
});
