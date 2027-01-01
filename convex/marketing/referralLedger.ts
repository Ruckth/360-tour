import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalMutation, marketingQuery } from '../auth/model';
import { flags } from '../lib/env';
import { saleCompletion } from '../pos/model';
import { addDays, isIsoDate } from '../shared/dates';
import { canReadMarketingPersonalData } from '../shared/marketingPrivacy';
import { refuse } from '../shared/refuse';
import { STAGES, nextStage, releaseAtFor, stageValidator } from '../shared/referralLedger';
import { resortMidnight, resortTodayIso } from '../shared/time';
import { appendCreditChange, creditMoney, creditTerms, frozenSettings } from './affiliateCredits';
import { AFFILIATE_LIMIT, LIMIT, creditRow } from './affiliateRead';
import { syncProgrammeInvites } from './inviteCoupons';
import { issueGuestCredit, referralCommerce } from './private/guestCredit';
import { settleTo } from './private/ledgerLines';
import { paidInYearByPartner, partnerOwed } from './private/partnerOwed';
import { moneyMoved } from './private/reviewFacts';
import { manualReviewCredits } from './private/reviewQueue';

/**
 * The referral money sweep and reads. Hourly: a scheduled programme version that has started
 * moves the friend offers; tracked credits whose sale completed go on hold; on-hold credits past their
 * release date become payable with an earn line (guest: yearly cap and milestones), or void at ฿0.
 * Partner lines wait for a statement; guest lines become resort credit in the `issue` phase.
 */

const PAGE = 100;
const SYSTEM = 'system:affiliate';
/** Credits per stage read by the summaries. */
const STAGE_READ = 500;

async function completeCredit(ctx: MutationCtx, credit: Doc<'affiliateCredits'>, now: number) {
  if (!credit.payee) return;
  const completion = await saleCompletion(ctx, credit, now);
  if (!completion.completed || completion.completedAt === null) return;
  // Not paid yet: it waits. A cancelled or refunded sale is voided by its own sync.
  if (!(await creditMoney(ctx, credit)).eligible) return;
  const settings = await frozenSettings(ctx, credit);
  const fields = {
    stage: nextStage('tracked', { kind: 'completed' }),
    completedAt: completion.completedAt,
    releaseAt: releaseAtFor(completion.completedAt, credit.payee.kind, settings),
    revision: credit.revision + 1,
    updatedAt: now,
  };
  await ctx.db.patch(credit._id, fields);
  await appendCreditChange(ctx, { ...credit, ...fields }, SYSTEM, 'stage_changed', `tracked → ${fields.stage}`);
}

/**
 * Releases on-hold money: the payee's lines are brought to what the sale owes now (an earn line, or for a
 * credit that earned before it went back to Review, the difference). Payable with money held, else void.
 */
async function releaseCredit(ctx: MutationCtx, credit: Doc<'affiliateCredits'>, now: number) {
  const money = await creditMoney(ctx, credit);
  const settings = await frozenSettings(ctx, credit);
  let amount = 0;
  let parts = credit.parts;
  if (credit.payee) {
    let owed = 0;
    if (money.eligible) {
      const sale = {
        booking: credit.bookingId ? await ctx.db.get(credit.bookingId) : null,
        order: credit.orderId ? await ctx.db.get(credit.orderId) : null,
      };
      const terms = await creditTerms(ctx, sale, settings, credit.payee, money.net);
      parts = terms.parts;
      owed = terms.expected;
    }
    amount = (await settleTo(ctx, credit, credit.payee, owed, settings, SYSTEM, now, { note: money.eligible ? 'money_dropped' : 'sale_closed' })).after;
  }
  const stage = nextStage('on_hold', { kind: 'released', amount });
  const state = !money.eligible && credit.state === 'approved' ? 'reversed' as const : credit.state;
  const fields = {
    stage, state, expected: amount, eligible: money.eligible, eligibleNet: money.net,
    approvedNet: state === 'approved' && money.eligible ? money.net : 0,
    ...(parts ? { parts } : {}), revision: credit.revision + 1, updatedAt: now,
  };
  await ctx.db.patch(credit._id, fields);
  await appendCreditChange(ctx, { ...credit, ...fields }, SYSTEM, 'stage_changed', `on_hold → ${stage}`);
}

export const release = internalMutation({
  args: {
    phase: v.union(v.literal('complete'), v.literal('release'), v.literal('issue')),
    cursor: v.union(v.string(), v.null()), sweepAt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!flags.affiliateProgramme()) return null;
    const now = args.sweepAt ?? Date.now();
    if (args.phase === 'issue') return issuePage(ctx, args.cursor, now);
    if (args.phase === 'complete') {
      // Activate due versions: a scheduled programme version that has started now sets the friend offers.
      if (args.cursor === null) await syncProgrammeInvites(ctx, SYSTEM, now);
      const page = await ctx.db.query('affiliateCredits')
        .withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'tracked'))
        .paginate({ numItems: PAGE, cursor: args.cursor });
      for (const credit of page.page) await completeCredit(ctx, credit, now);
      await ctx.scheduler.runAfter(0, internal.marketing.referralLedger.release, page.isDone
        ? { phase: 'release', cursor: null, sweepAt: now }
        : { phase: 'complete', cursor: page.continueCursor, sweepAt: now });
      return null;
    }
    const due = await ctx.db.query('affiliateCredits')
      .withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'on_hold').lte('releaseAt', now))
      .take(PAGE);
    for (const credit of due) await releaseCredit(ctx, credit, now);
    await ctx.scheduler.runAfter(0, internal.marketing.referralLedger.release, due.length === PAGE
      ? { phase: 'release', cursor: null, sweepAt: now }
      : { phase: 'issue', cursor: null, sweepAt: now });
    return null;
  },
});

/**
 * Guest reward lines without a voucher: issued as resort credit, or taken back on a reversal (guestCredit.ts).
 * Needs GUEST_INVITES_ENABLED too. Lines with no voucher to point at (a reward capped at ฿0, one reversed
 * before it was issued) are marked `settledAt` and leave the range; only lines still waiting (not payable
 * yet, or a blocked inviter) are read again on the next sweep.
 */
async function issuePage(ctx: MutationCtx, cursor: string | null, now: number) {
  if (!flags.guestInvites()) return null;
  const page = await ctx.db.query('referralLedger')
    .withIndex('by_payeeKind_and_voucherId_and_settledAt', q => q.eq('payeeKind', 'guest').eq('voucherId', undefined).eq('settledAt', undefined))
    .paginate({ numItems: PAGE, cursor });
  const commerce = referralCommerce(ctx);
  for (const creditId of new Set(page.page.map(line => line.creditId))) await issueGuestCredit(ctx, creditId, commerce, now);
  if (!page.isDone) await ctx.scheduler.runAfter(0, internal.marketing.referralLedger.release, { phase: 'issue', cursor: page.continueCursor, sweepAt: now });
  return null;
}

/** Counts and expected money per stage, for credits created in a resort date range (inclusive). */
export const stages = marketingQuery({
  permission: 'sales',
  args: { from: v.optional(v.string()), to: v.optional(v.string()) },
  handler: async (ctx, args) => {
    for (const date of [args.from, args.to]) if (date !== undefined && !isIsoDate(date)) refuse('INVALID_DATE', 'Choose a valid date.');
    const fromAt = args.from ? resortMidnight(args.from) : -Infinity;
    const toAt = args.to ? resortMidnight(addDays(args.to, 1)) : Infinity;
    let partial = false;
    const rows = await Promise.all(STAGES.map(async stage => {
      const credits = await ctx.db.query('affiliateCredits').withIndex('by_stage_and_releaseAt', q => q.eq('stage', stage)).take(STAGE_READ + 1);
      if (credits.length > STAGE_READ) partial = true;
      const inRange = credits.slice(0, STAGE_READ).filter(credit => credit.createdAt >= fromAt && credit.createdAt < toAt);
      return { stage, count: inRange.length, expected: inRange.reduce((total, credit) => total + (credit.expected ?? 0), 0) };
    }));
    return { enabled: flags.affiliateProgramme(), stages: rows, partial };
  },
});

/**
 * Credits in one stage, newest release date first, with the same privacy as the credit review list. A
 * credit waiting in Review says whether money already moved on it (decided on its own, never in a batch).
 * Review also lists the `manual` ones: pending, captured while the programme was off, with no stage.
 */
export const list = marketingQuery({
  permission: 'sales',
  args: { stage: stageValidator, prepicked: v.optional(v.literal(true)) },
  handler: async (ctx, args) => {
    const full = canReadMarketingPersonalData(ctx.marketing);
    const rows = await ctx.db.query('affiliateCredits')
      .withIndex('by_stage_and_releaseAt', q => q.eq('stage', args.stage))
      .order('desc')
      .take(LIMIT + 1);
    const within = rows.slice(0, LIMIT);
    const manual = args.stage === 'review' && !args.prepicked ? await manualReviewCredits(ctx, LIMIT + 1) : [];
    const visible = [...(args.prepicked ? within.filter(row => row.prepicked === true) : within), ...manual.slice(0, LIMIT)];
    return {
      rows: await Promise.all(visible.map(async row => ({
        ...(await creditRow(ctx, row, full)),
        stage: row.stage ?? 'review',
        manual: row.stage === undefined,
        payeeKind: row.payee?.kind ?? null,
        expected: row.expected ?? 0,
        releaseAt: row.releaseAt ?? null,
        completedAt: row.completedAt ?? null,
        parts: row.parts ?? [],
        prepicked: row.prepicked ?? false,
        autoApproved: row.autoApproved ?? false,
        programVersion: row.programVersion ?? null,
        moneyMoved: row.stage === 'review' ? await moneyMoved(ctx, row) : false,
      }))),
      partial: rows.length > LIMIT || manual.length > LIMIT,
    };
  },
});

/**
 * Per partner (a top partner's detail on the Overview): on hold (still to be earned at release, less what
 * they already hold on that credit), payable (open lines plus statements closed and not paid) and what
 * paid statements transferred this resort year. On hold + payable is the Overview's "owed" for them.
 */
export const partnerBalances = marketingQuery({
  permission: 'sales',
  args: {},
  handler: async ctx => {
    const [partners, onHold] = await Promise.all([
      ctx.db.query('marketingAffiliates').take(AFFILIATE_LIMIT + 1),
      ctx.db.query('affiliateCredits').withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'on_hold')).take(STAGE_READ + 1),
    ]);
    const listed = partners.slice(0, AFFILIATE_LIMIT);
    const [owed, paid] = await Promise.all([
      partnerOwed(ctx, listed, onHold.slice(0, STAGE_READ)),
      // eslint-disable-next-line convex-queries/no-clock -- money: paid this year, by the resort's calendar
      paidInYearByPartner(ctx, resortTodayIso(Date.now()).slice(0, 4)),
    ]);
    const rows = listed.map(partner => ({
      affiliateId: partner._id,
      name: partner.name,
      onHold: owed.onHold.get(partner._id) ?? 0,
      payable: owed.payable.get(partner._id) ?? 0,
      paidThisYear: paid.totals.get(partner._id) ?? 0,
    }));
    const partial = partners.length > AFFILIATE_LIMIT || onHold.length > STAGE_READ || owed.partial || paid.partial;
    return { enabled: flags.affiliateProgramme(), rows, partial };
  },
});
