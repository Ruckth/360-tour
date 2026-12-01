import type { PaginationOptions } from 'convex/server';
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';

/** Customer access and paging rules shared with other domains through pos/model (no ctx, no cycles). */

/**
 * Customers, orders and bookings carry no branch yet, so the standalone Customers pages are
 * company-wide data: only staff with company scope (owners today) may read them.
 */
export function requireCompanyScope(staff: { companyScope: boolean }) {
	if (!staff.companyScope) throw new ConvexError('Customers is open to company-wide staff only until customers have branches.');
}

/**
 * Who may see stays on a customer (linked stays, stay counts moved by a merge): company-wide staff
 * with the customers capability. Shared Checkout profile, merge progress and history hide them otherwise.
 */
export function canSeeCustomerStays(access: { companyScope: boolean; capabilities: { customers: boolean } }) {
	return access.companyScope && access.capabilities.customers;
}

/** A merge job or history value without its stay count, for staff who may not see stays. */
export function withoutStayCounts<T>(value: T): T {
	if (!value || typeof value !== 'object' || (!('movedBookings' in value) && !('stage' in value))) return value;
	const rest: Record<string, unknown> = { ...value };
	delete rest.movedBookings;
	delete rest.stage;
	return rest as T;
}

/** POS integration seam: never silently redirect an explicit customer selection. */
export function assertCustomerCanLink(customer: Doc<'customers'> | null) {
	if (!customer) throw new ConvexError('Customer not found');
	if (customer.mergedInto) throw new ConvexError('This profile was merged. Open and review the kept customer before linking.');
	if (customer.archivedAt) throw new ConvexError('Restore this customer before linking it.');
	return customer;
}

/** Bytes one capped page may read (bills and orders are small; this is a safety net). */
const PAGE_BYTES = 2 * 1024 * 1024;

/**
 * A reactive page within server caps. The client's cursor and end cursor are kept, so pages stay
 * contiguous as rows change (Convex: endCursor stops gaps). Without an end cursor the page holds at
 * most `cap` rows. With one, convex-test caps rows and bytes read and returns `SplitRequired` with a
 * `splitCursor` (which usePaginatedQuery splits); production Convex ignores those limits when an end
 * cursor is set, so a reactive page can still grow (pre-existing, see the plan's Phase 3 risks).
 */
export function cappedPage(opts: PaginationOptions, cap: number): PaginationOptions {
	return {
		numItems: Math.min(opts.numItems, cap),
		cursor: opts.cursor,
		...(opts.endCursor !== undefined ? { endCursor: opts.endCursor } : {}),
		maximumRowsRead: Math.min(opts.maximumRowsRead ?? cap, cap),
		maximumBytesRead: Math.min(opts.maximumBytesRead ?? PAGE_BYTES, PAGE_BYTES),
	};
}

export function pageSize(numItems: number) {
	if (!Number.isInteger(numItems) || numItems < 1 || numItems > 50) throw new ConvexError('Page size must be 1–50');
}
