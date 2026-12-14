import { graphVersion, object, string, type SocialChannel } from './adapter';
import { resolveLineAccount, resolveMetaAccount } from '../../shared/socialAccounts';
import { channelEnv, runtimeEnv } from '../../lib/env';

export type ChannelProfileResult = {
  ok: boolean;
  attempted: boolean;
  name?: string;
  username?: string;
};

const PROFILE_TIMEOUT_MS = 1_500;

/** Best-effort display metadata; never delays durable ingress or determines identity/authorization. */
export async function fetchChannelProfile(
  channel: SocialChannel,
  recipient: string,
  accountIdOrTransport?: string | typeof fetch,
  transportArg?: typeof fetch,
  signal?: AbortSignal,
): Promise<ChannelProfileResult> {
  if (channel === 'whatsapp') return { ok: false, attempted: false }; // Its signed payload already carries the contact name.
  const accountId = typeof accountIdOrTransport === 'string' ? accountIdOrTransport : undefined;
  const transport = typeof accountIdOrTransport === 'function' ? accountIdOrTransport : (transportArg ?? fetch);
  let token: string | undefined;
  if (channel === 'line') {
    const resolved = resolveLineAccount(accountId, runtimeEnv());
    if (!resolved.ok) return { ok: false, attempted: false };
    token = resolved.token;
  } else {
    const resolved = resolveMetaAccount(channel, accountId, runtimeEnv());
    if (!resolved.ok) return { ok: false, attempted: false };
    token = resolved.token;
  }
  if (!token || signal?.aborted) return { ok: false, attempted: false };
  const url = channel === 'line'
    ? `https://api.line.me/v2/bot/profile/${encodeURIComponent(recipient)}`
    : channel === 'instagram'
      ? `https://graph.instagram.com/${graphVersion(channelEnv(channel, 'GRAPH_API_VERSION'))}/${encodeURIComponent(recipient)}?fields=name,username,profile_pic`
      : `https://graph.facebook.com/${graphVersion(channelEnv(channel, 'GRAPH_API_VERSION'))}/${encodeURIComponent(recipient)}?fields=first_name,last_name,name`;

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(), PROFILE_TIMEOUT_MS);
  try {
    const response = await transport(url, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
    if (!response.ok) return { ok: false, attempted: !signal?.aborted };
    const profile = object(await response.json());
    const name = channel === 'line'
      ? string(profile.displayName)
      : channel === 'instagram'
        ? string(profile.name)
        : string(profile.name) ?? string([string(profile.first_name), string(profile.last_name)].filter(Boolean).join(' '));
    const username = channel === 'instagram' ? string(profile.username) : undefined;
    return {
      ok: true,
      attempted: true,
      ...(name ? { name } : {}),
      ...(username ? { username } : {}),
    };
  } catch {
    return { ok: false, attempted: !signal?.aborted };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Backwards-compatible wrapper returning only the display name. */
export async function profileName(
  channel: SocialChannel,
  recipient: string,
  accountIdOrTransport?: string | typeof fetch,
  transportArg?: typeof fetch,
): Promise<string | undefined> {
  const result = await fetchChannelProfile(channel, recipient, accountIdOrTransport, transportArg);
  return result.name;
}
