import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation, staffMutation, staffQuery } from '../auth/model';
import { addDays } from '../shared/dates';
import { loyaltyRule, loyaltyRuleError } from '../shared/loyalty';
import { resortTodayIso } from '../shared/time';
import { expireAccount, LOOKBACK_DAYS, readProgram, reconcileCustomerPage, reconcileSource, serviceTarget, stayTarget, sweepDates, targetForKey } from './private/loyaltyModel';
import { appendRecordHistory } from '../audit/model';

/**
 * Guest points programme (shared/loyalty). The owner turns it on with an earn rule; from that moment
 * finished, paid stays and services earn for the linked guest. Owners and managers read it; only the
 * settings capability changes it. Switching on never awards points for earlier work.
 */

const programResult = v.union(v.null(), v.object({
	status: v.union(v.literal('on'), v.literal('off')), rule: loyaltyRule, activeFrom: v.number(), activeFromDate: v.string(), revision: v.number(), updatedAt: v.number(),
}));

export const program = staffQuery({
	capability: 'operations',
	args: {},
	returns: v.object({ program: programResult, canEdit: v.boolean() }),
	handler: async ctx => {
		const row = await readProgram(ctx);
		return {
			program: row ? { status: row.status, rule: row.rule, activeFrom: row.activeFrom, activeFromDate: row.activeFromDate, revision: row.revision, updatedAt: row.updatedAt } : null,
			canEdit: ctx.staff.capabilities.settings,
		};
	},
});

/** Turns the programme on or off, or changes the rule for future earnings. `expectedRevision`: 0 before the first change. */
export const setProgram = staffMutation({
	capability: 'settings',
	args: { expectedRevision: v.number(), status: v.union(v.literal('on'), v.literal('off')), rule: loyaltyRule },
	returns: v.object({ revision: v.number() }),
	handler: async (ctx, args) => {
		const error = loyaltyRuleError(args.rule);
		if (error) throw new ConvexError({ code: 'INVALID_LOYALTY_RULE', message: error });
		const row = await readProgram(ctx);
		if ((row?.revision ?? 0) !== args.expectedRevision) throw new ConvexError({ code: 'STALE', message: 'Someone changed the points programme. Review it again.' });
		const now = Date.now();
		// Only a switch from off (or first use) to on starts a new earning window.
		const starts = args.status === 'on' && row?.status !== 'on';
		const fields = {
			status: args.status, rule: args.rule, revision: (row?.revision ?? 0) + 1, updatedAt: now, updatedBy: ctx.staff.email,
			activeFrom: starts ? now : row?.activeFrom ?? now, activeFromDate: starts ? resortTodayIso(now) : row?.activeFromDate ?? resortTodayIso(now),
		};
		if (row) await ctx.db.patch(row._id, fields);
		else await ctx.db.insert('loyaltyProgram', { key: 'default', ...fields });
		await appendRecordHistory(ctx, {
			entityType: 'loyaltyProgram', entityId: 'default', actor: ctx.staff.email, kind: row ? 'edited' : 'created',
			before: row ? { status: row.status, rule: row.rule } : null, after: { status: args.status, rule: args.rule, revision: fields.revision },
		});
		return { revision: fields.revision };
	},
});

const PAGE = 100;
const phase = v.union(v.literal('stays'), v.literal('services'), v.literal('expiry'));

/**
 * Hourly: re-checks stays checked out and services finished within the last 2 days (work finishing
 * by date has no change hook), and with `full`, once a night, within the last 30; then ends balances whose last day has passed. Older changes arrive
 * through `reconcileChangedSource`. One page per call; the next page or phase is scheduled.
 */
export const sweep = internalMutation({
	args: { phase, cursor: v.union(v.string(), v.null()), sweepAt: v.optional(v.number()), full: v.optional(v.boolean()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const program = await readProgram(ctx);
		// Continuations must keep the original bounds. Convex cursors belong to the indexed range
		// that produced them, and a later transaction has a different clock.
		const dates = await sweepDates(ctx, args.sweepAt);
		const next = async (cursor: string | null, done: boolean) => {
			const order = ['stays', 'services', 'expiry'] as const;
			const following = done ? order[order.indexOf(args.phase) + 1] : args.phase;
			if (following) await ctx.scheduler.runAfter(0, internal.pos.loyalty.sweep, { phase: following, cursor: done ? null : cursor, sweepAt: dates.now, full: args.full });
		};
		if (args.phase === 'expiry') {
			const due = await ctx.db.query('pointsAccounts').withIndex('by_expiresOn', q => q.gte('expiresOn', '').lt('expiresOn', dates.today)).take(PAGE);
			for (const account of due) await expireAccount(ctx, account, dates);
			if (due.length === PAGE) await ctx.scheduler.runAfter(0, internal.pos.loyalty.sweep, { phase: 'expiry', cursor: null, sweepAt: dates.now });
			return null;
		}
		if (!program) {
			await next(null, true);
			return null;
		}
		const days = args.full ? LOOKBACK_DAYS.nightly : LOOKBACK_DAYS.hourly;
		const from = addDays(dates.today, -days);
		if (args.phase === 'stays') {
			const page = await ctx.db.query('bookings').withIndex('by_checkOut', q => q.gt('checkOut', from).lte('checkOut', dates.today))
				.paginate({ numItems: PAGE, cursor: args.cursor });
			for (const booking of page.page) await reconcileSource(ctx, program, await stayTarget(ctx, booking, dates.today), dates);
			await next(page.continueCursor, page.isDone);
			return null;
		}
		const page = await ctx.db.query('appointments').withIndex('by_status_and_end', q => q.eq('status', 'completed').gte('end', dates.now - days * 86_400_000).lte('end', dates.now))
			.paginate({ numItems: PAGE, cursor: args.cursor });
		for (const appointment of page.page) await reconcileSource(ctx, program, await serviceTarget(ctx, appointment, dates.now), dates);
		await next(page.continueCursor, page.isDone);
		return null;
	},
});

/**
 * Re-checks every source one customer holds points from or owns, whatever its age (queued by
 * `scheduleCustomerPoints`). One page per call; the next page or phase is scheduled. Idempotent, so
 * a retried or duplicated run writes nothing new.
 */
export const reconcileCustomer = internalMutation({
	args: { customerId: v.id('customers'), phase: v.union(v.literal('holdings'), v.literal('stays'), v.literal('services')), cursor: v.union(v.string(), v.null()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const next = await reconcileCustomerPage(ctx, args.customerId, args.phase, args.cursor);
		if (next) await ctx.scheduler.runAfter(0, internal.pos.loyalty.reconcileCustomer, { customerId: args.customerId, ...next });
		return null;
	},
});

/** Re-checks the one stay or service affected by a committed write. */
export const reconcileChangedSource = internalMutation({
	args: { sourceKey: v.string() },
	returns: v.null(),
	handler: async (ctx, { sourceKey }) => {
		const program = await readProgram(ctx);
		if (!program) return null;
		const dates = await sweepDates(ctx);
		await reconcileSource(ctx, program, await targetForKey(ctx, sourceKey, dates), dates);
		return null;
	},
});
