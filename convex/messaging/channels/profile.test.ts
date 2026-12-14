import { afterEach, expect, it, vi } from 'vitest';
import { fetchChannelProfile } from './profile';

afterEach(() => { vi.unstubAllEnvs(); });

it('treats a 200 without a readable JSON body as a failed profile read', async () => {
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fb-tok');
  const reply = (body: string) => vi.fn<typeof fetch>(async () => new Response(body, { status: 200 }));
  expect(await fetchChannelProfile('facebook', 'psid-1', reply(''))).toEqual({ ok: false, attempted: true });
  expect(await fetchChannelProfile('facebook', 'psid-1', reply('<html>'))).toEqual({ ok: false, attempted: true });
  expect(await fetchChannelProfile('facebook', 'psid-1', reply('{"first_name":"Ann","last_name":"Lee"}'))).toEqual({ ok: true, attempted: true, name: 'Ann Lee' });

  // A caller that aborted during the read is not counted as an attempt.
  const controller = new AbortController();
  const aborting = vi.fn<typeof fetch>(async () => { controller.abort(); return new Response('', { status: 200 }); });
  expect(await fetchChannelProfile('facebook', 'psid-1', undefined, aborting, controller.signal)).toEqual({ ok: false, attempted: false });
});
