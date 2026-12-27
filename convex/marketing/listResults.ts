import { ConvexError, v } from 'convex/values';
import { marketingQuery } from '../auth/model';
import { reportDayCount } from '../shared/marketingReport';
import { LIST_RESULTS_MAX_DAYS, listResultsValidator, summarizeListResults } from '../shared/marketingResults';
import { reportHealth } from './private/reportHealth';
import { readReportSales } from './reportRead';

/**
 * Bookings and net per campaign, link and coupon for the Links, Campaigns and Coupons lists. It
 * reads only the cohort sales inside the Dashboard's read budget (no names, spend, sessions,
 * vouchers, goodwill or conversions), and returns only totals: no guest, sale or spend detail.
 * The lists ask once and share the result for five minutes, not as a subscription.
 */
export const listResults = marketingQuery({
	permission: 'sales',
	args: { from: v.string(), to: v.string() },
	returns: listResultsValidator,
	handler: async (ctx, { from, to }) => {
		const days = reportDayCount(from, to);
		if (days === null || days > LIST_RESULTS_MAX_DAYS) throw new ConvexError({ code: 'invalid_range', message: `Choose a valid range of at most ${LIST_RESULTS_MAX_DAYS} days.` });
		const { ready, updating, late } = await reportHealth(ctx, 'marketing', false);
		return { ...summarizeListResults(await readReportSales(ctx, { from, to })), ready, behind: updating + late.length };
	},
});
