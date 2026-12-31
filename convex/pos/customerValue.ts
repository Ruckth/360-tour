import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { deskCustomerQuery, internalMutation } from '../auth/model';
import { addDays, isCalendarDate } from '../shared/dates';
import { resortTodayIso } from '../shared/time';
import { openCustomerSection, pageSize } from './private/customerAccess';
import { erasingProfiles, openCustomer } from './private/customerScope';
import { readCustomerLens } from './private/customerLensRead';
import { refreshCustomerValue, valueFinance, valueSummary } from './private/customerValue';
import { markCustomerValueStale, valueRow } from './private/customerValueQueue';
import { directoryFiltersValidator, hasFilters } from '../shared/customerFilters';
import { checkFilters, directoryRows, filteredDirectoryPage, quietBeforeDay } from './private/customerDirectory';

/**
 * Customer value for the Customers pages (company-wide staff, as the rest of Customers): earned
 * tier, lifecycle and stays for everyone; VIP, the score, its components and margin only for staff
 * with company scope and service finance access (the customer lens's finance), enforced here.
 * Anything that depends on the day is worked out for the caller's resort date (`today`).
 */

/** One fixed directory page, paged with manual Previous/Next (no reactive end cursor, as listCustomers). */
const VIEW_PAGE = 20;
/** Rows the In house page may scan past (guests whose held stay is still ahead) before returning a short page. */
const VIEW_SCAN = 200;
/** Customers the operator job queues per batch. */
const JOB_BATCH = 100;
/** Delay between chain steps (each starts one recompute). */
const CLAIM_PACE_MS = 250;
/** Rows the nightly run also recomputes, least recently computed first (backdated costs, missed triggers). */
const ROLLING = 100;

const dateArg = v.string();
function checkDate(today: string) {
	if (!isCalendarDate(today)) throw new ConvexError('Invalid date');
}

/** A profile's Value card: null until the customer's first recompute. Finance fields only for finance. */
export const customerValue = deskCustomerQuery({
	capability: 'customers',
	permission: 'money',
	args: { customerId: v.id('customers'), today: dateArg },
	handler: async (ctx, { customerId, today }) => {
		await openCustomer(ctx, ctx.staff, 'money', customerId);
		checkDate(today);
		const row = await valueRow(ctx, customerId);
		if (!row) return null;
		return { ...valueSummary(row, today), finance: row.computedAt > 0 && (await readCustomerLens(ctx, ctx.staff)).finance ? valueFinance(row, today) : null };
	}
});

const viewValidator = v.union(v.literal('inHouse'), v.literal('arriving'), v.literal('lapsed'), v.literal('vip'), v.literal('byLastStay'), v.literal('bySpend'));

/**
 * The directory's value views and sorts over active customers, each one index range compared with
 * `today`: In house (held stay's last in-house day from today on, soonest first; checked-in guests
 * stay until their check-out is recorded), Arriving (held stay checking in today), `lapsed`, shown as
 * Not back in 3, 6 or 12 months (`quietMonths`, 12 unless asked; nothing booked, most recent first), VIP (finance only, highest spend
 * first), and All by last stay or by spend (customers with no stay last). In house scans at most
 * 200 rows a page, so a page can come back short with more after it. The spend sort needs the lens's
 * money. `filters` (Customers redesign PR 3) keep the view's range and order, checking each row
 * (pos/private/customerDirectory).
 */
export const listCustomerValues = deskCustomerQuery({
	capability: 'customers',
	permission: 'openAll',
	args: { view: viewValidator, today: dateArg, quietMonths: v.optional(v.union(v.literal(3), v.literal(6), v.literal(12))), filters: v.optional(directoryFiltersValidator), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		openCustomerSection(ctx.staff, 'directory');
		pageSize(args.paginationOpts.numItems);
		checkDate(args.today);
		const lens = await readCustomerLens(ctx, ctx.staff);
		const finance = lens.finance;
		checkFilters(lens, args.filters, args.view);
		if (hasFilters(args.filters)) {
			const { numItems, cursor } = args.paginationOpts;
			return await filteredDirectoryPage(ctx, { scope: args.view, filters: args.filters, today: args.today, quietMonths: args.quietMonths, lens, vip: finance, paginationOpts: { numItems: Math.min(numItems, VIEW_PAGE), cursor } });
		}
		const rows = ctx.db.query('customerMetrics');
		const { today } = args;
		const page = { numItems: Math.min(args.paginationOpts.numItems, VIEW_PAGE), cursor: args.paginationOpts.cursor };
		const result = args.view === 'inHouse'
			? await rows.withIndex('by_active_and_houseUntil', q => q.eq('active', true).gte('houseUntil', today))
				.filter(q => q.or(q.eq(q.field('checkedIn'), true), q.lt(q.field('heldIn'), today))).paginate({ ...page, maximumRowsRead: VIEW_SCAN })
			: args.view === 'arriving' ? await rows.withIndex('by_active_and_nextIn', q => q.eq('active', true).eq('nextIn', today)).paginate(page)
			: args.view === 'lapsed' ? await rows.withIndex('by_active_and_quietFrom', q => q.eq('active', true).gt('quietFrom', '').lt('quietFrom', quietBeforeDay(today, args.quietMonths))).order('desc').paginate(page)
			: args.view === 'vip' ? await rows.withIndex('by_active_and_vip_and_spend', q => q.eq('active', true).eq('vip', true)).order('desc').paginate(page)
			: args.view === 'byLastStay' ? await rows.withIndex('by_active_and_lastStay', q => q.eq('active', true)).order('desc').paginate(page)
			: await rows.withIndex('by_active_and_spend', q => q.eq('active', true)).order('desc').paginate(page);
		const read = new Map(result.page.map(row => [row.customerId, row]));
		return { ...result, page: await directoryRows(ctx, [...read.keys()], today, lens, { vip: finance, read: { customer: id => ctx.db.get(id), metrics: async id => read.get(id) ?? null } }) };
	}
});

/** Past this many the chips say "500+": counting on would read every customer. */
const QUIET_COUNTED = 500;

/**
 * How many are not back in 12, 6 and 3 months, as those lists hold them. The longer absences are part of the
 * shorter, so one walk of at most 501 rows answers all three.
 */
export const notBackCounts = deskCustomerQuery({
	capability: 'customers',
	permission: 'openAll',
	args: { today: dateArg },
	handler: async (ctx, { today }) => {
		openCustomerSection(ctx.staff, 'directory');
		checkDate(today);
		const found: Id<'customers'>[] = [];
		let after = '';
		const totals: number[] = [];
		for (const months of [12, 6, 3] as const) {
			const before = quietBeforeDay(today, months), room = QUIET_COUNTED + 1 - found.length;
			if (room > 0) {
				const rows = await ctx.db.query('customerMetrics').withIndex('by_active_and_quietFrom', q => {
					const active = q.eq('active', true);
					return (after ? active.gte('quietFrom', after) : active.gt('quietFrom', '')).lt('quietFrom', before);
				}).take(room);
				found.push(...rows.map(row => row.customerId));
			}
			after = before;
			totals.push(found.length);
		}
		const erasing = await erasingProfiles(ctx, found);
		const [twelve, six, three] = totals.map(total => ({
			count: Math.min(QUIET_COUNTED, found.slice(0, total).filter(id => !erasing.has(id)).length), more: total > QUIET_COUNTED,
		}));
		return { 3: three, 6: six, 12: twelve };
	}
});

/** Recomputes one customer's row (scheduled by the change that queued it). */
export const refreshOne = internalMutation({
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => { await refreshCustomerValue(ctx, customerId); return null; }
});

/**
 * One step of the nightly chain: claims the next row due and schedules its recompute (`refreshOne`)
 * apart from the next step, so a recompute that fails or aborts (say, at the execution time limit)
 * can't hold up the rows behind it. Order: queued (`stale`) rows, then rows whose stays moved on by
 * date (`refreshOn`), then, with `rolling`, up to that many rows computed before this run started,
 * least recently computed first, moving past each with `after`. Claiming marks the row attempted
 * (not queued, due again tomorrow); a recompute that succeeds sets its real `refreshOn` and
 * `computedAt`, one that doesn't leaves it for tomorrow's run. Runs nightly and after the operator job.
 */
export const refreshNext = internalMutation({
	args: { rolling: v.optional(v.number()), before: v.optional(v.number()), after: v.optional(v.number()) },
	returns: v.object({ refreshed: v.boolean(), customerId: v.optional(v.id('customers')) }),
	handler: async (ctx, args) => {
		const now = Date.now();
		const today = resortTodayIso(now);
		const before = args.before ?? now;
		const rolling = args.rolling ?? 0;
		const queued = await ctx.db.query('customerMetrics').withIndex('by_stale_and_computedAt', q => q.eq('stale', true)).first()
			// Rows with no `refreshOn` sort first in the index; '0' starts the range after them.
			?? await ctx.db.query('customerMetrics').withIndex('by_refreshOn', q => q.gte('refreshOn', '0').lte('refreshOn', today)).first();
		// Rolling: counted rows (computedAt > 0) from before this run, oldest first, past the last one tried.
		const next = queued ?? (rolling > 0 ? await ctx.db.query('customerMetrics').withIndex('by_computedAt', q => q.gt('computedAt', args.after ?? 0).lt('computedAt', before)).first() : null);
		if (!next) return { refreshed: false };
		await ctx.db.patch(next._id, { stale: false, refreshOn: addDays(today) });
		await ctx.scheduler.runAfter(0, internal.pos.customerValue.refreshOne, { customerId: next.customerId });
		// Paced, so a run over every customer doesn't start all their recomputes at once.
		await ctx.scheduler.runAfter(CLAIM_PACE_MS, internal.pos.customerValue.refreshNext, queued ? { rolling, before, ...(args.after !== undefined ? { after: args.after } : {}) } : { rolling: rolling - 1, before, after: next.computedAt });
		return { refreshed: true, customerId: next.customerId };
	}
});

/** The nightly run: queued and due rows, plus the 100 least recently computed. */
export const refreshNightly = internalMutation({
	args: {},
	handler: async ctx => { await ctx.scheduler.runAfter(0, internal.pos.customerValue.refreshNext, { rolling: ROLLING, before: Date.now() }); return null; }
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
