import { messageLanguage } from '../shared/guestProfileOptions';
import { readPreferences } from '../pos/model';
import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { canCustomer, customerFeatureOn, customerMutation, customerQuery, requireCustomerFeature } from '../auth/model';
import { randomSecret, sha256 } from '../shared/displayTokens';
import { HEALTH_CONSENT_VERSION } from '../shared/healthConsent';
import { checkValues, METRICS, metricByKey } from '../shared/healthResults';
import { refuse } from '../shared/refuse';
import { DAY_MS, resortTodayIso } from '../shared/time';
import { requireCustomerSubject } from './model';
import { consentStanding } from './private/gate';
import { readVisitSource } from './private/visits';
import { recordCareRead, requireCareRead } from './private/careReads';
import { requireCustomerToStop } from './private/customerSubject';
import {
  checkedDate, completeHealthStep, currentGoals, currentResults, isCorrected, isReplaced, latestReview, liveLinks, openRules, repeated, RULE_TEXT, requireHealthConsent, resultTokenInput, stopLinks, visitOfCustomer,
} from './private/health';
import { requireAttachedFile } from './private/fileRules';
import { staffNames } from './private/staffNames';
import { USED } from './private/visits';
import { consentShown as shownWords, consentHow, consentState, language, massageRule, resultKind, resultSource, resultValue, shareWhat, warningRule } from './validators';
import { consentShown } from './private/consentWords';

/**
 * Health results. Part D owns this file. `feature: 'health'` refuses while HEALTH_RECORDS_ENABLED is off.
 * Consent and stopping a link work without it, so a customer can always withdraw. Everything else also
 * needs healthConsent (visits/model), checked in the handler. Every query that answers with results calls
 * requireCareRead, which refuses until `open` ran today, so each reading is on record.
 */

const consentView = v.object({ id: v.id('healthConsents'), state: consentState, at: v.number(), by: v.string(), how: consentHow, wordingVersion: v.string(), language, shown: v.union(v.null(), shownWords) });
const resultView = v.object({
  id: v.id('healthResults'), kind: resultKind, date: v.string(), values: v.array(resultValue), source: resultSource, fileId: v.union(v.null(), v.id('customerFiles')),
  by: v.string(), at: v.number(), checkedBy: v.union(v.null(), v.string()), replaces: v.union(v.null(), v.id('healthResults')),
});
const reviewView = v.object({
  id: v.id('healthReviews'), date: v.string(), summary: v.string(), nextCheckMonths: v.union(v.null(), v.number()), massageRule, by: v.string(), at: v.number(),
  /** The end of the rule this review set, and who removed that rule by hand. */
  until: v.union(v.null(), v.string()), removed: v.union(v.null(), v.object({ by: v.string() })),
});
const linkView = v.object({ id: v.id('resultLinks'), expiresAt: v.number(), openedAt: v.union(v.null(), v.number()), by: v.string(), at: v.number() });

const view = async (ctx: QueryCtx, row: Doc<'healthConsents'>, name = staffNames(ctx)) =>
  ({ id: row._id, state: row.state, at: row.at, by: await name(row.by), how: row.how, wordingVersion: row.wordingVersion, language: row.language, shown: row.shown ?? null });

const statusResult = v.object({
  on: v.boolean(), firstName: v.string(), consent: v.union(v.null(), consentView),
  /** The customer's message language, to show the agreement in; null when none is recorded. */
  language: v.union(v.null(), messageLanguage),
});
/**
 * Whether health records can be kept for this customer now: no numbers, so someone who may only add
 * results can ask. Works with health records off, so an agreement can still be withdrawn.
 */
export const status = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers') },
  returns: statusResult,
  handler: async (ctx, args): Promise<Infer<typeof statusResult>> => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'any', args.customerId);
    if (!actor.permissions.includes('healthSee') && !actor.permissions.includes('healthAdd')) refuse('not_authorized', 'Not authorized');
    const [standing, { preferences }] = await Promise.all([consentStanding(ctx, customerIds), readPreferences(ctx, customer._id)]);
    return { on: customerFeatureOn('health'), firstName: customer.name.trim().split(/\s+/)[0], language: preferences.messageLanguage, consent: standing && await view(ctx, standing.row) };
  },
});

const standingResult = v.object({
  reviewId: v.union(v.null(), v.id('healthReviews')),
  rules: v.array(v.object({
    id: v.id('customerWarnings'), revision: v.number(), rule: warningRule, source: v.union(v.literal('manual'), v.literal('form'), v.literal('review')),
    by: v.string(), from: v.string(), until: v.union(v.null(), v.string()),
  })),
});
/**
 * The doctor's rules that run now, whoever set them, and which review is the newest: what to do, never
 * why. A review is saved against the answer its form showed. Works with health records off, since a
 * rule keeps running then.
 */
export const standing = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers') },
  returns: standingResult,
  handler: async (ctx, args): Promise<Infer<typeof standingResult>> => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'any', args.customerId);
    if (!actor.permissions.includes('healthSee') && !actor.permissions.includes('healthAdd')) refuse('not_authorized', 'Not authorized');
    const [review, rules] = await Promise.all([latestReview(ctx, customerIds), openRules(ctx, customerIds)]);
    const name = staffNames(ctx);
    return {
      reviewId: review?._id ?? null,
      rules: await Promise.all(rules.map(async row => ({
        id: row._id, revision: row.revision, rule: row.rule!, source: row.source.kind, by: await name(row.by), from: row.from, until: row.until ?? null,
      }))),
    };
  },
});

/** The visit a record was made on, with the day and service the page showed (bookingOf). */
const onVisit = { visit: v.optional(v.string()), booking: v.optional(v.string()) };

const saveResultResult = v.object({ resultId: v.id('healthResults') });
export const saveResult = customerMutation({
  permission: 'healthAdd', feature: 'health',
  args: {
    customerId: v.id('customers'), ...onVisit, kind: resultKind, date: v.string(), values: v.array(resultValue), source: resultSource,
    fileId: v.optional(v.id('customerFiles')), replaces: v.optional(v.id('healthResults')), operationKey: v.string(),
  },
  returns: saveResultResult,
  handler: async (ctx, args): Promise<Infer<typeof saveResultResult>> => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'healthAdd', args.customerId);
    const checked = checkValues(args.kind, args.values);
    if ('error' in checked) refuse('invalid_input', checked.error);
    const done = repeated(await ctx.db.query('healthResults').withIndex('by_operationKey', q => q.eq('operationKey', args.operationKey)).first(), customerIds, actor.email,
      { kind: args.kind, date: args.date, values: checked.values, source: args.source, fileId: args.fileId, replaces: args.replaces, visit: args.visit });
    const consent = await requireHealthConsent(ctx, customerIds);
    if (done) return { resultId: done._id };
    const sources = { vitals: ['typed'], scan: ['typed', 'printout'], lab: ['typed', 'lab_report'] };
    if (!sources[args.kind].includes(args.source)) refuse('invalid_input', 'Choose where these numbers come from.');
    if (args.fileId) {
      // The agreement was checked above: requireAttachedFile does not.
      await requireAttachedFile(ctx, customerIds, args.fileId, [args.kind === 'lab' ? 'lab' : 'scan'])
        .catch(() => refuse('invalid_input', 'That file can’t be attached here.'));
    }
    if (args.replaces) {
      const old = await ctx.db.get(args.replaces);
      if (!old || !customerIds.includes(old.customerId) || old.kind !== args.kind) refuse('invalid_input', 'The result to correct wasn’t found.');
      if (await ctx.db.query('healthResults').withIndex('by_replaces', q => q.eq('replaces', old._id)).first()) {
        refuse('conflict', 'This result was already corrected. Reload and correct the newest one.');
      }
    }
    const date = checkedDate(args.date, { future: false });
    let visitId = await visitOfCustomer(ctx, args, customerIds);
    // Vital signs and scans have a step of their own. An older printout is not this visit's.
    const address = args.kind !== 'lab' && args.visit !== undefined ? await readVisitSource(ctx, args.visit) : null;
    if (address?.date === date) visitId = await completeHealthStep(ctx, args.visit, args.kind === 'vitals' ? 'vitals' : 'bodyscan', args.operationKey, actor.email);
    const at = Date.now();
    const resultId = await ctx.db.insert('healthResults', {
      customerId: customer._id, kind: args.kind, date, values: checked.values, source: args.source,
      // Numbers from a paper were confirmed against it by the person saving them.
      ...(args.source === 'typed' ? {} : { checkedBy: actor.email, checkedAt: at }),
      ...(visitId ? { visitId } : {}), ...(args.visit !== undefined ? { visit: args.visit } : {}), ...(args.fileId ? { fileId: args.fileId } : {}), ...(args.replaces ? { replaces: args.replaces } : {}),
      consentId: consent._id, operationKey: args.operationKey, by: actor.email, at,
    });
    return { resultId };
  },
});

const resultsResult = v.object({
  consent: v.union(v.null(), consentView), results: v.array(resultView), more: v.boolean(),
  review: v.union(v.null(), reviewView),
  goals: v.array(v.object({ id: v.id('healthGoals'), metric: v.string(), target: v.number(), unit: v.string(), by: v.string(), at: v.number() })),
  links: v.array(linkView),
});
const RESULTS_LIMIT = 200;
/** Everything the health cards show. Without consent the lists are empty and `consent` says why. The caller has checked the customer and that they were opened. */
async function readResults(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], args: { kind?: Infer<typeof resultKind>; limit: number }, standing: Awaited<ReturnType<typeof consentStanding>>): Promise<Infer<typeof resultsResult>> {
  const name = staffNames(ctx);
  if (!standing?.counts) {
    return { consent: standing && await view(ctx, standing.row, name), results: [], more: false, review: null, goals: [], links: [] };
  }
  const limit = Math.max(1, Math.min(Math.floor(args.limit) || 1, RESULTS_LIMIT));
  const [{ rows, more }, review, goals, links] = await Promise.all([
    currentResults(ctx, customerIds, args.kind, limit), latestReview(ctx, customerIds),
    currentGoals(ctx, customerIds, METRICS.map(metric => metric.key)), activeLinks(ctx, customerIds, standing.row._id),
  ]);
  const warning = review?.warningId ? await ctx.db.get(review.warningId) : null;
  return {
    consent: await view(ctx, standing.row, name), more,
    results: await Promise.all(rows.map(async row => ({
      id: row._id, kind: row.kind, date: row.date, values: row.values, source: row.source, fileId: row.fileId ?? null,
      by: await name(row.by), at: row.at, checkedBy: row.checkedBy ? await name(row.checkedBy) : null, replaces: row.replaces ?? null,
    }))),
    review: review && {
      id: review._id, date: review.date, summary: review.summary, nextCheckMonths: review.nextCheckMonths ?? null,
      massageRule: review.massageRule, by: await name(review.by), at: review.at,
      until: warning?.until ?? null, removed: warning && !warning.open ? { by: await name(warning.closed?.by ?? review.by) } : null,
    },
    goals: await Promise.all(goals.map(async goal => ({ id: goal._id, metric: goal.metric, target: goal.target, unit: goal.unit, by: await name(goal.by), at: goal.at }))),
    links: await Promise.all(links.map(async link => ({ id: link._id, expiresAt: link.expiresAt, openedAt: link.openedAt ?? null, by: await name(link.by), at: link.at }))),
  };
}

export const results = customerQuery({
  permission: 'healthSee', feature: 'health',
  args: { customerId: v.id('customers'), kind: v.optional(resultKind), limit: v.number() },
  returns: resultsResult,
  handler: async (ctx, args) => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'healthSee', args.customerId);
    const [standing] = await Promise.all([consentStanding(ctx, customerIds), requireCareRead(ctx, actor, customerIds, 'health')]);
    return readResults(ctx, customerIds, args, standing);
  },
});

/**
 * Records that this person opened this customer's health results today; `results` refuses without it. Given a
 * `limit` it answers as `results` would, so what was opened shows without asking again.
 */
export const open = customerMutation({
  permission: 'healthSee', feature: 'health',
  args: { customerId: v.id('customers'), limit: v.optional(v.number()) },
  returns: v.union(v.null(), resultsResult),
  handler: async (ctx, { customerId, limit }) => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'healthSee', customerId);
    await recordCareRead(ctx, actor, customer._id, 'health');
    return limit === undefined ? null : readResults(ctx, customerIds, { limit }, await consentStanding(ctx, customerIds));
  },
});

/** A customer's links that still open: not run out, not stopped, made under the agreement that counts. */
const LINKS_AT_ONCE = 10;
/** Open warnings of one rule replaced at once. */
const LINK_ROWS = 100;
const activeLinks = async (ctx: QueryCtx, customerIds: readonly Id<'customers'>[], consentId: Id<'healthConsents'>) =>
  (await liveLinks(ctx, customerIds)).filter(link => link.consentId === consentId);

/**
 * A newer review takes over the rule: what earlier reviews opened is closed, and gentle or hold opens
 * one again. Warnings written by hand or from a form are never touched.
 */
async function applyMassageRule(
  ctx: MutationCtx, customerIds: readonly Id<'customers'>[],
  row: { customerId: Id<'customers'>; reviewId: Id<'healthReviews'>; rule: Infer<typeof massageRule>; until?: string; consentId: Id<'healthConsents'>; by: string; at: number; operationKey: string },
) {
  for (const id of customerIds) {
    for (const rule of ['gentle', 'hold'] as const) {
      const open = await ctx.db.query('customerWarnings')
        .withIndex('by_customerId_and_open_and_rule', q => q.eq('customerId', id).eq('open', true).eq('rule', rule)).order('desc').take(LINK_ROWS);
      for (const warning of open.filter(item => item.source.kind === 'review')) {
        await ctx.db.patch(warning._id, { open: false, revision: warning.revision + 1, closed: { by: row.by, at: row.at, reason: 'Replaced by a newer doctor review' } });
      }
    }
  }
  if (row.rule === 'any') return null;
  return ctx.db.insert('customerWarnings', {
    // Everyone with `care` reads this, so it says what to do and never why.
    customerId: row.customerId, text: RULE_TEXT[row.rule], sensitivity: 'care', source: { kind: 'review', reviewId: row.reviewId }, rule: row.rule,
    from: resortTodayIso(row.at), ...(row.until ? { until: row.until } : {}), consentId: row.consentId,
    open: true, operationKey: row.operationKey, by: row.by, at: row.at, revision: 1,
  });
}

const saveReviewResult = v.object({ reviewId: v.id('healthReviews'), warningId: v.union(v.null(), v.id('customerWarnings')) });
/** The doctor's review. A massage rule opens a warning, and `any` closes the one the last review opened. */
export const saveReview = customerMutation({
  permission: 'healthAdd', feature: 'health',
  args: {
    customerId: v.id('customers'), ...onVisit, summary: v.string(), nextCheckMonths: v.union(v.null(), v.number()), massageRule,
    until: v.optional(v.string()), replaces: v.optional(v.id('healthReviews')), operationKey: v.string(),
    /** What the form showed when it opened (`standing`): the save is refused if any of it changed. */
    seen: v.object({ reviewId: v.union(v.null(), v.id('healthReviews')), rules: v.array(v.object({ id: v.id('customerWarnings'), revision: v.number() })) }),
    /** A correction only: set again a rule that was removed by hand. */
    reopen: v.optional(v.boolean()),
  },
  returns: saveReviewResult,
  handler: async (ctx, args): Promise<Infer<typeof saveReviewResult>> => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'healthAdd', args.customerId);
    const summary = args.summary.trim();
    const done = repeated(await ctx.db.query('healthReviews').withIndex('by_operationKey', q => q.eq('operationKey', args.operationKey)).first(), customerIds, actor.email,
      { summary, nextCheckMonths: args.nextCheckMonths ?? undefined, massageRule: args.massageRule, replaces: args.replaces, visit: args.visit });
    const consent = await requireHealthConsent(ctx, customerIds);
    if (done) {
      // The rule's end is kept on the warning it opened.
      if (args.massageRule !== 'any' && done.warningId && (await ctx.db.get(done.warningId))?.until !== args.until) refuse('conflict', USED);
      return { reviewId: done._id, warningId: done.warningId ?? null };
    }
    if (!summary || summary.length > 2000) refuse('invalid_input', 'Write a summary for the customer, up to 2,000 letters.');
    const months = args.nextCheckMonths;
    if (months !== null && !(Number.isInteger(months) && months >= 1 && months <= 24)) refuse('invalid_input', 'Pick the next check from 1 to 24 months.');
    const [newest, rules] = await Promise.all([latestReview(ctx, customerIds), openRules(ctx, customerIds)]);
    const key = (rows: readonly { id: Id<'customerWarnings'>; revision: number }[]) => rows.map(row => `${row.id}:${row.revision}`).sort().join();
    if ((newest?._id ?? null) !== args.seen.reviewId || key(rules.map(row => ({ id: row._id, revision: row.revision }))) !== key(args.seen.rules)) {
      refuse('conflict', 'Someone changed the doctor\'s rule. Look at it first.');
    }
    if (args.replaces && newest?._id !== args.replaces) refuse('conflict', 'There is a newer review. Reload and correct that one.');
    // A correction that leaves the rule and its end as they were touches no warning: neither a new end
    // nor a rule someone removed comes back with a fixed typo.
    const before = args.replaces ? newest : null;
    const warning = before?.warningId ? await ctx.db.get(before.warningId) : null;
    const kept = before !== null && !args.reopen && before.massageRule === args.massageRule && (args.massageRule === 'any' || args.until === warning?.until);
    const until = !kept && args.massageRule !== 'any' && args.until ? checkedDate(args.until, { future: true }) : undefined;
    await visitOfCustomer(ctx, args, customerIds);
    const visitId = await completeHealthStep(ctx, args.visit, 'review', args.operationKey, actor.email);
    const at = Date.now();
    const reviewId = await ctx.db.insert('healthReviews', {
      customerId: customer._id, ...(visitId ? { visitId } : {}), ...(args.visit !== undefined ? { visit: args.visit } : {}), date: resortTodayIso(at), summary, ...(months !== null ? { nextCheckMonths: months } : {}),
      massageRule: args.massageRule, consentId: consent._id, ...(args.replaces ? { replaces: args.replaces } : {}), operationKey: args.operationKey, by: actor.email, at,
    });
    const warningId = kept ? before.warningId ?? null : await applyMassageRule(ctx, customerIds, {
      customerId: customer._id, reviewId, rule: args.massageRule, ...(until ? { until } : {}), consentId: consent._id, by: actor.email, at, operationKey: args.operationKey,
    });
    if (warningId) await ctx.db.patch(reviewId, { warningId });
    return { reviewId, warningId };
  },
});

const setGoalResult = v.object({ goalId: v.id('healthGoals') });
/** `target` null ends the goal. */
export const setGoal = customerMutation({
  permission: 'healthAdd', feature: 'health',
  args: { customerId: v.id('customers'), metric: v.string(), target: v.union(v.number(), v.null()), unit: v.string(), operationKey: v.string() },
  returns: setGoalResult,
  handler: async (ctx, args): Promise<Infer<typeof setGoalResult>> => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'healthAdd', args.customerId);
    const done = repeated(await ctx.db.query('healthGoals').withIndex('by_operationKey', q => q.eq('operationKey', args.operationKey)).first(), customerIds, actor.email,
      { metric: args.metric, target: args.target });
    const consent = await requireHealthConsent(ctx, customerIds);
    if (done) return { goalId: done._id };
    const metric = metricByKey(args.metric);
    if (!metric) refuse('invalid_input', 'Pick a number from the list.');
    if (args.target !== null && !(Number.isFinite(args.target) && args.target >= metric.min && args.target <= metric.max)) {
      refuse('invalid_input', `${metric.label}: enter a number from ${metric.min} to ${metric.max}.`);
    }
    return { goalId: await ctx.db.insert('healthGoals', {
      customerId: customer._id, metric: metric.key, target: args.target, unit: metric.unit, consentId: consent._id, operationKey: args.operationKey, by: actor.email, at: Date.now(),
    }) };
  },
});

const consentResult = v.object({ consentId: v.id('healthConsents') });
/**
 * Records that the customer agreed or withdrew. Agreeing needs HEALTH_RECORDS_ENABLED and `seen`: the
 * consent the page showed (health.status), null for none. With anything newer the customer is asked
 * again. Withdrawing needs neither, and stops every link at once.
 */
export const consent = customerMutation({
  permission: 'healthAdd',
  args: {
    customerId: v.id('customers'), state: consentState, wordingVersion: v.string(), language, how: consentHow,
    signatureFileId: v.optional(v.id('customerFiles')), seen: v.optional(v.union(v.null(), v.id('healthConsents'))), operationKey: v.string(),
  },
  returns: consentResult,
  handler: async (ctx, args): Promise<Infer<typeof consentResult>> => {
    const { actor, customer, customerIds } = args.state === 'withdrawn'
      ? await requireCustomerToStop(ctx, 'healthAdd', args.customerId) : await requireCustomerSubject(ctx, 'healthAdd', args.customerId);
    const done = repeated(await ctx.db.query('healthConsents').withIndex('by_operationKey', q => q.eq('operationKey', args.operationKey)).first(), customerIds, actor.email,
      { state: args.state, how: args.how, language: args.language, wordingVersion: args.wordingVersion.slice(0, 40), signatureFileId: args.state === 'agreed' && args.how === 'signed' ? args.signatureFileId : undefined });
    if (done) return { consentId: done._id };
    const standing = await consentStanding(ctx, customerIds);
    if (args.state === 'agreed') {
      requireCustomerFeature('health');
      if (args.wordingVersion !== HEALTH_CONSENT_VERSION) refuse('conflict', 'The wording changed. Reload and show the customer the new one.');
      if (standing?.counts && standing.row.wordingVersion === args.wordingVersion) return { consentId: standing.row._id };
      if (args.seen !== (standing?.row._id ?? null)) refuse('consent_changed', 'This changed meanwhile. Ask the customer again.');
      if (args.how === 'signed') {
        const lost = () => refuse('invalid_signature', 'The signature wasn’t saved. Sign again, or record that the customer agreed in person.');
        if (!args.signatureFileId) lost();
        const file = await requireAttachedFile(ctx, customerIds, args.signatureFileId!, ['signature'], { purpose: 'new-signature' }).catch(lost);
        // Signed before what stands now was recorded: it says nothing about that.
        if (standing && file._creationTime <= standing.row._creationTime) lost();
      }
    }
    // A withdrawal that changes nothing is recorded too: sent again after a newer yes, it must be known for a repeat.
    const at = Date.now();
    const consentId = await ctx.db.insert('healthConsents', {
      customerId: customer._id, state: args.state, wordingVersion: args.wordingVersion.slice(0, 40), language: args.language, how: args.how,
      ...(args.state === 'agreed' && args.how === 'signed' ? { signatureFileId: args.signatureFileId } : {}),
      ...(args.state === 'agreed' ? { shown: consentShown(args.language) } : {}),
      operationKey: args.operationKey, by: actor.email, at,
    });
    // A link also checks the agreement it was made under, so these stay shut even beyond this bound.
    if (args.state === 'withdrawn' && standing) await stopLinks(ctx, customerIds);
    return { consentId };
  },
});

const shareResult = v.object({ linkId: v.id('resultLinks'), secret: v.string(), expiresAt: v.number() });
const SHARE_MAX_DAYS = 90;
const SHARE_MAX_RESULTS = 40;
/** Makes the customer's own results page. The secret is answered this once; only its hash is kept. */
export const share = customerMutation({
  permission: 'healthAdd', feature: 'health',
  args: { customerId: v.id('customers'), what: shareWhat, language, days: v.number(), operationKey: v.string() },
  returns: shareResult,
  handler: async (ctx, args): Promise<Infer<typeof shareResult>> => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'healthAdd', args.customerId);
    // It sends older results out of the building, so adding alone isn't enough.
    if (!canCustomer(actor, 'healthSee')) refuse('not_authorized', 'Not authorized');
    // Its secret was answered once, so a repeat gets no link whatever it asks for.
    const done = repeated(await ctx.db.query('resultLinks').withIndex('by_operationKey', q => q.eq('operationKey', args.operationKey)).first(), customerIds, actor.email, {});
    const consent = await requireHealthConsent(ctx, customerIds);
    if (done) refuse('conflict', 'This link was already made. Make a new one if you didn’t copy it.');
    if (!Number.isInteger(args.days) || args.days < 1 || args.days > SHARE_MAX_DAYS) refuse('invalid_input', `Pick 1 to ${SHARE_MAX_DAYS} days.`);
    const { resultIds, reviewId, goalIds = [] } = args.what;
    if (!resultIds.length && !reviewId || resultIds.length > SHARE_MAX_RESULTS || new Set(resultIds).size !== resultIds.length || goalIds.length > METRICS.length) {
      refuse('invalid_input', 'Choose what the customer may see.');
    }
    for (const id of resultIds) {
      const row = await ctx.db.get(id);
      if (!row || !customerIds.includes(row.customerId)) refuse('invalid_input', 'One of these results wasn’t found.');
      if (await isReplaced(ctx, row._id)) refuse('conflict', 'One of these results was corrected. Reload and choose again.');
    }
    for (const id of goalIds) {
      const goal = await ctx.db.get(id);
      if (!goal || goal.target === null || !customerIds.includes(goal.customerId)) refuse('invalid_input', 'One of these goals wasn’t found.');
    }
    if (reviewId) {
      const review = await ctx.db.get(reviewId);
      if (!review || !customerIds.includes(review.customerId)) refuse('invalid_input', 'The review wasn’t found.');
      if (await isCorrected(ctx, review)) refuse('conflict', 'The review was corrected. Reload and choose again.');
    }
    if ((await activeLinks(ctx, customerIds, consent._id)).length >= LINKS_AT_ONCE) refuse('conflict', 'Stop an older link first.');
    const secret = randomSecret();
    const at = Date.now(), expiresAt = at + args.days * DAY_MS;
    const linkId = await ctx.db.insert('resultLinks', {
      tokenHash: await sha256(resultTokenInput(secret)), customerId: customer._id, what: args.what, language: args.language, consentId: consent._id,
      expiresAt, operationKey: args.operationKey, by: actor.email, at,
    });
    return { linkId, secret, expiresAt };
  },
});

export const stopShare = customerMutation({
  permission: 'healthAdd',
  args: { linkId: v.id('resultLinks') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const link = await ctx.db.get(args.linkId);
    await requireCustomerToStop(ctx, 'healthAdd', link?.customerId);
    if (link && link.revokedAt === undefined) await ctx.db.patch(link._id, { revokedAt: Date.now() });
    return null;
  },
});
