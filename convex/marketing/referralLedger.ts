import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalMutation, marketingQuery } from '../auth/model';
import { flags } from '../lib/env';
import { saleCompletion } from '../pos/model';
import { addDays, isIsoDate } from '../shared/dates';
import { canReadMarketingPersonalData } from '../shared/marketingPrivacy';
import { refuse } from '../shared/refuse';
import { STAGES, nextStage, releaseAtFor, resortYear, stageValidator } from '../shared/referralLedger';
import { resortMidnight } from '../shared/time';
import { appendCreditChange, creditMoney, creditTerms, frozenSettings } from './affiliateCredits';
import { AFFILIATE_LIMIT, LIMIT, creditRow } from './affiliateRead';
import { settleTo } from './private/ledgerLines';

/**
 * The referral money sweep and reads. Hourly: tracked credits whose sale completed go on
 * hold; on-hold credits past their release date become payable with an earn line (guest: yearly cap
 * and milestones), or void at ฿0. Partner lines wait for a statement, guest lines for credit.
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
  args: { phase: v.union(v.literal('complete'), v.literal('release')), cursor: v.union(v.string(), v.null()), sweepAt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!flags.affiliateProgramme()) return null;
    const now = args.sweepAt ?? Date.now();
    if (args.phase === 'complete') {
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
    if (due.length === PAGE) await ctx.scheduler.runAfter(0, internal.marketing.referralLedger.release, { phase: 'release', cursor: null, sweepAt: now });
    return null;
  },
});

/** Counts and expected money per stage, for credits created in a resort date range (inclusive). */
export const stages = marketingQuery({
  permission: 'view',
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

/** Credits in one stage, newest release date first, with the same privacy as the credit review list. */
export const list = marketingQuery({
  permission: 'view',
  args: { stage: stageValidator },
  handler: async (ctx, args) => {
    const full = canReadMarketingPersonalData(ctx.marketing);
    const rows = await ctx.db.query('affiliateCredits')
      .withIndex('by_stage_and_releaseAt', q => q.eq('stage', args.stage))
      .order('desc')
      .take(LIMIT + 1);
    return {
      rows: await Promise.all(rows.slice(0, LIMIT).map(async row => ({
        ...(await creditRow(ctx, row, full)),
        stage: row.stage!,
        payeeKind: row.payee?.kind ?? null,
        expected: row.expected ?? 0,
        releaseAt: row.releaseAt ?? null,
        completedAt: row.completedAt ?? null,
        parts: row.parts ?? [],
        prepicked: row.prepicked ?? false,
        autoApproved: row.autoApproved ?? false,
        programVersion: row.programVersion ?? null,
      }))),
      partial: rows.length > LIMIT,
    };
  },
});

/** Per partner: on hold, payable (ledger lines not on a statement yet) and paid this resort year. */
export const partnerBalances = marketingQuery({
  permission: 'view',
  args: {},
  handler: async ctx => {
    const now = Date.now();
    const year = resortYear(now);
    const [partners, onHold, paid] = await Promise.all([
      ctx.db.query('marketingAffiliates').take(AFFILIATE_LIMIT + 1),
      ctx.db.query('affiliateCredits').withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'on_hold')).take(STAGE_READ + 1),
      ctx.db.query('affiliateCredits').withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'paid')).take(STAGE_READ + 1),
    ]);
    const sumBy = (credits: Doc<'affiliateCredits'>[], keep: (credit: Doc<'affiliateCredits'>) => boolean) => {
      const totals = new Map<Id<'marketingAffiliates'>, number>();
      for (const credit of credits.slice(0, STAGE_READ)) {
        if (credit.payee?.kind !== 'partner' || !keep(credit)) continue;
        totals.set(credit.payee.affiliateId, (totals.get(credit.payee.affiliateId) ?? 0) + (credit.expected ?? 0));
      }
      return totals;
    };
    const held = sumBy(onHold, () => true);
    const paidThisYear = sumBy(paid, credit => (credit.completedAt ?? credit.createdAt) >= year.from);
    let partial = partners.length > AFFILIATE_LIMIT || onHold.length > STAGE_READ || paid.length > STAGE_READ;
    const rows = await Promise.all(partners.slice(0, AFFILIATE_LIMIT).map(async partner => {
      const open = await ctx.db.query('referralLedger')
        .withIndex('by_affiliateId_and_statementId', q => q.eq('affiliateId', partner._id).eq('statementId', undefined))
        .take(STAGE_READ + 1);
      if (open.length > STAGE_READ) partial = true;
      return {
        affiliateId: partner._id,
        name: partner.name,
        onHold: held.get(partner._id) ?? 0,
        payable: open.slice(0, STAGE_READ).reduce((total, line) => total + line.amount, 0),
        paidThisYear: paidThisYear.get(partner._id) ?? 0,
      };
    }));
    return { enabled: flags.affiliateProgramme(), rows, partial };
  },
});
