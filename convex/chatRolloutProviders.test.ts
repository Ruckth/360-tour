// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import { adapters } from './messaging/channels';
import { createHarness } from './testing/harness';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('INSTAGRAM_ACCESS_TOKEN', 'test-token');
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'test-token');
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function socialEvent(channel: 'instagram' | 'facebook') {
  const t = createHarness(convexTest);
  await t.mutation(internal.messaging.ingress.accept, {
    channel,
    events: [{ eventKey: 'inbound-one', recipient: 'recipient-one', eventType: 'message', messageText: 'Which villas are available?' }],
  });
  const event = await t.run(ctx => ctx.db.query('channelEvents').first());
  if (!event) throw new Error('Expected an accepted inbound event');
  return event;
}

it('sends all Instagram text in complete UTF-8 chunks at or below 1,000 bytes', async () => {
  vi.stubEnv('MESSAGING_RICH_CARDS', '');
  const event = await socialEvent('instagram');
  const text = 'ก'.repeat(332) + '🏖️' + 'ข'.repeat(68);
  const parts: string[] = [];
  const transport: typeof fetch = async (_input, init) => {
    parts.push(JSON.parse(String(init?.body)).message.text);
    return new Response('{}');
  };

  expect(await adapters.instagram.send({ event, text, siteUrl: 'https://example.test', transport })).toMatchObject({ state: 'sent' });
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts) {
    expect(part).not.toContain('\uFFFD');
    expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(1000);
  }
  expect(parts.join('')).toBe(text);
});

it.each(['facebook', 'instagram'] as const)('falls back from a known %s template rejection to usable text', async channel => {
  vi.stubEnv('MESSAGING_RICH_CARDS', channel);
  const event = await socialEvent(channel);
  const villaUrl = 'https://example.test/villas/pool';
  const payloads: unknown[] = [];
  const transport: typeof fetch = async (_input, init) => {
    payloads.push(JSON.parse(String(init?.body)).message);
    return payloads.length === 1 ? Response.json({ error: { code: 100 } }, { status: 400 }) : new Response('{}');
  };

  const result = await adapters[channel].send({
    event,
    text: 'Explore the pool villa.',
    siteUrl: 'https://example.test',
    transport,
    card: { kind: 'property', items: [{ title: 'Pool villa', lines: [], actions: [{ type: 'uri', label: 'View villa', url: villaUrl }] }] },
  });
  expect(payloads[0]).toMatchObject({ attachment: { type: 'template', payload: { template_type: 'generic' } } });
  expect(payloads[1]).toMatchObject({ text: expect.stringContaining(villaUrl) });
  expect(payloads).toHaveLength(2);
  expect(result.state).toBe('sent');
});

it('keeps WhatsApp events for one BSUID together when the phone is omitted or later supplied', async () => {
  const t = createHarness(convexTest);
  const bsuid = 'US.1234567890123456';
  const phone = '15550001111';
  for (const [index, from] of [undefined, phone, undefined].entries()) {
    const events = await adapters.whatsapp.normalize({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'business-phone' },
        contacts: [{ user_id: bsuid, ...(from ? { wa_id: from } : {}), profile: { name: 'Guest' } }],
        messages: [{ user_id: bsuid, ...(from ? { from } : {}), id: `wa-${index}`, type: 'text', text: { body: `Question ${index}` } }],
      } }] }],
    });
    await t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events });
  }

  const { events, sessions, messages } = await t.run(async ctx => ({
    events: await ctx.db.query('channelEvents').take(4),
    sessions: await ctx.db.query('conversations').take(4),
    messages: await ctx.db.query('messages').take(4),
  }));
  expect(sessions).toHaveLength(1);
  expect(events.map(event => event.recipient)).toEqual([bsuid, bsuid, bsuid]);
  expect(events.map(event => event.sessionId)).toEqual(Array(3).fill(sessions[0]._id));
  expect(messages.map(message => message.content)).toEqual(['Question 0', 'Question 1', 'Question 2']);
});

it.each([1, 2, 10])('keeps %i Messenger card items and sends labels within the provider limit', async count => {
  vi.stubEnv('MESSAGING_RICH_CARDS', 'facebook');
  const event = await socialEvent('facebook');
  const titles = Array.from({ length: count }, (_, index) => `Villa ${index + 1}`);
  const longLabel = 'Explore all the details for this villa';
  const payloads: unknown[] = [];
  const transport: typeof fetch = async (_input, init) => {
    payloads.push(JSON.parse(String(init?.body)).message);
    return new Response('{}');
  };

  const result = await adapters.facebook.send({
    event,
    text: 'Explore these villas.',
    siteUrl: 'https://example.test',
    transport,
    card: { kind: 'property', items: titles.map((title, index) => ({
      title,
      lines: [],
      actions: [{ type: 'uri', label: longLabel, url: `https://example.test/villas/${index + 1}` }],
    })) },
  });
  expect(payloads).toContainEqual(expect.objectContaining({
    attachment: expect.objectContaining({
      payload: expect.objectContaining({
        elements: titles.map((title, index) => expect.objectContaining({
          title,
          buttons: expect.arrayContaining([expect.objectContaining({
            title: expect.stringMatching(/^.{1,20}$/u),
            url: `https://example.test/villas/${index + 1}`,
          })]),
        })),
      }),
    }),
  }));
  expect(result.state).toBe('sent');
});

it('does not try a second Messenger delivery after an ambiguous provider failure', async () => {
  vi.stubEnv('MESSAGING_RICH_CARDS', 'facebook');
  const event = await socialEvent('facebook');
  const transport = vi.fn(async () => new Response('{}', { status: 503 }));
  const result = await adapters.facebook.send({
    event,
    text: 'Explore the pool villa.',
    siteUrl: 'https://example.test',
    transport,
    card: { kind: 'property', items: [{ title: 'Pool villa', lines: [], actions: [{ type: 'uri', label: 'View villa', url: 'https://example.test/villas/pool' }] }] },
  });
  expect(result.state).toBe('uncertain');
  expect(transport).toHaveBeenCalledTimes(1);
});
