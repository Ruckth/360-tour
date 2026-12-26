import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { CustomerActor } from '../../auth/model';
import { readOnce } from '../../lib/readBudget';
import { customerIdSet, reachReader } from '../../pos/model';
import { customerFeatureOn } from '../../auth/model';
import { appointmentIntake, opensQuestion } from '../../services/model';
import { isBodyZone, sortSpots, type BodySpot } from '../../shared/bodyMap';
import type { IntakeAnswers } from '../../shared/intakeRules';
import { pressureAllowed, tooFirm } from '../../shared/massagePressure';
import { refuse } from '../../shared/refuse';
import { DAY_MS, resortDayRange, resortMidnight, resortTodayIso } from '../../shared/time';
import { activityForService, type ActivityConfig, type FormQuestion } from '../../shared/visitActivities';
import { visitKey } from '../../shared/visitKey';
import { activityForms, visitClosed } from '../../shared/visitSteps';
import type { pressure as pressureValidator } from '../validators';
import { gentleRuns } from './gate';
import { rowFeed, type RowFeed } from './rowFeeds';
import { readActivities, readForms, readFormVersion } from './settings';
import { staffNames } from './staffNames';
import { appointmentSource, asNewPerson, ensureVisit, readVisitSource, visitState, type VisitSubject } from './visits';

/** Body map, pressure and scent, and the note of a visit: reading them, and keeping what an edit replaces. */

export type Pressure = Infer<typeof pressureValidator>;

const SPOTS = 80;
const NOTE_LENGTH = 1000;
const QUICK = 12;
/** Rows of one profile read for the last visits, per source; far above what the page shows. */
const SCAN = 100;
export const HISTORY_LIMIT = 20;

/** A choice made by staff: trimmed, short, and nothing when empty. */
export function cleanText(value: string | undefined | null, length: number, what: string): string | undefined {
  const text = value?.trim();
  if (text && text.length > length) refuse('invalid_input', `Keep the ${what} under ${length + 1} letters.`);
  return text || undefined;
}

export function cleanSpots(spots: readonly BodySpot[]): BodySpot[] {
  const places = new Set(spots.map(spot => `${spot.side}:${spot.zone}`));
  if (spots.length > SPOTS || places.size !== spots.length || spots.some(spot => !isBodyZone(spot.side, spot.zone))) {
    refuse('invalid_input', 'Mark the body map again.');
  }
  return sortSpots(spots);
}

export function cleanNote(text: string, quick: readonly string[]) {
  const words = cleanText(text, NOTE_LENGTH, 'note') ?? '';
  const chips = [...new Set(quick.map(item => cleanText(item, 80, 'quick note')).flatMap(item => item ? [item] : []))];
  if (chips.length > QUICK) refuse('invalid_input', `Pick at most ${QUICK} quick notes.`);
  if (!words && !chips.length) refuse('invalid_input', 'Tap a quick note or write something.');
  return { text: words, quick: chips };
}

export const bodyMapOf = (ctx: QueryCtx, visitId: Id<'visits'>) => ctx.db.query('bodyMaps').withIndex('by_visitId', q => q.eq('visitId', visitId)).unique();
export const careNoteOf = (ctx: QueryCtx, visitId: Id<'visits'>) => ctx.db.query('careNotes').withIndex('by_visitId', q => q.eq('visitId', visitId)).unique();

type Before = Doc<'visitCareEdits'>['before'];
/** What a row said before this edit, with who had written it. Nothing is kept for an edit that changes nothing. */
export async function keepBefore(ctx: MutationCtx, row: Doc<'bodyMaps'> | Doc<'careNotes'>, before: Before, after: Before, by: string) {
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  await ctx.db.insert('visitCareEdits', { customerId: row.customerId, visitId: row.visitId, by: row.by, at: row.at, before, replacedBy: by, replacedAt: Date.now() });
  return true;
}

export const mapBefore = ({ spots, pressure, scent, note }: Pick<Doc<'bodyMaps'>, 'spots' | 'pressure' | 'scent' | 'note'>): Before =>
  ({ kind: 'map', spots, ...(pressure ? { pressure } : {}), ...(scent ? { scent } : {}), ...(note ? { note } : {}) });

/** A choice from a form or a booking as the map keeps it; "Discuss on arrival" and the like are no choice. */
function pressureOf(value: unknown): Pressure | null {
  const choice = typeof value === 'string' ? value.toLowerCase() : '';
  return choice === 'gentle' || choice === 'medium' || choice === 'firm' ? choice : null;
}

export type Asked = { key: 'pressure' | 'scent'; value: string; from: 'booking' | 'visit' };

/** Pressure and scent the customer already answered for this visit: in a form of it, else when booking. */
export async function askedChoices(ctx: QueryCtx, { actor, source, visit }: VisitSubject): Promise<Asked[]> {
  const found = new Map<Asked['key'], Asked>();
  const keep = (key: Asked['key'], value: unknown, from: Asked['from']) => {
    const choice = key === 'pressure' ? pressureOf(value) : typeof value === 'string' && !/^discuss/i.test(value) ? value : null;
    if (choice && !found.has(key)) found.set(key, { key, value: choice, from });
  };
  if (visit) {
    const answers = await ctx.db.query('visitFormAnswers').withIndex('by_visitId_and_formKey', q => q.eq('visitId', visit._id)).take(20);
    for (const row of answers.sort((a, b) => b.at - a.at)) {
      const asked = await readFormVersion(ctx, row.formKey, row.version);
      for (const key of ['pressure', 'scent'] as const) {
        const privacy = asked?.questions.find(question => question.key === key)?.sensitivity;
        if (privacy === 'plain' || privacy === 'care' && actor.permissions.includes('care')) keep(key, row.answers?.[key], 'visit');
      }
    }
  }
  if (source.kind === 'appointment') {
    const row = await appointmentIntake(ctx, source.appointment);
    for (const field of (row?.snapshot.fields ?? []).filter(opensQuestion(actor))) {
      if ((field.key !== 'pressure' && field.key !== 'scent') || !field.audience.includes('desk')) continue;
      keep(field.key, row!.beforeServiceAnswers?.[field.key] ?? row!.bookingAnswers?.[field.key], 'booking');
    }
  }
  return [...found.values()];
}

/**
 * The newest choice wins: pressure and scent answered in a form of this visit, or in its booking's questions,
 * are written into its body map, in the same write as the answers, keeping the version before. Only questions
 * everyone who treats may read: the map is shown to them. False: nothing changed.
 */
export async function keepAnsweredChoices(
  ctx: MutationCtx,
  { customerIds, visit, questions, answers, operationKey, by }: {
    /** customerIdSet: the kept profile first. */
    customerIds: readonly Id<'customers'>[]; visit: Doc<'visits'>; questions: readonly Pick<FormQuestion, 'key' | 'sensitivity'>[]; answers: Record<string, unknown>; operationKey: string; by: string;
  },
): Promise<boolean> {
  const plain = (key: string) => questions.some(question => question.key === key && question.sensitivity === 'plain') ? answers[key] : undefined;
  const pressure = pressureOf(plain('pressure')) ?? undefined, said = plain('scent');
  const scent = typeof said === 'string' && !/^discuss/i.test(said) ? cleanText(said, 40, 'scent') : undefined;
  if (!pressure && !scent) return false;
  const row = await bodyMapOf(ctx, visit._id);
  const written = { operationKey, operationContent: undefined, by, at: Date.now() };
  const choices = { ...(pressure ? { pressure } : {}), ...(scent ? { scent } : {}) };
  if (!row) {
    await ctx.db.insert('bodyMaps', { customerId: customerIds[0], visitId: visit._id, date: visit.date, spots: [], unmapped: true, ...choices, revision: 1, ...written });
    return true;
  }
  if (customerIds.includes(row.customerId) && await keepBefore(ctx, row, mapBefore(row), mapBefore({ ...row, ...choices }), by)) {
    await ctx.db.patch(row._id, { ...choices, revision: row.revision + 1, ...written });
    return true;
  }
  return false;
}

/**
 * Call after the before-service answers of a booking were saved, in the same mutation, with what counted before
 * (`before`): one pressure and one scent, so what was answered anew here replaces what the body map said, and
 * nothing firmer than a doctor's rule allows is saved. `record`: the visit's, when the caller has it and saves it
 * itself. Nothing while the visit page is off, or for a booking of nobody's or of someone erased.
 */
export async function keepBookingChoices(ctx: MutationCtx, { _id }: Pick<Doc<'appointments'>, '_id'>, { before, by, operationKey, record }: {
  before: IntakeAnswers; by: string; operationKey: string; record?: Doc<'visits'>;
}) {
  const appointment = customerFeatureOn('visit') ? await ctx.db.get(_id) : null;
  const source = appointment && await asNewPerson(ctx, appointmentSource(appointment));
  const row = appointment && source?.customerId ? await appointmentIntake(ctx, appointment) : null;
  if (!source?.customerId || !row) return;
  const questions = row.snapshot.fields.filter(field => (field.key === 'pressure' || field.key === 'scent') && field.visibility === 'standard' && field.audience.includes('desk'));
  const answers = Object.fromEntries(questions.flatMap(({ key }) => row.beforeServiceAnswers?.[key] === undefined ? [] : [[key, row.beforeServiceAnswers[key]]]));
  const customerIds = await customerIdSet(ctx, source.customerId);
  if (tooFirm(answers.pressure, true) && await gentleRuns(ctx, customerIds, source.date)) refuse('gentle_only', 'Gentle only today.');
  const anew = questions.filter(({ key }) => answers[key] !== undefined && answers[key] !== before[key]);
  if (!anew.length || !customerIds.length) return;
  const visit = record ?? await ensureVisit(ctx, source, by, 'no-page');
  const kept = await keepAnsweredChoices(ctx, { customerIds, visit, questions: anew.map(({ key }) => ({ key, sensitivity: 'plain' })), answers, operationKey, by });
  // A page that still shows the choice from before is told so by its next save.
  if (kept && !record) await ctx.db.patch(visit._id, { revision: visit.revision + 1, updatedAt: Date.now() });
}

/** The scents the activity's forms offer, else the built-in ones. */
export async function scentChoices(ctx: QueryCtx, subject: VisitSubject): Promise<string[]> {
  const [{ activity }, forms] = await Promise.all([visitState(ctx, subject.source), readForms(ctx)]);
  const choices = activityForms(forms, activity.key).flatMap(form => form.questions).find(question => question.key === 'scent')?.choices;
  return choices ?? ['Unscented', 'Lemongrass', 'Coconut'];
}

/** Gentle wins while the treatment is still to be done: a firmer choice made earlier reads as gentle. */
export const pressureNow = (stored: Pressure | undefined, gentle: boolean, done: boolean): Pressure | null =>
  stored ? done || pressureAllowed(stored, gentle) ? stored : 'gentle' : null;

// ---------------------------------------------------------------- last visits

type Entry = {
  visitId: Id<'visits'> | null; key: string; date: string; activityKey: string; what: string; at: number;
  staffId: Id<'staff'> | null; withSnapshot: string | null;
  map?: Doc<'bodyMaps'>; note?: Doc<'careNotes'>;
  /** The booking this entry stands for, when the record still fits it. */
  appointment?: Doc<'appointments'>;
};

/** What was written and booked on one resort day, of one profile. */
type DayRows = { appointments: Doc<'appointments'>[]; maps: Doc<'bodyMaps'>[]; notes: Doc<'careNotes'>[] };
/** An appointment listed also without anything written on it. */
const happened = ({ status }: Doc<'appointments'>) => status === 'completed' || status === 'in_service';

/** A stay visit still fits while its booking is the same person's, stands, and covers the day. */
async function stayFits(ctx: QueryCtx, visit: Doc<'visits'>, customerIds: readonly Id<'customers'>[]) {
  const booking = visit.bookingId ? await ctx.db.get(visit.bookingId) : null;
  return !!booking && booking.status !== 'cancelled' && booking.customerId !== undefined && customerIds.includes(booking.customerId)
    && visit.date >= booking.checkIn && visit.date <= booking.checkOut;
}

/**
 * The customer's visits that happened or have something written on them, newest first. A map or note
 * stays with the person it was written about: when its booking has moved on to another person, day or
 * service, it is listed by its own day and says nothing about the booking as it is now.
 */
export async function careHistory(
  ctx: QueryCtx, actor: CustomerActor, customerIds: readonly Id<'customers'>[],
  { activityKey, before, limit }: { activityKey?: string; before?: string; limit: number },
) {
  const care = actor.permissions.includes('care');
  const size = Math.min(Math.max(Math.floor(limit) || 1, 1), HISTORY_LIMIT);
  // Without `before`: everything up to the end of today.
  let cut = { at: resortDayRange().end, date: resortTodayIso() };
  if (before !== undefined) {
    const source = await readVisitSource(ctx, before);
    if (!source?.customerId || !customerIds.includes(source.customerId)) refuse('invalid_input', 'Open the visit again.');
    cut = { at: source.kind === 'appointment' ? source.appointment.start : resortMidnight(source.date), date: source.date };
  }
  // A row at a time, a resort day at a time, newest first: it stops as soon as the list is full.
  const [activities, feeds] = await Promise.all([readActivities(ctx), Promise.all(customerIds.map(async id => {
    const [appointments, maps, notes] = await Promise.all([
      rowFeed(ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', id).lt('start', cut.at)).order('desc'), SCAN),
      rowFeed(ctx.db.query('bodyMaps').withIndex('by_customerId_and_date', q => q.eq('customerId', id).lte('date', cut.date)).order('desc'), SCAN),
      rowFeed(ctx.db.query('careNotes').withIndex('by_customerId_and_date', q => q.eq('customerId', id).lte('date', cut.date)).order('desc'), SCAN),
    ]);
    return { appointments, maps, notes };
  }))]);
  // A range that reached its cap says nothing about what is older than its last row, so nothing older is answered.
  let horizon = 0;
  const startDay = (row: Doc<'appointments'>) => resortTodayIso(row.start);
  const written = (row: Doc<'bodyMaps'> | Doc<'careNotes'>) => row.date;
  async function takeDay<T>(feed: RowFeed<T>, dayOf: (row: T) => string, day: string, pastIt: (row: T) => number) {
    const rows: T[] = [];
    while (feed.next && dayOf(feed.next) === day) {
      const { row, last } = await feed.take();
      rows.push(row);
      if (last) horizon = Math.max(horizon, pastIt(row));
    }
    return rows;
  }

  const serviceOf = readOnce((id: Id<'services'>) => ctx.db.get(id));
  const serviceName = async (appointment: Doc<'appointments'>) =>
    (await serviceOf(appointment.serviceId))?.name ?? appointment.serviceNameSnapshot ?? 'Service';
  const named = (key: string, list: readonly ActivityConfig[]) => list.find(item => item.key === key)?.name ?? 'Visit';

  /** The entries of one resort day, from the rows written and booked for it. */
  async function entriesOf(read: DayRows[]) {
    const entries = new Map<string, Entry>();
    /** Appointments a record still fits, so they are not listed a second time. */
    const recorded = new Set<Id<'appointments'>>();
    const rows = read.flatMap(({ maps, notes }) => [...maps, ...notes]);
    const records = await Promise.all([...new Set(rows.map(row => row.visitId))].map(async visitId => {
      const visit = await ctx.db.get(visitId);
      const appointment = visit?.appointmentId ? await ctx.db.get(visit.appointmentId) : null;
      return { visitId, visit, appointment };
    }));
    // Their services in one go: what each is called is asked for below.
    const booked = read.flatMap(({ appointments }) => appointments);
    await Promise.all([...records.flatMap(({ appointment }) => appointment ? [appointment] : []), ...booked.filter(happened)].map(({ serviceId }) => serviceOf(serviceId)));
    for (const { visitId, visit, appointment } of records) {
      if (!visit) continue;
      const fits = !!appointment && visit.supersededAt === undefined && appointment.attendeeId !== undefined && customerIds.includes(appointment.attendeeId)
        && resortTodayIso(appointment.start) === visit.date && appointment.serviceId === visit.serviceId;
      if (fits) {
        recorded.add(appointment._id);
        // Cancelled or missed: it did not happen.
        if (visitClosed(appointment.status)) continue;
      } else if (visit.startedAt === undefined && !(visit.supersededAt === undefined && await stayFits(ctx, visit, customerIds))) {
        // Written for a booking that moved on before anything began: it did not happen.
        continue;
      }
      const key = visitKey(visit.appointmentId ? { kind: 'appointment', appointmentId: visit.appointmentId } : { kind: 'stay', bookingId: visit.bookingId!, date: visit.date });
      entries.set(visitId, {
        visitId, key, date: visit.date, activityKey: visit.activityKey,
        what: fits ? await serviceName(appointment) : named(visit.activityKey, activities),
        at: fits ? appointment.start : resortMidnight(visit.date),
        staffId: fits ? appointment.staffId : null, withSnapshot: fits ? appointment.staffNameSnapshot ?? null : null,
        ...(fits ? { appointment } : {}),
      });
    }
    for (const { maps, notes } of read) {
      for (const map of maps) { const entry = entries.get(map.visitId); if (entry) entry.map = map; }
      for (const note of notes) { const entry = entries.get(note.visitId); if (entry) entry.note = note; }
    }
    for (const appointment of booked) {
      if (recorded.has(appointment._id) || !happened(appointment)) continue;
      const what = await serviceName(appointment);
      entries.set(appointment._id, {
        visitId: null, key: visitKey({ kind: 'appointment', appointmentId: appointment._id }), date: resortTodayIso(appointment.start),
        activityKey: activityForService(activities, { _id: appointment.serviceId, name: what }).key, what, at: appointment.start,
        staffId: appointment.staffId, withSnapshot: appointment.staffNameSnapshot ?? null, appointment,
      });
    }
    return [...entries.values()];
  }

  /** The next resort day anything was booked or written on, taken from every feed; null past the horizon or the last row. */
  async function nextDay(): Promise<{ read: DayRows[]; horizon: number } | null> {
    let day = '';
    for (const { appointments, maps, notes } of feeds) {
      for (const next of [appointments.next && startDay(appointments.next), maps.next?.date, notes.next?.date]) {
        if (next && next > day) day = next;
      }
    }
    if (!day) return null;
    const read: DayRows[] = [];
    for (const feed of feeds) {
      read.push({
        appointments: await takeDay(feed.appointments, startDay, day, row => row.start),
        maps: await takeDay(feed.maps, written, day, row => resortMidnight(row.date) + DAY_MS),
        notes: await takeDay(feed.notes, written, day, row => resortMidnight(row.date) + DAY_MS),
      });
    }
    return resortMidnight(day) + DAY_MS <= horizon ? null : { read, horizon };
  }

  const all: Entry[] = [];
  // One more than the page shows, to say whether there are more.
  for (let over = false; !over && all.length <= size;) {
    // Days that may be needed for that are looked up together: a visit or an appointment gives at most one entry, so
    // none is read that wouldn't be, one day after another.
    const days: { read: DayRows[]; horizon: number }[] = [];
    for (let most = all.length; most <= size;) {
      const next = await nextDay();
      if (!next) { over = true; break; }
      days.push(next);
      most += new Set(next.read.flatMap(({ maps, notes }) => [...maps, ...notes].map(row => row.visitId))).size + next.read.flatMap(({ appointments }) => appointments).filter(happened).length;
    }
    const found = await Promise.all(days.map(({ read }) => entriesOf(read)));
    for (const [index, entries] of found.entries()) {
      const from = days[index].horizon;
      all.push(...entries
        // Listed for its note alone: only for who may read the note.
        .filter(entry => (care || entry.map || entry.appointment) && entry.at < cut.at && entry.at >= from && (activityKey === undefined || entry.activityKey === activityKey))
        .sort((a, b) => b.at - a.at));
    }
  }
  await Promise.all(feeds.flatMap(({ appointments, maps, notes }) => [appointments.close(), maps.close(), notes.close()]));

  const maps = care || actor.permissions.includes('treat');
  const name = staffNames(ctx);
  const staffOf = readOnce((id: Id<'staff'>) => ctx.db.get(id));
  // The booking's own note follows the rule for booking notes: with a list, `book` and reach.
  const reach = reachReader(ctx, actor);
  const bookingNote = async (appointment: Doc<'appointments'> | undefined) =>
    care && appointment?.notes && appointment.start <= Date.now() && await reach.guestContact(appointment) ? appointment.notes : undefined;
  return {
    // Booking notes need more than `care` from someone with a list: said by the person, never by what is there.
    everyNote: care && (!actor.customerAccess || actor.permissions.includes('book')),
    more: horizon > 0 || all.length > size,
    visits: await Promise.all(all.slice(0, size).map(async ({ visitId, key, date, activityKey: activity, what, staffId, withSnapshot, map, note, appointment }) => {
      const booking = await bookingNote(appointment);
      return {
      visitId, key, date, activityKey: activity, what,
      ...(booking ? { booking } : {}),
      withName: staffId ? (await staffOf(staffId))?.name ?? withSnapshot : null,
      ...(maps && map ? { map: { spots: map.spots, mapped: !map.unmapped, pressure: map.pressure ?? null, scent: map.scent ?? null, note: map.note ?? null } } : {}),
      ...(care && note ? { note: { text: note.text, quick: note.quick, by: await name(note.by), at: note.at } } : {}),
      };
    })),
  };
}
