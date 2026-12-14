import { describe, expect, it } from 'vitest';
import { classifyMetaError, rejectedRetryDelayMs, withJitter } from './metaErrors';

describe('classifyMetaError', () => {
  it('classifies 24h messaging window closed errors as terminal and non-invalidPayload', () => {
    expect(
      classifyMetaError(400, {
        error: { code: 10, error_subcode: 2018278, fbtrace_id: 'trace-win-1', message: 'Outside allowed window' },
      }),
    ).toMatchObject({
      kind: 'window_closed',
      retryable: false,
      invalidPayload: false,
      code: 10,
      subcode: 2018278,
      fbtraceId: 'trace-win-1',
    });

    expect(
      classifyMetaError(400, {
        error: { code: 100, error_subcode: 2534022, fbtrace_id: 'trace-win-2' },
      }),
    ).toMatchObject({
      kind: 'window_closed',
      retryable: false,
      invalidPayload: false,
      code: 100,
      subcode: 2534022,
    });

    const waWindow = classifyMetaError(400, { error: { code: 131047, fbtrace_id: 'trace-wa' } });
    expect(waWindow).toMatchObject({
      kind: 'window_closed',
      retryable: false,
      invalidPayload: false,
      code: 131047,
    });
    expect(waWindow.reason).toContain('Meta code 131047');
    expect(waWindow.reason).toContain('trace trace-wa');
  });

  it('classifies auth errors (401, 190, 10, 200, subcodes 458-467 and 492) as terminal', () => {
    expect(classifyMetaError(401, {})).toMatchObject({ kind: 'auth', retryable: false, invalidPayload: false });
    expect(classifyMetaError(400, { error: { code: 190, error_subcode: 463 } })).toMatchObject({
      kind: 'auth',
      retryable: false,
      code: 190,
      subcode: 463,
    });
    expect(classifyMetaError(403, { error: { code: 10 } })).toMatchObject({ kind: 'auth', retryable: false });
    expect(classifyMetaError(403, { error: { code: 200 } })).toMatchObject({ kind: 'auth', retryable: false });
    for (const subcode of [458, 460, 467, 492]) {
      expect(classifyMetaError(400, { error: { code: 999, error_subcode: subcode } })).toMatchObject({
        kind: 'auth',
        retryable: false,
        subcode,
      });
    }
  });

  it('classifies recipient_unavailable codes as terminal', () => {
    for (const code of [551, 1545041, 131026, 131030, 131050]) {
      expect(classifyMetaError(400, { error: { code } })).toMatchObject({
        kind: 'recipient_unavailable',
        retryable: false,
        invalidPayload: false,
        code,
      });
    }
  });

  it('classifies policy restriction codes as terminal', () => {
    for (const code of [368, 131031, 131048, 131049, 131051, 131052, 131062]) {
      expect(classifyMetaError(400, { error: { code } })).toMatchObject({
        kind: 'policy',
        retryable: false,
        invalidPayload: false,
        code,
      });
    }
  });

  it('classifies HTTP 400 code 100 and 131009 as invalid_payload when not window_closed', () => {
    for (const code of [100, 131009]) {
      expect(classifyMetaError(400, { error: { code } })).toMatchObject({
        kind: 'invalid_payload',
        retryable: false,
        invalidPayload: true,
        code,
      });
    }
    // Non-400 with code 100 is not treated as invalid_payload fallback trigger.
    expect(classifyMetaError(500, { error: { code: 100 } })).toMatchObject({
      kind: 'unknown',
      invalidPayload: false,
    });
  });

  it('classifies rate_limited codes and parses Retry-After, X-Business-Use-Case-Usage, and pair limit 131056', () => {
    for (const code of [4, 17, 32, 613, 80002, 80006, 80007, 130429]) {
      expect(classifyMetaError(400, { error: { code } })).toMatchObject({
        kind: 'rate_limited',
        retryable: true,
        invalidPayload: false,
        code,
      });
    }

    const withRetryAfter = classifyMetaError(429, { error: { code: 613 } }, { retryAfter: '45' });
    expect(withRetryAfter).toMatchObject({
      kind: 'rate_limited',
      retryable: true,
      retryAfterMs: 45_000,
    });

    const withBucu = classifyMetaError(
      429,
      { error: { code: 80006 } },
      {
        retryAfter: '10',
        businessUseCaseUsage: JSON.stringify({
          '123456': [{ type: 'messenger', call_count: 100, estimated_time_to_regain_access: 3 }],
        }),
      },
    );
    expect(withBucu).toMatchObject({
      kind: 'rate_limited',
      retryable: true,
      retryAfterMs: 180_000,
    });

    // Huge header values are safely bounded.
    const bounded = classifyMetaError(
      429,
      {},
      {
        retryAfter: '999999',
        businessUseCaseUsage: JSON.stringify({ biz: [{ estimated_time_to_regain_access: 9999 }] }),
      },
    );
    expect(bounded.retryAfterMs).toBeLessThanOrEqual(60 * 60_000);

    // Pair rate limit 131056 sets pairRateLimited: true.
    const pair = classifyMetaError(400, { error: { code: 131056, fbtrace_id: 'pair-trace' } });
    expect(pair).toMatchObject({
      kind: 'rate_limited',
      retryable: true,
      pairRateLimited: true,
      code: 131056,
      fbtraceId: 'pair-trace',
    });
  });

  it('classifies transient codes and is_transient flag as retryable', () => {
    for (const code of [1, 2, 131000, 131016, 131057]) {
      expect(classifyMetaError(500, { error: { code } })).toMatchObject({
        kind: 'transient',
        retryable: true,
        invalidPayload: false,
        code,
      });
    }
    expect(classifyMetaError(400, { error: { code: 9999, is_transient: true } })).toMatchObject({
      kind: 'transient',
      retryable: true,
      code: 9999,
    });
  });

  it('handles unparseable/5xx bodies safely and never leaks raw tokens or PII into reason', () => {
    expect(classifyMetaError(503, null)).toMatchObject({
      kind: 'unknown',
      retryable: false,
      invalidPayload: false,
      reason: 'Provider did not confirm delivery.',
    });
    expect(classifyMetaError(502, 'upstream gateway timeout')).toMatchObject({
      kind: 'unknown',
      retryable: false,
      invalidPayload: false,
    });

    const withSecretMessage = classifyMetaError(401, {
      error: {
        code: 190,
        message: 'Invalid OAuth access token EAASECRET12345 for +66812345678',
        fbtrace_id: 'trace-auth',
      },
    });
    expect(withSecretMessage.reason).not.toContain('EAASECRET12345');
    expect(withSecretMessage.reason).not.toContain('+66812345678');
    expect(withSecretMessage.reason).toContain('Meta code 190');
    expect(withSecretMessage.reason).toContain('trace trace-auth');
  });
});

describe('retry backoff', () => {
  it('adds under one second of jitter, clamping a bad random source', () => {
    expect(withJitter(2000, () => 0)).toBe(2000);
    expect(withJitter(2000, () => 0.5)).toBe(2500);
    expect(withJitter(2000, () => 0.9999)).toBe(2999);
    expect(withJitter(2000, () => 1)).toBe(2999);
    expect(withJitter(2000, () => -1)).toBe(2000);
    for (let i = 0; i < 50; i++) {
      const delay = withJitter(4000);
      expect(delay).toBeGreaterThanOrEqual(4000);
      expect(delay).toBeLessThan(5000);
    }
  });

  it('waits 4^attempt s for the pair limit, honours a longer hint up to 5 min, else jitters 2^attempt s', () => {
    const half = () => 0.5;
    expect(rejectedRetryDelayMs({ attempt: 1, pairRateLimited: true, retryAfterMs: 60_000 }, half)).toBe(4_000);
    expect(rejectedRetryDelayMs({ attempt: 2, pairRateLimited: true }, half)).toBe(16_000);
    expect(rejectedRetryDelayMs({ attempt: 1, retryAfterMs: 45_000 }, half)).toBe(45_000);
    expect(rejectedRetryDelayMs({ attempt: 1, retryAfterMs: 60 * 60_000 }, half)).toBe(300_000);
    expect(rejectedRetryDelayMs({ attempt: 3, retryAfterMs: 1_000 }, half)).toBe(8_500);
    expect(rejectedRetryDelayMs({ attempt: 1 }, half)).toBe(2_500);
    expect(rejectedRetryDelayMs({ attempt: 2, retryAfterMs: -5 }, () => 0)).toBe(4_000);
  });
});
