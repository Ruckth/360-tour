import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { refuse } from '../../shared/refuse';
import { createTimeOff, deleteTimeOff, timeOffSnapshot } from './administration';
import { bookingsWhileAway } from './cover';

/** What a save did to somebody's time off, kept with it (appointmentSaves) for a retry and for Undo. */
export type TimeOffChange = NonNullable<Doc<'appointmentSaves'>['timeOff']>[number];
type Times = NonNullable<TimeOffChange['was']>;

const CHANGED = 'Can’t undo: this time off was changed since.';
export const timesOf = ({ start, end, label }: Times): Times => ({ start, end, label });

/** Who is booked in this time and would need cover for it. */
export async function bookedInside(ctx: MutationCtx, staffId: Id<'staff'>, off: Times): Promise<Id<'appointments'>[]> {
	return (await bookingsWhileAway(ctx, staffId, [off], Date.now())).map(visit => visit._id);
}

/** What `addTimeOff` and `updateTimeOff` answer: who is off, and their bookings that need somebody else now. No `timeOffId`: left out because of those. */
export async function addedTimeOff(ctx: MutationCtx, changes: readonly (Pick<TimeOffChange, 'staffId' | 'now'> & Partial<Pick<TimeOffChange, 'timeOffId'>>)[]) {
	return await Promise.all(changes.map(async ({ timeOffId, staffId, now }) => ({
		staffId, name: (await ctx.db.get(staffId))?.name ?? '', timeOffId,
		conflicts: now ? (await bookingsWhileAway(ctx, staffId, [now], Date.now())).map(({ _id, start }) => ({ appointmentId: _id, start })) : [],
	})));
}

/** Puts time off back as it was: refused when it was changed since, or when somebody new is booked in time that would be off again. */
export async function undoTimeOff(ctx: MutationCtx, changes: readonly TimeOffChange[], actor: string): Promise<void> {
	for (const { timeOffId, staffId, was, now, inside } of changes) {
		const row = await ctx.db.get(timeOffId), person = await ctx.db.get(staffId);
		if (now ? !row || row.start !== now.start || row.end !== now.end || row.label !== now.label : row) refuse('refused', CHANGED);
		if (!person) refuse('refused', CHANGED);
		if (was && (await bookedInside(ctx, staffId, was)).some(id => !inside?.includes(id))) refuse('refused', `Can’t undo: ${person.name} has a new booking in that time.`);
		if (!was) await deleteTimeOff(ctx, actor, row!);
		else if (!row) await createTimeOff(ctx, actor, person, was);
		else {
			await ctx.db.patch(row._id, was);
			await appendRecordHistory(ctx, { entityType: 'timeOff', entityId: row._id, actor, kind: 'updated', effectiveAt: was.start, reason: 'Undo', before: timeOffSnapshot(row), after: { staffId, ...was } });
		}
	}
}
