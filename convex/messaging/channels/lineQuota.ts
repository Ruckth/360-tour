import { computeLinePushQuota, type LinePushQuota } from '../../shared/lineQuota';
import { resolveLineAccount, type EnvMap } from '../../shared/socialAccounts';
import { runtimeEnv } from '../../lib/env';
import { object } from './adapter';

// The LINE push quota lookup, apart from the LINE adapter so staff notifications can check it without loading the
// adapter's concierge and inbox code.
const LINE_QUOTA_URL = 'https://api.line.me/v2/bot/message/quota';
const LINE_QUOTA_CONSUMPTION_URL = 'https://api.line.me/v2/bot/message/quota/consumption';

/** Fetch current monthly LINE push-message quota and usage from LINE's official quota endpoints. */
export async function fetchLinePushQuota(
  options: { token?: string; accountId?: string | null; env?: EnvMap; transport?: typeof fetch; now?: number } = {},
): Promise<LinePushQuota> {
  let token: string | undefined;
  if (options.token !== undefined) {
    token = options.token.trim() || undefined;
    if (!token) return { state: 'unconfigured' };
  } else {
    const account = resolveLineAccount(options.accountId, options.env ?? runtimeEnv());
    if (!account.ok) {
      if (account.code === 'unconfigured') return { state: 'unconfigured' };
      throw new Error(account.reason); // invariant-only: provider API failure or channel configuration
    }
    token = account.token;
  }
  const transport = options.transport ?? fetch;
  const headers = { authorization: `Bearer ${token}` };
  const [quotaResponse, consumptionResponse] = await Promise.all([
    transport(LINE_QUOTA_URL, { method: 'GET', headers, signal: AbortSignal.timeout(8_000) }),
    transport(LINE_QUOTA_CONSUMPTION_URL, { method: 'GET', headers, signal: AbortSignal.timeout(8_000) }),
  ]);
  if (!quotaResponse.ok || !consumptionResponse.ok) {
    throw new Error(`LINE push quota lookup failed (${!quotaResponse.ok ? quotaResponse.status : consumptionResponse.status})`); // invariant-only: provider API failure or channel configuration
  }
  const [quotaBody, consumptionBody] = await Promise.all([
    quotaResponse.json() as Promise<unknown>,
    consumptionResponse.json() as Promise<unknown>,
  ]);
  const parsed = computeLinePushQuota(
    object(quotaBody),
    object(consumptionBody),
    options.now ?? Date.now(),
  );
  if (!parsed) throw new Error('LINE returned an unexpected push quota response'); // invariant-only: provider API failure or channel configuration
  return parsed;
}
