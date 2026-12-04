export type EnvMap = Readonly<Record<string, string | undefined>>;

export type MetaSocialChannel = 'facebook' | 'instagram';

const CHANNEL_DISPLAY_NAMES: Record<string, string> = {
  web: 'Website',
  line: 'LINE',
  facebook: 'Facebook Messenger',
  messenger: 'Facebook Messenger',
  instagram: 'Instagram',
  whatsapp: 'WhatsApp',
  email: 'Email',
  sms: 'SMS',
};

/** Human-friendly channel name for staff errors, alerts and delivery notices. */
export function channelDisplayName(channel?: string | null): string {
  const key = channel?.trim();
  if (!key) return 'Unknown channel';
  return CHANNEL_DISPLAY_NAMES[key] ?? key;
}

type TokenMapParseResult =
  | { state: 'absent' }
  | { state: 'invalid' }
  | { state: 'ok'; tokens: Record<string, string> };

function parseAccountTokenMap(raw?: string): TokenMapParseResult {
  const trimmed = raw?.trim();
  if (!trimmed) return { state: 'absent' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { state: 'invalid' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { state: 'invalid' };
  }
  const tokens: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const cleanKey = key.trim();
    if (!cleanKey || typeof value !== 'string' || !value.trim()) {
      return { state: 'invalid' };
    }
    tokens[cleanKey] = value.trim();
  }
  return Object.keys(tokens).length > 0 ? { state: 'ok', tokens } : { state: 'invalid' };
}

export type SocialAccountResolution =
  | { ok: true; token: string; pathId: string; accountId?: string }
  | { ok: false; code: 'unconfigured' | 'mismatch' | 'invalid_config'; reason: string };

/**
 * Resolve the outbound Meta account ID and access token for Facebook Messenger or Instagram.
 *
 * Supports:
 * 1. Multi-account JSON map (`FACEBOOK_ACCESS_TOKENS` / `INSTAGRAM_ACCESS_TOKENS`): selects the
 *    exact token for `accountId` and rejects unknown or ambiguous accounts before sending.
 * 2. Single-account with explicit ID (`FACEBOOK_PAGE_ID` / `INSTAGRAM_ACCOUNT_ID`): rejects any
 *    conversation bound to a different account ID before sending, and uses the configured ID for
 *    legacy conversations without a stored `channelAccountId`.
 * 3. Legacy single-provider deployment (only `FACEBOOK_ACCESS_TOKEN` / `INSTAGRAM_ACCESS_TOKEN`):
 *    targets `/${encodeURIComponent(accountId)}/messages` when the conversation has an account ID,
 *    or `/me/messages` when no account ID was recorded.
 */
export function resolveMetaAccount(
  channel: MetaSocialChannel,
  accountId: string | null | undefined,
  env: EnvMap,
): SocialAccountResolution {
  const label = channelDisplayName(channel);
  const requestedId = accountId?.trim() || undefined;
  const configuredId = (channel === 'facebook' ? env.FACEBOOK_PAGE_ID : env.INSTAGRAM_ACCOUNT_ID)?.trim() || undefined;
  const singleToken = (channel === 'facebook' ? env.FACEBOOK_ACCESS_TOKEN : env.INSTAGRAM_ACCESS_TOKEN)?.trim() || undefined;
  const tokenMap = parseAccountTokenMap(channel === 'facebook' ? env.FACEBOOK_ACCESS_TOKENS : env.INSTAGRAM_ACCESS_TOKENS);

  if (tokenMap.state === 'invalid') {
    return { ok: false, code: 'invalid_config', reason: `${label} per-account token configuration is invalid` };
  }

  if (tokenMap.state === 'ok') {
    if (requestedId) {
      if (Object.prototype.hasOwnProperty.call(tokenMap.tokens, requestedId)) {
        return { ok: true, token: tokenMap.tokens[requestedId], pathId: encodeURIComponent(requestedId), accountId: requestedId };
      }
      if (configuredId && requestedId === configuredId && singleToken) {
        return { ok: true, token: singleToken, pathId: encodeURIComponent(configuredId), accountId: configuredId };
      }
      return {
        ok: false,
        code: 'mismatch',
        reason: `${label} account mismatch: no access token is configured for account ${requestedId}`,
      };
    }

    if (configuredId) {
      const token = Object.prototype.hasOwnProperty.call(tokenMap.tokens, configuredId)
        ? tokenMap.tokens[configuredId]
        : singleToken;
      if (token) {
        return { ok: true, token, pathId: encodeURIComponent(configuredId), accountId: configuredId };
      }
      return {
        ok: false,
        code: 'unconfigured',
        reason: `${label} replies are not configured for account ${configuredId}`,
      };
    }

    const entries = Object.entries(tokenMap.tokens);
    if (entries.length === 1) {
      const [onlyId, onlyToken] = entries[0];
      return { ok: true, token: onlyToken, pathId: encodeURIComponent(onlyId), accountId: onlyId };
    }

    return {
      ok: false,
      code: 'mismatch',
      reason: `${label} conversation has no account ID and multiple accounts are configured`,
    };
  }

  if (!singleToken) {
    return { ok: false, code: 'unconfigured', reason: `${label} replies are not configured` };
  }

  if (configuredId) {
    if (requestedId && requestedId !== configuredId) {
      return {
        ok: false,
        code: 'mismatch',
        reason: `${label} account mismatch: conversation account ${requestedId} does not match configured account ${configuredId}`,
      };
    }
    return { ok: true, token: singleToken, pathId: encodeURIComponent(configuredId), accountId: configuredId };
  }

  if (requestedId) {
    return { ok: true, token: singleToken, pathId: encodeURIComponent(requestedId), accountId: requestedId };
  }

  return { ok: true, token: singleToken, pathId: 'me' };
}

/**
 * Checks whether a Meta conversation's account ID explicitly conflicts with configured account
 * restrictions in the current environment (without requiring tokens to be present in this env,
 * e.g. when Convex claims a reply that Vercel delivers).
 */
export function metaAccountConfigConflict(
  channel: MetaSocialChannel,
  accountId: string | null | undefined,
  env: EnvMap,
): string | null {
  const label = channelDisplayName(channel);
  const requestedId = accountId?.trim() || undefined;
  const configuredId = (channel === 'facebook' ? env.FACEBOOK_PAGE_ID : env.INSTAGRAM_ACCOUNT_ID)?.trim() || undefined;
  const tokenMap = parseAccountTokenMap(channel === 'facebook' ? env.FACEBOOK_ACCESS_TOKENS : env.INSTAGRAM_ACCESS_TOKENS);

  if (tokenMap.state === 'invalid') {
    return `${label} per-account token configuration is invalid`;
  }
  if (tokenMap.state === 'ok') {
    if (requestedId) {
      if (Object.prototype.hasOwnProperty.call(tokenMap.tokens, requestedId)) return null;
      if (configuredId && requestedId === configuredId) return null;
      return `${label} account mismatch: no access token is configured for account ${requestedId}`;
    }
    if (!configuredId && Object.keys(tokenMap.tokens).length > 1) {
      return `${label} conversation has no account ID and multiple accounts are configured`;
    }
    return null;
  }
  if (configuredId && requestedId && requestedId !== configuredId) {
    return `${label} account mismatch: conversation account ${requestedId} does not match configured account ${configuredId}`;
  }
  return null;
}

/**
 * Resolve WhatsApp Cloud API phone number ID and access token.
 * Preserves legacy single-token deployments where one System User token serves the conversation's
 * `phone_number_id` (falling back to `WHATSAPP_PHONE_NUMBER_ID`), while supporting strict
 * per-account routing via `WHATSAPP_ACCESS_TOKENS` and optional strict phone matching for WABA
 * utility templates (`requireConfiguredPhoneId`).
 */
export function resolveWhatsAppAccount(
  accountId: string | null | undefined,
  env: EnvMap,
  options: { requireConfiguredPhoneId?: boolean } = {},
): SocialAccountResolution {
  const requestedId = accountId?.trim() || undefined;
  const configuredId = env.WHATSAPP_PHONE_NUMBER_ID?.trim() || undefined;
  const singleToken = env.WHATSAPP_ACCESS_TOKEN?.trim() || undefined;
  const tokenMap = parseAccountTokenMap(env.WHATSAPP_ACCESS_TOKENS);

  if (tokenMap.state === 'invalid') {
    return { ok: false, code: 'invalid_config', reason: 'WhatsApp per-account token configuration is invalid' };
  }

  if (options.requireConfiguredPhoneId) {
    if (!configuredId) {
      return { ok: false, code: 'unconfigured', reason: 'WhatsApp phone number is not configured' };
    }
    if (requestedId && requestedId !== configuredId) {
      return {
        ok: false,
        code: 'mismatch',
        reason: `WhatsApp account mismatch: conversation phone number ${requestedId} does not match configured phone number ${configuredId}`,
      };
    }
  }

  const targetId = options.requireConfiguredPhoneId ? configuredId : (requestedId || configuredId);
  if (!targetId) {
    return { ok: false, code: 'unconfigured', reason: 'WhatsApp phone number is not configured' };
  }

  if (tokenMap.state === 'ok') {
    if (Object.prototype.hasOwnProperty.call(tokenMap.tokens, targetId)) {
      return { ok: true, token: tokenMap.tokens[targetId], pathId: encodeURIComponent(targetId), accountId: targetId };
    }
    if (configuredId && targetId === configuredId && singleToken) {
      return { ok: true, token: singleToken, pathId: encodeURIComponent(targetId), accountId: targetId };
    }
    return {
      ok: false,
      code: 'mismatch',
      reason: `WhatsApp account mismatch: no access token is configured for phone number ${targetId}`,
    };
  }

  if (!singleToken) {
    return { ok: false, code: 'unconfigured', reason: 'WhatsApp replies are not configured' };
  }

  return { ok: true, token: singleToken, pathId: encodeURIComponent(targetId), accountId: targetId };
}
