import { reportNoteCouponRefusalResult } from './validators';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { marketingMutation, marketingQuery, publicMutation } from '../auth/model';
import { canReadMarketingPersonalData } from '../shared/marketingPrivacy';
import { couponRefusalProblemValidator, couponRefusalSurfaceValidator, MAX_REPORT_DAYS, reportBasisValidator, reportDataValidator, reportDayCount, type CouponRefusalSummary, type ReportSpend } from '../shared/marketingReport';
import { normalizeCouponCode } from '../shared/offers';
import { ReadBudgetExceeded, readRangeWithinBudget } from '../lib/readBudget';
import { staysByWay } from '../bookings/model';
import { bookedThroughValidator } from '../shared/bookedThrough';
import { resortLocalParts } from '../shared/time';
import { requireStaff } from '../auth/model';
import { enforceRateLimit } from '../messaging/model';
import { filled, readState, reportHealth } from './private/reportHealth';
import { assertValidIsoDate } from '../shared/validation';
import { dayMoneyOf } from './private/dayMoney';
import { splitStayBills } from './private/daySums';
import { givenAwayOf } from './private/givenAway';
import { addHeldMoney, readMarketingReport, reportSpend } from './reportRead';
import { resolveCouponCode } from './inviteCoupons';
import { deleteSpendEntry, saveSpendEntry } from './spendEntries';

export const getReport = marketingQuery({
  permission: 'sales',
  returns: reportDataValidator,
	args: { from: v.string(), to: v.string(), basis: reportBasisValidator },
	handler: async (ctx, args) => {
		const access = ctx.marketing;
		const personal = canReadMarketingPersonalData(access);
		const report = await readMarketingReport(ctx, args), health = await reportHealth(ctx, 'marketing', personal);
		// Before the ids are replaced below.
		if (args.basis === 'cash') {
			await addHeldMoney(ctx, report);
			report.tenderByDay = await splitStayBills(ctx, report.tenderByDay);
		}
    if (!personal) {
      const ids = new Map<string, string>();
      for (const [index, sale] of report.sales.entries()) {
        const anonymousId = `sale-${index + 1}`;
        ids.set(sale.id, anonymousId);
        sale.id = anonymousId;
        sale.label = 'Guest';
        delete sale.ref;
      }
      report.events = report.events.flatMap(event => {
        const saleId = ids.get(event.saleId);
        return saleId ? [{ ...event, saleId }] : [];
      });
      for (const entry of report.spend) delete entry.note;
    }
		return { ...report, health };
	}
});

/**
 * Today's money line: what came in and went out on one day of the resort, by the same stored sale rows Finance adds up
 * (`reportSales`), so the two can't differ. One day's range. `receipts`: each sale behind it, for the list it opens.
 */
export const dayMoney = marketingQuery({
  permission: 'sales',
  args: { day: v.string(), receipts: v.optional(v.boolean()) },
  handler: async (ctx, { day, receipts }) => {
    assertValidIsoDate(day, 'Day');
    if (!filled(await readState(ctx), 'marketing')) return null;
    const health = await reportHealth(ctx, 'marketing', false);
    return { ...await dayMoneyOf(ctx, day, receipts ? { personal: canReadMarketingPersonalData(ctx.marketing) } : undefined), notCounted: health.updating + health.late.length };
  }
});

const givenRow = v.object({
  key: v.string(), day: v.string(), amount: v.number(), title: v.string(), by: v.optional(v.string()),
  /** What opens it: the bill, the stay, or the visit on its day. A package or voucher opens nothing here. */
  open: v.optional(v.object({ kind: v.union(v.literal('order'), v.literal('stay'), v.literal('visit')), id: v.string(), start: v.optional(v.number()) })),
  /** Sessions given as goodwill. */
  units: v.optional(v.number()),
  /** Villa prices: the list price and what was agreed. */
  list: v.optional(v.number()), agreed: v.optional(v.number()),
});
const givenSum = v.object({ amount: v.number(), count: v.number(), rows: v.array(givenRow) });

/**
 * What was given away in these dates, each on the day Finance counts it, with who gave it and on which bill for
 * someone who may see that. Villa prices stand apart, both amounts, in no sum. Null while the reports are being made.
 */
export const givenAway = marketingQuery({
  permission: 'sales',
  args: { from: v.string(), to: v.string() },
  returns: v.union(v.null(), v.object({
    coupons: givenSum, discounts: givenSum, customPrices: givenSum, refunds: givenSum, goodwill: givenSum.extend({ units: v.number() }),
    villas: v.object({ list: v.number(), agreed: v.number(), count: v.number(), rows: v.array(givenRow) }),
    partial: v.boolean(),
  })),
  handler: async (ctx, { from, to }) => {
    const days = reportDayCount(from, to);
    if (days === null || days > MAX_REPORT_DAYS) throw new ConvexError('Choose a valid range of at most 92 Bangkok days.');
    if (!filled(await readState(ctx), 'marketing')) return null;
    return await givenAwayOf(ctx, { from, to }, canReadMarketingPersonalData(ctx.marketing));
  }
});

const wayRow = v.object({ through: v.union(bookedThroughValidator, v.null()), agent: v.optional(v.string()), stays: v.number(), nights: v.number(), received: v.number() });

/**
 * Nights and money by "Booked through": the stays that arrive in these dates (both included). Null when there are more
 * than one read takes. Someone who isn't shown names sees the agents as one.
 */
export const bookedThrough = marketingQuery({
  permission: 'sales',
  args: { from: v.string(), to: v.string(), propertyId: v.optional(v.id('properties')) },
  returns: v.union(v.null(), v.object({ rows: v.array(wayRow), otherMoney: v.number() })),
  handler: async (ctx, args) => {
    assertValidIsoDate(args.from, 'From');
    assertValidIsoDate(args.to, 'To');
    try {
      return await staysByWay(ctx, args, { agents: canReadMarketingPersonalData(ctx.marketing) });
    } catch (error) {
      if (error instanceof ReadBudgetExceeded) return null;
      throw error;
    }
  }
});

export const listSpend = marketingQuery({
  permission: 'sales',
	args: { campaignId: v.id('marketingCampaigns') },
	handler: async (ctx, args): Promise<ReportSpend[]> => {
		const rows = await readRangeWithinBudget(ctx, ctx.db.query('marketingSpend').withIndex('by_campaignId_and_from', q => q.eq('campaignId', args.campaignId)).order('desc'));
		return rows.filter(r => r.deletedAt === undefined).sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime).map(row => {
      const entry = reportSpend(row);
      if (!canReadMarketingPersonalData(ctx.marketing)) delete entry.note;
      return entry;
    });
	}
});

export const saveSpend = marketingMutation({
  permission: 'spend',
	args: { id: v.optional(v.id('marketingSpend')), campaignId: v.id('marketingCampaigns'), amount: v.number(), from: v.string(), to: v.string(), note: v.optional(v.string()) },
	handler: async (ctx, args): Promise<Id<'marketingSpend'>> => {
		// Someone who isn't shown the note of a saved entry can't change it: it stays as it is.
		const hidden = args.id && !canReadMarketingPersonalData(ctx.marketing) ? await ctx.db.get(args.id) : null;
		return await saveSpendEntry(ctx, ctx.marketing, hidden ? { ...args, note: hidden.note } : args);
	}
});

export const deleteSpend = marketingMutation({
  permission: 'spend',
	args: { id: v.id('marketingSpend') },
	handler: async (ctx, args): Promise<null> => await deleteSpendEntry(ctx, ctx.marketing, args.id)
});

export const couponRefusals = marketingQuery({
  permission: 'view',
	args: { couponId: v.id('coupons'), days: v.optional(v.number()) },
	handler: async (ctx, args): Promise<CouponRefusalSummary> => {
		const days = args.days ?? 30;
		if (!Number.isInteger(days) || days < 1 || days > 90) throw new ConvexError('Choose between 1 and 90 days.');
		// eslint-disable-next-line convex-queries/no-clock -- report for the days up to when it was opened
		const today = resortLocalParts(Date.now()).date;
		const since = new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
		const rows = await readRangeWithinBudget(ctx, ctx.db.query('couponRefusalDays').withIndex('by_couponId_and_day', q => q.eq('couponId', args.couponId).gte('day', since).lte('day', today)));
		const problems = new Map<Doc<'couponRefusalDays'>['problem'], number>();
		const surfaces = new Map<Doc<'couponRefusalDays'>['surface'], number>();
		let total = 0;
		for (const row of rows) {
			problems.set(row.problem, (problems.get(row.problem) ?? 0) + row.count);
			// "Direct offer was better" is not a refusal: listed by problem, left out of the totals.
			if (row.problem === 'coupon_worse') continue;
			total += row.count;
			surfaces.set(row.surface, (surfaces.get(row.surface) ?? 0) + row.count);
		}
		return { since, total, byProblem: [...problems].map(([problem, count]) => ({ problem, count })), bySurface: [...surfaces].map(([surface, count]) => ({ surface, count })) };
	}
});

/** Public diagnostics: invalid inputs, unauthorised staff surfaces and excess traffic are dropped. */
export const noteCouponRefusal = publicMutation({
  returns: reportNoteCouponRefusalResult,
  reason: "Anonymous booking diagnostics; staff surfaces separately authorize and otherwise drop.",
	args: { code: v.string(), problem: couponRefusalProblemValidator, surface: couponRefusalSurfaceValidator },
	handler: async (ctx, args): Promise<null> => {
		if (args.surface !== 'booking') {
			try { await requireStaff(ctx, args.surface === 'pos' ? 'checkout' : 'operations'); } catch { return null; }
		}
		const code = normalizeCouponCode(args.code);
		if (!code || code.length > 100) return null;
		// Staff surfaces get their own limit, so public traffic can't silence checkout and New booking reports.
		try { await enforceRateLimit(ctx, args.surface === 'booking' ? 'coupon-refusal:global' : 'coupon-refusal:staff', 5000, 60 * 60 * 1000); }
		catch (error) {
			if (error instanceof Error && error.message.startsWith('Too many requests.')) return null;
			throw error;
		}
		// A guest's invite code counts under its friend offer, so own_invite, not_new_guest and invite_used keep their labels.
		const coupon = (await resolveCouponCode(ctx, code, args.surface === 'pos' ? 'items' : 'stay'))?.coupon;
		const couponId = coupon?._id;
		// A link without an offer has no coupon to look up; keep that reason rather than calling it an unknown code.
		const problem = coupon || args.problem === 'link_without_offer' ? args.problem : 'not_found';
		const day = resortLocalParts(Date.now()).date;
		const row = await ctx.db.query('couponRefusalDays').withIndex('by_day_and_couponId_and_problem_and_surface', q => q.eq('day', day).eq('couponId', couponId).eq('problem', problem).eq('surface', args.surface)).unique();
		if (row) await ctx.db.patch(row._id, { count: row.count + 1 });
		else await ctx.db.insert('couponRefusalDays', { day, couponId, problem, surface: args.surface, count: 1 });
		return null;
	}
});
