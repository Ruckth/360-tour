import { classifyMetaError } from '../../../shared/metaErrors';

/**
 * Why a WhatsApp message did not arrive, as the few codes a try keeps. Meta's numbers (page "Error codes",
 * Cloud API) come from the send's answer or from a receipt; their words are never kept.
 */
export type SendCode = 'guest_stopped' | 'not_on_app' | 'text_refused' | 'no_access' | 'account_problem' | 'busy' | 'held_back' | 'not_allowed' | 'refused';

/** The number has no payment method, name approval, certificate or registration at Meta, or the account is locked. */
const ACCOUNT = new Set([131031, 131037, 131042, 131045, 133010]);
/** Meta itself limits what this person gets: their country, a test group, too many messages of late. */
const HELD_BACK = new Set([130472, 130497]);

export function sendCode(meta: number | undefined, status = 400): SendCode {
	if (meta === 131050) return 'guest_stopped';
	if (meta !== undefined && (meta >= 132_000 && meta < 133_000 || meta === 131063)) return 'text_refused';
	if (meta !== undefined && ACCOUNT.has(meta)) return 'account_problem';
	if (meta !== undefined && HELD_BACK.has(meta)) return 'held_back';
	switch (classifyMetaError(status, meta === undefined ? {} : { error: { code: meta } }).kind) {
		case 'recipient_unavailable': return 'not_on_app';
		case 'rate_limited': case 'transient': return 'busy';
		case 'auth': return 'no_access';
		case 'invalid_payload': return 'text_refused';
		case 'policy': return 'held_back';
		case 'window_closed': return 'not_allowed';
		default: return 'refused';
	}
}
