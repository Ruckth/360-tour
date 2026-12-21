import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import { marketingMutation, type MutationCtx } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { addDays, isIsoDate } from '../../shared/dates';
import type { RecordOrigin } from '../../shared/staffTasks';
import { resortTodayIso } from '../../shared/time';
import { requireEditableDraft, type MarketingActor } from '../accessPolicy';
import { auditFields, couponRules, currentRules, getOrThrow, validateRules, versionHistory, type Reader, type RuleFields } from '../catalogModel';

/** How the booking window's close date moves: on by 7 or 30 days, to today, or back to an earlier value (Undo). */
const change = v.union(
	v.object({ kind: v.literal('extend'), days: v.union(v.literal(7), v.literal(30)) }),
	v.object({ kind: v.literal('end_today') }),
	/** Undo: the close date before the last change, or none. Needs `expectedVersion`: the version that change made. */
	v.object({ kind: v.literal('restore'), bookTo: v.optional(v.string()) }),
);

export type CouponEndChange = Infer<typeof change>;
type EndRequest = { couponId: Id<'coupons'>; change: CouponEndChange; expectedVersion?: number };

/** What a close-date change would do, worked out without writing: the coupon, its current rules and both dates. */
export type CouponEndPlan = { coupon: Doc<'coupons'>; current: Doc<'couponVersions'>; previousBookTo?: string; bookTo?: string };

/**
 * Every check changeCouponEnd makes before it writes, and the close date it would set; it refuses as the command does.
 * Reads only, so an Ask AI card's dry run shows the same refusal (say, `coupon_stay_ended`) the list row would.
 */
export async function planCouponEnd(ctx: Reader, admin: Pick<MarketingActor, 'role'>, args: EndRequest): Promise<CouponEndPlan> {
	const coupon = await getOrThrow(ctx, 'coupons', args.couponId);
	if (coupon.status === 'archived') throw new ConvexError({ code: 'coupon_archived', message: 'Archived coupons can’t change. Create a new coupon instead.' });
	requireEditableDraft(admin, coupon);
	if (args.change.kind === 'restore' && args.expectedVersion === undefined) {
		throw new ConvexError({ code: 'expected_version_required', message: 'Undo needs the version it undoes. Refresh and try again.' });
	}
	if (args.expectedVersion !== undefined && args.expectedVersion !== coupon.currentVersion) {
		throw new ConvexError({ code: 'coupon_changed', message: 'This coupon changed since you opened it. Refresh and try again.' });
	}
	const current = await currentRules(ctx, coupon);
	const previousBookTo = current.bookTo;
	const today = resortTodayIso(Date.now());
	let bookTo: string | undefined;
	if (args.change.kind === 'extend') {
		if (!previousBookTo) throw new ConvexError({ code: 'coupon_no_end', message: 'This coupon has no close date to extend.' });
		// More booking days would sell nothing once every stay date has passed.
		if (current.stayTo && current.stayTo < today) throw new ConvexError({ code: 'coupon_stay_ended', message: 'Its stay dates have ended. Change the stay dates first.' });
		bookTo = addDays(previousBookTo > today ? previousBookTo : today, args.change.days);
	} else if (args.change.kind === 'end_today') {
		if (current.bookFrom && current.bookFrom > today) throw new ConvexError({ code: 'coupon_not_started', message: 'This coupon hasn’t opened yet. Pause it or change its dates instead.' });
		if (previousBookTo && previousBookTo <= today) throw new ConvexError({ code: 'coupon_already_ended', message: 'This coupon already closes today or earlier.' });
		bookTo = today;
	} else {
		if (args.change.bookTo !== undefined && !isIsoDate(args.change.bookTo)) throw new ConvexError({ code: 'invalid_date_range', message: 'Invalid date range. Use valid dates with the end on or after the start.' });
		bookTo = args.change.bookTo;
	}
	return { coupon, current, ...(previousBookTo ? { previousBookTo } : {}), ...(bookTo ? { bookTo } : {}) };
}

/**
 * The write behind changeCouponEnd, for a caller that holds the draft right (the endpoint, or an Ask AI card through
 * marketing/model). `origin` marks history written for an Ask AI card.
 */
export async function changeCouponEndFor(ctx: MutationCtx, admin: Pick<MarketingActor, 'email' | 'role'>, args: EndRequest, origin?: RecordOrigin) {
	const { coupon, current, previousBookTo, bookTo } = await planCouponEnd(ctx, admin, args);
	if (bookTo === previousBookTo) return { version: coupon.currentVersion, ...(bookTo ? { bookTo } : {}), ...(previousBookTo ? { previousBookTo } : {}) };

	// The current version's rules, then the same with only the close date changed.
	const previous = Object.fromEntries((Object.keys(couponRules) as (keyof RuleFields)[])
		.filter(key => current[key] !== undefined)
		.map(key => [key, current[key]])) as RuleFields;
	const rules = Object.fromEntries(Object.entries(previous).filter(([key]) => key !== 'bookTo')) as RuleFields;
	if (bookTo) rules.bookTo = bookTo;
	validateRules(rules);
	const audit = auditFields(admin);
	const version = coupon.currentVersion + 1;
	await ctx.db.insert('couponVersions', { ...rules, couponId: coupon._id, version, createdAt: audit.updatedAt, createdByEmail: admin.email });
	const reason = args.change.kind === 'extend' ? `Extended ${args.change.days} days` : args.change.kind === 'end_today' ? 'Ended today' : 'Close date restored';
	await appendRecordHistory(ctx, { entityType: 'coupon', entityId: coupon._id, actor: admin.email, kind: 'version_added', reason, before: { ...await versionHistory(ctx, previous), version: coupon.currentVersion }, after: { ...await versionHistory(ctx, rules), version }, ...(origin ? { origin } : {}) });
	await ctx.db.patch(coupon._id, { currentVersion: version, ...audit });
	return { version, ...(bookTo ? { bookTo } : {}), ...(previousBookTo ? { previousBookTo } : {}) };
}

/**
 * Moves a coupon's booking-window close date ("Closes") in one step from a list row or the coupon
 * page. Like an edit in the builder it writes a new immutable version with the same rules apart
 * from that date, needs the same rights (draft, and a marketer only on drafts) and records history.
 * Extending starts from the later of the close date and today (Asia/Bangkok), so an expired coupon
 * runs again for the days chosen. Ending today closes it at the end of today; it isn't archived.
 * `expectedVersion` refuses a change to a coupon edited since the caller read it, so an Undo never
 * overwrites someone else's edit; a restore (Undo) must send it.
 */
export const changeCouponEnd = marketingMutation({
	permission: 'draft',
	args: { couponId: v.id('coupons'), change, expectedVersion: v.optional(v.number()) },
	returns: v.object({ version: v.number(), bookTo: v.optional(v.string()), previousBookTo: v.optional(v.string()) }),
	handler: async (ctx, args) => await changeCouponEndFor(ctx, ctx.marketing, args),
});
