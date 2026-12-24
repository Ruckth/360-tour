import { v } from 'convex/values';

export const LINE_PUSH_QUOTA_LOW_THRESHOLD = 0.1;

/** LINE's limit on one text message, in characters. */
export const LINE_TEXT_MAX = 5000;
/** LINE's own URL parameter: a link tapped in the chat opens in the phone's browser instead of LINE's. */
export const LINE_EXTERNAL_BROWSER_PARAM = 'openExternalBrowser';

export const linePushQuotaValidator = v.union(
  v.object({ state: v.literal('unconfigured') }),
  v.object({
    state: v.literal('unlimited'),
    used: v.number(),
    fetchedAt: v.number(),
  }),
  v.object({
    state: v.literal('limited'),
    limit: v.number(),
    used: v.number(),
    remaining: v.number(),
    remainingRatio: v.number(),
    low: v.boolean(),
    exhausted: v.boolean(),
    fetchedAt: v.number(),
  }),
);

export type LinePushQuota =
  | { state: 'unconfigured' }
  | { state: 'unlimited'; used: number; fetchedAt: number }
  | {
      state: 'limited';
      limit: number;
      used: number;
      remaining: number;
      remainingRatio: number;
      low: boolean;
      exhausted: boolean;
      fetchedAt: number;
    };

export type LinePushQuotaSummary = {
  tone: 'neutral' | 'warning' | 'danger';
  label: string;
  detail: string;
};

function nonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

/**
 * Normalize LINE Messaging API `/v2/bot/message/quota` and `/v2/bot/message/quota/consumption`
 * responses into a desk-ready quota model. Warning triggers strictly below 10% remaining.
 */
export function computeLinePushQuota(
  quota: { type?: unknown; value?: unknown } | null | undefined,
  consumption: { totalUsage?: unknown } | null | undefined,
  now: number = Date.now(),
): LinePushQuota | null {
  if (!quota || !consumption) return null;
  const used = nonNegativeInt(consumption.totalUsage);
  if (used === null) return null;

  if (quota.type === 'none') {
    return { state: 'unlimited', used, fetchedAt: now };
  }
  if (quota.type === 'limited') {
    const limit = nonNegativeInt(quota.value);
    if (limit === null) return null;
    const remaining = Math.max(0, limit - used);
    const remainingRatio = limit > 0 ? remaining / limit : 0;
    const exhausted = limit === 0 || remaining === 0;
    const low = !exhausted && remainingRatio < LINE_PUSH_QUOTA_LOW_THRESHOLD;
    return {
      state: 'limited',
      limit,
      used,
      remaining,
      remainingRatio,
      low,
      exhausted,
      fetchedAt: now,
    };
  }
  return null;
}

export function linePushQuotaSummary(quota: LinePushQuota): LinePushQuotaSummary | null {
  if (quota.state === 'unconfigured') return null;
  if (quota.state === 'unlimited') {
    return {
      tone: 'neutral',
      label: 'LINE push quota: unlimited',
      detail: `${quota.used.toLocaleString('en-US')} push messages used this month.`,
    };
  }
  const remaining = quota.remaining.toLocaleString('en-US');
  const limit = quota.limit.toLocaleString('en-US');
  const used = quota.used.toLocaleString('en-US');
  if (quota.exhausted) {
    return {
      tone: 'danger',
      label: `LINE push quota exhausted (0 of ${limit} remaining)`,
      detail: `${used} of ${limit} monthly push messages used. Staff replies will be rejected by LINE until the quota resets or increases.`,
    };
  }
  if (quota.low) {
    return {
      tone: 'warning',
      label: `LINE push quota low: ${remaining} of ${limit} remaining`,
      detail: `${used} of ${limit} monthly push messages used (under 10% left).`,
    };
  }
  return {
    tone: 'neutral',
    label: `LINE push quota: ${remaining} of ${limit} remaining`,
    detail: `${used} of ${limit} monthly push messages used.`,
  };
}
