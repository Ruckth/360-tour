import { graphVersion, object, string, type SocialChannel } from './adapter';
import { resolveLineAccount, resolveMetaAccount } from '../../shared/socialAccounts';
import { channelEnv, runtimeEnv } from '../../lib/env';

/** Best-effort display metadata; never delays durable ingress or determines identity/authorization. */
export async function profileName(
  channel: SocialChannel,
  recipient: string,
  accountIdOrTransport?: string | typeof fetch,
  transportArg?: typeof fetch,
) {
  if (channel === 'whatsapp') return undefined; // Its signed payload already carries the contact name.
  const accountId = typeof accountIdOrTransport === 'string' ? accountIdOrTransport : undefined;
  const transport = typeof accountIdOrTransport === 'function' ? accountIdOrTransport : (transportArg ?? fetch);
  let token: string | undefined;
  if (channel === 'line') {
    const resolved = resolveLineAccount(accountId, runtimeEnv());
    if (!resolved.ok) return undefined;
    token = resolved.token;
  } else {
    const resolved = resolveMetaAccount(channel, accountId, runtimeEnv());
    if (!resolved.ok) return undefined;
    token = resolved.token;
  }
  if (!token) return undefined;
  const url = channel === 'line' ? `https://api.line.me/v2/bot/profile/${encodeURIComponent(recipient)}`
    : `https://${channel === 'instagram' ? 'graph.instagram.com' : 'graph.facebook.com'}/${graphVersion(channelEnv(channel, 'GRAPH_API_VERSION'))}/${encodeURIComponent(recipient)}?fields=name,first_name,last_name`;
  try {
    const response = await transport(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(1500) });
    if (!response.ok) return undefined;
    const profile = object(await response.json());
    return string(profile.displayName) ?? string(profile.name) ?? string([string(profile.first_name), string(profile.last_name)].filter(Boolean).join(' '));
  } catch { return undefined; }
}
