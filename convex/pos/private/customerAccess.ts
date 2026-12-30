import type { PaginationOptions } from 'convex/server';
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { customerFeatureOn, type StaffAccess } from '../../auth/model';
import { customerLens, type CustomerLens, type CustomerSection } from '../../shared/customerLens';
import { customerPermissionsFor, withoutContactFields } from '../../shared/customerPermissions';

/** Customer access and paging rules shared with other domains through pos/model (no ctx, no cycles). */

export type CustomerStaff = Pick<StaffAccess, 'role' | 'companyScope' | 'capabilities' | 'customerAccess' | 'atResort'>;

/** Someone the owner gave their own list of switches. Never the owner; people without one keep today's rules. */
export const hasOwnList = (staff: Pick<StaffAccess, 'customerAccess'>) => staff.customerAccess !== undefined;

/** The lens for this staff member. `finance`: whether they hold service finance access (readCustomerLens reads it). */
export function staffCustomerLens(staff: CustomerStaff, finance = false): CustomerLens {
	return customerLens({
		role: staff.role, companyScope: staff.companyScope, capabilities: staff.capabilities, finance,
		...(staff.atResort === undefined ? {} : { atResort: staff.atResort }),
		...(staff.customerAccess ? { own: { permissions: customerPermissionsFor(staff.role, staff.customerAccess), visitOn: customerFeatureOn('visit') } } : {}),
	});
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

const LIST_REFUSAL = 'Your access doesn\'t include this part of a customer.';

/** Work on the whole customer list (merging): never in a person's own list, whatever their role. */
export function requireNoOwnList(staff: Pick<StaffAccess, 'customerAccess'>) {
	if (hasOwnList(staff)) throw new ConvexError(LIST_REFUSAL);
}

/** requireCustomerSection where a person's own list may open the section. Anything about one customer: openCustomer. */
export function openCustomerSection(staff: CustomerStaff, section: Exclude<CustomerSection, 'finance'>) {
	if (!hasOwnList(staff)) return requireCustomerSection(staff, section);
	if (!staffCustomerLens(staff)[section]) throw new ConvexError(LIST_REFUSAL);
}

/**
 * Refuses unless the lens shows this section. Staff without the Customers pages get today's
 * company-wide refusal; others get the section's own. Finance needs a Marketing read, so it is
 * never required here: strip finance fields with readCustomerLens instead.
 *
 * It names no customer, so for someone with their own list it opens only what today's rule opens too.
 * An endpoint the list may open asks openCustomerSection or openCustomer (customerScope) instead.
 */
export function requireCustomerSection(staff: CustomerStaff, section: Exclude<CustomerSection, 'finance'>) {
	const lens = staffCustomerLens(staff);
	if (hasOwnList(staff)) {
		if (lens[section] && staffCustomerLens({ ...staff, customerAccess: undefined })[section]) return;
		throw new ConvexError(LIST_REFUSAL);
	}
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

/** A customer history row for someone with their own list: a merge says that it happened, not whose details or how many bills moved. */
export function withoutMergeDetails<T extends { kind: string; before?: unknown; after?: unknown }>(row: T): T {
	return row.kind === 'merged' || row.kind === 'merge_started' ? { ...row, before: undefined, after: undefined } : row;
}

/** A history row for someone who may not read how to reach the guest: what changed stays listed, no phone, email or notes. */
export function withoutContacts<T extends { kind: string; before?: unknown; after?: unknown }>(row: T): T {
	const seen = withoutMergeDetails(row);
	return { ...seen, before: withoutContactFields(seen.before), after: withoutContactFields(seen.after) };
}

/** A value summary without its money, for a lens without `money`. */
export function withoutSpend<T extends { spend: number; tierSpend: number }>(value: T, lens: Pick<CustomerLens, 'money'>): Omit<T, 'spend' | 'tierSpend'> & Partial<Pick<T, 'spend' | 'tierSpend'>> {
	if (lens.money) return value;
	const rest: Record<string, unknown> = { ...value };
	delete rest.spend;
	delete rest.tierSpend;
	return rest as Omit<T, 'spend' | 'tierSpend'>;
}

/** An erased record keeps its stays and bills and takes nothing new: the same person again is a new profile. */
export function assertNotErased(customer: Pick<Doc<'customers'>, 'erasedAt'>) {
	if (customer.erasedAt !== undefined) throw new ConvexError('This customer was erased. Add a new customer instead.');
}

/** POS integration seam: never silently redirect an explicit customer selection. */
export function assertCustomerCanLink(customer: Doc<'customers'> | null) {
	// Someone being erased is gone for everyone: nothing new is hung on them.
	if (!customer || customer.erasingAt !== undefined) throw new ConvexError('Customer not found');
	assertNotErased(customer);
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
