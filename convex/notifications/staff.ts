/** The server side of the Staff tab (who can be chosen), the daily "Your work tomorrow" and the messages about pay. */
import { v } from 'convex/values';
import { internalMutation, staffQuery } from '../auth/model';
import { unlinkOwner } from './private/staff/links';
import { notifyStaff } from './private/staff/events';
import { monthEndJobs, paidUnreached, tellPaid } from './private/staff/pay';
import { deskRights, recipient } from './private/staff/people';
import { tomorrowJobs } from './private/staff/tomorrow';
import { DAY_MS } from '../shared/time';
import { appId, messageId } from '../shared/notifications/types';

const TEAM = 500;

/**
 * Everyone who can be chosen for a staff message, each once: a team member who is also a therapist shows
 * once, under the team. `ref` is what `config.messages[id].people` holds. A member with no name goes by their
 * email, as on Team; nothing else of a contact is returned.
 */
export const choices = staffQuery({
	capability: 'manageTeam', args: {},
	returns: v.array(v.object({
		ref: v.string(), refs: v.array(v.string()), name: v.string(), owner: v.boolean(), therapist: v.boolean(), team: v.boolean(), checkout: v.boolean(), approve: v.boolean(), line: v.boolean(), email: v.boolean(),
	})),
	handler: async (ctx) => {
		const [grants, staff] = await Promise.all([
			ctx.db.query('staffGrants').take(TEAM),
			ctx.db.query('staff').withIndex('by_status', (q) => q.eq('status', 'active')).take(TEAM),
		]);
		const found = new Map<string, Awaited<ReturnType<typeof recipient>>>();
		for (const ref of [...grants.map((grant) => `staffGrant:${grant._id}`), ...staff.map((person) => `staff:${person._id}`)]) {
			const one = await recipient(ctx, ref);
			if (one && !found.has(one.ref)) found.set(one.ref, one);
		}
		return (await Promise.all([...found.values()].filter((one) => one !== null).map(async (one) => ({
			...await deskRights(ctx, one.ref), ref: one.ref, refs: one.refs, name: one.name, owner: one.owner, therapist: one.staffId !== undefined, team: one.refs.some((ref) => ref.startsWith('staffGrant:')),
			line: one.line !== undefined, email: one.email !== undefined,
		})))).sort((a, b) => a.name.localeCompare(b.name));
	},
});

/** How far back the list goes, and how long it gets. */
const FAILED_MS = 14 * DAY_MS, FAILED_ROWS = 50;

/** Staff messages of the last two weeks that didn't arrive, newest first. No words of the message. */
export const failed = staffQuery({
	capability: 'manageTeam', args: {},
	returns: v.array(v.object({
		id: v.id('notificationJobs'), message: messageId, name: v.union(v.string(), v.null()), at: v.number(),
		/** `unsure`: it may have arrived after all. */
		state: v.union(v.literal('failed'), v.literal('unsure')),
		tries: v.array(v.object({ app: appId, code: v.union(v.string(), v.null()) })),
	})),
	handler: async (ctx) => {
		// eslint-disable-next-line convex-queries/no-clock -- delivery: messages that failed in the last days, as of when it was opened
		const since = Date.now() - FAILED_MS;
		const jobs = (await Promise.all((['failed', 'unsure'] as const).map((state) => ctx.db.query('notificationJobs')
			.withIndex('by_audience_and_state', (q) => q.eq('audience', 'staff').eq('state', state).gt('createdAt', since)).order('desc').take(FAILED_ROWS))))
			.flat()
			// The person who has the owner's inbox hears of a stay by the owner's email, which the booking shows.
			.filter((job) => !(job.message === 'newb' && job.staff?.bookingId && job.staff.inbox))
			.sort((a, b) => b.createdAt - a.createdAt).slice(0, FAILED_ROWS);
		return await Promise.all(jobs.map(async (job) => ({
			id: job._id, message: job.message, name: job.staff ? (await recipient(ctx, job.staff.to))?.name ?? null : null, at: job.createdAt,
			state: job.state as 'failed' | 'unsure', tries: job.tries.map((item) => ({ app: item.app, code: item.code ?? null })),
		})));
	},
});

/**
 * Desk access was taken away: the LINE linked to it stops, also the one of the service person who signed
 * in with it.
 */
export const accessRemoved = internalMutation({
	args: { grantId: v.id('staffGrants'), staffId: v.optional(v.id('staff')) },
	returns: v.null(),
	handler: async (ctx, { grantId, staffId }) => {
		await unlinkOwner(ctx, { ownerType: 'staffGrant', ownerId: grantId });
		if (staffId) await unlinkOwner(ctx, { ownerType: 'staff', ownerId: staffId });
		return null;
	},
});

/** A cashier asked for an approval. A job of its own, so telling people can never fail the request. */
export const approvalAsked = internalMutation({
	args: { requestId: v.id('staffApprovalRequests') },
	returns: v.null(),
	handler: async (ctx, { requestId }) => {
		await notifyStaff(ctx, { type: 'approval', requestId });
		return null;
	},
});

export const tomorrow = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		await tomorrowJobs(ctx);
		return null;
	},
});

/**
 * For the box "Tell them …" beside Mark paid: null hides it (My pay is off for staff, or messages are). Else who of
 * the people still to pay has no LINE or email it can go to.
 */
export const payTelling = staffQuery({
	capability: 'manageTeam', args: { month: v.string() },
	returns: v.union(v.null(), v.object({ unreached: v.array(v.id('staff')) })),
	handler: async (ctx, { month }) => {
		// eslint-disable-next-line convex-queries/no-clock -- access: whether staff can open My pay by the pay rules in force now; it is asked again when a message goes
		const unreached = await paidUnreached(ctx, month, Date.now());
		return unreached && { unreached };
	},
});

/** The owner ticked these people as paid and asked to tell them; it runs when the minute for Undo is over. */
export const paySent = internalMutation({
	args: { month: v.string(), paidAt: v.number(), staffIds: v.array(v.id('staff')) },
	returns: v.null(),
	handler: async (ctx, args) => {
		await tellPaid(ctx, args);
		return null;
	},
});

/** Every morning (crons.ts): a month or a partners' run that ended yesterday is ready. */
export const monthEnd = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		await monthEndJobs(ctx);
		return null;
	},
});
