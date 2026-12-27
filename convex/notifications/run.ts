import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../_generated/server';
import { rewriteEmail as writeAgain, stepJob } from './private/engine';
import { recoverJobs, stopJobs, tickPage } from './private/tick';
import { engineOn } from './model';

/**
 * The engine's clock. Off, a tick reads the settings row and stops. No argument, result or log here ever
 * holds a contact or a message: ids and dates only.
 */
const phase = v.union(v.literal('arrival'), v.literal('departure'), v.literal('appointment'));

/** Every ten minutes (crons.ts): messages that are due, page by page. The first page also picks up what the scheduler lost. */
export const tick = internalMutation({
	args: { page: v.optional(v.object({ phase, cursor: v.union(v.string(), v.null()), dates: v.optional(v.object({ from: v.string(), to: v.string() })), made: v.optional(v.number()) })) },
	returns: v.null(),
	handler: async (ctx, { page }) => {
		if (!await engineOn(ctx)) return null;
		if (!page) {
			await ctx.scheduler.runAfter(0, internal.notifications.run.recover, {});
			// "Your work tomorrow" has its own time of day.
			await ctx.scheduler.runAfter(0, internal.notifications.staff.tomorrow, {});
		}
		const next = await tickPage(ctx, page ?? { phase: 'arrival', cursor: null });
		if (next) await ctx.scheduler.runAfter(0, internal.notifications.run.tick, { page: next });
		return null;
	},
});

export const recover = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		if (await engineOn(ctx) && await recoverJobs(ctx)) await ctx.scheduler.runAfter(0, internal.notifications.run.recover, {});
		return null;
	},
});

export const step = internalMutation({
	args: { jobId: v.id('notificationJobs') },
	returns: v.null(),
	handler: async (ctx, { jobId }) => {
		await stepJob(ctx, jobId);
		return null;
	},
});

const OPEN = ['due', 'trying', 'held'] as const;
/** After Stop: closes what was still open, so today's emails take over from a clean start. */
export const closeOpen = internalMutation({
	args: { before: v.number(), state: v.optional(v.union(v.literal('due'), v.literal('trying'), v.literal('held'))), cursor: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, { before, state = 'due', cursor }) => {
		const more = await stopJobs(ctx, { state, before, cursor: cursor ?? null }), next = OPEN[OPEN.indexOf(state) + 1];
		if (more !== null) await ctx.scheduler.runAfter(0, internal.notifications.run.closeOpen, { before, state, cursor: more });
		else if (next) await ctx.scheduler.runAfter(0, internal.notifications.run.closeOpen, { before, state: next });
		return null;
	},
});

/** For the email outbox, in its own transaction: the message staff send once more, written as the booking is now. */
export const rewriteEmail = internalMutation({
	args: { jobId: v.id('notificationJobs'), tryIndex: v.number(), recipient: v.string() },
	returns: v.union(v.null(), v.object({
		envelope: v.object({ from: v.string(), to: v.string(), subject: v.string(), html: v.string(), text: v.string(), replyTo: v.optional(v.string()) }),
		grantId: v.optional(v.id('tripLinkGrants')),
	})),
	handler: async (ctx, { jobId, tryIndex, recipient }) => await writeAgain(ctx, jobId, tryIndex, recipient),
});
