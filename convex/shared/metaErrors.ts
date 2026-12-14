export type MetaErrorKind =
  | 'rate_limited'
  | 'transient'
  | 'window_closed'
  | 'recipient_unavailable'
  | 'auth'
  | 'invalid_payload'
  | 'policy'
  | 'unknown';

export type MetaErrorHeaders = {
  retryAfter?: string | null;
  businessUseCaseUsage?: string | null;
};

export type MetaErrorClassification = {
  kind: MetaErrorKind;
  retryable: boolean;
  invalidPayload: boolean;
  retryAfterMs?: number;
  pairRateLimited?: boolean;
  code?: number;
  subcode?: number;
  fbtraceId?: string;
  reason: string;
};

const MAX_RETRY_AFTER_MS = 60 * 60_000;

const WINDOW_CLOSED_SUBCODES = new Set([2018278, 2534022]);
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80002, 80006, 80007, 130429, 131056]);
const TRANSIENT_CODES = new Set([1, 2, 131000, 131016, 131057]);
const AUTH_CODES = new Set([10, 190, 200]);
const RECIPIENT_UNAVAILABLE_CODES = new Set([551, 1545041, 131026, 131030, 131050]);
const POLICY_CODES = new Set([368, 131031, 131048, 131049, 131051, 131052, 131062]);
const INVALID_PAYLOAD_CODES = new Set([100, 131009]);

type ParsedMetaError = {
  code?: number;
  subcode?: number;
  message?: string;
  userMessage?: string;
  fbtraceId?: string;
  isTransient: boolean;
};

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function sanitizeTraceId(value?: string): string | undefined {
  if (!value) return undefined;
  const cleaned = value.replace(/\s+/g, '').slice(0, 64);
  return cleaned || undefined;
}

function parseMetaErrorBody(body: unknown): ParsedMetaError {
  const root = asObject(body);
  const error = asObject(root?.error);
  if (!error) return { isTransient: false };
  return {
    code: asFiniteNumber(error.code),
    subcode: asFiniteNumber(error.error_subcode),
    message: asNonEmptyString(error.message),
    userMessage: asNonEmptyString(error.error_user_msg),
    fbtraceId: sanitizeTraceId(asNonEmptyString(error.fbtrace_id)),
    isTransient: error.is_transient === true,
  };
}

function parseRetryAfterMs(raw?: string | null): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(Math.ceil(seconds * 1000), MAX_RETRY_AFTER_MS);
}

function parseBusinessUseCaseUsageMs(raw?: string | null): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  const root = asObject(parsed);
  if (!root) return undefined;
  let maxMinutes = 0;
  for (const entries of Object.values(root)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const item = asObject(entry);
      const minutes = asFiniteNumber(item?.estimated_time_to_regain_access);
      if (minutes !== undefined && minutes > maxMinutes) {
        maxMinutes = minutes;
      }
    }
  }
  if (maxMinutes <= 0) return undefined;
  return Math.min(Math.ceil(maxMinutes * 60_000), MAX_RETRY_AFTER_MS);
}

function isAuthSubcode(subcode?: number): boolean {
  if (subcode === undefined) return false;
  return (subcode >= 458 && subcode <= 467) || subcode === 492;
}

function formatReason(
  summary: string,
  meta: { code?: number; subcode?: number; fbtraceId?: string },
): string {
  const details: string[] = [];
  if (meta.code !== undefined) {
    details.push(meta.subcode !== undefined ? `Meta code ${meta.code}/${meta.subcode}` : `Meta code ${meta.code}`);
  } else if (meta.subcode !== undefined) {
    details.push(`Meta subcode ${meta.subcode}`);
  }
  if (meta.fbtraceId) {
    details.push(`trace ${meta.fbtraceId}`);
  }
  return details.length ? `${summary} (${details.join(', ')})` : summary;
}

/**
 * Pure Meta Graph API error classifier for Messenger, Instagram, and WhatsApp.
 * Never includes tokens, raw payloads, or guest PII in its staff-readable reason.
 */
export function classifyMetaError(
  status: number,
  body: unknown,
  headers?: MetaErrorHeaders,
): MetaErrorClassification {
  const parsed = parseMetaErrorBody(body);
  const { code, subcode, fbtraceId, isTransient } = parsed;
  const meta = {
    ...(code !== undefined ? { code } : {}),
    ...(subcode !== undefined ? { subcode } : {}),
    ...(fbtraceId ? { fbtraceId } : {}),
  };

  // 1. Messaging window closed (must precede auth/code 10 and invalid_payload/code 100).
  if ((subcode !== undefined && WINDOW_CLOSED_SUBCODES.has(subcode)) || code === 131047) {
    return {
      kind: 'window_closed',
      retryable: false,
      invalidPayload: false,
      ...meta,
      reason: formatReason('The 24-hour messaging window has closed. Staff must use an approved follow-up.', meta),
    };
  }

  // 2. Rate limits (including WhatsApp pair rate limit 131056).
  if (status === 429 || (code !== undefined && RATE_LIMIT_CODES.has(code))) {
    const pairRateLimited = code === 131056;
    const retryAfterFromHeader = parseRetryAfterMs(headers?.retryAfter);
    const retryAfterFromUsage = parseBusinessUseCaseUsageMs(headers?.businessUseCaseUsage);
    const retryAfterMs = retryAfterFromHeader !== undefined || retryAfterFromUsage !== undefined
      ? Math.max(retryAfterFromHeader ?? 0, retryAfterFromUsage ?? 0)
      : undefined;
    return {
      kind: 'rate_limited',
      retryable: true,
      invalidPayload: false,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(pairRateLimited ? { pairRateLimited: true } : {}),
      ...meta,
      reason: formatReason(
        pairRateLimited
          ? 'Meta pair rate limit reached for this guest.'
          : 'Meta API rate limit reached.',
        meta,
      ),
    };
  }

  // 3. Explicit transient Meta error codes.
  if (code !== undefined && TRANSIENT_CODES.has(code)) {
    return {
      kind: 'transient',
      retryable: true,
      invalidPayload: false,
      ...meta,
      reason: formatReason('Meta reported a temporary service error.', meta),
    };
  }

  // 4. Auth / permission errors.
  if (status === 401 || (code !== undefined && AUTH_CODES.has(code)) || isAuthSubcode(subcode)) {
    return {
      kind: 'auth',
      retryable: false,
      invalidPayload: false,
      ...meta,
      reason: formatReason('Channel authorization failed. Check the Meta access token and permissions.', meta),
    };
  }

  // 5. Recipient unavailable / blocked / not reachable.
  if (code !== undefined && RECIPIENT_UNAVAILABLE_CODES.has(code)) {
    return {
      kind: 'recipient_unavailable',
      retryable: false,
      invalidPayload: false,
      ...meta,
      reason: formatReason('This guest cannot receive messages on this channel right now.', meta),
    };
  }

  // 6. Policy / ecosystem / account restrictions.
  if (code !== undefined && POLICY_CODES.has(code)) {
    return {
      kind: 'policy',
      retryable: false,
      invalidPayload: false,
      ...meta,
      reason: formatReason('Meta blocked this message due to messaging policy or account restrictions.', meta),
    };
  }

  // 7. Invalid payload (eligible for plain-text fallback when sending rich cards).
  if (status === 400 && code !== undefined && INVALID_PAYLOAD_CODES.has(code)) {
    return {
      kind: 'invalid_payload',
      retryable: false,
      invalidPayload: true,
      ...meta,
      reason: formatReason('Meta rejected the message payload format.', meta),
    };
  }

  // 8. Generic Meta is_transient flag on unrecognized error codes.
  if (isTransient) {
    return {
      kind: 'transient',
      retryable: true,
      invalidPayload: false,
      ...meta,
      reason: formatReason('Meta reported a temporary service error.', meta),
    };
  }

  // 9. Unknown / unclassified error.
  return {
    kind: 'unknown',
    retryable: false,
    invalidPayload: false,
    ...meta,
    reason: formatReason(
      status >= 500 ? 'Provider did not confirm delivery.' : 'Provider rejected delivery.',
      meta,
    ),
  };
}

const MAX_JITTER_MS = 1_000;
const MAX_HINTED_RETRY_MS = 5 * 60_000;

/** Adds up to one second of random wait so conversations that failed together do not retry in lockstep. */
export function withJitter(delayMs: number, random: () => number = Math.random): number {
  return delayMs + Math.floor(Math.min(Math.max(random(), 0), 0.999) * MAX_JITTER_MS);
}

/**
 * Wait before retrying a send Meta rejected as retryable. WhatsApp's pair rate limit (131056) waits 4^attempt
 * seconds; a Retry-After or Business Use Case hint longer than the backoff is honoured as given, up to five minutes;
 * otherwise 2^attempt seconds plus jitter.
 */
export function rejectedRetryDelayMs(
  { attempt, retryAfterMs, pairRateLimited }: { attempt: number; retryAfterMs?: number; pairRateLimited?: boolean },
  random: () => number = Math.random,
): number {
  if (pairRateLimited) return 1000 * 4 ** attempt;
  const backoff = 1000 * 2 ** attempt;
  const hinted = Math.min(Math.max(0, retryAfterMs ?? 0), MAX_HINTED_RETRY_MS);
  return hinted > backoff ? hinted : withJitter(backoff, random);
}
