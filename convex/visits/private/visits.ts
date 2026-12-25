import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { requireCustomerPermission, worksAtResort, type CustomerActor, type CustomerCtx, type CustomerRequirement } from '../../auth/model';
import { CUSTOMER_ID_LIMIT, customerIdSet } from '../../pos/model';
import { sha256 } from '../../shared/displayTokens';
import { refuse } from '../../shared/refuse';
import { resortDateLabel, resortDayRange, resortTodayIso } from '../../shared/time';
import { activityByKey, activityForService, STAY_ACTIVITY, type ActivityConfig, type VisitStep } from '../../shared/visitActivities';
import { parseVisitKey, visitKey } from '../../shared/visitKey';
import { activityForms, visitClosed } from '../../shared/visitSteps';
import { appointmentToday, appointmentTodayUntil, openProfiles, refuseCustomer, stayOpensCustomer, stayToday, visitTodayUntil, type Reach } from './customerSubject';
import { freezeFormVersion, readActivities, readForms } from './settings';
import type { Seen, UnreadAnswer } from '../validators';

/** What a visit is about: an appointment, or one day of a stay. */
export type VisitSource =
  | { kind: 'appointment'; appointment: Doc<'appointments'>; date: string; customerId: Id<'customers'> | undefined }
  | { kind: 'stay'; booking: Doc<'bookings'>; date: string; customerId: Id<'customers'> | undefined };

export function appointmentSource(appointment: Doc<'appointments'>): VisitSource {
  return { kind: 'appointment', appointment, date: resortTodayIso(appointment.start), customerId: appointment.attendeeId };
}

export function sourceKey(source: VisitSource): string {
  return visitKey(source.kind === 'appointment'
    ? { kind: 'appointment', appointmentId: source.appointment._id }
    : { kind: 'stay', bookingId: source.booking._id, date: source.date });
}

/** The day and service a visit is for, as one word the page sends back with every write (`seen.booking`). */
export const bookingOf = (source: VisitSource) => source.kind === 'appointment' ? `${source.date} ${source.appointment.serviceId}` : source.date;

/** Refuses a write on a visit that isn't happening. */
export function assertHappening(source: VisitSource) {
  const status = source.kind === 'appointment' ? source.appointment.status : source.booking.status === 'cancelled' ? 'cancelled' : 'booked';
  if (visitClosed(status)) refuse('visit_closed', 'This booking was cancelled or marked as a no-show, so nothing can be added to it.');
}

/** Refuses a write from a page that showed another day or service. The answer carries what it is now, for the next try. */
export function assertSeenBooking(source: VisitSource, booking: string | undefined) {
  const now = bookingOf(source);
  if (booking === now) return;
  const what = booking?.split(' ')[0] === source.date ? 'This booking is for another service now.' : `This booking was moved to ${resortDateLabel(source.date, { year: false })}.`;
  refuse('visit_moved', `${what} Check, then save.`, { booking: now });
}

/** The appointment or stay behind a visit address; null when there is none. A stay's day must be one of its days. */
export async function readVisitSource(ctx: QueryCtx, key: string): Promise<VisitSource | null> {
  const address = parseVisitKey(key);
  if (!address) return null;
  if (address.kind === 'appointment') {
    const id = ctx.db.normalizeId('appointments', address.appointmentId);
    const appointment = id && await ctx.db.get(id);
    return appointment ? asNewPerson(ctx, appointmentSource(appointment)) : null;
  }
  const id = ctx.db.normalizeId('bookings', address.bookingId);
  const booking = id && await ctx.db.get(id);
  if (!booking || address.date < booking.checkIn || address.date > booking.checkOut) return null;
  return asNewPerson(ctx, { kind: 'stay', booking, date: address.date, customerId: booking.customerId });
}

/**
 * A stay or appointment still linked to an erased record is about nobody we know: another customer can
 * be linked to it, and nothing written for it goes to the erased one.
 */
export async function asNewPerson(ctx: QueryCtx, source: VisitSource): Promise<VisitSource> {
  if (!source.customerId || (await ctx.db.get(source.customerId))?.erasedAt === undefined) return source;
  return { ...source, customerId: undefined };
}

/** Records of one booking looked at; each move or new person makes one. */
const RECORDS = 200;

/** The live row, whether or not it still fits. Only readVisit and ensureVisit look at it. */
function liveVisit(ctx: QueryCtx, source: VisitSource): Promise<Doc<'visits'> | null> {
  return source.kind === 'appointment'
    ? ctx.db.query('visits').withIndex('by_appointmentId_and_supersededAt', q => q.eq('appointmentId', source.appointment._id).eq('supersededAt', undefined)).unique()
    : ctx.db.query('visits').withIndex('by_bookingId_and_date_and_supersededAt', q => q.eq('bookingId', source.booking._id).eq('date', source.date).eq('supersededAt', undefined)).unique();
}

/**
 * The visit's own record: null before the first write, and null once the visit was given to another
 * person, day or service (the old row then stays with the old person). The one answer to "is there a record?".
 */
export async function readVisit(ctx: QueryCtx, source: VisitSource): Promise<Doc<'visits'> | null> {
  const visit = await liveVisit(ctx, source);
  return visit && await stillFits(ctx, visit, source) ? visit : null;
}

export type VisitSubject = {
  actor: CustomerActor;
  source: VisitSource;
  /** readVisit: null before the first write, and after the visit was given to another person, day or service. */
  visit: Doc<'visits'> | null;
  /** The kept profile; null while no customer is linked. */
  customer: Doc<'customers'> | null;
  /** customerIdSet of the customer; empty while none is linked. */
  customerIds: Id<'customers'>[];
};

/**
 * The rule for anything about one visit: the person has this switch, and either `openAll`, or this
 * visit is today, or its customer has another visit today, at a branch they belong to. Works without a
 * linked customer; an unpaid online stay that is linked isn't enough (stayOpensCustomer). One answer for "not there" and "not yours".
 */
export async function requireVisitSubject(ctx: CustomerCtx, key: CustomerRequirement, address: string): Promise<VisitSubject & Reach> {
  const actor = await requireCustomerPermission(ctx, key);
  const all = actor.permissions.includes('openAll');
  if (!all && !await worksAtResort(ctx, actor)) refuseCustomer();
  const source = await readVisitSource(ctx, address);
  if (!source) refuseCustomer();
  const { customer, customerIds } = source.customerId ? await openProfiles(ctx, source.customerId) : { customer: null, customerIds: [] };
  const day = resortDayRange();
  const today = source.kind === 'appointment' ? appointmentToday(source.appointment, day) : source.date === day.date && (source.customerId ? stayOpensCustomer : stayToday)(source.booking, day.date);
  const own = !today ? null : source.kind === 'appointment' ? appointmentTodayUntil(source.appointment, day) : day.end;
  // One that goes on from yesterday may end before another visit of the same customer does.
  const until = all ? null : own === day.end ? own : Math.max(own ?? 0, await visitTodayUntil(ctx, customerIds) ?? 0);
  if (until === 0) refuseCustomer();
  return {
    until, actor, source, customer, customerIds,
    visit: await readVisit(ctx, source),
  };
}

/**
 * requireVisitSubject for a write on the visit. Also refuses when it is now about someone else than the page
 * was showing (`seen.customerId`; merged profiles are one person), or for another day or service
 * (`seen.booking`), so a save never lands on another person or treatment, not even the first one on a visit
 * without a record. Then check isRepeat, and pass `seen.revision` to ensureVisit.
 */
export async function requireVisitWrite(ctx: CustomerCtx, key: CustomerRequirement, { visit, seen }: { visit: string; seen: Seen }): Promise<VisitSubject> {
  const subject = await requireVisitSubject(ctx, key, visit);
  assertSeenCustomer(subject.customerIds, seen);
  assertSeenBooking(subject.source, seen.booking);
  return subject;
}

/** `customerIds`: of the person the visit is about now; none while no customer is linked. */
function assertSeenCustomer(customerIds: readonly Id<'customers'>[], { customerId }: Pick<Seen, 'customerId'>) {
  if (customerId === null ? customerIds.length : !customerIds.includes(customerId)) refuse('visit_changed', STALE_VISIT);
}

async function serviceOf(ctx: QueryCtx, source: VisitSource) {
  if (source.kind === 'stay') return null;
  // A deleted service still has the name it was booked with.
  return { _id: source.appointment.serviceId, name: (await ctx.db.get(source.appointment.serviceId))?.name ?? source.appointment.serviceNameSnapshot };
}

/** Whether the record still fits its appointment or stay: same day, same service, same person (merged profiles are one person). */
export async function stillFits(ctx: QueryCtx, visit: Doc<'visits'>, source: VisitSource) {
  if (visit.date !== source.date || source.kind === 'appointment' && visit.serviceId !== source.appointment.serviceId) return false;
  // Linking a customer to a visit that had none keeps the steps done so far.
  if (visit.customerId === undefined || visit.customerId === source.customerId) return true;
  return source.customerId !== undefined && (await customerIdSet(ctx, source.customerId)).includes(visit.customerId);
}

/** Whether two profiles were one person at `at`: the same one, or merged into each other before it. */
async function onePersonAt(ctx: QueryCtx, a: Id<'customers'>, b: Id<'customers'>, at: number) {
  const then = async (id: Id<'customers'>) => {
    let profile = await ctx.db.get(id);
    for (let step = 0; step < CUSTOMER_ID_LIMIT && profile?.mergedInto && (profile.mergedAt ?? 0) < at; step++) profile = await ctx.db.get(profile.mergedInto);
    return profile?._id ?? id;
  };
  return a === b || await then(a) === await then(b);
}

/**
 * The Yes answers nobody has read yet on any record of this booking that is about the person now, merged
 * profiles included, in the order they were given; and the earlier records they (or old copies) stand on.
 * A record takes along what stood on the person's earlier ones, so one of the same person after it says what
 * is left of them. Only a record made while the two were still two people didn't.
 */
async function unreadOf(ctx: QueryCtx, source: VisitSource, visit: Doc<'visits'> | null, customerIds: readonly Id<'customers'>[]): Promise<{ unread: UnreadAnswer[]; earlier: Doc<'visits'>[] }> {
  if (!customerIds.length) return { unread: visit?.unread ?? [], earlier: [] };
  const [live, replaced] = await Promise.all([visit ?? liveVisit(ctx, source), source.kind === 'appointment'
    ? ctx.db.query('visits').withIndex('by_appointmentId_and_supersededAt', q => q.eq('appointmentId', source.appointment._id).gt('supersededAt', undefined)).order('desc').take(RECORDS)
    : ctx.db.query('visits').withIndex('by_bookingId_and_date_and_supersededAt', q => q.eq('bookingId', source.booking._id).eq('date', source.date).gt('supersededAt', undefined)).order('desc').take(RECORDS)]);
  const theirs = [...live ? [live] : [], ...replaced].flatMap(row => row.customerId && customerIds.includes(row.customerId) ? [{ row, customerId: row.customerId }] : [])
    .sort((a, b) => a.row._creationTime - b.row._creationTime);
  const read = new Set(theirs.flatMap(({ row }) => [...row.startedWith ? [row.startedWith] : [], ...row.readLate ?? []].flatMap(({ answerIds }) => answerIds ?? [])));
  const unread: UnreadAnswer[] = [], earlier: Doc<'visits'>[] = [];
  for (const [index, { row, customerId }] of theirs.entries()) {
    if (!row.unread) continue;
    if (row._id !== visit?._id) earlier.push(row);
    const after = await Promise.all(theirs.slice(index + 1).map(next => onePersonAt(ctx, customerId, next.customerId, next.row._creationTime)));
    if (after.some(Boolean)) continue;
    // The treatment began anew since on the record in use: what was answered during the earlier one is from before.
    const anew = !!visit && visit.startedAt !== row.startedAt;
    unread.push(...row.unread.filter(entry => !read.has(entry.answerId)).map(entry => anew ? { ...entry, whileRunning: undefined } : entry));
  }
  return { unread, earlier };
}

/** The Yes answers of this booking nobody has read yet (unreadOf). `customerIds`: of the person the visit is about now. */
export const unreadAnswers = async (ctx: QueryCtx, source: VisitSource, visit: Doc<'visits'> | null, customerIds: readonly Id<'customers'>[]) =>
  (await unreadOf(ctx, source, visit, customerIds)).unread;

/**
 * The newest answers to one form on this booking by the person it is about, null for none: on the record in
 * use, else the Yes nobody read on an earlier record of theirs. Whoever saves names it as seen.
 */
export async function newestAnswer(ctx: QueryCtx, { source, visit, customerIds }: Pick<VisitSubject, 'source' | 'visit' | 'customerIds'>, formKey: string): Promise<Id<'visitFormAnswers'> | null> {
  const own = visit && await ctx.db.query('visitFormAnswers')
    .withIndex('by_visitId_and_formKey', q => q.eq('visitId', visit._id).eq('formKey', formKey)).order('desc').first();
  // Kept in the order they were answered.
  return own?._id ?? (await unreadAnswers(ctx, source, visit, customerIds)).reduce<Id<'visitFormAnswers'> | null>((last, entry) => entry.formKey === formKey ? entry.answerId : last, null);
}

/** The activity of a visit and its record (readVisit), as they stand now. `activities`: all of them, already read. */
export async function visitState(ctx: QueryCtx, source: VisitSource): Promise<{ activity: ActivityConfig; activities: ActivityConfig[]; service: { _id: Id<'services'>; name: string } | null; visit: Doc<'visits'> | null }> {
  const [activities, service, visit] = await Promise.all([readActivities(ctx), serviceOf(ctx, source), readVisit(ctx, source)]);
  const activity = visit ? activityByKey(activities, visit.activityKey)
    : source.kind === 'stay' ? activityByKey(activities, STAY_ACTIVITY) : activityForService(activities, service);
  return { activity, activities, service, visit };
}

export const STALE_VISIT = 'Someone else changed this visit. Check the steps and try again.';

/** One write and what was sent with it: a repeat of the same key answers only the same person with the same content. */
export type Operation = { operationKey: string; operationContent: string };

/**
 * `args`: as the person sent them. What the page showed is left out, since a retry sends what it shows now.
 * Only a hash is kept.
 */
export async function operationOf(what: string, by: string, args: { operationKey: string } & Record<string, unknown>): Promise<Operation> {
  const { operationKey, seen: _seen, base: _base, expectedAppointmentRevision: _expected, ...sent } = args;
  void _seen; void _base; void _expected;
  return { operationKey, operationContent: await sha256(JSON.stringify([what, by, operationKey, Object.entries(sent).sort(([a], [b]) => a.localeCompare(b))])) };
}

/**
 * Whether this row's last write is this same one sent again: answer with what is saved, and change nothing.
 * Check it after the person's permission and before the revision. Refuses a key used for anything else.
 */
export function isRepeat(row: { operationKey?: string; operationContent?: string } | null, { operationKey, operationContent }: Operation) {
  if (row?.operationKey !== operationKey) return false;
  if (row.operationContent !== operationContent) refuse('conflict', USED);
  return true;
}
export const USED = 'This was already used. Reload and try again.';

/**
 * What a write says its page showed. `'only-adds'`: the write only adds a row of its own, such as a filled-in
 * form, so a colleague's save in the meantime can't be lost and doesn't stop it. The customer is checked all
 * the same. Everything that changes what is there (steps, start, finish, body map, note) sends the revision.
 */
export type SeenByWrite = Pick<Seen, 'customerId'> & { revision: number | 'only-adds' };

/**
 * The visit's record for a write, made on the first one. Call it in every mutation that saves something
 * on a visit, after requireVisitWrite and isRepeat, and finish with saveVisit.
 * - One live record per appointment, or per booking and day: two people writing at once can't make two,
 *   because both read the same index range and Convex reruns the second.
 * - Pins the activity and the version of each of its forms, and keeps those questions.
 * - Checks customer, service and day on EVERY write. When one changed, the old record is marked
 *   `supersededAt` and keeps all it had; a new one begins, and only the same person's unread answers move to it.
 * - `seen`: what the page showed; refuses when the visit is about someone else now, or its revision (0 = no
 *   record) moved on. A new record also counts from 0 for a page that never saw one, so the person is checked
 *   apart from the revision. `'no-page'` only for a write no page asked for (recordStart), or one
 *   that names its customer and checked the visit is theirs (completeHealthStep).
 */
export async function ensureVisit(ctx: MutationCtx, about: VisitSource, by: string, seen: SeenByWrite | 'no-page'): Promise<Doc<'visits'>> {
  // Some callers build the source from the appointment itself, so the rule is asked here too.
  const source = await asNewPerson(ctx, about);
  assertHappening(source);
  const [live, { activity, visit }] = await Promise.all([liveVisit(ctx, source), visitState(ctx, source)]);
  const customerIds = source.customerId ? await customerIdSet(ctx, source.customerId) : [];
  if (seen !== 'no-page') {
    assertSeenCustomer(customerIds, seen);
    if (seen.revision !== 'only-adds' && (visit?.revision ?? 0) !== seen.revision) refuse('visit_changed', STALE_VISIT);
  }
  const now = Date.now();
  // From here on they stand on this record only, so whatever clears them clears them for good.
  const { unread, earlier } = await unreadOf(ctx, source, visit, customerIds);
  for (const row of earlier) await ctx.db.patch(row._id, { unread: undefined });
  const linked = visit !== null && visit.customerId === undefined && source.customerId !== undefined;
  if (visit) {
    if (!linked && !earlier.length) return visit;
    await ctx.db.patch(visit._id, { unread: unread.length ? unread : undefined, ...(linked ? { customerId: source.customerId, revision: visit.revision + 1, updatedAt: now } : {}) });
    return (await ctx.db.get(visit._id))!;
  }
  if (live) await ctx.db.patch(live._id, { supersededAt: now });
  const forms = activityForms(await readForms(ctx), activity.key);
  for (const form of forms) await freezeFormVersion(ctx, form, by);
  return (await ctx.db.get(await ctx.db.insert('visits', {
    ...(source.kind === 'appointment' ? { appointmentId: source.appointment._id, serviceId: source.appointment.serviceId } : { bookingId: source.booking._id }),
    date: source.date, ...(source.customerId ? { customerId: source.customerId } : {}),
    activityKey: activity.key, activityRevision: activity.revision, forms: forms.map(form => ({ formKey: form.key, version: form.version })),
    steps: [], ...(unread.length ? { unread } : {}), revision: (live?.revision ?? 0) + 1, createdAt: now, createdBy: by, updatedAt: now,
  })))!;
}

/**
 * Saves on the record ensureVisit gave, once per operation: raises the revision and keeps the operation for
 * isRepeat. Also after saving only a body map or note. Without content for a write that answers its own
 * repeats from the row it adds (a form, a result).
 */
export async function saveVisit(ctx: MutationCtx, visit: Doc<'visits'>, { operationKey, operationContent }: Pick<Operation, 'operationKey'> & Partial<Operation>, changes: Partial<Pick<Doc<'visits'>, 'steps' | 'startedAt' | 'startedWithout' | 'startedWith' | 'readLate' | 'unread'>> = {}): Promise<Doc<'visits'>> {
  await ctx.db.patch(visit._id, { ...changes, operationKey, operationContent, revision: visit.revision + 1, updatedAt: Date.now() });
  return (await ctx.db.get(visit._id))!;
}

/**
 * The visit's `steps` with every step of its activity that `matches` marked done by `by`, keeping the
 * others. The write that saves the thing ticks its step with it, in the same mutation:
 *
 *   await saveVisit(ctx, visit, operation, { steps: await finishSteps(ctx, visit, step => step.kind === 'note', actor.email) });
 */
export async function finishSteps(ctx: QueryCtx, visit: Doc<'visits'>, matches: (step: VisitStep) => boolean, by: string): Promise<Doc<'visits'>['steps']> {
  const activity = activityByKey(await readActivities(ctx), visit.activityKey);
  const done = activity.steps.filter(matches).map(step => step.id);
  if (!done.length) return visit.steps;
  return [...visit.steps.filter(step => !done.includes(step.id)), ...done.map(id => ({ id, state: 'done' as const, by, at: Date.now() }))];
}
