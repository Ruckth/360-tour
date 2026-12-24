import type { PaginationOptions } from 'convex/server';
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { customerLens, type CustomerLens, type CustomerSection, type CustomerViewer } from '../../shared/customerLens';

/** Customer access and paging rules shared with other domains through pos/model (no ctx, no cycles). */

type CustomerStaff = Omit<CustomerViewer, 'finance'>;

/** The lens for this staff member. `finance`: whether they hold service finance access (readCustomerLens reads it). */
export function staffCustomerLens(staff: CustomerStaff, finance = false): CustomerLens {
	return customerLens({ role: staff.role, companyScope: staff.companyScope, capabilities: staff.capabilities, finance });
}

/**
 * Customers, orders and bookings carry no branch yet, so the standalone Customers pages are
 * company-wide data: only staff with company scope (owners today) may read them.
 */
const COMPANY_WIDE_ONLY = 'Customers is open to company-wide staff only until customers have branches.';
/** Section refusals for staff who do open Customers. Sections without one use the generic line (for sections later PRs open). */
const SECTION_REFUSALS: Partial<Record<CustomerSection, string>> = {
	adjustCredit: 'Adjusting credit needs a manager.',
};

/**
 * Refuses unless the lens shows this section. Staff without the Customers pages get today's
 * company-wide refusal; others get the section's own. Finance needs a Marketing read, so it is
 * never required here: strip finance fields with readCustomerLens instead.
 */
export function requireCustomerSection(staff: CustomerStaff, section: Exclude<CustomerSection, 'finance'>) {
	const lens = staffCustomerLens(staff);
	if (lens[section]) return;
	throw new ConvexError(lens.directory ? SECTION_REFUSALS[section] ?? 'Your role can\'t open this part of a customer.' : COMPANY_WIDE_ONLY);
}

/**
 * Who may see stays on a customer (linked stays, stay counts moved by a merge): the lens's stays.
 * Shared Checkout profile, merge progress and history hide them otherwise.
 */
export function canSeeCustomerStays(access: CustomerStaff) {
	return staffCustomerLens(access).stays;
}

/**
 * Who may see customer tags, including the tag names history rows carry: the lens's tagsView. Since
 * Checkout's quick view (PR 6) that is every desk role, so branch managers read tag names in
 * Checkout's history too; withoutTagNames stays for any viewer whose lens hides tags.
 */
export function canSeeCustomerTags(access: CustomerStaff) {
	return staffCustomerLens(access).tagsView;
}

/** Customer history rows that name tags (pos/private/customerTagModel). */
const TAG_ROW_KINDS = new Set(['tag_added', 'tag_removed', 'tags_not_moved']);

/**
 * A customer history row without the tags it names, for staff whose lens hides tags: the change
 * stays listed, its before and after go.
 */
export function withoutTagNames<T extends { kind: string; before?: unknown; after?: unknown }>(row: T): T {
	if (!TAG_ROW_KINDS.has(row.kind)) return row;
	const rest: Record<string, unknown> = { ...row };
	delete rest.before;
	delete rest.after;
	return rest as T;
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
