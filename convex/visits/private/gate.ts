import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { customerFeatureOn } from '../../auth/model';
import { customerIdSet, customerProfiles } from '../../pos/model';
import { resortTodayIso } from '../../shared/time';
import { startsDuringHold } from '../../shared/visitActivities';
import { openGate, type VisitGate } from '../../shared/visitGate';
import { activityForms, askedEachVisit, missingBeforeStart, visitStarted, warningActive, type LastAnswer, type MissingForm } from '../../shared/visitSteps';
import type { UnreadAnswer, warningRule } from '../validators';
import { readForms } from './settings';
import { appointmentSource, ensureVisit, readVisit, unreadAnswers, visitState } from './visits';

/** Open warnings in one answer; there may be more, and closing shown ones brings the older up. */
export const WARNINGS_SHOWN = 100;

/** The newest open warnings over all of the customer's ids. Never refuses. Callers decide by `sensitivity` and permission what to show. */
export async function openWarnings(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]): Promise<{ warnings: Doc<'customerWarnings'>[]; more: boolean }> {
  const rows = (await Promise.all(customerIds.map(id => ctx.db.query('customerWarnings')
    .withIndex('by_customerId_and_open', q => q.eq('customerId', id).eq('open', true)).order('desc').take(WARNINGS_SHOWN + 1)))).flat()
    .sort((a, b) => b._creationTime - a._creationTime);
  return { warnings: rows.slice(0, WARNINGS_SHOWN), more: rows.length > WARNINGS_SHOWN };
}

/** A doctor's rule to wait, an allergy, a doctor's gentle rule, then the rest. */
function strictness(row: Doc<'customerWarnings'>) {
  if (row.rule === 'hold') return 0;
  if (/allerg/i.test(row.source.kind === 'form' ? `${row.source.questionKey} ${row.text}` : row.text)) return 1;
  return row.rule === 'gentle' ? 2 : 3;
}

/** Of open warnings, the ones in effect on this day, strictest first: what the page's header counts and shows. */
export function warningsInEffect(rows: readonly Doc<'customerWarnings'>[], day: string): Doc<'customerWarnings'>[] {
  return rows.filter(row => warningActive(row, day)).sort((a, b) => strictness(a) - strictness(b));
}

/**
 * Whether an open warning with this rule runs on one of these days. Reads only that rule. Someone with
 * more open ones than it reads counts as having one: a hold is never missed for being far down.
 */
export async function ruleRuns(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], rule: Infer<typeof warningRule>, days: readonly string[]): Promise<boolean> {
  const pages = await Promise.all(customerIds.map(id => ctx.db.query('customerWarnings')
    .withIndex('by_customerId_and_open_and_rule', q => q.eq('customerId', id).eq('open', true).eq('rule', rule)).order('desc').take(WARNINGS_SHOWN + 1)));
  return pages.some(rows => rows.length > WARNINGS_SHOWN || rows.some(row => days.some(day => warningActive(row, day))));
}

/** A doctor's "gentle only" or stop runs on this day (shared/massagePressure). Says nothing about why. */
export async function gentleRuns(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], date: string): Promise<boolean> {
  return (await Promise.all((['gentle', 'hold'] as const).map(rule => ruleRuns(ctx, customerIds, rule, [date])))).some(Boolean);
}

/** The latest answer to a form over all of the customer's ids. The gates look only at when it was given and whether it is complete, never at what it said. */
export async function lastAnswer(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], formKey: string): Promise<Doc<'visitFormAnswers'> | null> {
  const rows = await Promise.all(customerIds.map(id => ctx.db.query('visitFormAnswers')
    .withIndex('by_customerId_and_formKey_and_at', q => q.eq('customerId', id).eq('formKey', formKey)).order('desc').first()));
  return rows.reduce<Doc<'visitFormAnswers'> | null>((latest, row) => row && (!latest || row.at > latest.at) ? row : latest, null);
}

/**
 * Where the customer stands on health records: the consent row that decides now, and whether it lets
 * records be kept. A withdrawal on any merged profile decides until the customer is asked again: only an
 * agreement given after the merge, and after that withdrawal, brings health records back. A new
 * agreement names this row (health.consent), so an old request can't undo a withdrawal nobody saw.
 */
export async function consentStanding(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]): Promise<{ row: Doc<'healthConsents'>; counts: boolean } | null> {
  const rows = (await Promise.all(customerIds.map(id => ctx.db.query('healthConsents')
    .withIndex('by_customerId_and_at', q => q.eq('customerId', id)).order('desc').first()))).flatMap(row => row ? [row] : []);
  const newest = (from: Doc<'healthConsents'>[]) => from.reduce<Doc<'healthConsents'> | null>((last, row) => !last || row.at > last.at || row.at === last.at && row.state === 'withdrawn' ? row : last, null);
  const latest = newest(rows), withdrawn = newest(rows.filter(row => row.state === 'withdrawn'));
  if (!latest) return null;
  if (!withdrawn) return { row: latest, counts: true };
  if (latest.state === 'withdrawn') return { row: withdrawn, counts: false };
  const merged = Math.max(0, ...(await Promise.all(customerIds.map(id => ctx.db.get(id)))).map(profile => profile?.mergedAt ?? 0));
  return latest.at > merged ? { row: latest, counts: true } : { row: withdrawn, counts: false };
}

/** The consent that counts now, or null when there is none or it was withdrawn. */
export async function healthConsent(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]): Promise<Doc<'healthConsents'> | null> {
  const standing = await consentStanding(ctx, customerIds);
  return standing?.counts ? standing.row : null;
}

/** The consent health words and files may be read and kept under now: health records on and the customer agrees; else null. */
export const healthOpen = async (ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) => customerFeatureOn('health') ? healthConsent(ctx, customerIds) : null;

export type StartCheck = {
  /** A doctor's rule says to wait. No reason here: the text of the warning needs `care`. */
  held: boolean;
  /** No customer is linked, so nobody could check for warnings or earlier answers. The page says so. */
  unlinked: boolean;
  /** Yes answers of this visit nobody has read yet (visits.unread). */
  unread: UnreadAnswer[];
  /** Forms not filled in for this visit. */
  missing: MissingForm[];
};

/** What stands between this appointment and its start, for the page's safety stop and for the gates. `asked`: the forms, when the caller reads them too. */
export async function startCheck(ctx: QueryCtx, appointment: Doc<'appointments'>, asked: ReturnType<typeof readForms> = readForms(ctx)): Promise<StartCheck> {
  const source = appointmentSource(appointment);
  const [{ activity, activities, visit }, forms, { customerIds, hold }] = await Promise.all([
    visitState(ctx, source), asked, (async () => {
      const customerIds = source.customerId ? await customerIdSet(ctx, source.customerId) : [];
      return { customerIds, hold: await ruleRuns(ctx, customerIds, 'hold', [resortTodayIso(), source.date]) };
    })(),
  ]);
  const [given, unread] = await Promise.all([
    Promise.all(activityForms(forms, activity.key).map(form => askedEachVisit(form)
      ? visit && ctx.db.query('visitFormAnswers').withIndex('by_visitId_and_formKey', q => q.eq('visitId', visit._id).eq('formKey', form.key)).order('desc').first()
      : lastAnswer(ctx, customerIds, form.key))),
    unreadAnswers(ctx, source, visit, customerIds),
  ]);
  const answers = given
    .flatMap((row): LastAnswer[] => row ? [{ formKey: row.formKey, date: row.date, complete: row.complete, thisVisit: row.visitId !== undefined && row.visitId === visit?._id }] : []);
  return {
    held: hold && !startsDuringHold(activities, activity.key, appointment.serviceId, !!appointment.addOns?.length),
    unlinked: !customerIds.length,
    unread,
    missing: missingBeforeStart(forms, activity.key, answers, source.date).filter(form => activity.gate || form.mustAnswer),
  };
}

const names = (forms: readonly MissingForm[]) => forms.map(form => form.name).join(', ');

/** Open without a read while the visit page is off, for a move that starts nothing, and once started. */
const starts = (appointment: Doc<'appointments'>, to: Doc<'appointments'>['status']) => customerFeatureOn('visit') && visitStarted(to) && !visitStarted(appointment.status);

const finishes = (appointment: Doc<'appointments'>, to: Doc<'appointments'>['status']) => customerFeatureOn('visit') && to === 'completed' && appointment.status === 'in_service';

/** The Yes answers from before a running treatment began that nobody has read yet. One answered since holds up nothing. */
export async function lateUnread(ctx: QueryCtx, appointment: Doc<'appointments'>): Promise<UnreadAnswer[]> {
  const source = appointmentSource(appointment);
  const customerIds = source.customerId ? await customerIdSet(ctx, source.customerId) : [];
  return (await unreadAnswers(ctx, source, await readVisit(ctx, source), customerIds)).filter(entry => !entry.whileRunning);
}

/** Said at every start and finish stopped by an answer nobody read: that there is one, never what it is about. */
export const UNREAD = 'Something was answered that must be read first.';

const stopUnread = (unread: readonly UnreadAnswer[], read: readonly Id<'visitFormAnswers'>[] = []): VisitGate => unread.some(entry => !read.includes(entry.answerId))
  ? { kind: 'blocked', code: 'new_warning', message: `${UNREAD} Open the customer's visit.` } : openGate;

/**
 * The one rule for every start: a doctor's hold, a "Must answer" form, and a Yes of this visit nobody has
 * read. `read`: the answers whoever starts has read, which only the visit page shows.
 */
function hardStop({ held, missing, unread }: StartCheck, read: readonly Id<'visitFormAnswers'>[] = []): VisitGate {
  // None says more: the calendar shows these to people who may not read warnings or form names.
  if (held) return { kind: 'blocked', code: 'doctor_hold', message: 'Ask the doctor before treatment.' };
  if (missing.some(form => form.mustAnswer)) return { kind: 'blocked', code: 'must_answer', message: 'A form must be filled in before starting. Ask someone who can open the visit.' };
  return stopUnread(unread, read);
}

/**
 * Whether an appointment may move to `to`: the visit page passes this as the required `gate` of
 * services/model changeAppointmentStatus. The calendar's commands, corrections too, use calendarGate.
 * - hardStop always blocks. `read` names the new answers whoever starts has read; recordStart keeps them.
 * - Other missing forms block unless `accepted` names them: the keys staff saw and chose to start without.
 *   Nothing is saved here; after the start succeeded call recordStart with them.
 * - The finish of a running treatment waits only for a Yes from before it began that nobody has read.
 */
export async function visitGate(
  ctx: QueryCtx, appointment: Doc<'appointments'>, to: Doc<'appointments'>['status'],
  { accepted = [], read = [] }: { accepted?: readonly string[]; read?: readonly Id<'visitFormAnswers'>[] } = {},
): Promise<VisitGate> {
  if (finishes(appointment, to)) return stopUnread(await lateUnread(ctx, appointment));
  if (!starts(appointment, to)) return openGate;
  const check = await startCheck(ctx, appointment);
  const stop = hardStop(check, read);
  if (stop.kind === 'blocked') return stop;
  const open = check.missing.filter(form => !accepted.includes(form.key));
  if (open.length) return { kind: 'blocked', code: 'missing_forms', message: `Not done yet: ${names(open)}. Open the customer's visit to answer now or start anyway.` };
  return openGate;
}

/**
 * The same for the calendar's commands (forward step and correction), which people without a list use as
 * before the page: forms that are only missing don't block. A correction turns a block into "needs a
 * reason". Hand `missing` to recordStart after the change; null = nothing starts.
 */
export async function calendarGate(ctx: QueryCtx, appointment: Doc<'appointments'>, to: Doc<'appointments'>['status']): Promise<{ gate: VisitGate; missing: string[] | null }> {
  if (finishes(appointment, to)) return { gate: stopUnread(await lateUnread(ctx, appointment)), missing: null };
  if (!starts(appointment, to)) return { gate: openGate, missing: null };
  const check = await startCheck(ctx, appointment);
  return { gate: hardStop(check), missing: check.missing.map(form => form.key) };
}

/**
 * Keeps on the visit that it started, when, and without which forms. Call it after the status change
 * succeeded, in the same mutation, with `missing` from calendarGate or the forms accepted for visitGate.
 * Does nothing with `missing` null, and for a customer being erased. `at`: when it happened, if not now
 * (a correction's effective time). `startedAt` only for a treatment that is running, not one marked
 * completed afterwards.
 */
export async function recordStart(ctx: MutationCtx, { _id }: Pick<Doc<'appointments'>, '_id'>, { missing, by, at, startedAt }: { missing: readonly string[] | null; by: string; at?: number; /** The real start of a treatment already known, kept also once it is finished. */ startedAt?: number }): Promise<Doc<'visits'> | null> {
  if (missing === null || !customerFeatureOn('visit')) return null;
  const appointment = await ctx.db.get(_id);
  if (!appointment || !visitStarted(appointment.status)) return null;
  if (appointment.attendeeId && (await customerProfiles(ctx, appointment.attendeeId)).some(profile => profile.erasingAt !== undefined)) return null;
  const visit = await ensureVisit(ctx, appointmentSource(appointment), by, 'no-page');
  const now = Date.now(), happened = at ?? now;
  await ctx.db.patch(visit._id, {
    // It starts anew: whatever is still unread is from before. A treatment already known goes on (afterRelink).
    ...(startedAt === undefined && visit.unread ? { unread: visit.unread.map(entry => ({ ...entry, whileRunning: undefined })) } : {}),
    ...(startedAt !== undefined ? { startedAt } : appointment.status === 'in_service' ? { startedAt: happened } : {}), ...(missing.length ? { startedWithout: { missing: [...missing], by, at: happened } } : {}),
    revision: visit.revision + 1, updatedAt: now,
  });
  return await ctx.db.get(visit._id);
}
