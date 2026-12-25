import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { customerFeatureOn } from '../../auth/model';
import { customerIdSet } from '../../pos/model';
import { recordAppointmentChange } from '../../services/model';
import { resortTodayIso } from '../../shared/time';
import { visitStarted } from '../../shared/visitSteps';
import { recordStart, ruleRuns, startCheck } from './gate';
import { appointmentSource } from './visits';

/** A doctor's rule of the person a visit was just linked to. Says what to do, never why. */
export type LinkedRule = 'hold' | 'gentle' | null;

/** What someone is told: the rule itself with `care`, else only that the doctor has one. */
export const toldRule = (rule: LinkedRule, care: boolean) => rule && !care ? 'doctor' as const : rule;

/** Visit records of one appointment, and changes of it, looked at for its real start. */
const ROWS = 50;

export type RealStart = { startedAt?: number; startedBy?: string };

/**
 * Call before the link is changed: the real start time and who started, which the new person's record
 * keeps. Read from the records themselves, also one that no longer fits the appointment (the link was
 * removed, and something was saved since), and also once the visit is finished.
 */
export async function relinkState(ctx: MutationCtx, appointment: Doc<'appointments'> | null): Promise<RealStart> {
  if (!appointment || !customerFeatureOn('visit')) return {};
  const rows = (await ctx.db.query('visits').withIndex('by_appointmentId_and_supersededAt', q => q.eq('appointmentId', appointment._id)).take(ROWS))
    .filter(row => row.startedAt !== undefined);
  const row = rows.find(item => item.supersededAt === undefined) ?? rows.sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!row) return {};
  // The record names who started only when forms were missing; the appointment's history always does.
  const changes = row.startedWithout ? [] : await ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'appointment').eq('entityId', appointment._id)).order('desc').take(ROWS);
  const startedBy = row.startedWithout?.by ?? changes.find(change => (change.after as { status?: string } | undefined)?.status === 'in_service')?.actor;
  return { startedAt: row.startedAt, ...(startedBy ? { startedBy } : {}) };
}

/**
 * Call after a customer was linked to an appointment, in the same mutation. Checks the new person's
 * doctor's rule. A treatment already begun keeps its start on their record, with what was missing for
 * them; a hold doesn't undo it, but the history says it was recorded against a rule.
 */
export async function afterRelink(ctx: MutationCtx, appointmentId: Id<'appointments'>, before: RealStart, by: string): Promise<LinkedRule> {
  if (!customerFeatureOn('visit')) return null;
  const appointment = await ctx.db.get(appointmentId);
  if (!appointment?.attendeeId || appointment.status === 'cancelled' || appointment.status === 'no_show') return null;
  const customerIds = await customerIdSet(ctx, appointment.attendeeId);
  const check = await startCheck(ctx, appointment);
  const gentle = await ruleRuns(ctx, customerIds, 'gentle', [resortTodayIso(), appointmentSource(appointment).date]);
  if (visitStarted(appointment.status)) {
    await recordStart(ctx, appointment, {
      missing: check.missing.map(form => form.key), by: before.startedBy ?? by,
      at: before.startedAt ?? Math.min(appointment.start, Date.now()), startedAt: before.startedAt,
    });
    // Not which rule: everyone who reads history would learn of a doctor's hold.
    if (check.held) {
      await recordAppointmentChange(ctx, appointment, {}, { actor: by, kind: 'details', details: [{ field: 'warning', from: null, to: 'Recorded against a rule of the visit page' }] });
    }
  }
  return check.held ? 'hold' : gentle ? 'gentle' : null;
}
