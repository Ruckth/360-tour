import { requireCustomerPermission, type CustomerCtx } from '../../auth/model';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { appointmentIntake, changeAppointmentStatus, missingBeforeServiceAnswers, saveBeforeServiceAnswersRecord } from '../../services/model';
import { appointmentRevision } from '../../shared/appointmentWindow';
import { resortDayRange } from '../../shared/time';
import type { IntakeAnswers } from '../../shared/intakeRules';
import { refuse } from '../../shared/refuse';
import { stepsFor } from '../../shared/visitActivities';
import { isOwnStep, type MissingForm } from '../../shared/visitSteps';
import type { Seen, UnreadAnswer } from '../validators';
import { keepBookingChoices } from './care';
import { appointmentToday } from './customerSubject';
import { lateUnread, recordStart, startCheck, UNREAD, visitGate } from './gate';
import { ensureVisit, isRepeat, operationOf, requireVisitWrite, saveVisit, STALE_VISIT, visitState, type VisitSource } from './visits';

/**
 * The page's own writes (visits/visit). Everything that can refuse is checked before the first write
 * that stays: a start that is not allowed answers `blocked` and saves nothing.
 */

export type ChangeArgs = { visit: string; seen: Seen; operationKey: string };
type StatusArgs = ChangeArgs & { expectedAppointmentRevision: number };

function appointmentOf(source: VisitSource): Doc<'appointments'> {
  if (source.kind !== 'appointment') refuse('refused', 'This is a stay. Check the guest in with the key step.');
  return source.appointment;
}

/** The page changes today's visits only; a booking of another day is changed in the calendar, as before. */
function requireToday(appointment: Doc<'appointments'>) {
  if (!appointmentToday(appointment, resortDayRange())) refuse('refused', 'This booking isn’t for today. Open it in the calendar to change it.');
}

const revisionNow = async (ctx: MutationCtx, id: Id<'appointments'>) => appointmentRevision((await ctx.db.get(id))!);

/** Arrived or finished: the status changes, and the visit keeps the operation so a retry answers with it. */
export async function moveVisit(ctx: MutationCtx & CustomerCtx, key: 'book' | 'treat', to: 'arrived' | 'completed', args: StatusArgs) {
  const { actor, source, visit } = await requireVisitWrite(ctx, key, args);
  const appointment = appointmentOf(source);
  const operation = await operationOf(to, actor.email, args);
  if (isRepeat(visit, operation)) return { revision: visit!.revision, appointmentRevision: appointmentRevision(appointment) };
  if (to === 'arrived') requireToday(appointment);
  // A finish follows a running treatment; marking someone who never started as finished is the calendar's correction.
  if (to === 'completed' && appointment.status !== 'in_service') refuse('refused', 'This treatment isn’t running. Start it first.');
  const stop = await visitGate(ctx, appointment, to);
  const gate = stop.kind === 'blocked' && stop.code === 'new_warning' ? { ...stop, message: `${UNREAD} Read it, then finish.` } : stop;
  const record = await ensureVisit(ctx, source, actor.email, args.seen);
  await changeAppointmentStatus(ctx, appointment._id, { mode: 'forward', to, actor: actor.email, expectedRevision: args.expectedAppointmentRevision, gate });
  const saved = await saveVisit(ctx, record, operation);
  return { revision: saved.revision, appointmentRevision: await revisionNow(ctx, appointment._id) };
}

type StartArgs = StatusArgs & {
  startWithout?: string[];
  startAnyway?: number;
  read?: Id<'visitFormAnswers'>[];
  beforeService?: { expectedRevision: number; answers: IntakeAnswers };
};

export async function startVisit(ctx: MutationCtx & CustomerCtx, args: StartArgs) {
  const { actor, source, visit } = await requireVisitWrite(ctx, 'treat', args);
  const appointment = appointmentOf(source);
  const operation = await operationOf('start', actor.email, args);
  if (isRepeat(visit, operation)) return { kind: 'started' as const, revision: visit!.revision, appointmentRevision: appointmentRevision(appointment) };
  requireToday(appointment);
  if ((visit?.revision ?? 0) !== args.seen.revision) refuse('visit_changed', STALE_VISIT);
  const forms = actor.permissions.includes('forms');
  const check = await startCheck(ctx, appointment);
  // Without `forms` the page has no names or keys, only how many it said were missing.
  const accepted = !forms && args.startAnyway === check.missing.length ? check.missing.map(form => form.key) : args.startWithout ?? [];
  const gate = await visitGate(ctx, appointment, 'in_service', { accepted, read: args.read });
  const open: MissingForm[] = forms ? check.missing.filter(form => !accepted.includes(form.key)) : [];
  if (gate.kind === 'blocked') {
    const message = gate.code === 'missing_forms' && !forms
      ? `${check.missing.length === 1 ? 'A form is' : `${check.missing.length} forms are`} not filled in.`
      : gate.code === 'new_warning' ? `${UNREAD} Read it, then start.` : gate.message;
    return { kind: 'blocked' as const, code: gate.code, message, missing: open };
  }
  if (await beforeServiceMissing(ctx, appointment, args.beforeService?.answers)) {
    return { kind: 'blocked' as const, code: 'before_service', message: 'Answer the questions before the service first.', missing: [] };
  }
  const before = args.beforeService && (await appointmentIntake(ctx, appointment))?.beforeServiceAnswers;
  if (args.beforeService) await saveBeforeServiceAnswersRecord(ctx, { appointmentId: appointment._id, ...args.beforeService });
  await changeAppointmentStatus(ctx, appointment._id, { mode: 'forward', to: 'in_service', actor: actor.email, expectedRevision: args.expectedAppointmentRevision, gate });
  const record = await recordStart(ctx, appointment, { missing: check.missing.map(form => form.key), by: actor.email });
  if (args.beforeService && record) await keepBookingChoices(ctx, appointment, { before: before ?? {}, by: actor.email, operationKey: args.operationKey, record });
  // The gate let only read answers through: they are read now, by this person.
  const saved = record && await saveVisit(ctx, record, operation, check.unread.length ? {
    unread: undefined, startedWith: readBy(check.unread, actor.email),
  } : {});
  return { kind: 'started' as const, revision: saved?.revision ?? args.seen.revision, appointmentRevision: await revisionNow(ctx, appointment._id) };
}

/** Whoever treats has now read the Yes answers from before the start that nobody had read: who and when are kept, and it can be finished. */
export async function confirmRead(ctx: MutationCtx & CustomerCtx, args: ChangeArgs & { read: Id<'visitFormAnswers'>[] }) {
  const { actor, source, visit } = await requireVisitWrite(ctx, 'treat', args);
  const operation = await operationOf('read', actor.email, args);
  if (isRepeat(visit, operation)) return { revision: visit!.revision };
  const appointment = appointmentOf(source);
  if (appointment.status !== 'in_service') refuse('refused', 'This treatment isn’t running. The warning is read when it starts.');
  const late = await lateUnread(ctx, appointment);
  if (late.some(entry => !args.read.includes(entry.answerId))) refuse('new_warning', `${UNREAD} Check again.`);
  const record = await ensureVisit(ctx, source, actor.email, args.seen);
  if (!late.length) return { revision: record.revision };
  const left = (record.unread ?? []).filter(entry => entry.whileRunning);
  const saved = await saveVisit(ctx, record, operation, { unread: left.length ? left : undefined, readLate: [...record.readLate ?? [], readBy(late, actor.email)] });
  return { revision: saved.revision };
}

const readBy = (entries: readonly UnreadAnswer[], by: string) =>
  ({ warningIds: entries.map(entry => entry.warningId), answerIds: [...new Set(entries.map(entry => entry.answerId))], by, at: Date.now() });

/** Whether a required before-service question of the booking stays unanswered, counting the answers sent now. */
async function beforeServiceMissing(ctx: MutationCtx, appointment: Doc<'appointments'>, sent: IntakeAnswers | undefined) {
  if (!appointment.intakeRevision) return false;
  const row = await appointmentIntake(ctx, appointment);
  return !!row && missingBeforeServiceAnswers(row.snapshot.fields, sent ?? row.beforeServiceAnswers ?? {}).length > 0;
}

/** Ticks, skips or (`null`) reopens one of the page's own steps. */
export async function changeStep(ctx: MutationCtx & CustomerCtx, args: ChangeArgs & { stepId: string }, state: 'done' | 'skipped' | null) {
  const { actor, source, visit } = await requireVisitWrite(ctx, 'any', args);
  const { activity, service } = await visitState(ctx, source);
  const step = stepsFor(activity, service).find(item => item.id === args.stepId);
  if (!step || !isOwnStep(step)) refuse('refused', 'This step follows the appointment or the bill, so it can’t be changed here.');
  await requireCustomerPermission(ctx, step.need);
  const operation = await operationOf(`step ${state}`, actor.email, args);
  if (isRepeat(visit, operation)) return { revision: visit!.revision };
  // A form, note or body map is done by saving it, never by a tick.
  if (state === 'done' && step.kind !== 'tick' && step.kind !== 'photo') refuse('refused', 'Save it to finish this step.');
  const record = await ensureVisit(ctx, source, actor.email, args.seen);
  const others = record.steps.filter(item => item.id !== step.id);
  const saved = await saveVisit(ctx, record, operation, {
    steps: state ? [...others, { id: step.id, state, by: actor.email, at: Date.now() }] : others,
  });
  return { revision: saved.revision };
}
