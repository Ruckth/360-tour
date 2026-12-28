import { resolveLineAccount } from '../../../shared/socialAccounts';
import { readEnv, runtimeEnv } from '../../../lib/env';
import { TELLS } from '../../../shared/notifications/types';
import { jobRecipient } from '../staff/refusal';
import { forgetStaffSends, startStaffLine } from '../staff/send';
import type { AppAdapter } from './adapter';

/**
 * LINE pushes. Staff only for now: guests can't link a chat to a booking yet (part 7 adds them here). LINE
 * never says whether a message arrived.
 */
export const line: AppAdapter = {
	id: 'line',
	tells: TELLS.line,
	ready: async () => resolveLineAccount(undefined, runtimeEnv()).ok ? { ok: true } : { ok: false, code: 'not_set_up' },
	reach: async (ctx, job) => {
		if (job.audience !== 'staff') return { ok: false, code: 'not_linked' };
		const to = (await jobRecipient(ctx, job))?.line?.lineUserId;
		if (!to) return { ok: false, code: 'not_linked' };
		// Today's alert goes to the shared staff LINE already.
		if (job.message === 'help' && to === readEnv('STAFF_LINE_USER_ID')?.trim()) return { ok: false, code: 'already_told' };
		return { ok: true, to };
	},
	start: async (ctx, job, to, content) => await startStaffLine(ctx, job, to, content),
	forget: forgetStaffSends,
};
