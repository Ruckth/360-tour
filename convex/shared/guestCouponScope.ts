// What a coupon may discount besides villa stays (shop W12a). Pure, no I/O: the offer engine, the
// till's evaluator (posCoupons.ts), the coupon editor and the guest pay page share it.
//
// A version keeps one of the three stored scopes. `eligibleKinds` is optional: absent, a scope that
// covers services discounts services exactly as before this file existed. New kinds are admitted
// only while the expandedCouponScopes switch is on; readers honour them whatever the switch says.
import { v } from 'convex/values';
import type { LineKind } from './orderMath';
import type { CouponScope } from './offers';

/** Item kinds a code can discount, in the order screens list them. */
export const COUPON_ITEM_KINDS = ['service', 'addon', 'product'] as const;
export type CouponItemKind = (typeof COUPON_ITEM_KINDS)[number];
export const couponItemKind = v.union(v.literal('service'), v.literal('addon'), v.literal('product'));

/** What a code covers, for messages: villa stays, then item kinds. */
export type CouponCover = 'stays' | CouponItemKind;
export const couponCover = v.union(v.literal('stays'), couponItemKind);

/** Fixed amounts, minimums, caps and budgets are integer satang of this currency. */
export const COUPON_CURRENCY = 'THB';
export const MAX_COUPON_BRANCHES = 20;

export type CouponTargets = {
	scope: CouponScope;
	eligibleKinds?: readonly CouponItemKind[];
	/** Limits item lines to these branches. Stays are limited by villa (propertySlugs) instead. */
	branchIds?: readonly string[];
};

const SERVICES_ONLY_ITEMS: readonly CouponItemKind[] = ['service'];

/** The item kinds a version discounts. Stays-only versions cover none. */
export function coveredItemKinds({ scope, eligibleKinds }: Pick<CouponTargets, 'scope' | 'eligibleKinds'>): readonly CouponItemKind[] {
	if (scope === 'accommodation') return [];
	return eligibleKinds ?? SERVICES_ONLY_ITEMS;
}

export function couponCovers(targets: Pick<CouponTargets, 'scope' | 'eligibleKinds'>): CouponCover[] {
	return [...(targets.scope === 'services' ? [] : ['stays' as const]), ...coveredItemKinds(targets)];
}

/** A basket row as the server stored it. `addOn` marks a row that sells a stay add-on offer. */
export type CouponTargetLine = { kind: LineKind; fee?: unknown; addOn?: unknown; priceOverride?: unknown };

/**
 * The one kind a row could be discounted as, or null when no code may ever discount it: stays and
 * room nights (their own booking prices them), gift vouchers and packages (face value), fees and
 * other charges staff typed in by hand. A product or add-on whose price staff typed over is such a
 * charge too; a service row keeps the original services rule, where its overridden price is still covered.
 */
export function couponLineTarget(line: CouponTargetLine): CouponItemKind | null {
	if (line.fee) return null;
	switch (line.kind) {
		case 'service':
		case 'appointment':
			return 'service';
		case 'product':
			return line.priceOverride ? null : 'product';
		case 'extra':
			return line.addOn && !line.priceOverride ? 'addon' : null;
		case 'room':
		case 'booking':
		case 'voucher':
		case 'package':
			return null;
	}
}

export function isCouponLineCovered(line: CouponTargetLine, targets: Pick<CouponTargets, 'scope' | 'eligibleKinds'>): boolean {
	const kind = couponLineTarget(line);
	return kind !== null && coveredItemKinds(targets).includes(kind);
}

export type CouponTargetProblem = 'no_items' | 'items_without_scope' | 'branches_with_stays' | 'too_many_branches';

/**
 * The targets to store, or why they can't be. Kinds are de-duplicated into COUPON_ITEM_KINDS order,
 * and services alone are stored as absent, so a version that changes nothing stays a services-only version
 * every reader understands.
 */
export function normalizeCouponTargets(targets: CouponTargets):
	| { ok: true; eligibleKinds?: CouponItemKind[]; branchIds?: string[] }
	| { ok: false; problem: CouponTargetProblem } {
	const kinds = targets.eligibleKinds && COUPON_ITEM_KINDS.filter(kind => targets.eligibleKinds!.includes(kind));
	const branches = targets.branchIds && [...new Set(targets.branchIds)].sort();
	if (kinds && targets.scope === 'accommodation') return { ok: false, problem: 'items_without_scope' };
	if (kinds && !kinds.length) return { ok: false, problem: 'no_items' };
	if (branches?.length && targets.scope !== 'services') return { ok: false, problem: 'branches_with_stays' };
	if (branches && branches.length > MAX_COUPON_BRANCHES) return { ok: false, problem: 'too_many_branches' };
	const servicesOnly = !kinds || (kinds.length === 1 && kinds[0] === 'service');
	return { ok: true, ...(servicesOnly ? {} : { eligibleKinds: kinds }), ...(branches?.length ? { branchIds: branches } : {}) };
}

/** True when a version uses anything the expandedCouponScopes switch admits. */
export function usesExpandedTargets(targets: Pick<CouponTargets, 'eligibleKinds' | 'branchIds'>): boolean {
	return targets.eligibleKinds !== undefined || (targets.branchIds?.length ?? 0) > 0;
}

/** Same coverage: the same scope, item kinds and branches, independent of order. */
export function sameCouponCoverage(a: CouponTargets, b: CouponTargets): boolean {
	const key = (list?: readonly string[]) => (list?.length ? [...list].sort().join(',') : '');
	return a.scope === b.scope && key(a.eligibleKinds) === key(b.eligibleKinds) && key(a.branchIds) === key(b.branchIds);
}

const COVER_LABEL: Record<CouponCover, string> = { stays: 'villa stays', service: 'services', addon: 'stay add-ons', product: 'products' };

/** "villa stays", "services and products", "villa stays, services and products". */
export function couponCoversText(covers: readonly CouponCover[]): string {
	const words = covers.map(cover => COVER_LABEL[cover]);
	return words.length < 2 ? (words[0] ?? 'nothing') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}
