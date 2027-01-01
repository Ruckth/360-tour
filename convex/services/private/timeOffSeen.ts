import { v, type Infer } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { refuse } from '../../shared/refuse';

/** The time off as the screen showed it; left out by callers that read it in the same step. */
export const timeOffSeen = v.optional(v.object({ start: v.number(), end: v.number(), label: v.string() }));

/** Refuses a change, or a removal whose Undo would put back older days, made over somebody else's. */
export function assertTimeOffAsSeen(row: Doc<'staffTimeOff'>, seen: Infer<typeof timeOffSeen>) {
	if (seen && (row.start !== seen.start || row.end !== seen.end || row.label !== seen.label)) refuse('refused', 'This time off changed since you opened it. Review the latest details and try again.');
}
