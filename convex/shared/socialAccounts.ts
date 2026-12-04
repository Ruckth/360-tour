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
    if (!cleanKey || typeof value !== 'string' || !value.trim() || Object.prototype.hasOwnProperty.call(tokens, cleanKey)) {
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
 *    conversations without a stored `channelAccountId`.
 * 3. Single-provider deployment (only `FACEBOOK_ACCESS_TOKEN` / `INSTAGRAM_ACCESS_TOKEN`):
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
 * Supports single-token deployments where one System User token serves the conversation's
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

export type LineSecretResolution =
  | { ok: true; secret: string; destination?: string }
  | { ok: false; code: 'unconfigured' | 'mismatch' | 'invalid_config'; reason: string };

export type LineAccountResolution =
  | { ok: true; token: string; accountId?: string }
  | { ok: false; code: 'unconfigured' | 'mismatch' | 'invalid_config'; reason: string };

/**
 * Extract the receiving account ID from a scoped social `visitorId` of the form
 * `${channel}:${accountId}:${recipient}`; unscoped IDs have no account.
 */
export function parseScopedVisitorAccountId(
  channel: 'line' | 'facebook' | 'instagram' | 'whatsapp',
  visitorId?: string | null,
): string | null {
  const prefix = `${channel}:`;
  if (!visitorId?.startsWith(prefix)) return null;
  const rest = visitorId.slice(prefix.length);
  const sep = rest.indexOf(':');
  if (sep <= 0 || sep >= rest.length - 1) return null;
  return rest.slice(0, sep).trim() || null;
}

/**
 * Resolve the LINE webhook channel secret for the claimed `destination` bot user ID.
 *
 * Supports:
 * 1. Multi-account JSON map (`LINE_CHANNEL_SECRETS`): requires a non-empty `destination` and
 *    selects ONLY that destination's signing secret (or pinned `LINE_CHANNEL_DESTINATION` +
 *    `LINE_CHANNEL_SECRET`). Unknown or missing destinations cannot authenticate.
 * 2. Single-account pinned destination (`LINE_CHANNEL_DESTINATION` + `LINE_CHANNEL_SECRET`):
 *    rejects missing or mismatched destinations before verifying.
 * 3. Single-channel deployment (only `LINE_CHANNEL_SECRET`, no maps or pinned destination):
 *    preserves existing verification with or without `destination`.
 */
export function resolveLineWebhookSecret(
  destination: string | null | undefined,
  env: EnvMap,
): LineSecretResolution {
  const requestedId = destination?.trim() || undefined;
  const configuredId = env.LINE_CHANNEL_DESTINATION?.trim() || undefined;
  const singleSecret = env.LINE_CHANNEL_SECRET?.trim() || undefined;
  const secretMap = parseAccountTokenMap(env.LINE_CHANNEL_SECRETS);

  if (secretMap.state === 'invalid') {
    return { ok: false, code: 'invalid_config', reason: 'LINE per-account channel secret configuration is invalid' };
  }

  if (secretMap.state === 'ok') {
    if (!requestedId) {
      return {
        ok: false,
        code: 'mismatch',
        reason: 'LINE webhook has no destination and per-account secrets are configured',
      };
    }
    if (Object.prototype.hasOwnProperty.call(secretMap.tokens, requestedId)) {
      return { ok: true, secret: secretMap.tokens[requestedId], destination: requestedId };
    }
    if (configuredId && requestedId === configuredId && singleSecret) {
      return { ok: true, secret: singleSecret, destination: configuredId };
    }
    return {
      ok: false,
      code: 'mismatch',
      reason: `LINE account mismatch: no channel secret is configured for destination ${requestedId}`,
    };
  }

  if (!singleSecret) {
    return { ok: false, code: 'unconfigured', reason: 'LINE webhook secret is not configured' };
  }

  if (configuredId) {
    if (!requestedId) {
      return {
        ok: false,
        code: 'mismatch',
        reason: `LINE webhook has no destination for configured destination ${configuredId}`,
      };
    }
    if (requestedId !== configuredId) {
      return {
        ok: false,
        code: 'mismatch',
        reason: `LINE account mismatch: webhook destination ${requestedId} does not match configured destination ${configuredId}`,
      };
    }
    return { ok: true, secret: singleSecret, destination: configuredId };
  }

  // Guard against misconfigured multi-bot access tokens paired with one unpinned global secret,
  // which could otherwise let one bot's secret authenticate a webhook claiming another bot's destination.
  const tokenMap = parseAccountTokenMap(env.LINE_CHANNEL_ACCESS_TOKENS);
  if (tokenMap.state === 'invalid') {
    return { ok: false, code: 'invalid_config', reason: 'LINE per-account token configuration is invalid' };
  }
  if (tokenMap.state === 'ok') {
    const entries = Object.entries(tokenMap.tokens);
    if (entries.length > 1) {
      return {
        ok: false,
        code: 'mismatch',
        reason: 'LINE per-account tokens are configured without LINE_CHANNEL_SECRETS',
      };
    }
    const [onlyId] = entries[0];
    if (!requestedId || requestedId !== onlyId) {
      return {
        ok: false,
        code: 'mismatch',
        reason: requestedId
          ? `LINE account mismatch: no channel secret is configured for destination ${requestedId}`
          : `LINE webhook has no destination for configured destination ${onlyId}`,
      };
    }
    return { ok: true, secret: singleSecret, destination: onlyId };
  }

  return requestedId
    ? { ok: true, secret: singleSecret, destination: requestedId }
    : { ok: true, secret: singleSecret };
}

/**
 * Resolve the outbound LINE Messaging API channel access token for a destination bot user ID.
 *
 * Supports:
 * 1. Multi-account JSON map (`LINE_CHANNEL_ACCESS_TOKENS`): selects the exact token for
 *    `accountId` and rejects unknown or ambiguous accounts before sending. Conversations
 *    without a stored destination use `LINE_CHANNEL_DESTINATION` when configured, or the sole
 *    configured map entry; when multiple accounts are configured with no pinned destination,
 *    a conversation with no destination cannot send.
 * 2. Single-account pinned destination (`LINE_CHANNEL_DESTINATION` + `LINE_CHANNEL_ACCESS_TOKEN`):
 *    rejects conversations bound to another destination before sending, and uses the configured
 *    destination for conversations that have none recorded.
 * 3. Single-channel deployment (only `LINE_CHANNEL_ACCESS_TOKEN`): preserves existing
 *    behavior with or without a stored destination.
 */
export function resolveLineAccount(
  accountId: string | null | undefined,
  env: EnvMap,
): LineAccountResolution {
  const requestedId = accountId?.trim() || undefined;
  const configuredId = env.LINE_CHANNEL_DESTINATION?.trim() || undefined;
  const singleToken = env.LINE_CHANNEL_ACCESS_TOKEN?.trim() || undefined;
  const tokenMap = parseAccountTokenMap(env.LINE_CHANNEL_ACCESS_TOKENS);

  if (tokenMap.state === 'invalid') {
    return { ok: false, code: 'invalid_config', reason: 'LINE per-account token configuration is invalid' };
  }

  if (tokenMap.state === 'ok') {
    if (requestedId) {
      if (Object.prototype.hasOwnProperty.call(tokenMap.tokens, requestedId)) {
        return { ok: true, token: tokenMap.tokens[requestedId], accountId: requestedId };
      }
      if (configuredId && requestedId === configuredId && singleToken) {
        return { ok: true, token: singleToken, accountId: configuredId };
      }
      return {
        ok: false,
        code: 'mismatch',
        reason: `LINE account mismatch: no access token is configured for account ${requestedId}`,
      };
    }

    if (configuredId) {
      const token = Object.prototype.hasOwnProperty.call(tokenMap.tokens, configuredId)
        ? tokenMap.tokens[configuredId]
        : singleToken;
      if (token) {
        return { ok: true, token, accountId: configuredId };
      }
      return {
        ok: false,
        code: 'unconfigured',
        reason: `LINE replies are not configured for account ${configuredId}`,
      };
    }

    const entries = Object.entries(tokenMap.tokens);
    if (entries.length === 1) {
      const [onlyId, onlyToken] = entries[0];
      return { ok: true, token: onlyToken, accountId: onlyId };
    }

    return {
      ok: false,
      code: 'mismatch',
      reason: 'LINE conversation has no account ID and multiple accounts are configured',
    };
  }

  const secretMap = parseAccountTokenMap(env.LINE_CHANNEL_SECRETS);
  if (secretMap.state === 'invalid') {
    return { ok: false, code: 'invalid_config', reason: 'LINE per-account channel secret configuration is invalid' };
  }
  if (secretMap.state === 'ok' && !configuredId) {
    const entries = Object.entries(secretMap.tokens);
    if (entries.length > 1) {
      return {
        ok: false,
        code: 'mismatch',
        reason: 'LINE per-account secrets are configured without LINE_CHANNEL_ACCESS_TOKENS',
      };
    }
    const [onlyId] = entries[0];
    if (requestedId && requestedId !== onlyId) {
      return {
        ok: false,
        code: 'mismatch',
        reason: `LINE account mismatch: conversation account ${requestedId} does not match configured account ${onlyId}`,
      };
    }
    if (!singleToken) {
      return { ok: false, code: 'unconfigured', reason: 'LINE replies are not configured' };
    }
    return { ok: true, token: singleToken, accountId: onlyId };
  }

  if (!singleToken) {
    return { ok: false, code: 'unconfigured', reason: 'LINE replies are not configured' };
  }

  if (configuredId) {
    if (requestedId && requestedId !== configuredId) {
      return {
        ok: false,
        code: 'mismatch',
        reason: `LINE account mismatch: conversation account ${requestedId} does not match configured account ${configuredId}`,
      };
    }
    return { ok: true, token: singleToken, accountId: configuredId };
  }

  if (requestedId) {
    return { ok: true, token: singleToken, accountId: requestedId };
  }

  return { ok: true, token: singleToken };
}

/**
 * Checks whether a LINE conversation's destination conflicts with configured account
 * restrictions in the current environment (without requiring tokens to be present in this env,
 * e.g. when Convex claims a staff reply that Vercel delivers).
 */
export function lineAccountConfigConflict(
  accountId: string | null | undefined,
  env: EnvMap,
): string | null {
  const requestedId = accountId?.trim() || undefined;
  const configuredId = env.LINE_CHANNEL_DESTINATION?.trim() || undefined;
  const tokenMap = parseAccountTokenMap(env.LINE_CHANNEL_ACCESS_TOKENS);

  if (tokenMap.state === 'invalid') {
    return 'LINE per-account token configuration is invalid';
  }
  if (tokenMap.state === 'ok') {
    if (requestedId) {
      if (Object.prototype.hasOwnProperty.call(tokenMap.tokens, requestedId)) return null;
      if (configuredId && requestedId === configuredId) return null;
      return `LINE account mismatch: no access token is configured for account ${requestedId}`;
    }
    if (!configuredId && Object.keys(tokenMap.tokens).length > 1) {
      return 'LINE conversation has no account ID and multiple accounts are configured';
    }
    return null;
  }

  const secretMap = parseAccountTokenMap(env.LINE_CHANNEL_SECRETS);
  if (secretMap.state === 'invalid') {
    return 'LINE per-account channel secret configuration is invalid';
  }
  if (secretMap.state === 'ok') {
    if (requestedId) {
      if (Object.prototype.hasOwnProperty.call(secretMap.tokens, requestedId)) return null;
      if (configuredId && requestedId === configuredId) return null;
      return `LINE account mismatch: no channel secret is configured for destination ${requestedId}`;
    }
    if (!configuredId && Object.keys(secretMap.tokens).length > 1) {
      return 'LINE conversation has no account ID and multiple accounts are configured';
    }
    return null;
  }

  if (configuredId && requestedId && requestedId !== configuredId) {
    return `LINE account mismatch: conversation account ${requestedId} does not match configured account ${configuredId}`;
  }
  return null;
}
