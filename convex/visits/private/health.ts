import { compareValues, type Value } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { customerFeatureOn } from '../../auth/model';
import { isIsoDate } from '../../shared/dates';
import { refuse } from '../../shared/refuse';
import { resortTodayIso } from '../../shared/time';
import { visitClosed } from '../../shared/visitSteps';
import { healthConsent } from './gate';
import { stepsAfterAnswer } from './saveAnswers';
import { assertSeenBooking, ensureVisit, readVisit, readVisitSource, saveVisit, USED, visitState } from './visits';

/** What health results, reviews, warnings and the customer's results page share. Every read takes customerIdSet. */

/** Refuses unless the customer agrees right now. Everything health saves names the row it gave. */
export async function requireHealthConsent(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
  const consent = await healthConsent(ctx, customerIds);
  if (!consent) refuse('health_consent', 'Record the customer’s agreement to keep health records first.');
  return consent;
}

/** The consent health words may be read and kept under now: health records on and the customer agrees; else null. */
export async function healthOpen(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
  return customerFeatureOn('health') ? await healthConsent(ctx, customerIds) : null;
}

/**
 * A warning that came from a health answer, a health record or a doctor's review. Without healthOpen
 * only what to do is left of it, never the reason.
 */
export const fromHealth = (row: Pick<Doc<'customerWarnings'>, 'sensitivity' | 'consentId' | 'source'>) => row.sensitivity === 'health' || row.consentId !== undefined || row.source.kind === 'review';

/**
 * The visit a result or review is said to come from: it must be this customer's. Answers the record's
 * id when there is one; saving a result makes none.
 */
export async function visitOfCustomer(ctx: QueryCtx, { visit: address, booking }: { visit?: string; booking?: string }, customerIds: readonly Id<'customers'>[]) {
  if (address === undefined) return undefined;
  const source = await readVisitSource(ctx, address);
  if (!source || !source.customerId || !customerIds.includes(source.customerId)) refuse('visit_changed', 'This visit isn’t this customer’s any more. Check the visit and try again.');
  assertSeenBooking(source, booking);
  if (visitClosed(source.kind === 'appointment' ? source.appointment.status : source.booking.status === 'cancelled' ? 'cancelled' : 'booked')) {
    refuse('visit_closed', 'This booking was cancelled or marked as a no-show, so nothing can be added to it.');
  }
  return (await readVisit(ctx, source))?._id;
}

/**
 * A health card form (HEALTH_CARD_FORMS) saved from a visit finishes the visit's step for it, making the
 * record as any write on a visit does. Call after visitOfCustomer, which checks whose visit it is.
 * Answers the record's id; nothing changes where the activity has no such step.
 */
export async function completeHealthStep(ctx: MutationCtx, address: string | undefined, formKey: string, operationKey: string, by: string) {
  const source = address === undefined ? null : await readVisitSource(ctx, address);
  if (!source) return undefined;
  const { activity, visit } = await visitState(ctx, source);
  const open = activity.steps.some(step => step.kind === 'form' && step.formKey === formKey && !visit?.steps.some(done => done.id === step.id && done.state === 'done'));
  if (!open) return visit?._id;
  const record = await ensureVisit(ctx, source, by, 'no-page');
  return (await saveVisit(ctx, record, { operationKey }, { steps: await stepsAfterAnswer(ctx, record, formKey, by) }))._id;
}

/**
 * The row a retried or double-tapped write already made; refuses a key used by someone else, for another
 * customer or with other content. `sent`: what this write would store. Check it after the permission.
 */
export function repeated<T extends { customerId: Id<'customers'>; by: string }>(row: T | null, customerIds: readonly Id<'customers'>[], actorEmail: string, sent: { [K in keyof T]?: T[K] | undefined }): T | null {
  if (row && (row.by !== actorEmail || !customerIds.includes(row.customerId)
    || (Object.keys(sent) as (keyof T)[]).some(key => compareValues(row[key] as Value | undefined, sent[key] as Value | undefined) !== 0))) refuse('conflict', USED);
  return row;
}

export function checkedDate(date: string, { future }: { future: boolean }) {
  if (!isIsoDate(date) || (future ? date < resortTodayIso() : date > resortTodayIso() || date < '1990-01-01')) {
    refuse('invalid_input', future ? 'Pick today or a later date.' : 'Pick today or an earlier date.');
  }
  return date;
}

export const isReplaced = async (ctx: QueryCtx, resultId: Id<'healthResults'>) =>
  await ctx.db.query('healthResults').withIndex('by_replaces', q => q.eq('replaces', resultId)).first() !== null;

/** Newest first by the day they are about; a corrected row is left out. `more`: there are older ones. */
export async function currentResults(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], kind: Doc<'healthResults'>['kind'] | undefined, limit: number) {
  const take = limit * 2 + 1;
  const pages = await Promise.all(customerIds.map(id => (kind
    ? ctx.db.query('healthResults').withIndex('by_customerId_and_kind_and_date', q => q.eq('customerId', id).eq('kind', kind))
    : ctx.db.query('healthResults').withIndex('by_customerId_and_date', q => q.eq('customerId', id))).order('desc').take(take)));
  const rows = pages.flat().sort((a, b) => b.date.localeCompare(a.date) || b._creationTime - a._creationTime);
  const current: Doc<'healthResults'>[] = [];
  for (const row of rows) {
    if (await isReplaced(ctx, row._id)) continue;
    current.push(row);
    if (current.length > limit) break;
  }
  return { rows: current.slice(0, limit), more: current.length > limit || pages.some(page => page.length === take) };
}

export async function latestReview(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
  const rows = await Promise.all(customerIds.map(id => ctx.db.query('healthReviews')
    .withIndex('by_customerId_and_at', q => q.eq('customerId', id)).order('desc').first()));
  return rows.reduce<Doc<'healthReviews'> | null>((last, row) => row && (!last || row._creationTime > last._creationTime) ? row : last, null);
}

/** The goal that counts per number: the newest row, unless it ended the goal. */
export async function currentGoals(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], metrics: readonly string[]) {
  const goals = await Promise.all(metrics.map(async metric => {
    const rows = await Promise.all(customerIds.map(id => ctx.db.query('healthGoals')
      .withIndex('by_customerId_and_metric_and_at', q => q.eq('customerId', id).eq('metric', metric)).order('desc').first()));
    return rows.reduce<Doc<'healthGoals'> | null>((last, row) => row && (!last || row.at > last.at) ? row : last, null);
  }));
  return goals.flatMap(goal => goal && goal.target !== null ? [{ ...goal, target: goal.target }] : []);
}

/** All a rule says to someone who may not read health words. */
export const RULE_TEXT = { gentle: 'Gentle pressure only', hold: 'Ask the doctor before treatment' };

/** Open rules that haven't ended, whoever set them. */
export async function openRules(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
  const today = resortTodayIso();
  const pages = await Promise.all(customerIds.flatMap(id => (['gentle', 'hold'] as const).map(rule => ctx.db.query('customerWarnings')
    .withIndex('by_customerId_and_open_and_rule', q => q.eq('customerId', id).eq('open', true).eq('rule', rule)).order('desc').take(100))));
  return pages.flat().filter(row => row.until === undefined || row.until >= today).sort((a, b) => b._creationTime - a._creationTime);
}

export const isCorrected = async (ctx: QueryCtx, review: Doc<'healthReviews'>) =>
  (await ctx.db.query('healthReviews').withIndex('by_customerId_and_at', q => q.eq('customerId', review.customerId).gte('at', review.at)).take(20))
    .some(row => row.replaces === review._id);

/** Purpose-labelled, so the hash of a results secret never matches one stored for another kind of link. */
export const resultTokenInput = (secret: string) => `result-link:v1:${secret}`;

/** A customer's links that still open: not run out and not stopped, of any agreement. */
const LINK_ROWS = 100;
export async function liveLinks(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
  const rows = await Promise.all(customerIds.map(id => ctx.db.query('resultLinks')
    .withIndex('by_customerId_and_expiresAt', q => q.eq('customerId', id).gt('expiresAt', Date.now())).order('desc').take(LINK_ROWS)));
  return rows.flat().filter(link => link.revokedAt === undefined);
}

/** Ends every live results link; returns how many there were. */
export async function stopLinks(ctx: MutationCtx, customerIds: readonly Id<'customers'>[]) {
  const links = await liveLinks(ctx, customerIds);
  for (const link of links) await ctx.db.patch(link._id, { revokedAt: Date.now() });
  return links.length;
}
