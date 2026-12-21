import { v, type Infer } from 'convex/values';
import { addDays } from './dates';
import type { ReportData } from './marketingReport';

/**
 * The "Bookings · Net · 30 d" column on Links and Campaigns. The same credit the Dashboard gives a
 * campaign or link row with its defaults (Last 30 days, sales by sale date, last touch, all
 * properties): bookings are paid stays, net is collected minus refunded to date. Checkout orders
 * from a scanned link count in net, not in bookings, exactly as on the Dashboard.
 */

/** The Dashboard's "Last 30 days": the 30 complete Bangkok days before today. Links, Campaigns and Coupons (couponResults) all use it. */
export function listResultsRange(today: string): { from: string; to: string } {
	return { from: addDays(today, -30), to: addDays(today, -1) };
}

/** One read covers at most this many days, so the list stays a small read. */
export const LIST_RESULTS_MAX_DAYS = 31;

const figures = { bookings: v.number(), net: v.number() };
export const listResultsValidator = v.object({
	from: v.string(),
	to: v.string(),
	/** The read stopped at its budget: figures are a lower bound. */
	truncated: v.boolean(),
	campaigns: v.array(v.object({ id: v.id('marketingCampaigns'), ...figures })),
	links: v.array(v.object({ id: v.id('marketingLinks'), ...figures })),
});
export type ListResults = Infer<typeof listResultsValidator>;
export type ResultFigures = { bookings: number; net: number };

/** Figures per campaign and link from a cohort (sale-date) report. Untracked sales are left out. */
export function summarizeListResults(report: Pick<ReportData, 'from' | 'to' | 'basis' | 'truncated' | 'sales'>): ListResults {
	// invariant-only — listResults always reads a cohort report; a cash report would credit refunds to other days.
	if (report.basis !== 'cohort') throw new Error('List results use sales by sale date.');
	const campaigns = new Map<string, ListResults['campaigns'][number]>();
	const links = new Map<string, ListResults['links'][number]>();
	for (const sale of report.sales) {
		const touch = sale.bucket === 'tracked' ? sale.last : undefined;
		if (!touch) continue;
		const bookings = sale.paid && sale.kind === 'stay' ? 1 : 0;
		const net = sale.collected - sale.refunded;
		const campaign = campaigns.get(touch.campaignId) ?? { id: touch.campaignId, bookings: 0, net: 0 };
		campaign.bookings += bookings;
		campaign.net += net;
		campaigns.set(touch.campaignId, campaign);
		const link = links.get(touch.linkId) ?? { id: touch.linkId, bookings: 0, net: 0 };
		link.bookings += bookings;
		link.net += net;
		links.set(touch.linkId, link);
	}
	return { from: report.from, to: report.to, truncated: report.truncated, campaigns: [...campaigns.values()], links: [...links.values()] };
}
