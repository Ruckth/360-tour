import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { marketingQuery } from '../auth/model';
import { flags } from '../lib/env';
import { shiftMonth } from '../shared/calendar';
import { refuse } from '../shared/refuse';
import type { Stage } from '../shared/referralLedger';
import { resortMidnight } from '../shared/time';
import { AFFILIATE_LIMIT } from './affiliateRead';
import { creditLines } from './private/ledgerLines';
import { partnerOwed } from './private/partnerOwed';
import { programmeAt } from './private/programme';

/**
 * Marketing › Affiliates › Overview: what partners and guest invites sold in a resort
 * month, what is owed to partners now, the guest credit released, what waits for a decision and the
 * top partners. Numbers only: no guest names, so every marketing role may read it. Bounded reads;
 * `partial` says a total may be short. Nothing while AFFILIATE_PROGRAMME_ENABLED is off.
 *
 * Money comes from the ledger (sum the lines, every kind): an estimate on the credit is only what is
 * still to be earned. The month is the client's (resort time), so the subscription never reads the clock
 * to pick it.
 */

/** Credits read per window. */
const READ = 1000;
/** Released guest credits whose ledger lines are read. */
const LINES_READ = 500;
/** Top partners listed. */
const TOP = 20;

type Credit = Doc<'affiliateCredits'>;

/** A resort month (`2027-01`) as its [from, to) instants. */
function monthRange(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) refuse('INVALID_MONTH', 'Choose a month as YYYY-MM.');
  return { from: resortMidnight(`${month}-01`), to: resortMidnight(`${shiftMonth(month, 1)}-01`) };
}

/** A partner's share of the period: what their guests paid (collected, net of refunds) and how many sales. */
type PartnerTotals = { sales: number; bookings: number };

/** The badge counts this many at most ("99+"): it shows on every Marketing page. */
const BADGE_CAP = 99;

/**
 * How many referrals wait for a decision: the Overview's "N bookings need a decision", small enough for
 * the Marketing nav and the Review tab badge. With the programme on, credits in Review; off, today's
 * pending credits. `more`: at least `count` + 1.
 */
export const needsDecision = marketingQuery({
  permission: 'view',
  args: {},
  returns: v.object({ count: v.number(), more: v.boolean() }),
  handler: async ctx => {
    const rows = flags.affiliateProgramme()
      ? await ctx.db.query('affiliateCredits').withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'review')).take(BADGE_CAP + 1)
      : await ctx.db.query('affiliateCredits').withIndex('by_state', q => q.eq('state', 'pending')).take(BADGE_CAP + 1);
    return { count: Math.min(rows.length, BADGE_CAP), more: rows.length > BADGE_CAP };
  },
});

export const overview = marketingQuery({
  permission: 'view',
  args: { month: v.string() },
  handler: async (ctx, args) => {
    const range = monthRange(args.month);
    if (!flags.affiliateProgramme()) return { enabled: false as const };
    const inStage = (stage: Stage) =>
      ctx.db.query('affiliateCredits').withIndex('by_stage_and_releaseAt', q => q.eq('stage', stage)).take(READ + 1);
    const releasedIn = (stage: 'payable' | 'paid') =>
      ctx.db.query('affiliateCredits')
        .withIndex('by_stage_and_releaseAt', q => q.eq('stage', stage).gte('releaseAt', range.from).lt('releaseAt', range.to))
        .take(READ + 1);
    const [sold, onHold, payable, review, tracked, released, releasedPaid, partners, programme] = await Promise.all([
      ctx.db.query('affiliateCredits')
        .withIndex('by_creation_time', q => q.gte('_creationTime', range.from).lt('_creationTime', range.to))
        .take(READ + 1),
      inStage('on_hold'), inStage('payable'), inStage('review'), inStage('tracked'),
      releasedIn('payable'), releasedIn('paid'),
      ctx.db.query('marketingAffiliates').take(AFFILIATE_LIMIT + 1),
      // Own rates as they stand now (the Top partners badge).
      programmeAt(ctx, Date.now()),
    ]);
    const windows = [sold, onHold, payable, review, tracked, released, releasedPaid];
    let partial = windows.some(rows => rows.length > READ) || partners.length > AFFILIATE_LIMIT;
    const within = (rows: Credit[]) => rows.slice(0, READ);
    const bounded = <T,>(rows: T[], limit: number) => {
      if (rows.length > limit) partial = true;
      return rows.slice(0, limit);
    };

    // Sales in the month: money collected on sales a partner or an inviting guest claims (void ones aside).
    const byPartner = new Map<Id<'marketingAffiliates'>, PartnerTotals>();
    let partnerSales = 0;
    let partnerBookings = 0;
    let inviteSales = 0;
    let inviteBookings = 0;
    for (const credit of within(sold)) {
      if (!credit.payee || credit.stage === undefined || credit.stage === 'void') continue;
      const collected = credit.eligible ? credit.eligibleNet : 0;
      if (credit.payee.kind === 'partner') {
        partnerSales += collected;
        partnerBookings += 1;
        const row = byPartner.get(credit.payee.affiliateId) ?? { sales: 0, bookings: 0 };
        byPartner.set(credit.payee.affiliateId, { sales: row.sales + collected, bookings: row.bookings + 1 });
      } else {
        inviteSales += collected;
        inviteBookings += 1;
      }
    }

    // Owed now, whatever month the sale was in (partnerOwed): on-hold commission still to be earned at
    // release, plus approved money not paid yet (open lines and closed statements).
    const owedNow = await partnerOwed(ctx, partners.slice(0, AFFILIATE_LIMIT), within(onHold));
    if (owedNow.partial) partial = true;
    const owedBy = new Map(owedNow.payable);
    for (const [affiliateId, amount] of owedNow.onHold) owedBy.set(affiliateId, (owedBy.get(affiliateId) ?? 0) + amount);
    const owed = [...owedBy.values()].reduce((total, amount) => total + amount, 0);

    // Guest credit released in the month (payable or already issued): every guest line on those credits,
    // milestone bonuses and their reversals included.
    const guestReleased = [...within(released), ...within(releasedPaid)].filter(credit => credit.payee?.kind === 'guest');
    const guestCredit = (await Promise.all(bounded(guestReleased, LINES_READ).map(async credit =>
      (await creditLines(ctx, credit._id)).filter(line => line.payeeKind === 'guest').reduce((total, line) => total + line.amount, 0),
    ))).reduce((total, amount) => total + amount, 0);

    // Picked by the claim order and not paid yet: the Review tab's "Pre-picked automatically" list.
    const prepicked = [...within(tracked), ...within(onHold), ...within(payable)].filter(credit => credit.prepicked === true).length;

    const names = new Map(partners.slice(0, AFFILIATE_LIMIT).map(partner => [partner._id, partner]));
    const ranked = [...byPartner.entries()].filter(([, row]) => row.bookings > 0).sort((a, b) => b[1].sales - a[1].sales);
    if (ranked.length > TOP) partial = true;
    const top = await Promise.all(ranked.slice(0, TOP).map(async ([affiliateId, row]) => {
      const partner = names.get(affiliateId) ?? await ctx.db.get(affiliateId);
      return {
        affiliateId,
        name: partner?.name ?? 'Removed partner',
        partnerType: partner?.partnerType ?? null,
        ownRate: programme.settings.partners.overrides.some(override => override.affiliateId === affiliateId),
        ...row,
        owed: owedBy.get(affiliateId) ?? 0,
      };
    }));

    return {
      enabled: true as const,
      month: args.month,
      partnerSales,
      partnerBookings,
      inviteSales,
      inviteBookings,
      owed,
      guestCredit,
      guestReleased: guestReleased.length,
      needsDecision: { review: Math.min(review.length, READ), prepicked },
      partners: partners.slice(0, AFFILIATE_LIMIT).filter(partner => partner.status !== 'archived').length,
      top,
      partial,
    };
  },
});
