import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { internalMutation, marketingMutation, marketingQuery, partnerQuery } from '../auth/model';
import { appendRecordHistory } from '../audit/model';
import { flags } from '../lib/env';
import {
  CHECK_KEYS, CHECK_TITLES, UNDO_PAID_MS, checksPass, payByDate, payeeText, periodContaining, periodEndingOn,
  statementReference, withholdingFor,
} from '../shared/affiliateStatements';
import { addDays, isIsoDate } from '../shared/dates';
import { refuse } from '../shared/refuse';
import { resortMidnight, resortTodayIso } from '../shared/time';
import { programmeAt } from './private/programme';
import {
  PARTNERS_PER_CLOSE, PORTAL_STATEMENTS, RUN_LIMIT, SETTLE_CREDITS, STATEMENT_ENTITY, SYNC_LINES, SYSTEM,
  accountOf, carryStatement, closeFor, followStatements, lineView, linesOf, liveStatement, moneyKey,
  nextCertificateNo, openLines, ownStatement, payeeNow, payeeOf, payeeView, payerNow, payerOf, payerView,
  periodStatements, printParts, profileOf, recentPeriods, requireProgramme, requireStatement, statementRow,
  statementView, unpaidPeriods, type CloseRules,
} from './private/statementModel';

/**
 * Partner statements and payouts. The day after a payout period ends, each partner's payable ledger lines
 * close into a statement: below the minimum payout (or negative) the balance carries and its lines stay
 * open; otherwise the lines are assigned to it. The owner transfers in their bank, then marks the run
 * paid; the app never moves money. Money is integer satang.
 *
 * The period that ends follows the schedule in force during it; payday, minimum payout and carry-over
 * come from the programme version in force at close (frozen on the statement). Withholding rates, 50 ทวิ
 * and the resort's tax ID apply at payment: until then the run reads the version in force now, and Mark
 * paid freezes them with the payer's and the partner's tax details. A sale that changes after close writes
 * open lines for a credit already on the statement: they count in its live total and join it when paid, or
 * the statement carries when the new total is under the minimum.
 */

/* ---------- Close (cron) & credit settlement ---------- */

/**
 * Daily at 00:10 resort time: acts only the day after a payout period ends, by the schedule in force
 * during that period (so a schedule change that starts today still closes it), closing every partner with
 * open lines from before the period's end. Idempotent per partner and period; partners go in small
 * batches that reschedule themselves. The first batch also settles credits whose money was all paid.
 */
export const close = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), at: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!flags.affiliateProgramme()) return null;
    const now = args.at ?? Date.now();
    const today = resortTodayIso(now);
    const during = (await programmeAt(ctx, resortMidnight(today) - 1)).settings.payouts.schedule;
    const period = periodEndingOn(addDays(today, -1), during);
    if (!period) return null;
    const inForce = await programmeAt(ctx, now);
    const payouts = inForce.settings.payouts;
    const rules: CloseRules = {
      period,
      payBy: payByDate(period.to, { schedule: during, payday: payouts.payday }),
      carriedTo: periodContaining(today, payouts.schedule).to,
      minPayout: payouts.minPayout,
      carryOver: payouts.carryOver,
      version: inForce.version,
      settings: inForce.settings,
    };
    const page = await ctx.db.query('marketingAffiliates').paginate({ numItems: PARTNERS_PER_CLOSE, cursor: args.cursor });
    for (const partner of page.page) await closeFor(ctx, partner._id, rules, now);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.marketing.statements.close, { cursor: page.continueCursor, at: now });
    if (args.cursor === null) await ctx.scheduler.runAfter(0, internal.marketing.statements.settleCredits, { cursor: null });
    return null;
  },
});

/** After Mark paid or Undo: the credits with lines on the statement follow it. */
export const syncCredits = internalMutation({
  args: { statementId: v.id('affiliateStatements'), cursor: v.union(v.string(), v.null()), actor: v.string(), reason: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const statement = await ctx.db.get(args.statementId);
    if (!statement) return null;
    const page = await ctx.db.query('referralLedger')
      .withIndex('by_affiliateId_and_statementId', q => q.eq('affiliateId', statement.affiliateId).eq('statementId', statement._id))
      .paginate({ numItems: SYNC_LINES, cursor: args.cursor });
    for (const creditId of new Set(page.page.map(line => line.creditId))) {
      const credit = await ctx.db.get(creditId);
      if (credit) await followStatements(ctx, credit, statement.affiliateId, args.actor, args.reason);
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.marketing.statements.syncCredits, { ...args, cursor: page.continueCursor });
    return null;
  },
});

/**
 * On a period close: payable credits whose money was all paid already (one sent back to Review and
 * approved again while or after its statement was paid, with nothing more to earn) become paid. A credit
 * on hold is left to its release, which may still earn a difference.
 */
export const settleCredits = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const page = await ctx.db.query('affiliateCredits')
      .withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'payable'))
      .paginate({ numItems: SETTLE_CREDITS, cursor: args.cursor });
    for (const credit of page.page) {
      if (credit.payee?.kind === 'partner') await followStatements(ctx, credit, credit.payee.affiliateId, SYSTEM, 'Every line is on a paid statement');
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.marketing.statements.settleCredits, { cursor: page.continueCursor });
    return null;
  },
});

/* ---------- Owner: the payout run ---------- */

/**
 * One payout run (all statements of a period; the latest by default): header, totals, readiness, checks
 * per partner and the rows of the table. Checks are worked out now, so a partner adding their ID shows at
 * once; Check again stores them. Each row whose checks pass can be paid on its own.
 */
export const run = marketingQuery({
  permission: 'payouts',
  args: { period: v.optional(v.string()) },
  handler: async (ctx, args) => {
    if (args.period !== undefined && !isIsoDate(args.period)) refuse('INVALID_DATE', 'Choose a valid period.');
    // eslint-disable-next-line convex-queries/no-clock -- payouts: the open period and what may still be undone
    const now = Date.now();
    const settings = (await programmeAt(ctx, now)).settings;
    const open = periodContaining(resortTodayIso(now), settings.payouts.schedule);
    const [recent, unpaid] = await Promise.all([recentPeriods(ctx), unpaidPeriods(ctx)]);
    const periods = [...new Set([...recent, ...unpaid])].sort().reverse();
    const periodTo = args.period ?? recent[0];
    const base = {
      enabled: flags.affiliateProgramme(),
      withholdingEnabled: flags.affiliateWithholding(),
      open: { periodFrom: open.from, periodTo: open.to, closesOn: addDays(open.to, 1), payBy: payByDate(open.to, settings.payouts) },
      periods,
      /** Earlier runs that still have statements to pay, oldest first. */
      unpaidEarlier: periodTo ? unpaid.filter(period => period < periodTo) : [],
    };
    const statements = periodTo ? await periodStatements(ctx, periodTo) : [];
    const first = statements[0];
    if (!periodTo || !first) return { ...base, run: null };
    const partial = statements.length > RUN_LIMIT;
    const rows = await Promise.all(statements.slice(0, RUN_LIMIT).map(async statement => {
      const [partner, live] = await Promise.all([ctx.db.get(statement.affiliateId), liveStatement(ctx, statement, settings, now)]);
      const closed = statement.status === 'closed';
      return {
        statementId: statement._id,
        revision: statement.revision,
        affiliateId: statement.affiliateId,
        name: partner?.name ?? 'Removed partner',
        reference: statementReference(statement.periodTo, partner?.slug ?? 'partner'),
        status: statement.status,
        commission: live.commission,
        reversals: live.reversals,
        carriedIn: statement.carriedIn,
        gross: live.gross,
        withholding: live.withholding ?? null,
        payeeLabel: live.withholding ? payeeText(live.withholding) : null,
        net: live.net,
        payTo: live.payTo ?? null,
        checks: closed ? live.checks : [],
        /** Its checks pass: Mark paid pays it (or carries it, below). */
        ready: closed && checksPass(live.checks),
        /** A sale changed after close and the total fell under the minimum: Mark paid carries it. */
        carry: live.carry,
        minPayout: statement.minPayout,
        carryOver: statement.carryOver,
        lineCount: statement.lineCount + live.late.length,
        carriedTo: statement.carriedTo ?? null,
        transferRef: statement.transferRef ?? null,
        paidAt: statement.paidAt ?? null,
        paidOn: statement.paidOn ?? null,
        certificate: statement.certificate ?? false,
        certificateNo: statement.certificateNo ?? null,
      };
    }));
    rows.sort((a, b) => a.name.localeCompare(b.name));
    const closed = rows.filter(row => row.status === 'closed');
    const paidRows = rows.filter(row => row.status === 'paid');
    const due = closed.length ? closed : paidRows;
    const lastPaid = statements.filter(statement => statement.status === 'paid').sort((a, b) => (b.paidAt ?? 0) - (a.paidAt ?? 0))[0];
    const access = ctx.marketing;
    const canUndo = lastPaid && (lastPaid.undoUntil ?? 0) > now && (lastPaid.paidByEmail === access.email || access.role === 'admin');
    const checks = CHECK_KEYS.map(key => {
      const failing = closed.flatMap(row => row.checks.filter(check => check.key === key && !check.ok).map(check => ({ statementId: row.statementId, name: row.name, detail: check.detail })));
      return { key, title: CHECK_TITLES[key], applies: closed.some(row => row.checks.some(check => check.key === key)), ok: failing.length === 0, failing };
    }).filter(check => check.applies);
    return {
      ...base,
      run: {
        periodFrom: first.periodFrom,
        periodTo,
        payBy: first.payBy,
        programVersion: first.programVersion,
        /** The day the run closed: the earliest transfer date Mark paid takes. */
        closedOn: resortTodayIso(Math.min(...statements.map(statement => statement.createdAt))),
        partial,
        ready: closed.length > 0 && closed.every(row => row.ready),
        paid: closed.length === 0 && paidRows.length > 0,
        paidAt: lastPaid?.paidAt ?? null,
        paidByEmail: lastPaid?.paidByEmail ?? null,
        /** Only for the person who marked it paid, or the owner. */
        undoUntil: canUndo ? lastPaid.undoUntil! : null,
        checkedAt: closed.length ? Math.max(...statements.filter(statement => statement.status === 'closed').map(statement => statement.checkedAt)) : null,
        totals: {
          commission: due.reduce((total, row) => total + row.gross, 0),
          withheld: due.reduce((total, row) => total + (row.withholding?.amount ?? 0), 0),
          transfer: due.reduce((total, row) => total + row.net, 0),
          statements: due.length,
          carried: rows.filter(row => row.status === 'carried').length,
          carriedAmount: rows.filter(row => row.status === 'carried').reduce((total, row) => total + row.gross, 0),
          certificates: due.filter(row => row.status === 'paid' ? row.certificate : (row.withholding?.amount ?? 0) > 0 && settings.payouts.issue50).length,
        },
        checks,
        rows,
      },
    };
  },
});

/**
 * Check again: works out every open statement's checks, withholding and transfer now and keeps them, so
 * the partner's portal shows the same amounts; changes since close are then in the total. Returns how many
 * checks are open.
 */
export const recheck = marketingMutation({
  permission: 'payouts',
  args: { period: v.string() },
  returns: v.object({ open: v.number() }),
  handler: async (ctx, { period }) => {
    requireProgramme();
    const now = Date.now();
    const settings = (await programmeAt(ctx, now)).settings;
    let open = 0;
    for (const statement of (await periodStatements(ctx, period, 'closed')).slice(0, RUN_LIMIT)) {
      const live = await liveStatement(ctx, { ...statement, checkedAt: now }, settings, now);
      open += live.checks.filter(check => !check.ok).length;
      const changed = moneyKey(live) !== moneyKey(statement);
      await ctx.db.patch(statement._id, {
        withholding: live.withholding, net: live.net, payTo: live.payTo, checks: live.checks, checkedAt: now,
        ...(changed ? { revision: statement.revision + 1 } : {}),
      });
      if (changed) {
        await appendRecordHistory(ctx, {
          entityType: STATEMENT_ENTITY, entityId: statement._id, actor: ctx.marketing.email, kind: 'rechecked',
          reason: live.late.length ? 'Checked again after a sale changed' : 'Checked again: tax or payout details changed',
          before: { net: statement.net, withheld: statement.withholding?.amount ?? null },
          after: { gross: live.gross, net: live.net, withheld: live.withholding?.amount ?? null, lateLines: live.late.length },
        });
      }
    }
    return { open };
  },
});

/** A Thai individual's 40(2) withholding: finance enters the amount their accountant confirms (฿0 is fine). */
export const setWithholding = marketingMutation({
  permission: 'payouts',
  args: { statementId: v.id('affiliateStatements'), amount: v.number(), expectedRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    requireProgramme();
    if (!flags.affiliateWithholding()) refuse('refused', 'Withholding tax is off.');
    const statement = await requireStatement(ctx, args.statementId, args.expectedRevision);
    if (statement.status !== 'closed') refuse('refused', 'Only a statement still to pay can change.');
    if ((await profileOf(ctx, statement.affiliateId))?.payee !== 'individual') refuse('refused', "Only a Thai individual's withholding is entered by hand.");
    const now = Date.now();
    const settings = (await programmeAt(ctx, now)).settings;
    const live = await liveStatement(ctx, statement, settings, now);
    if (live.carry) refuse('refused', 'This statement carries over after a change; nothing is paid on it.');
    if (!Number.isSafeInteger(args.amount) || args.amount < 0 || args.amount > Math.max(live.gross, 0)) {
      refuse('INVALID_AMOUNT', 'Enter an amount from ฿0 up to the commission.');
    }
    const withholding = withholdingFor('individual', live.gross, settings.payouts.withholding, { amount: args.amount, confirmed: true });
    await ctx.db.patch(statement._id, { withholding, net: live.gross - withholding.amount, revision: statement.revision + 1 });
    await appendRecordHistory(ctx, {
      entityType: STATEMENT_ENTITY, entityId: statement._id, actor: ctx.marketing.email, kind: 'withholding_set',
      reason: 'Amount confirmed by the accountant',
      before: { amount: statement.withholding?.amount ?? null, confirmed: statement.withholding?.confirmed ?? false },
      after: { amount: withholding.amount, confirmed: true },
    });
    return null;
  },
});

/** Finance confirmed a partner's recently changed payout details with the partner (how, in the reason). */
export const confirmDetails = marketingMutation({
  permission: 'payouts',
  args: { statementId: v.id('affiliateStatements'), expectedRevision: v.number(), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    requireProgramme();
    const statement = await requireStatement(ctx, args.statementId, args.expectedRevision);
    if (statement.status !== 'closed') refuse('refused', 'Only a statement still to pay can change.');
    const reason = args.reason.trim();
    if (!reason || reason.length > 500) refuse('INVALID_REASON', 'Say how you confirmed it (1–500 characters).');
    await ctx.db.patch(statement._id, { detailsConfirmedAt: Date.now(), revision: statement.revision + 1 });
    await appendRecordHistory(ctx, { entityType: STATEMENT_ENTITY, entityId: statement._id, actor: ctx.marketing.email, kind: 'details_confirmed', reason });
    return null;
  },
});

/**
 * Records that the owner transferred the run's ready statements in their bank. Each row is paid on its own
 * checks; a row still failing stays to pay. Refused unless the rows and the total are exactly the ones on
 * screen (`expected` revisions, `expectedTotal`). Lines written since close join the statement; a row whose
 * total fell under the minimum carries instead. Freezes withholding, the transfer, where it went, the
 * payer's and the partner's tax details, and gives each 50 ทวิ its running number. `paidOn` is the transfer
 * date (default today; not in the future, not before the run closed). Undo is open for 10 minutes.
 */
export const markPaid = marketingMutation({
  permission: 'payouts',
  args: {
    period: v.string(),
    expected: v.array(v.object({ statementId: v.id('affiliateStatements'), revision: v.number() })),
    expectedTotal: v.number(),
    paidOn: v.optional(v.string()),
    transferRefs: v.optional(v.record(v.id('affiliateStatements'), v.string())),
  },
  returns: v.object({ statements: v.number(), carried: v.number(), total: v.number() }),
  handler: async (ctx, args) => {
    requireProgramme();
    const now = Date.now();
    const today = resortTodayIso(now);
    const actor = ctx.marketing.email;
    const statements = await periodStatements(ctx, args.period, 'closed');
    if (!statements.length) refuse('NOTHING_TO_PAY', 'There is nothing to pay in this run.');
    if (statements.length > RUN_LIMIT) refuse('refused', `A run pays at most ${RUN_LIMIT} partners.`);
    const paidOn = args.paidOn ?? today;
    if (!isIsoDate(paidOn) || paidOn > today) refuse('INVALID_DATE', 'Enter the transfer date: today or earlier.');
    if (paidOn < resortTodayIso(Math.min(...statements.map(statement => statement.createdAt)))) refuse('INVALID_DATE', 'The transfer date can’t be before the run closed.');
    const settings = (await programmeAt(ctx, now)).settings;
    const lives = await Promise.all(statements.map(statement => liveStatement(ctx, statement, settings, now)));
    const due = statements.map((statement, index) => ({ statement, live: lives[index]! })).filter(item => checksPass(item.live.checks));
    if (!due.length) refuse('NOT_READY', 'No statement passes its checks yet. Check again once they are done.');
    const expected = new Map(args.expected.map(item => [item.statementId, item.revision]));
    if (expected.size !== due.length || due.some(({ statement }) => expected.get(statement._id) !== statement.revision)) {
      refuse('STALE_STATEMENT', 'These statements changed. Check the run again.');
    }
    const total = due.reduce((sum, { live }) => sum + (live.carry ? 0 : live.net), 0);
    if (total !== args.expectedTotal) refuse('STALE_STATEMENT', 'The total changed. Check the run again.');
    const refs = new Map<string, string>();
    for (const [id, ref] of Object.entries(args.transferRefs ?? {})) {
      const text = ref.trim();
      if (!expected.has(id as Id<'affiliateStatements'>)) refuse('refused', 'A transfer reference names a statement outside this payment.');
      if (text.length > 60) refuse('INVALID_REFERENCE', 'Keep a transfer reference to 60 characters.');
      if (text) refs.set(id, text);
    }
    const payer = await payerNow(ctx, settings);
    const withholdingOn = flags.affiliateWithholding();
    const carriedTo = periodContaining(today, settings.payouts.schedule).to;
    let paid = 0;
    for (const { statement, live } of due) {
      if (live.carry) {
        await carryStatement(ctx, statement, live, carriedTo, actor, now);
        continue;
      }
      for (const line of live.late) await ctx.db.patch(line._id, { statementId: statement._id });
      const profile = await profileOf(ctx, statement.affiliateId);
      const certificate = withholdingOn && settings.payouts.issue50 && (live.withholding?.amount ?? 0) > 0;
      const certificateNo = certificate ? await nextCertificateNo(ctx, paidOn.slice(0, 4)) : undefined;
      const transferRef = refs.get(statement._id);
      paid += 1;
      await ctx.db.patch(statement._id, {
        status: 'paid', paidAt: now, paidOn, paidByEmail: actor, undoUntil: now + UNDO_PAID_MS, revision: statement.revision + 1,
        commission: live.commission, reversals: live.reversals, gross: live.gross, lineCount: statement.lineCount + live.late.length,
        withholding: live.withholding, net: live.net, payTo: live.payTo, checks: live.checks, checkedAt: now,
        payer, payee: payeeNow(profile, live.withholding), account: accountOf(profile), certificate, certificateNo, transferRef,
      });
      await appendRecordHistory(ctx, {
        entityType: STATEMENT_ENTITY, entityId: statement._id, actor, kind: 'paid',
        reason: 'Transferred in the bank',
        before: { status: 'closed' },
        after: {
          status: 'paid', paidOn, net: live.net, withheld: live.withholding?.amount ?? 0, transferRef: transferRef ?? null,
          certificateNo: certificateNo ?? null, lateLines: live.late.length,
        },
      });
      await ctx.scheduler.runAfter(0, internal.marketing.statements.syncCredits, { statementId: statement._id, cursor: null, actor });
    }
    return { statements: paid, carried: due.length - paid, total };
  },
});

/**
 * Undo of the run's latest Mark paid, within 10 minutes, by the person who marked it or the owner: those
 * statements go back to “to pay” and their credits to payable. A 50 ทวิ number it gave stays used (voided).
 */
export const undoPaid = marketingMutation({
  permission: 'payouts',
  args: { period: v.string() },
  returns: v.object({ statements: v.number() }),
  handler: async (ctx, { period }) => {
    requireProgramme();
    const now = Date.now();
    const open = (await periodStatements(ctx, period, 'paid')).filter(statement => (statement.undoUntil ?? 0) > now);
    const latest = Math.max(...open.map(statement => statement.paidAt ?? 0));
    const batch = open.filter(statement => statement.paidAt === latest);
    if (!batch.length) refuse('UNDO_EXPIRED', 'Undo is no longer available for this run.');
    const access = ctx.marketing;
    if (access.role !== 'admin' && batch.some(statement => statement.paidByEmail !== access.email)) {
      refuse('not_authorized', 'Only the person who marked it paid, or the owner, can undo it.');
    }
    for (const statement of batch) {
      const voided = statement.certificateNo;
      await ctx.db.patch(statement._id, {
        status: 'closed', revision: statement.revision + 1,
        paidAt: undefined, paidOn: undefined, paidByEmail: undefined, undoUntil: undefined, transferRef: undefined,
        payer: undefined, payee: undefined, account: undefined, certificate: undefined, certificateNo: undefined,
        ...(voided ? { voidedCertificateNos: [...(statement.voidedCertificateNos ?? []), voided] } : {}),
      });
      await appendRecordHistory(ctx, {
        entityType: STATEMENT_ENTITY, entityId: statement._id, actor: access.email, kind: 'unpaid', reason: 'Undo',
        before: { status: 'paid', paidAt: statement.paidAt ?? null, certificateNo: voided ?? null },
        after: { status: 'closed', ...(voided ? { voidedCertificateNo: voided } : {}) },
      });
      await ctx.scheduler.runAfter(0, internal.marketing.statements.syncCredits, { statementId: statement._id, cursor: null, actor: access.email, reason: 'Undo' });
    }
    return { statements: batch.length };
  },
});

/* ---------- Print views & partner portal ---------- */

/** The finance print view: the statement with its lines and, once paid with tax withheld, the 50 ทวิ. Full tax ID and account number. */
export const printData = marketingQuery({
  permission: 'payouts',
  args: { statementId: v.id('affiliateStatements') },
  returns: v.union(v.null(), v.object({
    partner: v.object({ name: v.string() }),
    statement: statementView,
    lines: v.array(lineView),
    payer: payerView,
    payee: v.union(payeeView, v.null()),
    account: v.union(v.null(), v.object({ kind: v.string(), bank: v.string(), account: v.string(), name: v.string() })),
  })),
  handler: async (ctx, { statementId }) => {
    const statement = await ctx.db.get(statementId);
    if (!statement) return null;
    const { settings, live, partner, profile } = await printParts(ctx, statement);
    return {
      partner: { name: partner?.name ?? 'Removed partner' },
      statement: statementRow(statement, partner?.slug ?? 'partner', live),
      lines: await linesOf(ctx, statement, live.late),
      payer: await payerOf(ctx, statement, settings),
      payee: payeeOf(profile, statement, true),
      account: statement.account ?? accountOf(profile) ?? null,
    };
  },
});

/** The partner's payday: the open period so far, and their statements, newest first. Their own only, masked. */
export const portalStatements = partnerQuery({
  args: {},
  returns: v.object({
    enabled: v.boolean(),
    withholdingEnabled: v.boolean(),
    open: v.union(v.null(), v.object({ periodFrom: v.string(), periodTo: v.string(), closesOn: v.string(), payBy: v.string(), soFar: v.number(), minPayout: v.number() })),
    statements: v.array(statementView),
  }),
  handler: async (ctx) => {
    const enabled = flags.affiliateProgramme();
    const withholdingEnabled = flags.affiliateWithholding();
    if (!enabled) return { enabled, withholdingEnabled, open: null, statements: [] };
    const affiliateId = ctx.partner.affiliateId;
    // eslint-disable-next-line convex-queries/no-clock -- payouts: the open period, by the resort's calendar
    const now = Date.now();
    const settings = (await programmeAt(ctx, now)).settings;
    const payouts = settings.payouts;
    const open = periodContaining(resortTodayIso(now), payouts.schedule);
    const [partner, lines, rows] = await Promise.all([
      ctx.db.get(affiliateId),
      openLines(ctx, affiliateId),
      ctx.db.query('affiliateStatements').withIndex('by_affiliateId_and_periodTo', q => q.eq('affiliateId', affiliateId)).order('desc').take(PORTAL_STATEMENTS),
    ]);
    const lives = await Promise.all(rows.map(row => liveStatement(ctx, row, settings, now)));
    // Lines written after close for a statement still to pay are in that statement, not the open period.
    const late = new Set(lives.flatMap(live => live.late.map(line => line._id)));
    return {
      enabled,
      withholdingEnabled,
      open: {
        periodFrom: open.from, periodTo: open.to, closesOn: addDays(open.to, 1), payBy: payByDate(open.to, payouts),
        soFar: lines.filter(line => !late.has(line._id)).reduce((total, line) => total + line.amount, 0), minPayout: payouts.minPayout,
      },
      statements: rows.map((row, index) => statementRow(row, partner?.slug ?? 'partner', lives[index]!)),
    };
  },
});

/** One of the partner's own statements with its lines, for their statement print (ใบแจ้งยอด). Tax ID masked; no guest details. */
export const portalStatement = partnerQuery({
  args: { statementId: v.id('affiliateStatements') },
  returns: v.object({ partner: v.object({ name: v.string() }), statement: statementView, lines: v.array(lineView), payer: payerView, payee: v.union(payeeView, v.null()) }),
  handler: async (ctx, { statementId }) => {
    const statement = await ownStatement(ctx, statementId);
    const { settings, live, partner, profile } = await printParts(ctx, statement);
    return {
      partner: { name: partner?.name ?? '' },
      statement: statementRow(statement, partner?.slug ?? 'partner', live),
      lines: await linesOf(ctx, statement, live.late),
      payer: await payerOf(ctx, statement, settings),
      payee: payeeOf(profile, statement, false),
    };
  },
});

/** The partner's own 50 ทวิ: their full name, tax ID and address as paid, only for a paid statement that withheld tax. */
export const portalPrintData = partnerQuery({
  args: { statementId: v.id('affiliateStatements') },
  returns: v.object({ statement: statementView, payer: payerView, payee: payeeView }),
  handler: async (ctx, { statementId }) => {
    const statement = await ownStatement(ctx, statementId);
    if (statement.status !== 'paid' || !statement.certificate || !statement.withholding) refuse('NO_CERTIFICATE', 'This statement has no withholding certificate.');
    const { settings, live, partner, profile } = await printParts(ctx, statement);
    const payee = payeeOf(profile, statement, true);
    if (!payee) refuse('NO_CERTIFICATE', 'Add your tax details in Settings first.');
    return { statement: statementRow(statement, partner?.slug ?? 'partner', live), payer: await payerOf(ctx, statement, settings), payee };
  },
});
