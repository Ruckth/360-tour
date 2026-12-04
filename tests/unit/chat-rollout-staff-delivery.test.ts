import { expect, it } from 'vitest';
import { deliverAdminReply } from '@/lib/admin/reply-delivery';

it('sends the entire Instagram staff reply in valid UTF-8 chunks', async () => {
  const content = 'ก'.repeat(332) + '🏖️' + 'ข'.repeat(68);
  const received: string[] = [];
  const transport: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    expect(body.recipient.id).toBe('guest-fixture');
    received.push(body.message.text);
    return new Response('{}');
  };

  await deliverAdminReply(
    { channel: 'instagram', recipient: 'guest-fixture', content, requestId: 'staff-reply-fixture' },
    { INSTAGRAM_ACCESS_TOKEN: 'test-token' },
    transport,
  );
  expect(received.length).toBeGreaterThan(1);
  for (const part of received) {
    expect(new TextEncoder().encode(part).byteLength).toBeLessThanOrEqual(1000);
  }
  expect(received.join('')).toBe(content);
});
