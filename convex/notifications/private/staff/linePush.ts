import { runtimeEnv } from '../../../lib/env';
import { fetchLinePushQuota } from '../../../messaging/model';
import { resolveLineAccount } from '../../../shared/socialAccounts';
import type { SendOutcome, StaffSend } from './send';

/**
 * One push with its retry key (developers.line.biz, "Retry failed API requests"): 409 means LINE took an
 * earlier request with this key, so it was sent once; a timeout or 5xx may be tried again with the same key
 * and body; other refusals can't. `everyday` steps aside when the month's free messages run low, so guests
 * keep the rest.
 */
export async function pushLine(send: Pick<StaffSend, 'to' | 'text' | 'retryKey' | 'accountId'>, { everyday }: { everyday: boolean }): Promise<SendOutcome> {
	const account = resolveLineAccount(send.accountId, runtimeEnv());
	if (!account.ok) return { state: 'failed', code: 'not_set_up' };
	if (everyday) {
		try {
			const quota = await fetchLinePushQuota({ token: account.token });
			if (quota.state === 'limited' && (quota.low || quota.exhausted)) return { state: 'failed', code: 'quota_low' };
		} catch {
			// A quota that can't be read doesn't stop a message.
			console.warn('Could not read the LINE push quota before a staff message');
		}
	}
	try {
		const response = await fetch('https://api.line.me/v2/bot/message/push', {
			method: 'POST',
			headers: { authorization: `Bearer ${account.token}`, 'content-type': 'application/json', 'x-line-retry-key': send.retryKey },
			body: JSON.stringify({ to: send.to, messages: [{ type: 'text', text: send.text }] }),
			signal: AbortSignal.timeout(15_000),
		});
		if (response.ok || response.status === 409) return { state: 'sent' };
		// 429 is both "too fast" and "no messages left this month"; only the first gets better soon.
		if (response.status === 429 && /monthly limit/i.test(await response.text())) return { state: 'failed', code: 'quota' };
		if (response.status === 429 || response.status >= 500) return { state: 'retry' };
		console.error('LINE refused a staff message:', response.status);
		return { state: 'failed', code: 'refused' };
	} catch {
		return { state: 'retry' };
	}
}
