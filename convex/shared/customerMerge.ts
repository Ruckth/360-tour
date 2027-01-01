/**
 * What a merge hands over to the kept customer, in the order its batches run (pos/private/customerModel.ts
 * walks this list). The review window draws the same list, so it can't promise anything else. Names,
 * contact details and notes are not on it: both profiles keep their own.
 */
export const MERGE_MOVES = ['orders', 'stays', 'followUps', 'consent', 'credit', 'memberships', 'tags'] as const;
export type MergeMove = (typeof MERGE_MOVES)[number];

/** Plain words for a customer merge whose last batch stopped without moving anything. */
export function mergeStoppedMessage(stopped: 'kept_archived' | 'identities_changed') {
	return stopped === 'kept_archived'
		? 'Merge stopped: the kept customer is archived. Restore it, then Resume merge.'
		: 'Merge stopped: one of the profiles changed. Contact an administrator before resuming.';
}
