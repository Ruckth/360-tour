import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inviteCodeForPath } from '../../src/lib/marketing/proxy';

// Guest invite links (`/i/<code>`) resolve in the Start request middleware
// (src/start-app/site-redirect.server.ts) before short links and locale routing.
const mocks = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn(), waitUntil: vi.fn(), cookie: undefined as string | undefined, setCookie: vi.fn() }));
vi.mock('convex/browser', () => ({ ConvexHttpClient: class { query = mocks.query; mutation = mocks.mutation; } }));
vi.mock('@vercel/functions', () => ({ waitUntil: mocks.waitUntil }));
vi.mock('@tanstack/react-start/server', () => ({ getCookie: () => mocks.cookie, setCookie: mocks.setCookie, setResponseHeader: vi.fn() }));
import { siteRedirect } from '../../src/start-app/site-redirect.server';

const offer = { firstName: 'Mali', offers: [] };

describe('invite path', () => {
  it.each([['/i/MALI7K', 'MALI7K'], ['/i/mali7k', 'MALI7K'], ['/i/Mali7k/', 'MALI7K'], ['/i/GUEST4X9Q', 'GUEST4X9Q']])('reads %s', (path, code) => {
    expect(inviteCodeForPath(path)).toBe(code);
  });
  it.each(['/i', '/i/', '/i/AB', '/i/ABCDEFGHIJKLM', '/i/MALI-7K', '/i/__invite_stays', '/i/MALI7K/x', '/th/i/MALI7K', '/x/MALI7K', '/i/%4D%41%4C%49'])('ignores %s', path => {
    expect(inviteCodeForPath(path)).toBeNull();
  });
});

describe('invite redirect', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_CONVEX_URL', 'https://example.convex.cloud');
    vi.clearAllMocks();
    mocks.cookie = undefined;
    mocks.query.mockResolvedValue(offer);
    mocks.mutation.mockResolvedValue(null);
  });
  afterEach(() => vi.unstubAllEnvs());
  const call = (path: string, ua = 'Mozilla/5.0', headers: Record<string, string> = {}) =>
    siteRedirect(new Request('https://book.example' + path, { headers: { 'user-agent': ua, ...headers } }));

  it('sends a known code home with ?invite=, uncached, and counts the open without waiting', async () => {
    mocks.mutation.mockImplementation(() => new Promise(() => {}));
    const response = await call('/i/mali7k');
    expect(response?.status).toBe(302);
    expect(response?.headers.get('location')).toBe('https://book.example/?invite=MALI7K');
    expect(response?.headers.get('cache-control')).toBe('no-store');
    expect(mocks.query).toHaveBeenCalledWith(expect.anything(), { code: 'MALI7K' });
    expect(mocks.mutation).toHaveBeenCalledWith(expect.anything(), { code: 'MALI7K', bot: false });
    expect(mocks.waitUntil).toHaveBeenCalledOnce();
  });

  it.each<[string, string | undefined, Record<string, string>]>([
    ['cookie', 'th', {}], ['accept-language', undefined, { 'accept-language': 'th,en;q=0.8' }],
  ])('lands in the visitor language (%s)', async (_label, cookie, headers) => {
    mocks.cookie = cookie;
    const response = await call('/i/MALI7K/', 'Mozilla/5.0', headers);
    expect(response?.headers.get('location')).toBe('https://book.example/th?invite=MALI7K');
  });

  it('marks bots on the open it records', async () => {
    expect((await call('/i/MALI7K', 'Slackbot-LinkExpanding 1.0'))?.status).toBe(302);
    expect(mocks.mutation).toHaveBeenCalledWith(expect.anything(), { code: 'MALI7K', bot: true });
  });

  it('falls through to normal routing for unknown codes, resolver failures and a missing backend', async () => {
    mocks.query.mockResolvedValue(null);
    expect((await call('/i/NOPE42'))?.status).not.toBe(302);
    mocks.query.mockRejectedValue(new Error('offline'));
    expect((await call('/i/MALI7K'))?.status).not.toBe(302);
    vi.stubEnv('VITE_CONVEX_URL', '');
    mocks.query.mockResolvedValue(offer);
    expect((await call('/i/MALI7K'))?.status).not.toBe(302);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('leaves other paths to short links and locale routing', async () => {
    mocks.query.mockResolvedValue(null);
    await call('/rooms');
    await call('/i/MALI-7K');
    expect(mocks.query).not.toHaveBeenCalledWith(expect.anything(), { code: expect.any(String) });
  });
});
