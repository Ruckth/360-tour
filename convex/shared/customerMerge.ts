/** Plain words for a customer merge whose last batch stopped without moving anything. */
export function mergeStoppedMessage(stopped: 'kept_archived' | 'identities_changed') {
	return stopped === 'kept_archived'
		? 'Merge stopped: the kept customer is archived. Restore it, then Resume merge.'
		: 'Merge stopped: one of the profiles changed. Contact an administrator before resuming.';
}
