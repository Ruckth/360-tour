import type { PaginationOptions } from 'convex/server';
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { streams } from '../../lib/streams';
import { looksLikePhone, phoneEndingQuery, phoneLookupDigits } from '../../shared/phone';
import { pageSize } from './customerAccess';
import { onlyToday, todayCustomers, withinReach } from './customerScope';

/*
 * Finding customers by what somebody types. Apart from merging and the directory, so other parts can search (pos/model)
 * without loading the stays and bills those read.
 */

/** Rows a 5- or 6-digit ending may read past for one page (customers sharing the last 4 digits). */
export const ENDING_SCAN = 200;

/**
 * Customers whose phone ends in 4–6 typed digits: the last 4 are one index range (customers.phoneLast4);
 * a longer ending is then checked against the stored digits, within ENDING_SCAN rows a page.
 */
async function customersByEnding(ctx: QueryCtx, ending: string, archived: boolean, paginationOpts: PaginationOptions) {
	if (ending.length === 4) {
		return await ctx.db.query('customers').withIndex('by_phoneLast4_and_archivedAt', q => {
			const last4 = q.eq('phoneLast4', ending);
			return archived ? last4.gt('archivedAt', 0) : last4.eq('archivedAt', undefined);
		}).order('desc').paginate(paginationOpts);
	}
	const result = await streams(ctx.db).query('customers').withIndex('by_phoneLast4_and_archivedAt', q => {
		const last4 = q.eq('phoneLast4', ending.slice(-4));
		return archived ? last4.gt('archivedAt', 0) : last4.eq('archivedAt', undefined);
	}).order('desc').filterWith(async customer => Boolean(customer.phoneDigits?.endsWith(ending)))
		// endCursor keeps a reactive page's range fixed (usePaginatedQuery); splitCursor and pageStatus let it split a page that hit the row limit.
		.paginate({ numItems: paginationOpts.numItems, cursor: paginationOpts.cursor, endCursor: paginationOpts.endCursor, maximumRowsRead: ENDING_SCAN });
	return { page: result.page, isDone: result.isDone, continueCursor: result.continueCursor, splitCursor: result.splitCursor, pageStatus: result.pageStatus };
}

/**
 * Active or archived customers for a search, newest first: all of them for an empty search, exact
 * phone or email matches, phone endings (4–6 digits), or name matches. Archive state is part of each
 * index range, except for archived name matches: the search index filters only on equal values, so
 * that page is filtered after reading and can be empty while `isDone` is false.
 */
export async function findCustomers(ctx: QueryCtx, query: string, archived: boolean, paginationOpts: PaginationOptions) {
	pageSize(paginationOpts.numItems);
	const raw = query.trim();
	if (raw.length > 200) throw new ConvexError('Search must be at most 200 characters');
	const customers = ctx.db.query('customers');
	if (raw.length < 2) {
		return await customers.withIndex('by_archivedAt', q => archived ? q.gt('archivedAt', 0) : q.eq('archivedAt', undefined)).order('desc').paginate(paginationOpts);
	}
	const digits = raw.replace(/\D/g, '');
	if (raw.includes('@')) {
		return await customers.withIndex('by_emailNormalized_and_archivedAt', q => {
			const email = q.eq('emailNormalized', raw.toLowerCase());
			return archived ? email.gt('archivedAt', 0) : email.eq('archivedAt', undefined);
		}).order('desc').paginate(paginationOpts);
	}
	// "4821": the phone's last digits. Profiles saved before phoneLast4 are found once the fill job ran.
	const ending = phoneEndingQuery(raw);
	if (ending) return await customersByEnding(ctx, ending, archived, paginationOpts);
	if (looksLikePhone(raw) && digits.length >= 4) {
		// A phone can be stored in more than one digit form, so this is one bounded page of exact matches.
		const forms = await Promise.all(phoneLookupDigits(raw).map(form => customers.withIndex('by_phoneDigits_and_archivedAt', q => {
			const phone = q.eq('phoneDigits', form);
			return archived ? phone.gt('archivedAt', 0) : phone.eq('archivedAt', undefined);
		}).order('desc').take(paginationOpts.numItems)));
		const matches = [...new Map(forms.flat().map(customer => [customer._id, customer])).values()].sort((a, b) => b._creationTime - a._creationTime);
		return { page: matches.slice(0, paginationOpts.numItems), isDone: true, continueCursor: '' };
	}
	if (!archived) return await customers.withSearchIndex('search_name', q => q.search('name', raw).eq('archivedAt', undefined)).paginate(paginationOpts);
	const result = await customers.withSearchIndex('search_name', q => q.search('name', raw)).paginate(paginationOpts);
	return { ...result, page: result.page.filter(customer => customer.archivedAt !== undefined) };
}

/** Checkout's and the directory's search over a few customers already read: whole email or phone, a phone's last digits, or name words. */
export function matchesSearch(customer: Pick<Doc<'customers'>, 'name' | 'phoneDigits' | 'emailNormalized'>, query: string): boolean {
	const raw = query.trim();
	if (raw.length < 2) return true;
	if (raw.includes('@')) return customer.emailNormalized === raw.toLowerCase();
	const ending = phoneEndingQuery(raw);
	if (ending) return customer.phoneDigits?.endsWith(ending) ?? false;
	if (looksLikePhone(raw)) return customer.phoneDigits !== undefined && phoneLookupDigits(raw).includes(customer.phoneDigits);
	const words = customer.name.toLowerCase().split(/\s+/);
	return raw.toLowerCase().split(/\s+/).every(part => words.some(word => word.startsWith(part)));
}

/** What a list of today's customers says when the day holds more people than one read goes through. */
type TodayFound = { customers: Doc<'customers'>[]; more: boolean };
/** Search hits looked at beyond the first part of a very full day. */
const SEARCHED = 50;

/**
 * Today's customers a search finds, active ones only. On a day too full for one read, the search also goes
 * through the customer index and keeps who has a visit today, so typing a name finds anyone.
 */
export async function findToday(ctx: QueryCtx, staff: Parameters<typeof withinReach>[1], query: string): Promise<TodayFound> {
	const { customers, complete } = await todayCustomers(ctx, staff);
	const found = new Map(customers.filter(customer => customer.archivedAt === undefined && matchesSearch(customer, query)).map(customer => [customer._id, customer]));
	if (complete || query.trim().length < 2) return { customers: [...found.values()], more: !complete };
	const hits = await findCustomers(ctx, query, false, { numItems: SEARCHED, cursor: null });
	for (const customer of await withinReach(ctx, staff, hits.page.filter(hit => !hit.mergedInto), hit => hit._id)) if (matchesSearch(customer, query)) found.set(customer._id, customer);
	return { customers: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)), more: !hits.isDone };
}

/** The first active customers a search finds, among those this person may open: for choosing one of them. */
export async function findToChoose(ctx: QueryCtx, staff: Parameters<typeof withinReach>[1], query: string, count: number): Promise<TodayFound> {
	if (onlyToday(staff)) {
		const { customers, more } = await findToday(ctx, staff, query);
		return { customers: customers.slice(0, count), more: more || customers.length > count };
	}
	const hits = await findCustomers(ctx, query, false, { numItems: count, cursor: null });
	return { customers: await withinReach(ctx, staff, hits.page.filter(hit => !hit.mergedInto), hit => hit._id), more: !hits.isDone };
}
