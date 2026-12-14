import { afterEach, describe, expect, it, vi } from 'vitest';
import { graphMessageId, graphSend, graphUrl, requestJson } from './graphClient';

afterEach(() => { vi.useRealTimers(); });

const url = 'https://graph.facebook.com/v25.0/page-1/messages';
const answer = (status: number, body?: unknown, headers?: Record<string, string>) =>
  vi.fn<typeof fetch>(async () => body === undefined ? new Response(null, { status, headers }) : Response.json(body, { status, headers }));
/** A transport that never answers until its signal aborts, like a hung connection. */
const hung = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
}));

describe('graphUrl', () => {
  it('uses one default version, a valid per-channel override, and the Instagram Login host', () => {
    expect(graphUrl('facebook', {}, 'page-1/messages')).toBe('https://graph.facebook.com/v25.0/page-1/messages');
    expect(graphUrl('whatsapp', { WHATSAPP_GRAPH_API_VERSION: 'v24.0' }, 'phone-1/messages')).toBe('https://graph.facebook.com/v24.0/phone-1/messages');
    expect(graphUrl('instagram', { INSTAGRAM_GRAPH_API_VERSION: 'latest', FACEBOOK_GRAPH_API_VERSION: 'v20.0' }, 'ig-1/messages'))
      .toBe('https://graph.instagram.com/v25.0/ig-1/messages');
  });
});

describe('graphMessageId', () => {
  it('reads Messenger/Instagram message_id and WhatsApp messages[0].id, and nothing else', () => {
    expect(graphMessageId({ recipient_id: 'psid', message_id: 'm_1' })).toBe('m_1');
    expect(graphMessageId({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.1' }] })).toBe('wamid.1');
    expect(graphMessageId({ messages: [] })).toBeUndefined();
    expect(graphMessageId({ sentMessages: [{ id: 'line-1' }] })).toBeUndefined();
    expect(graphMessageId(undefined)).toBeUndefined();
  });
});

describe('graphSend', () => {
  it('posts JSON with the bearer token and returns the provider message id', async () => {
    const transport = answer(200, { message_id: 'm_1' });
    expect(await graphSend(url, 'tok', { recipient: { id: 'psid' } }, { transport })).toEqual({
      state: 'sent', status: 200, providerMessageId: 'm_1', providerMessageIds: ['m_1'],
    });
    const [calledUrl, init] = transport.mock.calls[0];
    expect(calledUrl).toBe(url);
    expect(init).toMatchObject({ method: 'POST', headers: { authorization: 'Bearer tok', 'content-type': 'application/json' }, body: '{"recipient":{"id":"psid"}}' });
    expect(await graphSend(url, 'tok', {}, { transport: answer(200) })).toEqual({ state: 'sent', status: 200 });
  });

  it.each([
    ['window closed', 400, { code: 10, error_subcode: 2018278 }, { retryable: false }],
    ['transient', 400, { code: 131000 }, { retryable: true }],
    ['auth', 401, { code: 190 }, { retryable: false }],
    ['recipient unavailable', 400, { code: 131026 }, { retryable: false }],
    ['policy', 400, { code: 368 }, { retryable: false }],
    ['invalid payload', 400, { code: 100 }, { retryable: false, invalidPayload: true }],
    ['unknown', 400, { code: 999 }, { retryable: false }],
  ])('rejects a classified %s error with its Meta code and trace', async (_kind, status, error, expected) => {
    const result = await graphSend(url, 'tok', {}, { transport: answer(status, { error: { ...error, fbtrace_id: 'tr-1' } }) });
    expect(result).toMatchObject({ state: 'rejected', status, code: error.code, fbtraceId: 'tr-1', ...expected });
    expect(result.invalidPayload ?? false).toBe(expected.invalidPayload ?? false);
    expect(result.reason).toContain(`Meta code ${error.code}`);
  });

  it('takes the longer of Retry-After and X-Business-Use-Case-Usage for throttling', async () => {
    const usage = JSON.stringify({ 'page-1': [{ type: 'messenger', estimated_time_to_regain_access: 2 }] });
    expect(await graphSend(url, 'tok', {}, { transport: answer(400, { error: { code: 80006 } }, { 'retry-after': '30', 'x-business-use-case-usage': usage }) }))
      .toMatchObject({ state: 'rejected', retryable: true, retryAfterMs: 120_000, code: 80006 });
    expect(await graphSend(url, 'tok', {}, { transport: answer(429, undefined, { 'retry-after': '45' }) }))
      .toMatchObject({ state: 'rejected', status: 429, retryable: true, retryAfterMs: 45_000 });
  });

  it('marks the WhatsApp pair rate limit (131056)', async () => {
    expect(await graphSend(url, 'tok', {}, { transport: answer(400, { error: { code: 131056 } }) }))
      .toMatchObject({ state: 'rejected', retryable: true, pairRateLimited: true, code: 131056 });
  });

  it('keeps 5xx, network failures and timeouts uncertain', async () => {
    expect(await graphSend(url, 'tok', {}, { transport: answer(502) }))
      .toEqual({ state: 'uncertain', status: 502, reason: 'Provider did not confirm delivery' });
    const withBody = await graphSend(url, 'tok', {}, { transport: answer(500, { error: { code: 2, is_transient: true, fbtrace_id: 'tr-5' } }) });
    expect(withBody).toMatchObject({ state: 'uncertain', status: 500, fbtraceId: 'tr-5' });
    expect(withBody.reason).toContain('Meta code 2');
    expect(await graphSend(url, 'tok', {}, { transport: vi.fn<typeof fetch>(async () => { throw new TypeError('fetch failed'); }) }))
      .toEqual({ state: 'uncertain', reason: 'Provider delivery may have succeeded' });

    vi.useFakeTimers();
    const pending = graphSend(url, 'tok', {}, { transport: hung });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await pending).toEqual({ state: 'uncertain', reason: 'Provider delivery may have succeeded' });
  });
});

describe('requestJson', () => {
  it('GETs with the bearer token and stops on its own timeout or the caller signal', async () => {
    const transport = answer(200, { name: 'Guest' });
    expect(await requestJson('https://graph.facebook.com/v25.0/psid', 'tok', undefined, { transport })).toMatchObject({ ok: true, status: 200, body: { name: 'Guest' } });
    expect(transport.mock.calls[0][1]).toMatchObject({ headers: { authorization: 'Bearer tok' } });
    expect(transport.mock.calls[0][1]).not.toHaveProperty('method');

    vi.useFakeTimers();
    const timedOut = requestJson(url, 'tok', undefined, { transport: hung, timeoutMs: 1_500 });
    const timedOutCheck = expect(timedOut).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1_500);
    await timedOutCheck;

    const controller = new AbortController();
    const cancelled = requestJson(url, 'tok', { a: 1 }, { transport: hung, signal: controller.signal });
    controller.abort();
    await expect(cancelled).rejects.toThrow();
  });
});
