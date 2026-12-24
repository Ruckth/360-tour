import type { Infer } from 'convex/values';
import type { appointmentAudit } from '../shared/appointmentAudit';
import type { RecordOrigin } from '../shared/staffTasks';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { refuse } from '../shared/refuse';

/** Call only with explicitly selected non-secret business fields, in the owning transaction. */
export async function appendRecordHistory(ctx: MutationCtx, event: {
 entityType: string; entityId: string; actor: string; kind: string;
 appointmentAudit?: Infer<typeof appointmentAudit>;
 effectiveAt?: number; reason?: string; before?: unknown; after?: unknown;
 /** The front door the change came through, e.g. { via: 'askAi', changeId }. */
 origin?: RecordOrigin;
}) {
 const recordedAt = Date.now();
 const effectiveAt = event.effectiveAt ?? recordedAt;
 if (!Number.isFinite(effectiveAt)) refuse('refused', 'Invalid effective time');
 return await ctx.db.insert('recordChanges', { ...event, recordedAt, effectiveAt, ...(event.appointmentAudit ? { appointmentId: event.appointmentAudit.appointmentId, at: event.appointmentAudit.at } : {}) });
}

/** Latest recorded configuration at or before the business event. */
export function recordAt(ctx: Pick<QueryCtx, 'db'>, entityType: string, entityId: string, at: number) {
 return ctx.db.query('recordChanges')
  .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', entityType).eq('entityId', entityId).lte('recordedAt', at))
  .order('desc').first();
}

/** The first actor for an event, in insertion order, regardless of subsequent edits. */
export async function firstRecordActor(ctx: QueryCtx, entityType: string, entityId: string, kind: string) {
  const row = await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_kind', q =>
    q.eq('entityType', entityType).eq('entityId', entityId).eq('kind', kind)).first();
  return row?.actor;
}
