import { ConvexError, v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { marketingQuery } from '../auth/model';
import { addDays } from '../shared/dates';
import type { ReportSale } from '../shared/marketingReport';
import { resortTodayIso } from '../shared/time';
import { readMarketingReport } from './reportRead';

/** The coupon list's results window: the last 30 Bangkok days, today included. */
export const COUPON_RESULT_DAYS = 30;
/** listCoupons returns at most 500 coupons, so one call covers every row of the list. */
const MAX_COUPONS = 500;

type CouponResult = { couponId: Id<'coupons'>; paidUses: number; net: number };

/**
 * Per coupon, what the Dashboard's Coupon tab shows for the same dates on its default view (cohort
 * basis, all properties): paid uses (paid stays plus paid checkout orders) and net (collected less
 * refunds) of the sales that used the coupon. Coupons with no such sale are left out.
 */
export function couponResultsFromSales(sales: readonly Pick<ReportSale, 'paid' | 'collected' | 'refunded' | 'coupon'>[], couponIds: readonly string[]): CouponResult[] {
	const wanted = new Set(couponIds);
	const totals = new Map<Id<'coupons'>, CouponResult>();
	for (const sale of sales) {
		const couponId = sale.coupon?.couponId;
		if (!couponId || !wanted.has(couponId)) continue;
		const row = totals.get(couponId) ?? { couponId, paidUses: 0, net: 0 };
		row.paidUses += sale.paid ? 1 : 0;
		row.net += sale.collected - sale.refunded;
		totals.set(couponId, row);
	}
	return [...totals.values()];
}

/**
 * Net · 30 d for the coupon list. It reads the Dashboard's own report (readMarketingReport) for the
 * last 30 days, so the figures match the Dashboard's Coupon tab, and it stays inside the same read
 * budget: on a range too busy to read in full, `truncated` is true and the totals are partial.
 * The list asks once when it opens (a one-off read, like the Dashboard), not as a live subscription.
 */
export const couponNet = marketingQuery({
	permission: 'view',
	args: { couponIds: v.array(v.id('coupons')) },
	returns: v.object({
		from: v.string(),
		to: v.string(),
		truncated: v.boolean(),
		rows: v.array(v.object({ couponId: v.id('coupons'), paidUses: v.number(), net: v.number() })),
	}),
	handler: async (ctx, { couponIds }) => {
		if (couponIds.length > MAX_COUPONS) throw new ConvexError({ code: 'too_many_coupons', message: `Ask for at most ${MAX_COUPONS} coupons at a time.` });
		const to = resortTodayIso(Date.now());
		const from = addDays(to, -(COUPON_RESULT_DAYS - 1));
		const report = await readMarketingReport(ctx, { from, to, basis: 'cohort' });
		return { from, to, truncated: report.truncated, rows: couponResultsFromSales(report.sales, couponIds) };
	},
});
