import { mergedStream } from 'convex-helpers/server/stream';
import type { PaginationOptions } from 'convex/server';
import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { streams } from '../../lib/streams';
import { birthdayInMonth, FILTER_SCAN, filterProblem, SEARCH_CHECKED, filterRefusal, filterSource, QUIET_DAYS, tagsMatch, type DirectoryFilters, type DirectoryScope, type QuietMonths } from '../../shared/customerFilters';
import type { CustomerLens } from '../../shared/customerLens';
import { TAGS_PER_CUSTOMER } from '../../shared/customerTags';
import { addDays } from '../../shared/dates';
import { maskContact } from '../../shared/phone';
import { refuse } from '../../shared/refuse';
import { pageSize, withoutSpend } from './customerAccess';
import { chaseRow } from './customerChaseQueue';
import { findCustomers, findToday } from './customerFind';
import { erasingProfiles } from './customerScope';
import { rowTags, tagReader } from './customerTagModel';
import { valueSummary } from './customerValue';
import { valueRow } from './customerValueQueue';

/**
 * The Customers directory with filters (Customers redesign PR 3). A filtered page starts from the
 * narrowest index range its list has (shared/customerFilters filterSource) and checks the rest row by
 * row with convex-helpers `filterWith`, reading at most FILTER_SCAN index rows a page. When that
 * ceiling stops a page early it says so (`capped`), so the list never looks shorter than it is
 * without a word. A search with filters checks the first SEARCH_CHECKED search hits and says when
 * there were more (`searchLimited`): the search index takes equality filters only.
 */

type Metrics = Doc<'customerMetrics'>;
type Link = Doc<'customerTagLinks'>;

/** Whether a value row is in the view, as listCustomerValues reads each view's range. */
function inView(metrics: Metrics, scope: DirectoryScope, today: string, quietBefore: string) {
	if (!metrics.active) return false;
	switch (scope) {
		case 'inHouse': return metrics.houseUntil !== undefined && metrics.houseUntil >= today && (metrics.checkedIn || (metrics.heldIn !== undefined && metrics.heldIn < today));
		case 'arriving': return metrics.nextIn === today;
		case 'lapsed': return metrics.quietFrom !== undefined && metrics.quietFrom > '' && metrics.quietFrom < quietBefore;
		case 'vip': return metrics.vip;
		default: return true;
	}
}

/**
 * The row check: each customer's records are read once per page, cheapest checks first, and only the
 * ones a filter needs. With several tags read from their merged links, a customer carrying more than
 * one of them is kept at its most recently added one only, so it is listed once.
 */
/** The `lapsed` view holds whoever was last here before this day. */
export const quietBeforeDay = (today: string, months: QuietMonths = 12) => addDays(today, -QUIET_DAYS[months]);

function rowChecker(ctx: QueryCtx, scope: DirectoryScope, filters: DirectoryFilters, today: string, quietBefore: string) {
	const customers = new Map<Id<'customers'>, Promise<Doc<'customers'> | null>>();
	const metrics = new Map<Id<'customers'>, Promise<Metrics | null>>();
	const once = <T>(cache: Map<Id<'customers'>, Promise<T>>, id: Id<'customers'>, read: () => Promise<T>) => {
		let value = cache.get(id);
		if (!value) {
			value = read();
			cache.set(id, value);
		}
		return value;
	};
	const tags = filters.tags ?? [];
	const selected = new Set<Id<'customerTags'>>(tags);
	const latest = (links: Link[]) => links.filter(link => selected.has(link.tagId))
		.reduce<Link | null>((best, link) => !best || link.addedAt > best.addedAt || (link.addedAt === best.addedAt && link._id > best._id) ? link : best, null);
	const customer = (id: Id<'customers'>, known?: Doc<'customers'>) => once(customers, id, async () => known ?? await ctx.db.get(id));
	const value = (id: Id<'customers'>, known?: Metrics) => once(metrics, id, async () => known ?? await valueRow(ctx, id));
	return {
		customer,
		metrics: value,
		async matches(id: Id<'customers'>, link?: Link) {
			const profile = await customer(id);
			if (!profile) return false;
			if (scope === 'all' && profile.archivedAt !== undefined) return false;
			if (scope === 'archived' && profile.archivedAt === undefined) return false;
			if (filters.birthdayMonth !== undefined && !birthdayInMonth(profile.birthday, filters.birthdayMonth)) return false;
			const valued = scope !== 'all' && scope !== 'archived';
			// Merged profiles have no value of their own (it moved to the kept customer).
			const row = (valued || filters.tiers?.length) && !profile.mergedInto ? await value(id) : null;
			if (valued && (!row || !inView(row, scope, today, quietBefore))) return false;
			if (filters.tiers?.length && (!row || !filters.tiers.includes(row.tier))) return false;
			// One tag read from its own links needs no other check.
			if (tags.length && !(link && tags.length === 1)) {
				const links = await ctx.db.query('customerTagLinks').withIndex('by_customerId_and_tagId', q => q.eq('customerId', id)).take(TAGS_PER_CUSTOMER + 1);
				if (!tagsMatch(new Set(links.map(item => item.tagId)), tags, filters.tagMode)) return false;
				if (link && filters.tagMode !== 'all' && latest(links)?._id !== link._id) return false;
			}
			if (filters.unpaid && !((await chaseRow(ctx, id))?.bills ?? 0)) return false;
			for (const channel of filters.consent ?? []) {
				const event = await ctx.db.query('customerConsents').withIndex('by_customerId_and_channel_and_at', q => q.eq('customerId', id).eq('channel', channel)).order('desc').first();
				if (!event?.granted) return false;
			}
			return true;
		},
	};
}

type Checker = ReturnType<typeof rowChecker>;

/**
 * Has unpaid starts from the customers who owe (by_active_and_balanceDue holds every row with a
 * bill) and puts them in the view's order, instead of looking for them down the view's range. Past
 * this many the range is scanned after all: they are then easy to find there. One customer costs up
 * to 9 of the 4,096 reads a request may make (every filter on), so a page checks this many at most.
 */
export const UNPAID_START = FILTER_SCAN;
const UNPAID_CURSOR = 'unpaid:';

/** A row's place in a view: the view's own index field (none sorts first), then when the row was made. */
type Place = [number | string | null, number];
const comparePlaces = (a: Place, b: Place) => {
	if (a[0] === b[0]) return a[1] - b[1];
	if (a[0] === null || b[0] === null) return a[0] === null ? -1 : 1;
	return a[0] < b[0] ? -1 : 1;
};

/** The order each view's range reads in (the ranges in `filteredIds`); null: not listed by this view. */
async function placeOf(scope: DirectoryScope, id: Id<'customers'>, check: Checker): Promise<Place | null> {
	if (scope === 'all' || scope === 'archived') {
		const customer = await check.customer(id);
		return customer && [scope === 'archived' ? customer.archivedAt ?? null : null, customer._creationTime];
	}
	const row = await check.metrics(id);
	if (!row) return null;
	const key = scope === 'inHouse' ? row.houseUntil : scope === 'arriving' ? undefined : scope === 'lapsed' ? row.quietFrom
		: scope === 'byLastStay' ? row.lastStay : row.spend;
	return [key ?? null, row._creationTime];
}

/** One Has unpaid page, or null when too many owe to start from them. */
async function unpaidPage(ctx: QueryCtx, scope: DirectoryScope, check: Checker, page: { numItems: number; cursor: string | null }) {
	const after = page.cursor ? JSON.parse(page.cursor.slice(UNPAID_CURSOR.length)) as Place : null;
	// Both halves of the index: archiving a profile updates its to-chase row's `active` only at the next recompute.
	const limit = after ? 4 * UNPAID_START : UNPAID_START;
	const rows = (await Promise.all([true, false].map(active => ctx.db.query('customerChase')
		.withIndex('by_active_and_balanceDue', q => q.eq('active', active).gte('balanceDue', '0')).take(limit + 1)))).flat();
	if (!after && rows.length > UNPAID_START) return null;
	const direction = scope === 'inHouse' || scope === 'arriving' ? 1 : -1;
	const waiting = (await Promise.all(rows.map(async row => ({ id: row.customerId, place: await placeOf(scope, row.customerId, check) }))))
		.filter((entry): entry is { id: Id<'customers'>; place: Place } => entry.place !== null && (!after || comparePlaces(entry.place, after) * direction > 0))
		.sort((a, b) => comparePlaces(a.place, b.place) * direction);
	const ids: Id<'customers'>[] = [];
	let at = 0;
	for (; at < waiting.length && at < UNPAID_START && ids.length < page.numItems; at++) if (await check.matches(waiting[at].id)) ids.push(waiting[at].id);
	const isDone = at === waiting.length;
	return { ids, isDone, continueCursor: isDone ? '' : UNPAID_CURSOR + JSON.stringify(waiting[at - 1].place), capped: !isDone && ids.length < page.numItems };
}

/** The index range a filtered page starts from, each row checked; the page holds customer ids. */
async function filteredIds(ctx: QueryCtx, scope: DirectoryScope, filters: DirectoryFilters, today: string, quietBefore: string, check: Checker, page: { numItems: number; cursor: string | null }) {
	const opts = { ...page, maximumRowsRead: FILTER_SCAN };
	const db = streams(ctx.db);
	// The first page chooses where Has unpaid starts; the pages after it go the same way.
	if (filters.unpaid && filterSource(scope, filters) === 'range' && (!page.cursor || page.cursor.startsWith(UNPAID_CURSOR))) {
		const owing = await unpaidPage(ctx, scope, check, page);
		if (owing) return owing;
	}
	if (filterSource(scope, filters) === 'tags') {
		const tags = (await Promise.all((filters.tags ?? []).map(id => ctx.db.get(id)))).filter(tag => tag !== null);
		const all = filters.tagMode === 'all' && (filters.tags?.length ?? 0) > 1;
		// Has all: a customer missing a tag that no longer exists can't match. Start from the rarest tag.
		if (!tags.length || (all && tags.length < (filters.tags?.length ?? 0))) return { page: [], isDone: true, continueCursor: '', capped: false };
		const starts = all ? [tags.reduce((rarest, tag) => tag.customers < rarest.customers ? tag : rarest)] : tags;
		const links = starts.map(tag => db.query('customerTagLinks').withIndex('by_tagId_and_addedAt', q => q.eq('tagId', tag._id)).order('desc'));
		const source = links.length === 1 ? links[0] : mergedStream(links, ['addedAt']);
		const result = await source.filterWith(link => check.matches(link.customerId, link)).paginate(opts);
		return { ...result, ids: result.page.map(link => link.customerId) };
	}
	if (scope === 'all' || scope === 'archived') {
		const result = await db.query('customers').withIndex('by_archivedAt', q => scope === 'archived' ? q.gt('archivedAt', 0) : q.eq('archivedAt', undefined)).order('desc')
			.filterWith(async customer => { void check.customer(customer._id, customer); return await check.matches(customer._id); }).paginate(opts);
		return { ...result, ids: result.page.map(customer => customer._id) };
	}
	const rows = db.query('customerMetrics');
	const range = scope === 'inHouse' ? rows.withIndex('by_active_and_houseUntil', q => q.eq('active', true).gte('houseUntil', today))
		: scope === 'arriving' ? rows.withIndex('by_active_and_nextIn', q => q.eq('active', true).eq('nextIn', today))
		: scope === 'lapsed' ? rows.withIndex('by_active_and_quietFrom', q => q.eq('active', true).gt('quietFrom', '').lt('quietFrom', quietBefore)).order('desc')
		: scope === 'vip' ? rows.withIndex('by_active_and_vip_and_spend', q => q.eq('active', true).eq('vip', true)).order('desc')
		: scope === 'byLastStay' ? rows.withIndex('by_active_and_lastStay', q => q.eq('active', true)).order('desc')
		: rows.withIndex('by_active_and_spend', q => q.eq('active', true)).order('desc');
	const result = await range.filterWith(async row => { void check.metrics(row.customerId, row); return await check.matches(row.customerId); }).paginate(opts);
	return { ...result, ids: result.page.map(row => row.customerId) };
}

/** Refuses filters this viewer may not use, or that are malformed, before anything is read. */
export function checkFilters(lens: CustomerLens, filters: DirectoryFilters | undefined, scope: DirectoryScope) {
	const refusal = filterRefusal(lens, filters, scope);
	if (refusal) throw new ConvexError(refusal);
	const problem = filters ? filterProblem(filters) : null;
	if (problem) throw new ConvexError(problem);
}

type RowSource = { customer: (id: Id<'customers'>) => Promise<Doc<'customers'> | null>; metrics: (id: Id<'customers'>) => Promise<Metrics | null> };

/**
 * The one shape of a directory row, for every list, view, filter and search of the directory: a masked
 * contact, spend only for a lens with money, VIP only for `vip`, tags only for a lens that shows them.
 * A customer being erased has no row. `read` holds what the caller has read already.
 */
export async function directoryRows(ctx: QueryCtx, ids: Id<'customers'>[], today: string, lens: CustomerLens, options: { vip: boolean; read?: RowSource }) {
	const readTag = tagReader(ctx), erasing = await erasingProfiles(ctx, ids);
	const read = options.read ?? { customer: id => ctx.db.get(id), metrics: id => valueRow(ctx, id) };
	const rows = await Promise.all(ids.map(async id => {
		const customer = erasing.has(id) ? null : await read.customer(id);
		if (!customer) return null;
		// Merged profiles have no value row: their value moved to the kept customer.
		const value = customer.mergedInto ? null : await read.metrics(id);
		return {
			_id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email),
			archived: Boolean(customer.archivedAt), mergedInto: customer.mergedInto ?? null,
			value: value ? { ...withoutSpend(valueSummary(value, today), lens), vip: options.vip ? value.vip : null } : null,
			// Each row's active tags (≤ 20 links a row, each tag read once a page).
			tags: lens.tagsView ? await rowTags(ctx, customer._id, readTag) : [],
		};
	}));
	return rows.filter(row => row !== null);
}

/**
 * One filtered directory page. `query` (2+ characters, All or Archived only) checks the first
 * SEARCH_CHECKED search hits against the filters and returns the matches as one page.
 */
export async function filteredDirectoryPage(ctx: QueryCtx, args: {
	scope: DirectoryScope; filters: DirectoryFilters; today: string; lens: CustomerLens; vip: boolean; query?: string; quietMonths?: QuietMonths; paginationOpts: PaginationOptions;
}) {
	const { scope, filters, today, lens } = args;
	checkFilters(lens, filters, scope);
	const quietBefore = quietBeforeDay(today, args.quietMonths);
	const check = rowChecker(ctx, scope, filters, today, quietBefore);
	const rowsOf = (ids: Id<'customers'>[]) => directoryRows(ctx, ids, today, lens, { vip: args.vip, read: check });
	const query = args.query?.trim() ?? '';
	if (query.length >= 2 && (scope === 'all' || scope === 'archived')) {
		const hits = await findCustomers(ctx, query, scope === 'archived', { numItems: SEARCH_CHECKED, cursor: null });
		const kept: Id<'customers'>[] = [];
		for (const customer of hits.page) {
			void check.customer(customer._id, customer);
			if (await check.matches(customer._id)) kept.push(customer._id);
		}
		return { page: await rowsOf(kept), isDone: true, continueCursor: '', capped: false, searchLimited: !hits.isDone };
	}
	const result = await filteredIds(ctx, scope, filters, today, quietBefore, check, { numItems: args.paginationOpts.numItems, cursor: args.paginationOpts.cursor });
	const ids = 'ids' in result ? result.ids : [];
	// The read ceiling stopped this page before it filled: more may follow, and the page says so.
	const capped = 'pageStatus' in result && result.pageStatus === 'SplitRequired' && ids.length < args.paginationOpts.numItems;
	return { page: await rowsOf(ids), isDone: result.isDone, continueCursor: result.continueCursor, capped, searchLimited: false };
}

/** One page of today's customers for a search: a plain offset, since the list is short. `moreToday`: the day holds more people than were read. */
export async function todayPage(ctx: QueryCtx, staff: StaffActor, query: string, page: { numItems: number; cursor: string | null }) {
	pageSize(page.numItems);
	if (query.trim().length > 200) refuse('refused', 'Search must be at most 200 characters');
	const { customers: rows, more } = await findToday(ctx, staff, query);
	const from = page.cursor === null ? 0 : Number(page.cursor);
	if (!Number.isSafeInteger(from) || from < 0) refuse('refused', 'This page link is out of date. Go back to the first page.');
	const end = from + page.numItems;
	return { page: rows.slice(from, end), isDone: end >= rows.length, continueCursor: String(end), ...(more ? { moreToday: true as const } : {}) };
}
