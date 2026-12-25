import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { stayRegisterState } from '../../bookings/model';
import { customerIdSet, usableSessions, reachReader } from '../../pos/model';
import { answersTo, appointmentIntake, appointmentMoney, missingBeforeServiceAnswers, opensQuestion } from '../../services/model';
import { customerPermission } from '../../shared/customerPermissions';
import { addDays } from '../../shared/dates';
import { applicableIntakeFields, intakeAnswersValidator, intakeFieldValidator } from '../../shared/intakeRules';
import { resortDayRange, resortTodayIso } from '../../shared/time';
import { askedOnStep, HEALTH_CARD_FORMS } from '../../shared/visitAnswers';
import { activityForService, STAY_ACTIVITY, stepsFor, VISIT_CARDS, visitCard, type ActivityConfig } from '../../shared/visitActivities';
import { currentStep, isOwnStep, stepStates, visitClosed, visitStarted, type VisitFacts, type VisitStatus } from '../../shared/visitSteps';
import { stepKind } from '../validators';
import { appointmentToday, stayToday, type CustomerSubject } from './customerSubject';
import { lateUnread, openWarnings, startCheck, warningsInEffect } from './gate';
import { visitKey } from '../../shared/visitKey';
import { unreadViews } from './warningWords';
import { staffNames } from './staffNames';
import { stayRides } from './stayRide';
import { stayHasToCollect } from './stay';
import { readActivities, readForms } from './settings';
import { stepTurn } from './stepTurn';
import { appointmentSource, bookingOf, readVisitSource, sourceKey, visitState, type VisitSource } from './visits';

/** What visits/visit:open answers. It sends only what this person may see, and nobody's contact details. */

export const visitStatus = v.union(v.literal('booked'), v.literal('arrived'), v.literal('in_service'), v.literal('completed'), v.literal('cancelled'), v.literal('no_show'));

const stepView = v.object({
  id: v.string(), label: v.string(), button: v.string(), kind: stepKind, need: customerPermission, formKey: v.union(v.null(), v.string()),
  state: v.union(v.literal('done'), v.literal('skipped'), v.literal('missed'), v.literal('running'), v.literal('open')),
  /** Who did one of the page's own steps, and when; null for steps read from the appointment, stay, register or bill. */
  by: v.union(v.null(), v.string()), at: v.union(v.null(), v.number()),
  /** This person has the switch for it. */
  mine: v.boolean(),
  /** Who does it instead, when this person has its switch but not its villa (stepTurn). */
  waiting: v.optional(v.string()),
});
export const missingForm = v.object({ key: v.string(), name: v.string(), mustAnswer: v.boolean() });

const visitView = v.object({
  key: v.string(), date: v.string(), today: v.boolean(),
  customerId: v.union(v.null(), v.id('customers')),
  /** The booking's own note (a stay's: the desk's), under the booking panel's rule. */
  bookingNote: v.union(v.null(), v.string()),
  /** The day and service, to send back with every change (bookingOf). Not for showing. */
  booking: v.string(),
  appointmentId: v.union(v.null(), v.id('appointments')), bookingId: v.union(v.null(), v.id('bookings')),
  activityKey: v.string(), activityName: v.string(), layout: v.union(v.literal('wide'), v.literal('even'), v.literal('one')), hideEmpty: v.boolean(), inPage: v.boolean(),
  quickNotes: v.array(v.string()),
  /** The cards switched on in Settings that this person may see, in its order. */
  cards: v.array(visitCard),
  what: v.string(), start: v.union(v.null(), v.number()), end: v.union(v.null(), v.number()), withName: v.union(v.null(), v.string()), place: v.union(v.null(), v.string()),
  status: visitStatus, startedAt: v.union(v.null(), v.number()), minutes: v.union(v.null(), v.number()),
  /** Money steps (`pay`) are left out without `money`. */
  steps: v.array(stepView), currentStepId: v.union(v.null(), v.string()),
  /**
   * The safety stop (startCheck), only before the start. `missing` names the forms only with `forms`; `missingCount`
   * is for everyone, `missingBlocks` says one of them must be answered. `held`: a doctor's rule says to wait,
   * only for `treat` and `care`.
   * `unlinked`: no customer, so warnings couldn't be checked.
   */
  missing: v.array(missingForm), missingCount: v.number(), missingBlocks: v.boolean(), held: v.boolean(), unlinked: v.boolean(),
  /**
   * This visit's Yes answers nobody has read yet, one entry each. Before the start, whoever starts names the
   * `answerId`s they have read; while it runs, the ones from before it, until visits/visit:confirmRead names
   * them. Only for `treat` and `care`; without `care`, only that care is needed.
   */
  newWarnings: v.array(v.object({ answerId: v.id('visitFormAnswers'), formKey: v.string(), text: v.string(), detail: v.union(v.null(), v.string()) })),
  /** Started after reading such a warning; only for `treat` and `care`. */
  startedWith: v.union(v.null(), v.object({ by: v.string(), at: v.number() })),
  /** Read only while the treatment ran, the last time; only for `treat` and `care`. */
  readLate: v.union(v.null(), v.object({ by: v.string(), at: v.number() })),
  /** A stay that is over: checked out, or its dates are past without it. */
  ended: v.union(v.null(), v.literal('checked_out'), v.literal('ended')),
  /** One of `missing` that this person may fill in and that is asked on the step itself (askedOnStep). */
  ask: v.union(v.null(), v.string()),
  /**
   * Questions of the booking still unanswered before the service; null when none. `count` is the required ones,
   * which stop a start; optional ones are asked too and never do. The questions and the answers given so far
   * only with `treat`, who may answer them when starting (visits/visit:start).
   */
  beforeService: v.union(v.null(), v.object({ count: v.number(), revision: v.number(), fields: v.array(intakeFieldValidator), answers: intakeAnswersValidator })),
  /** Started without these forms. `missing` holds their names only with `forms`. */
  startedWithout: v.union(v.null(), v.object({ missing: v.array(v.string()), count: v.number(), by: v.string(), at: v.number() })),
  /** 0 = nothing saved on this visit yet. Send `seen: { customerId, booking, revision }` with every change, and `appointmentRevision` with a status change. */
  revision: v.number(), appointmentRevision: v.union(v.null(), v.number()),
  /** A stay's booking, for a change to the booking itself (visits/day:linkCustomer). */
  bookingRevision: v.optional(v.number()),
  /** Only while no customer is linked: the name the booking was made under, as today's list shows it. */
  bookedName: v.optional(v.string()),
});

const entry = v.object({
  key: v.string(), activityKey: v.string(), activityName: v.string(), date: v.string(), today: v.boolean(), status: visitStatus,
  /** To tell two visits of one activity apart. */
  what: v.string(), start: v.union(v.null(), v.number()),
});

export const openResult = v.object({
  customer: v.union(v.null(), v.object({
    id: v.id('customers'), name: v.string(),
    /** Whether phone or email is on file; the values come from day:contact. */
    canContact: v.boolean(),
    /** Package sessions usable at this person's branches; null when there are none. */
    sessionsLeft: v.union(v.null(), v.number()),
    /** The notes on the profile, with `care` only. */
    notes: v.union(v.null(), v.string()),
  })),
  /** Warnings in effect today, with `care` only; else null, also when there are none. */
  warnings: v.union(v.null(), v.number()),
  visits: v.array(entry),
  visit: v.union(v.null(), visitView),
});
export type OpenResult = Infer<typeof openResult>;
type Entry = Infer<typeof entry>;

/** Appointments and stays of one profile looked at for the list, newest first. */
const APPOINTMENTS = 60;
const STAYS = 30;

type Found = { entry: Entry; rank: number };

const stayStatusOf = (booking: Doc<'bookings'>): VisitStatus => booking.status === 'cancelled' ? 'cancelled' : booking.stayStatus ? 'arrived' : 'booked';
const nights = (count: number) => `Stay, ${count} ${count === 1 ? 'night' : 'nights'}`;

/** Between the stay and finished treatments. */
const AFTER_STAY = 3.5;

/** Today's: what still needs doing first, then the stay, then finished treatments. */
function rank(status: VisitStatus, stay: boolean) {
  if (stay) return 3;
  return status === 'in_service' ? 0 : status === 'arrived' ? 1 : status === 'booked' ? 2 : 4;
}

/**
 * One entry per activity the customer gets the page for (Settings `show`), with its newest visit; all of
 * today's visits, first. Cancelled and no-show are left out. `always` reaches as far back as the reads do.
 */
async function customerVisits(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]): Promise<Entry[]> {
  const day = resortDayRange();
  const [activities, appointmentPages, stayPages] = await Promise.all([
    readActivities(ctx),
    Promise.all(customerIds.map(id => ctx.db.query('appointments')
      .withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', id).lt('start', day.end)).order('desc').take(APPOINTMENTS))),
    Promise.all(customerIds.map(id => ctx.db.query('bookings')
      .withIndex('by_customerId_and_checkIn', q => q.eq('customerId', id).lte('checkIn', day.date)).order('desc').take(STAYS))),
  ]);
  const services = new Map<Id<'services'>, Promise<Doc<'services'> | null>>();
  const serviceOf = (id: Id<'services'>) => {
    if (!services.has(id)) services.set(id, ctx.db.get(id));
    return services.get(id)!;
  };
  const found: Found[] = [];
  const has = (activityKey: string) => found.some(item => item.entry.activityKey === activityKey);
  const lastYear = addDays(day.date, -365);
  const wanted = (activity: ActivityConfig, date: string) => !has(activity.key)
    && (activity.show === 'always' || activity.show === 'year' && date >= lastYear);
  const add = (source: VisitSource, activity: ActivityConfig, status: VisitStatus, today: boolean, date: string, what: string, start: number | null) => found.push({
    entry: { key: sourceKey({ ...source, date }), activityKey: activity.key, activityName: activity.name, date, today, status, what, start },
    rank: rank(status, source.kind === 'stay'),
  });

  const appointments = appointmentPages.flat().filter(row => row.status !== 'cancelled' && row.status !== 'no_show').sort((a, b) => b.start - a.start);
  // Today's first, so an older visit only counts for an activity with nothing today.
  for (const row of appointments) {
    const source = appointmentSource(row), today = appointmentToday(row, day);
    const service = await serviceOf(row.serviceId);
    const name = service?.name ?? row.serviceNameSnapshot;
    const activity = today ? (await visitState(ctx, source)).activity : activityForService(activities, { _id: row.serviceId, name });
    if (today || wanted(activity, source.date)) add(source, activity, row.status, today, source.date, name, row.start);
  }
  const stays = stayPages.flat().filter(row => row.status !== 'cancelled').sort((a, b) => b.checkIn.localeCompare(a.checkIn));
  const stayActivity = activities.find(activity => activity.key === STAY_ACTIVITY)!; // invariant-only: the stay preset is always there
  for (const row of stays) {
    const today = stayToday(row, day.date), date = today ? day.date : row.checkOut;
    if (today || wanted(stayActivity, date)) add({ kind: 'stay', booking: row, date, customerId: row.customerId }, stayActivity, stayStatusOf(row), today, date, nights(row.nights), null);
    // A guest still to check in is met with the stay, not with their own ride from the airport.
    if (today && stayStatusOf(row) === 'booked') {
      const rides = new Set((await stayRides(ctx, row._id)).map(id => visitKey({ kind: 'appointment', appointmentId: id })));
      for (const item of found) if (rides.has(item.entry.key)) item.rank = AFTER_STAY;
    }
  }
  return found
    .sort(({ entry: a, rank: first }, { entry: b, rank: second }) => Number(b.today) - Number(a.today)
      || (a.today ? first - second || (a.start ?? 0) - (b.start ?? 0) : b.date.localeCompare(a.date) || (b.start ?? 0) - (a.start ?? 0)))
    .map(item => item.entry);
}

export async function factsOf(ctx: QueryCtx, source: VisitSource): Promise<VisitFacts> {
  if (source.kind === 'stay') {
    const { booking } = source;
    return {
      status: stayStatusOf(booking), paid: !await stayHasToCollect(ctx, booking),
      registered: (await stayRegisterState(ctx, booking)).complete, keyGiven: booking.stayStatus !== undefined,
    };
  }
  const money = appointmentMoney(source.appointment);
  return { status: source.appointment.status, paid: !money.pendingFinalPrice && money.owed === 0 && money.depositDue === 0, registered: true, keyGiven: false };
}

type Actor = CustomerSubject['actor'];

/** The page of one visit, for this person. The caller has checked that the visit or its customer is open to them. */
export async function visitViewOf(ctx: QueryCtx, actor: Actor, source: VisitSource, customerId: Id<'customers'> | null): Promise<NonNullable<OpenResult['visit']>> {
  const can = (permission: Actor['permissions'][number]) => actor.permissions.includes(permission);
  const [{ activity, service, visit }, facts] = await Promise.all([visitState(ctx, source), factsOf(ctx, source)]);
  const appointment = source.kind === 'appointment' ? source.appointment : null;
  const booking = source.kind === 'stay' ? source.booking : null;
  const name = staffNames(ctx);
  // No ride booked, no airport car step to get past.
  const noRide = booking !== null && !(await stayRides(ctx, booking._id)).length;
  const steps = stepsFor(activity, service).filter(step => (step.kind !== 'pay' || can('money')) && !(noRide && step.id === 'car'));
  const recorded = visit?.steps ?? [];
  const byId = new Map(recorded.map(record => [record.id, record]));
  const [staff, property] = await Promise.all([
    appointment ? ctx.db.get(appointment.staffId) : null,
    booking ? ctx.db.get(booking.propertyId) : null,
  ]);
  const check = appointment && !visitStarted(facts.status) && !visitClosed(facts.status) ? await startCheck(ctx, appointment) : null;
  const beforeService = check && appointment ? await beforeServiceOf(ctx, actor, appointment) : null;
  // Who treats, and who reads care notes: nobody else learns that something was answered, or that a doctor was asked.
  const warned = can('treat') || can('care');
  const unread = !warned ? [] : check?.unread ?? (appointment && facts.status === 'in_service' ? await lateUnread(ctx, appointment) : []);
  const late = visit?.readLate?.[visit.readLate.length - 1];
  const without = visit?.startedWithout;
  const forms = can('forms');
  return {
    // A visit that began before midnight and is still going is today's (appointmentToday), as on the list.
    key: sourceKey(source), date: source.date, booking: bookingOf(source), today: source.date === resortTodayIso() || !!appointment && appointmentToday(appointment, resortDayRange()),
    customerId,
    // As the booking panel: who may see how to reach the guest reads what was noted about the booking.
    bookingNote: (appointment?.notes || booking?.adminNotes) && await reachReader(ctx, actor).guestContact((appointment ?? booking)!) ? appointment?.notes || booking?.adminNotes || null : null,
    appointmentId: appointment?._id ?? null, bookingId: booking?._id ?? null,
    activityKey: activity.key, activityName: activity.name, layout: activity.layout, hideEmpty: activity.hideEmpty, inPage: activity.inPage,
    quickNotes: activity.quickNotes,
    cards: activity.cards.filter(card => card.on && (VISIT_CARDS[card.id].need === null || can(VISIT_CARDS[card.id].need!))),
    what: appointment ? service?.name ?? appointment.serviceNameSnapshot : nights(booking!.nights),
    start: appointment?.start ?? null, end: appointment?.end ?? null,
    withName: appointment ? staff?.name ?? appointment.staffNameSnapshot : null,
    place: property?.name ?? null,
    status: facts.status, startedAt: visit?.startedAt ?? null,
    minutes: appointment ? Math.round((appointment.end - appointment.start) / 60_000) : null,
    steps: await Promise.all(stepStates(steps, facts, recorded).map(async ({ step, state }) => {
      const record = isOwnStep(step) ? byId.get(step.id) : undefined;
      return {
        id: step.id, label: step.label, button: step.button, kind: step.kind, need: step.need, formKey: step.formKey ?? null, state,
        by: record ? await name(record.by) : null, at: record?.at ?? null, ...await stepTurn(ctx, actor, step, booking?.propertyId),
      };
    })),
    currentStepId: currentStep(steps, facts, recorded)?.id ?? null,
    missing: check && forms ? check.missing : [],
    missingCount: check?.missing.length ?? 0,
    missingBlocks: check?.missing.some(form => form.mustAnswer) ?? false,
    held: warned && !!check?.held,
    newWarnings: unread.length && customerId ? await unreadViews(ctx, actor, await customerIdSet(ctx, customerId), unread) : [],
    startedWith: warned && visit?.startedWith ? { by: await name(visit.startedWith.by), at: visit.startedWith.at } : null,
    readLate: warned && late ? { by: await name(late.by), at: late.at } : null,
    ended: booking?.stayStatus === 'checked_out' ? 'checked_out' as const : booking && booking.checkOut < resortTodayIso() ? 'ended' as const : null,
    ask: check && forms && customerId ? await askOnStep(ctx, actor, check.missing) : null,
    unlinked: customerId === null,
    beforeService,
    startedWithout: without ? {
      missing: forms ? await formNames(ctx, without.missing) : [], count: without.missing.length, by: await name(without.by), at: without.at,
    } : null,
    revision: visit?.revision ?? 0,
    appointmentRevision: appointment ? appointment.revision ?? 0 : null,
    ...(booking ? { bookingRevision: booking.revision ?? 0 } : {}),
    ...(customerId === null ? { bookedName: (appointment ?? booking)!.guestName } : {}),
  };
}

async function beforeServiceOf(ctx: QueryCtx, actor: Actor, appointment: Doc<'appointments'>) {
  const asks = actor.permissions.includes('treat');
  if (!appointment.intakeRevision) return null;
  const row = await appointmentIntake(ctx, appointment);
  if (!row) return null;
  const answers = row.beforeServiceAnswers ?? {};
  const count = missingBeforeServiceAnswers(row.snapshot.fields, answers).length;
  const readable = opensQuestion(actor);
  const open = applicableIntakeFields(row.snapshot.fields, 'beforeService', 'desk', answers)
    .some(field => readable(field) && answers[field.key] === undefined);
  const fields = asks ? row.snapshot.fields.filter(field => field.stage === 'beforeService' && field.audience.includes('desk') && readable(field)) : [];
  return count || asks && open ? {
    count, revision: row.revision, fields, answers: answersTo(fields, answers),
  } : null;
}

async function askOnStep(ctx: QueryCtx, actor: Actor, missing: readonly { key: string }[]) {
  const forms = await readForms(ctx);
  const found = missing.map(({ key }) => forms.find(form => form.key === key)).find(form => form && !HEALTH_CARD_FORMS.includes(form.key)
    && actor.permissions.includes(form.need) && askedOnStep(form.questions));
  return found?.key ?? null;
}

async function formNames(ctx: QueryCtx, keys: readonly string[]) {
  const forms = await readForms(ctx);
  return keys.map(key => forms.find(form => form.key === key)?.name ?? 'Form');
}

async function customerHeader(ctx: QueryCtx, { actor, customer, customerIds }: CustomerSubject) {
  const sessions = await usableSessions(ctx, customerIds, actor, Date.now());
  return { id: customer._id, name: customer.name, canContact: Boolean(customer.phone || customer.email), sessionsLeft: sessions || null,
    notes: actor.permissions.includes('care') && customer.notes || null,
  };
}

async function warningCount(ctx: QueryCtx, { actor, customerIds }: CustomerSubject) {
  if (!actor.permissions.includes('care')) return null;
  const today = resortTodayIso();
  return warningsInEffect((await openWarnings(ctx, customerIds)).warnings, today).length || null;
}

/** One customer's page: their visits, and the one asked for when it is theirs, else the one to open first. */
export async function customerPage(ctx: QueryCtx, subject: CustomerSubject, asked: string | undefined): Promise<OpenResult> {
  const [customer, warnings, all] = await Promise.all([customerHeader(ctx, subject), warningCount(ctx, subject), customerVisits(ctx, subject.customerIds)]);
  // What they came for before is history: without `care`, only today's visits, with no earlier name or date.
  const history = subject.actor.permissions.includes('care');
  const visits = history ? all : all.filter(item => item.today);
  const theirs = async (key: string | undefined) => {
    const source = key === undefined ? null : await readVisitSource(ctx, key);
    if (!source?.customerId || !subject.customerIds.includes(source.customerId)) return null;
    return history || source.date === resortTodayIso() || visits.some(item => item.key === key) ? source : null;
  };
  const source = await theirs(asked) ?? await theirs(visits[0]?.key);
  return { customer, warnings, visits, visit: source && await visitViewOf(ctx, subject.actor, source, subject.customer._id) };
}

/** A visit without a linked customer: itself only. */
export async function unlinkedPage(ctx: QueryCtx, actor: Actor, source: VisitSource): Promise<OpenResult> {
  const visit = await visitViewOf(ctx, actor, source, null);
  const { key, activityKey, activityName, date, today, status, what, start } = visit;
  return { customer: null, warnings: null, visits: [{ key, activityKey, activityName, date, today, status, what, start }], visit };
}
