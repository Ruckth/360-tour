import { ConvexError, v } from 'convex/values';
import { marketingQuery } from '../auth/model';
import { reportDayCount } from '../shared/marketingReport';
import { LIST_RESULTS_MAX_DAYS, listResultsValidator, summarizeListResults } from '../shared/marketingResults';
import { readMarketingReport } from './reportRead';

/**
 * Bookings and net per campaign and per link for the Links and Campaigns lists. It reads the
 * Dashboard's report for the range (sales by sale date) inside the same read budget, and returns
 * only the totals: no guest, sale or spend detail. The lists ask once, not as a subscription.
 */
export const listResults = marketingQuery({
	permission: 'view',
	args: { from: v.string(), to: v.string() },
	returns: listResultsValidator,
	handler: async (ctx, { from, to }) => {
		const days = reportDayCount(from, to);
		if (days === null || days > LIST_RESULTS_MAX_DAYS) throw new ConvexError({ code: 'invalid_range', message: `Choose a valid range of at most ${LIST_RESULTS_MAX_DAYS} days.` });
		return summarizeListResults(await readMarketingReport(ctx, { from, to, basis: 'cohort' }));
	},
});
