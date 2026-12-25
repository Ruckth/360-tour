import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { worksAtResort, type CustomerActor } from '../../auth/model';
import { customerProfiles, erasingProfiles, hasVisitToday, staysWithoutErasing } from '../../pos/model';
import { staffForLogin } from '../../services/model';
import { addDays, MAX_STAY_NIGHTS } from '../../shared/dates';
import { appointmentToday, LATE_VISIT_MS, stayOpensCustomer, stayToday } from '../../shared/customerToday';
import { resortDayRange } from '../../shared/time';
import { activityByKey, activityForService, startsDuringHold, STAY_ACTIVITY, stepsFor, type ActivityConfig, type VisitStep } from '../../shared/visitActivities';
import { visitKey } from '../../shared/visitKey';
import { currentStep, isMyTurn, isOwnStep, stepStates, warningActive, type VisitStatus } from '../../shared/visitSteps';
import { openWarnings, ruleRuns } from './gate';
import { stepTurn } from './stepTurn';
import { stayRides } from './stayRide';
import { readActivities } from './settings';
import { factsOf } from './visitView';
import { appointmentSource, readVisit, stillFits, type VisitSource } from './visits';

/**
 * Today's visits as one person sees them: one read for the whole list. Every record that several rows
 * share (service, staff, villa, customer, warnings) is read once, and the day's visit records come from
 * one index range, so nothing is looked up again for each row.
 */

/** Rows of one source shown at first; the screen asks for more, up to DAY_MAX. */
export const DAY_LIMIT = 200;
export const DAY_MAX = 1000;
/** Visits of last evening that still run after midnight. */
const LATE_READ = 100;
/** Stays of one booking status that may cover today, newest arrival first. */
const STAY_READ = 500;
/** Visit records of one day. */
const VISIT_READ = 1000;
const STAY_STATUSES = ['pending', 'confirmed', 'completed'] as const;

export type DayGroup = 'inProgress' | 'here' | 'coming' | 'finished';
export type DayRow = {
  visit: string; kind: 'appointment' | 'stay'; /** Of the appointment or booking, for linking a customer. */ revision: number; customerId: Id<'customers'> | null; name: string; group: DayGroup;
  activityKey: string; activityName: string; what: string; start: number | null; withName: string | null; place: string | null;
  step: null | { id: string; label: string; need: VisitStep['need'] }; stepsDone: number; stepsCount: number;
  myTurn: boolean; yours: boolean; warnings?: number; toPay?: boolean;
  /** An online stay nobody paid: the name is the one the guest typed, and it opens no customer. */
  unconfirmed?: boolean;
};
/** What `next` also needs; never sent to the browser. */
export type DayEntry = { row: DayRow; status: VisitStatus; stepKind: VisitStep['kind'] | null; othersWorking: boolean };

function once<Key, Value>(load: (key: Key) => Promise<Value>) {
  const found = new Map<Key, Promise<Value>>();
  return (key: Key) => {
    let value = found.get(key);
    if (!value) found.set(key, value = load(key));
    return value;
  };
}

/** Whether the person sees anyone at all: someone at the resort, or with `openAll`. */
export const seesToday = async (ctx: QueryCtx, actor: CustomerActor) => actor.permissions.includes('openAll') || await worksAtResort(ctx, actor);

/** The day's working rows; a cancelled or no-show appointment is not one, and takes no place in a page. */
export function todaysAppointments(ctx: QueryCtx) {
  const { start, end } = resortDayRange();
  return ctx.db.query('appointments').withIndex('by_start', q => q.gte('start', start).lt('start', end))
    .filter(q => q.and(q.neq(q.field('status'), 'cancelled'), q.neq(q.field('status'), 'no_show')));
}

/** Visits that began before midnight and are still in service (appointmentToday). */
export async function lateAppointments(ctx: QueryCtx) {
  const now = Date.now(), day = resortDayRange(now);
  if (now - LATE_VISIT_MS >= day.start) return [];
  const rows = await ctx.db.query('appointments').withIndex('by_status_and_end', q => q.eq('status', 'in_service').gt('end', now - LATE_VISIT_MS)).take(LATE_READ);
  return rows.filter(row => row.start < day.start && appointmentToday(row, day, now));
}

export async function todaysStays(ctx: QueryCtx): Promise<{ stays: Doc<'bookings'>[]; more: boolean }> {
  const { date } = resortDayRange();
  const pages = await Promise.all(STAY_STATUSES.map(status => ctx.db.query('bookings')
    .withIndex('by_status_checkIn', q => q.eq('status', status).gte('checkIn', addDays(date, -MAX_STAY_NIGHTS)).lte('checkIn', date))
    .order('desc').take(STAY_READ + 1)));
  return { stays: await staysWithoutErasing(ctx, pages.flat().filter(stay => stayToday(stay, date))), more: pages.some(rows => rows.length > STAY_READ) };
}

/** The reads every row shares, made once per answer. */
export async function dayReader(ctx: QueryCtx, actor: CustomerActor) {
  const can = (permission: CustomerActor['permissions'][number]) => actor.permissions.includes(permission);
  const day = resortDayRange();
  const [activities, records, self] = await Promise.all([
    readActivities(ctx),
    ctx.db.query('visits').withIndex('by_date_and_supersededAt', q => q.eq('date', day.date).eq('supersededAt', undefined)).take(VISIT_READ),
    staffForLogin(ctx, { tokenIdentifier: actor.tokenIdentifier }),
  ]);
  const byAppointment = new Map(records.flatMap(row => row.appointmentId ? [[row.appointmentId, row] as const] : []));
  const byStay = new Map(records.flatMap(row => row.bookingId ? [[row.bookingId, row] as const] : []));
  const service = once((id: Id<'services'>) => ctx.db.get(id));
  const staff = once((id: Id<'staff'>) => ctx.db.get(id));
  const property = once((id: Id<'properties'>) => ctx.db.get(id));
  // Too many merged profiles must not stop the whole list: such a row keeps the booked name.
  const profiles = once(async (id: Id<'customers'>) => {
    try { return await customerProfiles(ctx, id); } catch { return []; }
  });
  const warningsOf = once(async (id: Id<'customers'>) => openWarnings(ctx, (await profiles(id)).map(profile => profile._id)));

  async function entry(about: VisitSource, erasing: ReadonlySet<Id<'customers'>>): Promise<DayEntry | null> {
    if (about.customerId && erasing.has(about.customerId)) return null;
    // Linked to an erased record: a row without a customer, so a new one can be linked from it.
    const erased = about.customerId && (await profiles(about.customerId))[0]?.erasedAt !== undefined;
    const source: VisitSource = erased ? { ...about, customerId: undefined } : about;
    const attendee = source.customerId;
    const appointment = source.kind === 'appointment' ? source.appointment : null;
    const booking = source.kind === 'stay' ? source.booking : null;
    const stored = appointment ? byAppointment.get(appointment._id) : byStay.get(booking!._id);
    // A visit still running after midnight has its record under yesterday.
    const late = appointment !== null && source.date !== day.date;
    // An unpaid online stay names whoever has the phone its guest typed, and anyone can type someone else's.
    // Unless something else today opens that customer, the row says only what was typed.
    const unconfirmed = booking !== null && attendee !== undefined && !can('openAll') && !stayOpensCustomer(booking, day.date)
      && !await hasVisitToday(ctx, (await profiles(attendee)).map(profile => profile._id));
    const [kept, record, booked, person, villa, facts] = await Promise.all([
      attendee && !unconfirmed ? profiles(attendee).then(rows => rows[0] ?? null) : null,
      late ? readVisit(ctx, source) : stored ? stillFits(ctx, stored, source).then(fits => fits ? stored : null) : null,
      appointment ? service(appointment.serviceId) : null,
      appointment ? staff(appointment.staffId) : null,
      booking ? property(booking.propertyId) : null,
      factsOf(ctx, unconfirmed ? { ...source, customerId: undefined } as VisitSource : source),
    ]);
    const serviceRef = appointment ? { _id: appointment.serviceId, name: booked?.name ?? appointment.serviceNameSnapshot ?? 'Service' } : null;
    const activity: ActivityConfig = record ? activityByKey(activities, record.activityKey)
      : serviceRef ? activityForService(activities, serviceRef) : activityByKey(activities, STAY_ACTIVITY);
    // As on the page: no ride booked, no airport car step to get past.
    const noRide = booking !== null && !(await stayRides(ctx, booking._id)).length;
    const steps = stepsFor(activity, serviceRef).filter(step => (step.kind !== 'pay' || can('money')) && !(noRide && step.id === 'car'));
    const recorded = record?.steps ?? [];
    const current = currentStep(steps, facts, recorded);
    const states = stepStates(steps, facts, recorded);
    // Warnings are read only when they would show: the count with `care`, or a hold on the treatment to start.
    const holdCounts = appointment !== null && current?.kind === 'run' && can('treat');
    const open = kept && (can('care') || holdCounts) ? await warningsOf(kept._id) : null;
    let held = false;
    if (holdCounts && open) {
      const days = [day.date, source.date];
      const runs = open.more ? await ruleRuns(ctx, (await profiles(kept!._id)).map(profile => profile._id), 'hold', days)
        : open.warnings.some(row => row.rule === 'hold' && days.some(date => warningActive(row, date)));
      held = runs && !startsDuringHold(activities, activity.key, appointment.serviceId, !!appointment.addOns?.length);
    }
    const own = new Set(steps.filter(isOwnStep).map(step => step.id));
    const me = self !== null && appointment?.staffId === self._id;
    const group: DayGroup = appointment
      ? facts.status === 'in_service' ? 'inProgress' : facts.status === 'arrived' ? 'here' : facts.status === 'booked' ? 'coming' : current ? 'inProgress' : 'finished'
      : booking!.stayStatus === undefined ? 'coming' : booking!.stayStatus === 'checked_out' || !current ? 'finished' : 'inProgress';
    const row: DayRow = {
      visit: visitKey(appointment ? { kind: 'appointment', appointmentId: appointment._id } : { kind: 'stay', bookingId: booking!._id, date: source.date }),
      kind: source.kind,
      revision: (appointment ? appointment.revision : booking!.revision) ?? 0,
      customerId: kept?._id ?? null,
      name: kept?.name ?? (appointment ? appointment.guestName : booking!.guestName),
      group,
      activityKey: activity.key, activityName: activity.name,
      what: appointment ? serviceRef!.name : `Stay, ${booking!.nights} ${booking!.nights === 1 ? 'night' : 'nights'}`,
      start: appointment?.start ?? null,
      withName: appointment ? person?.name ?? appointment.staffNameSnapshot ?? null : null,
      place: villa?.name ?? null,
      step: current ? { id: current.id, label: current.label, need: current.need } : null,
      stepsDone: states.filter(({ state }) => state === 'done' || state === 'skipped').length,
      stepsCount: states.length,
      myTurn: isMyTurn(current, actor.permissions, held) && (await stepTurn(ctx, actor, current!, booking?.propertyId)).mine,
      yours: me,
      ...(unconfirmed ? { unconfirmed } : {}),
      ...(can('care') && !unconfirmed ? { warnings: open ? open.warnings.filter(item => warningActive(item, day.date)).length : 0 } : {}),
      ...(can('money') ? { toPay: !facts.paid } : {}),
    };
    return { row, status: facts.status, stepKind: current?.kind ?? null, othersWorking: recorded.some(step => own.has(step.id) && step.by !== actor.email) };
  }

  return {
    selfId: self?._id,
    appointments: async (rows: readonly Doc<'appointments'>[]) => {
      const erasing = await erasingProfiles(ctx, rows.map(row => row.attendeeId));
      return compact(await Promise.all(rows.filter(row => appointmentToday(row, day)).map(row => entry(appointmentSource(row), erasing))));
    },
    stays: async (rows: readonly Doc<'bookings'>[]) => {
      const erasing = await erasingProfiles(ctx, rows.map(row => row.customerId));
      return compact(await Promise.all(rows.map(booking => entry({ kind: 'stay', booking, date: day.date, customerId: booking.customerId }, erasing))));
    },
  };
}

const compact = (entries: (DayEntry | null)[]) => entries.filter(item => item !== null);

/**
 * The next one this person can help: it is their turn, nobody is treating them, and no colleague has
 * begun their visit. A finished treatment is only offered for the desk's steps, or to whoever gave it.
 */
export function nextEntry(entries: readonly DayEntry[], after: string | undefined): DayEntry | null {
  const order: Record<DayGroup, number> = { inProgress: 1, here: 0, coming: 2, finished: 3 };
  return entries
    .filter(({ row, status, stepKind, othersWorking }) => row.myTurn && row.visit !== after && row.group !== 'finished' && status !== 'in_service'
      && (row.yours || !othersWorking)
      && (status !== 'completed' || row.yours || stepKind === 'pay' || stepKind === 'key' || stepKind === 'register'))
    .sort((a, b) => Number(b.row.yours) - Number(a.row.yours) || order[a.row.group] - order[b.row.group]
      || (a.row.start ?? Number.MAX_SAFE_INTEGER) - (b.row.start ?? Number.MAX_SAFE_INTEGER) || a.row.name.localeCompare(b.row.name))[0] ?? null;
}
