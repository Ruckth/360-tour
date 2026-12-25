import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { internalMutation, staffMutation, staffQuery } from '../auth/model';
import { addDays, isCalendarDate } from '../shared/dates';
import { maskContact } from '../shared/phone';
import { resortTodayIso } from '../shared/time';
import { pageSize, requireCustomerSection } from './private/customerAccess';
import { addManualFollowUp, chaseActionArg, chaseExpectedArg, chaseItemArg, chaseItems, changeChaseItem, refreshChase, staffName } from './private/customerChase';
import { erasingProfiles, withoutErasing } from './private/customerScope';
import { openTasks } from './private/followUpModel';
import { CHASE_CLAIM_AFTER_MS, chaseRow, markChaseStale } from './private/customerChaseQueue';

/**
 * To chase and follow-ups (Customers Phase 4a): the directory's To chase view, the profile's To chase
 * card, Today's due count, and the follow-up writes. Company-wide staff with the customers capability,
 * as the rest of Customers. Every list is one `customerChase` index range, earliest due first.
 */

/** One fixed queue page, paged with manual Previous/Next (no reactive end cursor, as the directory). */
const QUEUE_PAGE = 20;
/** Today's "N due" counts up to this many, then says "99+". */
const COUNT_CAP = 99;
/** Follow-ups the profile card lists, soonest first; the rest are counted. */
const CARD_FOLLOW_UPS = 10;
const JOB_BATCH = 100;
const CLAIM_PACE_MS = 250;
/** Rows each claim path looks at to skip ones a hook marked moments ago. */
const CLAIM_SCAN = 10;
/** Rows the nightly run also recomputes, least recently computed first (time-based changes, missed hooks). */
const ROLLING = 100;

/** `dueNow`: operational items (balance, expiry, follow-up) due today or overdue, as Today's link counts them. */
const filterArg = v.union(v.literal('all'), v.literal('dueNow'), v.literal('balances'), v.literal('expiring'), v.literal('followUps'), v.literal('outreach'));
const FILTER_KIND = { balances: 'balance', expiring: 'expiring', followUps: 'manual', outreach: 'outreach' } as const;

function checkDate(today: string) {
	if (!isCalendarDate(today)) throw new ConvexError('Invalid date');
}

/**
 * The To chase view: one row per customer with something due, earliest due first (overdue, then
 * today, then upcoming), for All or one reason. Each row shows its most urgent item for the filter,
 * with how many other items the customer has. Fixed pages of 20, one index range each.
 */
export const chaseQueue = staffQuery({
	capability: 'customers',
	args: { filter: filterArg, today: v.string(), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		pageSize(args.paginationOpts.numItems);
		checkDate(args.today);
		// Never an end cursor: production Convex would ignore the row cap with one.
		const page = { numItems: Math.min(args.paginationOpts.numItems, QUEUE_PAGE), cursor: args.paginationOpts.cursor };
		const rows = ctx.db.query('customerChase');
		const result = args.filter === 'balances' ? await rows.withIndex('by_active_and_balanceDue', q => q.eq('active', true).gte('balanceDue', '0')).paginate(page)
			: args.filter === 'expiring' ? await rows.withIndex('by_active_and_expiringDue', q => q.eq('active', true).gte('expiringDue', '0')).paginate(page)
			: args.filter === 'followUps' ? await rows.withIndex('by_active_and_followUpDue', q => q.eq('active', true).gte('followUpDue', '0')).paginate(page)
			: args.filter === 'outreach' ? await rows.withIndex('by_active_and_outreachDue', q => q.eq('active', true).gte('outreachDue', '0')).paginate(page)
			: args.filter === 'dueNow' ? await rows.withIndex('by_active_and_opsDue', q => q.eq('active', true).gte('opsDue', '0').lte('opsDue', args.today)).paginate(page)
			: await rows.withIndex('by_active_and_due', q => q.eq('active', true).gte('due', '0')).paginate(page);
		const email = ctx.staff.email ?? '';
		const kind = args.filter === 'all' || args.filter === 'dueNow' ? null : FILTER_KIND[args.filter];
		const built = await Promise.all((await withoutErasing(ctx, result.page, row => row.customerId)).map(async row => {
			const customer = await ctx.db.get(row.customerId);
			if (!customer) return null;
			const items = chaseItems(row, await openTasks(ctx, row.customerId, row.outreachItems), args.today, email);
			// Due now shows the most urgent operational item: never outreach, which Today doesn't count.
			const item = args.filter === 'dueNow' ? items.find(entry => entry.kind !== 'outreach') : kind ? items.find(entry => entry.kind === kind) : items[0];
			if (!item) return null;
			return { customerId: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email), item, more: items.length - 1, updating: row.stale };
		}));
		return { ...result, page: built.filter(row => row !== null) };
	}
});

/**
 * The profile's To chase card: the balance and expiry items and the 10 soonest follow-ups, earliest
 * first, with how many more follow-ups there are (`moreCapped`: at least that many). Null until the
 * customer has a row.
 */
export const customerChase = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), today: v.string() },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		checkDate(args.today);
		const row = await chaseRow(ctx, args.customerId);
		if (!row || (await erasingProfiles(ctx, [args.customerId])).size) return null;
		const tasks = await openTasks(ctx, args.customerId, row.outreachItems);
		return {
			items: chaseItems(row, { ...tasks, manual: tasks.manual.slice(0, CARD_FOLLOW_UPS) }, args.today, ctx.staff.email ?? ''),
			more: Math.max(0, tasks.manual.length - CARD_FOLLOW_UPS), moreCapped: tasks.moreManual,
			updating: row.stale || row.computedAt === 0, counted: row.computedAt > 0, partial: row.partial,
		};
	}
});

/** Today's link: customers with something due today or overdue (up to 99, then "99+"). */
export const chaseDueCount = staffQuery({
	capability: 'customers',
	args: { today: v.string() },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		checkDate(args.today);
		// Operational items only: outreach is marketing and doesn't count toward Today.
		const rows = await ctx.db.query('customerChase').withIndex('by_active_and_opsDue', q => q.eq('active', true).gte('opsDue', '0').lte('opsDue', args.today)).take(COUNT_CAP + 1);
		return { count: Math.min((await withoutErasing(ctx, rows, row => row.customerId)).length, COUNT_CAP), more: rows.length > COUNT_CAP };
	}
});

/** Claim, snooze, log an outcome or mark done (manual follow-ups only), checked against the state the screen showed. */
export const updateChaseItem = staffMutation({
	capability: 'customers',
	args: { customerId: v.id('customers'), item: chaseItemArg, expected: chaseExpectedArg, action: chaseActionArg },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		return await changeChaseItem(ctx, await staffName(ctx, ctx.staff.email), args);
	}
});

/** Adds a manual follow-up from the profile. */
export const addFollowUp = staffMutation({
	capability: 'customers',
	args: { customerId: v.id('customers'), title: v.string(), due: v.string(), assignToMe: v.boolean() },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		await addManualFollowUp(ctx, await staffName(ctx, ctx.staff.email), args);
		return null;
	}
});

/** Recomputes one customer's row (scheduled by the change that queued it). */
export const refreshChaseOne = internalMutation({
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => { await refreshChase(ctx, customerId); return null; }
});

/**
 * One step of the nightly chain, as 3a's `refreshNext`: claims the next queued row, then a row whose
 * expiry window moved on by date (`refreshOn`), then, with `rolling`, up to that many rows computed
 * before this run started, least recently computed first, moving past each with `after`. That rolling
 * part picks up time-based changes no hook sees (a coupon ending at midnight) and any missed hook.
 * Each step schedules its recompute apart from the next step, so one that fails can't hold up the rest;
 * claiming marks the row not queued and due again tomorrow.
 */
export const refreshChaseNext = internalMutation({
	args: { rolling: v.optional(v.number()), before: v.optional(v.number()), after: v.optional(v.number()), afterCt: v.optional(v.number()) },
	returns: v.object({ refreshed: v.boolean() }),
	handler: async (ctx, args) => {
		const now = Date.now();
		const today = resortTodayIso(now);
		const before = args.before ?? now;
		const rolling = args.rolling ?? 0;
		// Every claim path leaves a row a hook marked under 10 s ago to the recompute that hook scheduled.
		const ready = now - CHASE_CLAIM_AFTER_MS;
		const fresh = (row: Doc<'customerChase'>) => row.stale && (row.staleAt ?? 0) >= ready;
		const firstReady = (rows: Doc<'customerChase'>[]) => rows.find(row => !fresh(row)) ?? null;
		// Stale rows marked over 10 s ago (or for the chain: staleAt 0 or unset).
		const queued: Doc<'customerChase'> | null = await ctx.db.query('customerChase').withIndex('by_stale_and_staleAt', q => q.eq('stale', true).lt('staleAt', ready)).first()
			// Rows with no `refreshOn` sort first in the index; '0' starts the range after them.
			?? firstReady(await ctx.db.query('customerChase').withIndex('by_refreshOn', q => q.gte('refreshOn', '0').lte('refreshOn', today)).take(CLAIM_SCAN));
		// Rolling: counted rows (computedAt > 0) from before this run, oldest first, past the last one tried.
		// Past the last row tried by (computedAt, _creationTime), so rows computed in the same millisecond are each taken once.
		const after = args.after ?? 0;
		const tied = rolling > 0 && args.afterCt !== undefined
			? firstReady(await ctx.db.query('customerChase').withIndex('by_computedAt', q => q.eq('computedAt', after).gt('_creationTime', args.afterCt!)).take(CLAIM_SCAN)) : null;
		const next = queued ?? tied ?? (rolling > 0 ? firstReady(await ctx.db.query('customerChase').withIndex('by_computedAt', q => q.gt('computedAt', after).lt('computedAt', before)).take(CLAIM_SCAN)) : null);
		if (!next) {
			// Only rows marked moments ago are left: come back once they can be claimed (their own recompute usually lands first).
			const waiting = await ctx.db.query('customerChase').withIndex('by_stale_and_staleAt', q => q.eq('stale', true).gte('staleAt', ready)).first();
			if (waiting) await ctx.scheduler.runAfter((waiting.staleAt ?? 0) + CHASE_CLAIM_AFTER_MS - now + 1, internal.pos.customerFollowUps.refreshChaseNext, args);
			return { refreshed: false };
		}
		await ctx.db.patch(next._id, { stale: false, refreshOn: addDays(today) });
		await ctx.scheduler.runAfter(0, internal.pos.customerFollowUps.refreshChaseOne, { customerId: next.customerId });
		await ctx.scheduler.runAfter(CLAIM_PACE_MS, internal.pos.customerFollowUps.refreshChaseNext, queued
			? { rolling, before, ...(args.after !== undefined ? { after: args.after } : {}), ...(args.afterCt !== undefined ? { afterCt: args.afterCt } : {}) }
			: { rolling: rolling - 1, before, after: next.computedAt, afterCt: next._creationTime });
		return { refreshed: true };
	}
});

/** The nightly run: queued and date-due rows, plus the 100 least recently computed. */
export const refreshChaseNightly = internalMutation({
	args: {},
	handler: async ctx => { await ctx.scheduler.runAfter(0, internal.pos.customerFollowUps.refreshChaseNext, { rolling: ROLLING, before: Date.now() }); return null; }
});

/**
 * Operator job: queues every customer's To chase row (adding missing ones), 100 a call, oldest first,
 * then starts the refresh chain. Safe to rerun from any cursor. Deploy checklist (README):
 * `npx convex run --prod pos/customerFollowUps:writeChaseRows '{"cursor":null,"chain":true}'`.
 */
export const writeChaseRows = internalMutation({
	args: { cursor: v.union(v.string(), v.null()), chain: v.optional(v.boolean()) },
	returns: v.object({ queued: v.number(), isDone: v.boolean(), continueCursor: v.string() }),
	handler: async (ctx, { cursor, chain }) => {
		const result = await ctx.db.query('customers').order('asc').paginate({ numItems: JOB_BATCH, cursor });
		await markChaseStale(ctx, result.page.map(customer => customer._id), false);
		if (chain) {
			if (result.isDone) await ctx.scheduler.runAfter(0, internal.pos.customerFollowUps.refreshChaseNext, {});
			else await ctx.scheduler.runAfter(0, internal.pos.customerFollowUps.writeChaseRows, { cursor: result.continueCursor, chain });
		}
		return { queued: result.page.length, isDone: result.isDone, continueCursor: result.continueCursor };
	}
});
