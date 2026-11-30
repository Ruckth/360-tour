import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { QueryCtx } from '../_generated/server';
import { internalMutation, marketingAccess, staffQuery } from '../auth/model';
import { addDays } from '../shared/dates';
import { maskContact } from '../shared/phone';
import { resortTodayIso } from '../shared/time';
import { pageSize, requireCompanyScope } from './private/customerAccess';
import { markCustomerValueStale, refreshCustomerValue, valueFinance, valueRow, valueSummary } from './private/customerValue';

/**
 * Customer value for the Customers pages (company-wide staff, as the rest of Customers): earned
 * tier, lifecycle and stays for everyone; VIP, the score, its components and margin only for staff
 * with company scope and service finance access (marketingAccess `serviceFinance`), enforced here.
 */

/** One fixed directory page, paged with manual Previous/Next (no reactive end cursor, as listCustomers). */
const VIEW_PAGE = 20;
/** Customers the operator job queues per batch. */
const JOB_BATCH = 100;

async function canSeeFinance(ctx: QueryCtx, staff: { companyScope: boolean }) {
	return staff.companyScope && (await marketingAccess(ctx)).capabilities.serviceFinance;
}

/** Whether this person sees value scores, margin and VIP (for the VIP view and the score panel). */
export const customerValueAccess = staffQuery({
	capability: 'customers',
	args: {},
	handler: async ctx => {
		requireCompanyScope(ctx.staff);
		return { finance: await canSeeFinance(ctx, ctx.staff) };
	}
});

/** A profile's Value card: null until the customer's first recompute. Finance fields only for finance. */
export const customerValue = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		requireCompanyScope(ctx.staff);
		const row = await valueRow(ctx, customerId);
		if (!row) return null;
		return { ...valueSummary(row), finance: await canSeeFinance(ctx, ctx.staff) ? valueFinance(row) : null };
	}
});

const viewValidator = v.union(v.literal('inHouse'), v.literal('arriving'), v.literal('lapsed'), v.literal('vip'), v.literal('byLastStay'), v.literal('bySpend'));

/**
 * The directory's value views and sorts over active customers, each one index range:
 * In house (soonest check-out first), Arriving today, Lapsed (most recent visit first), VIP
 * (finance only, highest spend first), and All sorted by last stay or by spend (newest or highest
 * first; customers with no stay last). `today` is the resort date; date-based fields are refreshed
 * nightly, and the In house and Arriving ranges start at `today` so a departed guest never shows.
 */
export const listCustomerValues = staffQuery({
	capability: 'customers',
	args: { view: viewValidator, today: v.string(), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		pageSize(args.paginationOpts.numItems);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(args.today)) throw new ConvexError('Invalid date');
		const finance = await canSeeFinance(ctx, ctx.staff);
		if (args.view === 'vip' && !finance) throw new ConvexError('The VIP view needs finance access.');
		const rows = ctx.db.query('customerMetrics');
		const { today } = args;
		const range = args.view === 'inHouse' ? rows.withIndex('by_active_and_stayStatus_and_stayDate', q => q.eq('active', true).eq('stayStatus', 'in_house').gte('stayDate', today)).order('asc')
			: args.view === 'arriving' ? rows.withIndex('by_active_and_stayStatus_and_stayDate', q => q.eq('active', true).eq('stayStatus', 'arriving').eq('stayDate', today))
			: args.view === 'lapsed' ? rows.withIndex('by_active_and_lapsed_and_lastVisit', q => q.eq('active', true).eq('lapsed', true)).order('desc')
			: args.view === 'vip' ? rows.withIndex('by_active_and_vip_and_spend', q => q.eq('active', true).eq('vip', true)).order('desc')
			: args.view === 'byLastStay' ? rows.withIndex('by_active_and_lastStay', q => q.eq('active', true)).order('desc')
			: rows.withIndex('by_active_and_spend', q => q.eq('active', true)).order('desc');
		const result = await range.paginate({ numItems: Math.min(args.paginationOpts.numItems, VIEW_PAGE), cursor: args.paginationOpts.cursor });
		const customers = await Promise.all(result.page.map(row => ctx.db.get(row.customerId)));
		const page = result.page.flatMap((row, i) => {
			const customer = customers[i];
			if (!customer) return [];
			return [{
				_id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email), archived: false, mergedInto: null,
				value: { ...valueSummary(row), vip: finance ? row.vip : null },
			}];
		});
		return { ...result, page };
	}
});

/** Recomputes one customer's row (scheduled by the change that queued it). */
export const refreshOne = internalMutation({
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => { await refreshCustomerValue(ctx, customerId); return null; }
});

/**
 * Recomputes the next queued row (stale first, then rows whose date-based fields changed by today),
 * one customer per transaction, then schedules itself until none are left. The rows are the work
 * queue: each recompute clears `stale` and moves `refreshOn` past today. Runs nightly (crons.ts)
 * and after the operator job.
 */
export const refreshNext = internalMutation({
	args: {},
	returns: v.object({ refreshed: v.boolean() }),
	handler: async ctx => {
		const today = resortTodayIso();
		const next = await ctx.db.query('customerMetrics').withIndex('by_stale_and_computedAt', q => q.eq('stale', true)).first()
			?? await ctx.db.query('customerMetrics').withIndex('by_refreshOn', q => q.lte('refreshOn', today)).first();
		if (!next) return { refreshed: false };
		try {
			await refreshCustomerValue(ctx, next.customerId);
		} catch (error) {
			// One customer that can't be computed must not stop the queue; it is tried again tomorrow.
			console.error('Customer value refresh failed', next.customerId, error);
			await ctx.db.patch(next._id, { stale: false, refreshOn: addDays(today) });
		}
		await ctx.scheduler.runAfter(0, internal.pos.customerValue.refreshNext, {});
		return { refreshed: true };
	}
});

/**
 * Operator job: queues every customer's value row (adding missing ones), one batch of 100 a call,
 * oldest first, then starts the refresh chain once the last batch is queued. Safe to rerun from any
 * cursor. Deploy checklist (README): `npx convex run --prod pos/customerValue:writeCustomerValues '{"cursor":null,"chain":true}'`.
 */
export const writeCustomerValues = internalMutation({
	args: { cursor: v.union(v.string(), v.null()), chain: v.optional(v.boolean()) },
	returns: v.object({ queued: v.number(), isDone: v.boolean(), continueCursor: v.string() }),
	handler: async (ctx, { cursor, chain }) => {
		const result = await ctx.db.query('customers').order('asc').paginate({ numItems: JOB_BATCH, cursor });
		await markCustomerValueStale(ctx, result.page.map(customer => customer._id), false);
		if (chain) {
			if (result.isDone) await ctx.scheduler.runAfter(0, internal.pos.customerValue.refreshNext, {});
			else await ctx.scheduler.runAfter(0, internal.pos.customerValue.writeCustomerValues, { cursor: result.continueCursor, chain });
		}
		return { queued: result.page.length, isDone: result.isDone, continueCursor: result.continueCursor };
	}
});
