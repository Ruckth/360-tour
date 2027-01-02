// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { createChatHarness } from '../testing/harness';
import { asTestOwner } from '../testing/staff.test-support';
import { adapters } from './channels';
import { startLineLoadingIndicator } from './channels/line';
import { fetchLinePushQuota } from './channels/lineQuota';
import { META_TYPING_REFRESH_MS, startMetaTypingIndicator } from './channels/metaSignals';
import { fetchChannelProfile } from './channels/profile';
import { runTurnHandler } from '../concierge/runTurn';
import { lineReplyMessages, metaReplyMessages, splitUtf8Text, utf8ByteLength } from '../shared/richMessages';
import type { ReplyCard } from '../shared/replyCards';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const sampleCard: ReplyCard = {
  kind: 'properties',
  items: [
    {
      title: 'Tideglass Pool Residence',
      lines: ['฿18,400 / per night', '4 guests'],
      imageUrl: 'https://images.unsplash.com/villa-1.jpg',
      actions: [
        { type: 'message', label: 'Details', id: 'card:v1:property:pool-villa', text: 'Show details for villa pool-villa.' },
        { type: 'uri', label: 'View 360° tour', url: 'https://resort.example/rooms/pool-villa?tour=1' },
      ],
    },
  ],
};

describe('Messenger and Instagram cards, postbacks and UTF-8 limits', () => {
  it('keeps links intact and preserves Thai combining marks across 1,000-byte UTF-8 chunks', () => {
    const url = 'https://resort.example/rooms/pool-villa?tour=1&checkIn=2027-02-14';
    const text = `${'น้ำที่พัก'.repeat(35)} ${url} ${'ขอบคุณครับ'.repeat(20)}`;
    const parts = splitUtf8Text(text, 1000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(text);
    for (const part of parts) {
      expect(utf8ByteLength(part)).toBeLessThanOrEqual(1000);
      expect(part).not.toContain('\uFFFD');
    }
    expect(parts.some(part => part.includes(url))).toBe(true);
  });

  it('sends Instagram generic template plus permanent desktop-readable text and quick replies', async () => {
    vi.stubEnv('INSTAGRAM_ACCESS_TOKEN', 'ig-token');
    const t = await createChatHarness(convexTest);
    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'instagram',
      events: [{ eventKey: 'ig-1', recipient: 'ig-user-1', accountId: 'ig-biz-1', eventType: 'message', messageText: 'Show villas' }],
    });
    const event = (await t.run(ctx => ctx.db.query('channelEvents').take(1)))[0];
    const payloads: Array<{ recipient: { id: string }; message: Record<string, unknown> }> = [];
    const transport: typeof fetch = async (_url, init) => {
      payloads.push(JSON.parse(String(init?.body)));
      return new Response('{}');
    };

    const result = await adapters.instagram.send({ event, text: 'Tideglass Pool Residence is free.', card: sampleCard, siteUrl: 'https://resort.example', transport });
    expect(result.state).toBe('sent');
    expect(payloads).toHaveLength(2);
    expect(payloads[0].message).toMatchObject({
      attachment: {
        type: 'template',
        payload: {
          template_type: 'generic',
          elements: [{
            title: 'Tideglass Pool Residence',
            buttons: [
              { type: 'postback', title: 'Details', payload: 'card:v1:property:pool-villa' },
              { type: 'web_url', title: 'View 360° tour', url: 'https://resort.example/rooms/pool-villa?tour=1' },
            ],
          }],
        },
      },
    });
    // Instagram desktop web cannot render generic templates or quick replies, so the permanent text preserves the URL.
    expect(payloads[1].message.text).toContain('https://resort.example/rooms/pool-villa?tour=1');
    expect(payloads[1].message.text).toContain('Tideglass Pool Residence is free.');
    expect(payloads[1].message.quick_replies).toEqual(expect.arrayContaining([
      expect.objectContaining({ content_type: 'text', payload: 'intent=availability&locale=en' }),
    ]));
  });

  it('does not fall back on non-payload errors (24h window closed) and marks partial acceptance uncertain', async () => {
    vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fb-token');
    const t = await createChatHarness(convexTest);
    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'facebook',
      events: [{ eventKey: 'fb-1', recipient: 'fb-user-1', accountId: 'page-1', eventType: 'message', messageText: 'Hi' }],
    });
    const event = (await t.run(ctx => ctx.db.query('channelEvents').take(1)))[0];

    const windowClosed = vi.fn(async () => Response.json({ error: { code: 10, error_subcode: 2018278 } }, { status: 400 }));
    expect(await adapters.facebook.send({ event, text: 'Hi', card: sampleCard, siteUrl: 'https://resort.example', transport: windowClosed })).toMatchObject({ state: 'rejected' });
    expect(windowClosed).toHaveBeenCalledTimes(1);

    const partialFailure = vi.fn()
      .mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(Response.json({ error: { code: 100 } }, { status: 400 }));
    expect(await adapters.facebook.send({ event, text: 'Hi', card: sampleCard, siteUrl: 'https://resort.example', transport: partialFailure })).toMatchObject({ state: 'uncertain' });
    expect(partialFailure).toHaveBeenCalledTimes(2);
  });

  it.each(['facebook', 'instagram'] as const)('decodes %s postbacks and quick replies into human-readable intent and never exposes opaque IDs', async channel => {
    const objectType = channel === 'facebook' ? 'page' : 'instagram';
    const events = await adapters[channel].normalize({
      object: objectType,
      entry: [{
        messaging: [
          { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, timestamp: Date.now(), postback: { mid: 'pb-1', title: 'Details', payload: 'card:v1:property:pool-villa' } },
          { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, timestamp: Date.now(), postback: { mid: 'pb-2', title: '90 min', payload: 'card:v2:s:thai-massage:th:90' } },
          { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, timestamp: Date.now(), postback: { mid: 'pb-3', title: 'Prices', payload: 'intent=pricing&locale=th' } },
          { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, timestamp: Date.now(), message: { mid: 'qr-1', text: 'Check dates', quick_reply: { payload: 'intent=availability&locale=en' } } },
          { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, timestamp: Date.now(), postback: { mid: 'pb-opaque', title: 'Confirm booking', payload: 'OPAQUE_RAW_ID_999' } },
          { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, timestamp: Date.now(), postback: { mid: 'pb-evil', title: 'Yes', payload: 'card:v1:confirm:proposal-1' } },
        ],
      }],
    });

    expect(events[0]).toMatchObject({ eventType: 'postback', messageText: 'Show details for villa pool-villa.', postbackData: 'card:v1:property:pool-villa' });
    expect(events[1]).toMatchObject({ eventType: 'postback', messageText: 'สนใจบริการ thai-massage · 90 นาที.' });
    expect(events[2]).toMatchObject({ eventType: 'postback', messageText: 'ดูราคา' });
    expect(events[3]).toMatchObject({ eventType: 'message', messageText: 'Check dates', postbackData: 'intent=availability&locale=en' });
    expect(events[4]).toMatchObject({ eventType: 'postback', messageText: undefined });
    expect(events[5]).toMatchObject({ eventType: 'postback', messageText: undefined });

    const t = await createChatHarness(convexTest);
    await t.mutation(internal.messaging.ingress.accept, { channel, events });
    const messages = await t.run(ctx => ctx.db.query('messages').take(10));
    expect(messages.map(m => m.content)).toEqual([
      'Show details for villa pool-villa.',
      'สนใจบริการ thai-massage · 90 นาที.',
      'ดูราคา',
      'Check dates',
    ]);
    expect(messages.some(m => m.content.includes('OPAQUE_RAW_ID_999') || m.content.includes('card:v1:'))).toBe(false);
  });

  it('caps Meta generic templates at 10 elements and 3 buttons without mutating the card', () => {
    const bigCard: ReplyCard = {
      kind: 'services',
      catalog: { label: 'See all services', url: 'https://resort.example/services' },
      items: Array.from({ length: 12 }, (_, i) => ({
        title: `Service ${i + 1}`,
        lines: ['฿1,500', '60 min'],
        actions: [
          { type: 'message', label: '60 min', id: `card:v2:s:svc-${i}:en:60`, text: '60 min' },
          { type: 'message', label: '90 min', id: `card:v2:s:svc-${i}:en:90`, text: '90 min' },
          { type: 'message', label: '120 min', id: `card:v2:s:svc-${i}:en:120`, text: '120 min' },
        ],
      })),
    };
    const snapshot = JSON.stringify(bigCard);
    const messages = metaReplyMessages('facebook', 'Choose a service', bigCard, 'en');
    const first = messages[0];
    if (!('attachment' in first)) throw new Error('Expected generic template');
    expect(first.attachment.payload.elements).toHaveLength(10);
    for (const el of first.attachment.payload.elements) {
      expect(el.buttons?.length).toBeLessThanOrEqual(3);
    }
    expect(JSON.stringify(bigCard)).toBe(snapshot);
  });
});

describe('WhatsApp BSUID, optional phone, account scope and legacy continuity', () => {
  it('stores BSUID separately from phone, sends via recipient field, and shares addressing with staff claim', async () => {
    vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'wa-token');
    const t = await createChatHarness(convexTest);
    const admin = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner-wa' });
    const bsuid = 'TH.9876543210987654';

    const events = await adapters.whatsapp.normalize({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'wa-account-1' },
        contacts: [{ user_id: bsuid, profile: { name: 'Narin' } }],
        messages: [{ from_user_id: bsuid, id: 'wamid-bsuid-1', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Sawasdee' } }],
      } }] }],
    });
    await t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events });

    const [session] = await t.run(ctx => ctx.db.query('conversations').take(5));
    expect(session.channelRecipientId).toBe(bsuid);
    expect(session.channelAccountId).toBe('wa-account-1');
    expect(session.visitorPhone).toBeUndefined();
    expect(session.visitorContactHandle).toBeUndefined();
    expect(session.visitorName).toBe('Narin');

    // AI outbound uses `recipient` (not `to`) and account-scoped phone_number_id.
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    const transport = vi.fn(async () => new Response('{}'));
    expect(await adapters.whatsapp.send({ event, text: 'Hello Narin', siteUrl: 'https://resort.example', transport })).toMatchObject({ state: 'sent' });
    const [url, init] = transport.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/wa-account-1/messages');
    const body = JSON.parse(String(init.body));
    expect(body.recipient).toBe(bsuid);
    expect(body.to).toBeUndefined();

    // Staff reply claim resolves the exact same BSUID and accountId.
    const claim = await admin.mutation(api.messaging.adminReply.claim, {
      sessionId: session._id,
      requestId: '9a799f46-f3a7-455e-8e5c-58b9e6200191',
      content: 'Welcome to the resort!',
    });
    expect(claim).toMatchObject({ state: 'new', channel: 'whatsapp', recipient: bsuid, accountId: 'wa-account-1' });
  });

  it('preserves continuity for legacy phone-keyed conversations without permitting unauthorized merges across BSUIDs or accounts', async () => {
    const t = await createChatHarness(convexTest);
    const phone = '66812345678';
    // Legacy pre-rollout conversation keyed only by phone number.
    const legacyId = await t.run(ctx => ctx.db.insert('conversations', {
      channel: 'whatsapp',
      visitorId: `whatsapp:${phone}`,
      visitorPhone: phone,
      visitorContactHandle: phone,
      createdAt: Date.now() - 10_000,
    }));

    // Same guest now arrives with BSUID-A + same phone on account-1 -> upgrades legacy session in place.
    const firstWithBsuid = await adapters.whatsapp.normalize({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'acct-1' },
        contacts: [{ user_id: 'TH.AAA111', wa_id: phone, profile: { name: 'Guest A' } }],
        messages: [{ from_user_id: 'TH.AAA111', from: phone, id: 'wamid-1', type: 'text', text: { body: 'Following up' } }],
      } }] }],
    });
    await t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events: firstWithBsuid });

    const upgraded = await t.run(ctx => ctx.db.get(legacyId));
    expect(upgraded?.channelRecipientId).toBe('TH.AAA111');
    expect(upgraded?.channelAccountId).toBe('acct-1');
    expect(upgraded?.visitorPhone).toBe(phone);

    // Different BSUID-B arriving with the same recycled phone must NOT merge into BSUID-A's conversation.
    const recycledPhone = await adapters.whatsapp.normalize({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'acct-1' },
        contacts: [{ user_id: 'TH.BBB222', wa_id: phone, profile: { name: 'Guest B' } }],
        messages: [{ from_user_id: 'TH.BBB222', from: phone, id: 'wamid-2', type: 'text', text: { body: 'New owner of phone' } }],
      } }] }],
    });
    await t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events: recycledPhone });

    // Same BSUID-A arriving on a DIFFERENT WhatsApp business account must NOT merge across accounts.
    const otherAccount = await adapters.whatsapp.normalize({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'acct-2' },
        contacts: [{ user_id: 'TH.AAA111', profile: { name: 'Guest A' } }],
        messages: [{ from_user_id: 'TH.AAA111', id: 'wamid-3', type: 'text', text: { body: 'Different account' } }],
      } }] }],
    });
    await t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events: otherAccount });

    const sessions = await t.run(ctx => ctx.db.query('conversations').take(10));
    expect(sessions).toHaveLength(3);
  });
});

describe('LINE altText, loading indicator and push quota', () => {
  it('writes LINE Flex altText as a readable sentence and places quick replies on the final message', () => {
    const messages = lineReplyMessages('Here is your villa.', sampleCard, [
      { type: 'action', action: { type: 'postback', label: 'Check dates', data: 'intent=availability&locale=en', displayText: 'Check dates' } },
    ]);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({ type: 'text', text: 'Here is your villa.' });
    const flex = messages[1] as { altText: string; quickReply?: { items: unknown[] } };
    expect(flex.altText).toBe('Tideglass Pool Residence: ฿18,400 / per night, 4 guests.');
    expect(flex.quickReply?.items).toHaveLength(1);
  });

  it('starts the LINE loading indicator with clamped 5-second multiples and fails silently', async () => {
    const okTransport = vi.fn(async () => new Response('{}'));
    expect(await startLineLoadingIndicator('U-guest', { token: 'line-token', loadingSeconds: 23, transport: okTransport })).toBe(true);
    expect(okTransport).toHaveBeenCalledWith(
      'https://api.line.me/v2/bot/chat/loading/start',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ chatId: 'U-guest', loadingSeconds: 25 }),
      }),
    );

    const failingTransport = vi.fn(async () => { throw new Error('network down'); });
    expect(await startLineLoadingIndicator('U-guest', { token: 'line-token', transport: failingTransport })).toBe(false);
    expect(await startLineLoadingIndicator('U-guest', { token: '' })).toBe(false);
  });

  it('fires the LINE loading indicator at most once per admitted claim', async () => {
    const t = await createChatHarness(convexTest);
    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'line',
      events: [{ eventKey: 'line-load-1', recipient: 'U-guest-1', sourceType: 'user', eventType: 'message', messageText: 'Hi', replyToken: 'rt-1', eventTimestamp: Date.now() }],
    });
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(1));
    await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'claim-1' });
    expect(await t.mutation(internal.messaging.ingress.admit, { eventId: event._id, claimToken: 'claim-1' })).toEqual({ newlyAdmitted: true });
    // Re-running admit on the same or retried claim does not re-trigger loading.
    expect(await t.mutation(internal.messaging.ingress.admit, { eventId: event._id, claimToken: 'claim-1' })).toEqual({ newlyAdmitted: false });
  });

  it('sends a LINE reply even while the loading request is pending', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'fixture-token');
    const called: string[] = [];
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/loading/start')) {
        expect(JSON.parse(String(init?.body))).toEqual({ chatId: 'U-guest-1', loadingSeconds: 60 });
        called.push('loading');
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => {
          called.push('loading cancelled');
          reject(new Error('Request cancelled'));
        }, { once: true }));
      }
      if (url.endsWith('/message/reply')) {
        called.push('reply');
        return Promise.resolve(Response.json({}));
      }
      throw new Error(`Unexpected fixture request to ${url}`);
    }));
    const t = await createChatHarness(convexTest);
    await t.mutation(internal.messaging.ingress.accept, { channel: 'line', events: [{
      eventKey: 'line-follow-loading', recipient: 'U-guest-1', sourceType: 'user', eventType: 'follow',
      profileName: 'Hana Sato', replyToken: 'fixture-reply-token', eventTimestamp: Date.now(),
    }] });
    const event = await t.run(ctx => ctx.db.query('channelEvents').first());
    if (!event) throw new Error('Missing LINE event');
    await t.action(internal.messaging.worker.run, { eventId: event._id });
    expect(called).toEqual(['loading', 'loading cancelled', 'reply']);
    expect(await t.run(ctx => ctx.db.get(event._id))).toMatchObject({ status: 'replied' });
  });

  it('resends a refused LINE card as plain text, but never after a reply-token error', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'fixture-token');
    const t = await createChatHarness(convexTest);
    await t.mutation(internal.messaging.ingress.accept, { channel: 'line', events: [{
      eventKey: 'line-card-refused', recipient: 'U-guest-1', sourceType: 'user', eventType: 'message',
      messageText: 'Show villas', replyToken: 'fixture-reply-token', eventTimestamp: Date.now(),
    }] });
    const event = await t.run(ctx => ctx.db.query('channelEvents').first());
    if (!event) throw new Error('Missing LINE event');
    const replying = (first: Response) => {
      const bodies: Array<{ messages: Array<{ type: string }> }> = [];
      const transport: typeof fetch = async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return bodies.length === 1 ? first : Response.json({});
      };
      return { bodies, transport };
    };

    const refused = replying(new Response('{"message":"The request body has 1 error(s)"}', { status: 400 }));
    expect(await adapters.line.send({ event, text: 'Choose a villa', card: sampleCard, siteUrl: 'https://resort.example', transport: refused.transport })).toMatchObject({ state: 'sent' });
    expect(refused.bodies.map(body => body.messages.map(message => message.type))).toEqual([['text', 'flex'], ['text']]);

    const spent = replying(new Response('{"message":"Invalid reply token"}', { status: 400 }));
    expect(await adapters.line.send({ event, text: 'Choose a villa', card: sampleCard, siteUrl: 'https://resort.example', transport: spent.transport })).toMatchObject({ state: 'uncertain' });
    expect(spent.bodies).toHaveLength(1);
  });

  it('fetches LINE push quota and flags low (<10%) and exhausted states accurately', async () => {
    expect(await fetchLinePushQuota({ token: '' })).toEqual({ state: 'unconfigured' });

    const mockEndpoints = (quota: object, consumption: object): typeof fetch => async (input) => {
      const url = String(input);
      if (url.endsWith('/quota')) return Response.json(quota);
      if (url.endsWith('/consumption')) return Response.json(consumption);
      return new Response('not found', { status: 404 });
    };

    // Exactly 10% remaining (20 of 200) -> not yet low.
    expect(await fetchLinePushQuota({ token: 'tok', now: 100, transport: mockEndpoints({ type: 'limited', value: 200 }, { totalUsage: 180 }) })).toEqual({
      state: 'limited', limit: 200, used: 180, remaining: 20, remainingRatio: 0.1, low: false, exhausted: false, fetchedAt: 100,
    });

    // Below 10% remaining (19 of 200) -> low warning.
    expect(await fetchLinePushQuota({ token: 'tok', now: 100, transport: mockEndpoints({ type: 'limited', value: 200 }, { totalUsage: 181 }) })).toMatchObject({
      state: 'limited', remaining: 19, low: true, exhausted: false,
    });

    // Exhausted (200 of 200).
    expect(await fetchLinePushQuota({ token: 'tok', now: 100, transport: mockEndpoints({ type: 'limited', value: 200 }, { totalUsage: 200 }) })).toMatchObject({
      state: 'limited', remaining: 0, low: false, exhausted: true,
    });

    // Unlimited plan.
    expect(await fetchLinePushQuota({ token: 'tok', now: 100, transport: mockEndpoints({ type: 'none' }, { totalUsage: 42 }) })).toEqual({
      state: 'unlimited', used: 42, fetchedAt: 100,
    });
  });

  it('enforces chat-desk authorization on the getPushQuota action', async () => {
    const t = await createChatHarness(convexTest);
    await expect(t.action(api.messaging.channels.line.getPushQuota, {})).rejects.toThrow(/Not authenticated/);

    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', '');
    const admin = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner-line' });
    expect(await admin.action(api.messaging.channels.line.getPushQuota, {})).toEqual({ state: 'unconfigured' });
  });
});

describe('Meta account routing, mismatch rejection, cross-channel callbacks and human-friendly labels', () => {
  it.each(['facebook', 'instagram'] as const)('targets the conversation accountId on %s, rejects mismatches before sending, and supports per-account tokens', async channel => {
    const isFb = channel === 'facebook';
    const tokenKey = isFb ? 'FACEBOOK_ACCESS_TOKEN' : 'INSTAGRAM_ACCESS_TOKEN';
    const accountKey = isFb ? 'FACEBOOK_PAGE_ID' : 'INSTAGRAM_ACCOUNT_ID';
    const tokensMapKey = isFb ? 'FACEBOOK_ACCESS_TOKENS' : 'INSTAGRAM_ACCESS_TOKENS';
    const host = isFb ? 'graph.facebook.com' : 'graph.instagram.com';

    const t = await createChatHarness(convexTest);
    await t.mutation(internal.messaging.ingress.accept, {
      channel,
      events: [{ eventKey: `${channel}-acct-1`, recipient: 'guest-1', accountId: 'acct-A', eventType: 'message', messageText: 'Hello' }],
    });
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(1));

    // Legacy single-provider deployment (no page/account ID env) still succeeds and targets /{accountId}/messages.
    vi.stubEnv(tokenKey, 'single-tok');
    const transport = vi.fn<typeof fetch>(async () => new Response('{}'));
    expect(await adapters[channel].send({ event, text: 'Hi', siteUrl: 'https://resort.example', transport })).toMatchObject({ state: 'sent' });
    expect(transport.mock.calls[0][0]).toBe(`https://${host}/v25.0/acct-A/messages`);

    // Configured account ID mismatch rejects BEFORE calling transport and marks non-retryable.
    vi.stubEnv(accountKey, 'acct-B');
    const mismatchTransport = vi.fn<typeof fetch>(async () => new Response('{}'));
    const mismatch = await adapters[channel].send({ event, text: 'Hi', siteUrl: 'https://resort.example', transport: mismatchTransport });
    expect(mismatch).toMatchObject({ state: 'rejected', retryable: false });
    expect(mismatch.reason).toContain(isFb ? 'Facebook Messenger account mismatch' : 'Instagram account mismatch');
    expect(mismatchTransport).not.toHaveBeenCalled();

    // Per-account token map selects the exact account token and skips profile lookup on mismatched accounts.
    vi.stubEnv(accountKey, '');
    vi.stubEnv(tokenKey, '');
    vi.stubEnv(tokensMapKey, JSON.stringify({ 'acct-A': 'tok-A', 'acct-B': 'tok-B' }));
    const multiTransport = vi.fn<typeof fetch>(async () => new Response('{}'));
    expect(await adapters[channel].send({ event, text: 'Hi', siteUrl: 'https://resort.example', transport: multiTransport })).toMatchObject({ state: 'sent' });
    expect(multiTransport.mock.calls[0][1]?.headers).toMatchObject({ authorization: 'Bearer tok-A' });

    const profileTransport = vi.fn<typeof fetch>(async () => Response.json({ name: 'Ananda' }));
    expect((await fetchChannelProfile(channel, 'guest-1', 'acct-A', profileTransport)).name).toBe('Ananda');
    expect(profileTransport.mock.calls[0][1]?.headers).toMatchObject({ authorization: 'Bearer tok-A' });
    expect((await fetchChannelProfile(channel, 'guest-1', 'acct-UNKNOWN', profileTransport)).name).toBeUndefined();
    expect(profileTransport).toHaveBeenCalledTimes(1);
  });

  it('reconciles a non-retryable account mismatch immediately on attempt 1 without scheduling retries', async () => {
    vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fb-tok');
    vi.stubEnv('FACEBOOK_PAGE_ID', 'configured-page');
    const t = await createChatHarness(convexTest);
    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'facebook',
      events: [{ eventKey: 'fb-mismatch-worker', recipient: 'guest-1', accountId: 'other-page', eventType: 'message', messageText: 'Hi', eventTimestamp: Date.now() }],
    });
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(1));
    await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'claim-1' });
    await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: event._id, claimToken: 'claim-1', text: 'Prepared reply', model: 'test' });
    await t.mutation(internal.messaging.worker.beginDispatch, { eventId: event._id, claimToken: 'claim-1' });
    const sendResult = await adapters.facebook.send({ event, text: 'Prepared reply', siteUrl: 'https://resort.example', transport: vi.fn() });
    expect(sendResult).toMatchObject({ state: 'rejected', retryable: false });

    await t.mutation(internal.messaging.worker.fail, {
      eventId: event._id,
      claimToken: 'claim-1',
      rejected: true,
      retryable: sendResult.retryable,
      reason: sendResult.reason,
    });
    const stored = await t.run(ctx => ctx.db.get(event._id));
    expect(stored).toMatchObject({ status: 'reconciliation', dispatchState: 'rejected' });
    expect(stored?.error).toContain('Facebook Messenger account mismatch');
    const session = await t.run(ctx => ctx.db.get(event.sessionId!));
    expect(session?.inboxSendError).toContain('Facebook Messenger account mismatch');
  });

  it.each(['facebook', 'instagram'] as const)('treats %s Contact host quick reply as an explicit callback handoff in non-English locales', async channel => {
    const objectType = channel === 'facebook' ? 'page' : 'instagram';
    const events = await adapters[channel].normalize({
      object: objectType,
      entry: [{
        id: 'acct-1',
        messaging: [
          {
            sender: { id: 'guest-th' },
            recipient: { id: 'acct-1' },
            timestamp: Date.now(),
            message: { mid: 'qr-contact-th', text: 'ติดต่อโฮสต์', quick_reply: { payload: 'intent=contact&locale=th' } },
          },
        ],
      }],
    });
    const t = await createChatHarness(convexTest);
    await t.mutation(internal.messaging.ingress.accept, { channel, events });
    const [session] = await t.run(ctx => ctx.db.query('conversations').take(2));
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(2));
    expect(session).toMatchObject({
      inboxState: 'needs_staff',
      inboxReason: 'handoff',
      inboxHandoff: true,
      handoffAcceptedMessageId: event.userMessageId,
    });

    await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'cb-claim' });
    const reply = await t.action(ctx => runTurnHandler(ctx, { eventId: event._id, claimToken: 'cb-claim' }));
    expect(reply).toMatchObject({ model: 'resort_callback', outcome: 'needs_staff' });
    expect(reply.response).toContain('ติดต่อกลับโดยเร็วที่สุด');
  });

  it('preserves overflow item URLs in Messenger companion text when a card has more than 10 items', () => {
    const bigCard: ReplyCard = {
      kind: 'properties',
      items: Array.from({ length: 12 }, (_, i) => ({
        title: `Villa ${i + 1}`,
        lines: ['฿10,000 / per night'],
        actions: [{ type: 'uri' as const, label: 'View villa', url: `https://resort.example/rooms/villa-${i + 1}` }],
      })),
    };
    const messages = metaReplyMessages('facebook', 'All villas:', bigCard, 'en');
    const companion = messages.slice(1).map(m => ('text' in m ? m.text : '')).join('');
    expect(companion).toContain('https://resort.example/rooms/villa-12');
  });

  it('uses human-friendly channel names in staff handoff alerts', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'line-tok');
    vi.stubEnv('STAFF_LINE_USER_ID', 'U-staff');
    const t = await createChatHarness(convexTest);
    const sessionId = await t.run(ctx => ctx.db.insert('conversations', { channel: 'facebook', createdAt: Date.now() }));
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await t.action(internal.messaging.alerts.sendStaffAlert, {
      sessionId,
      channel: 'facebook',
      guestName: 'Suda',
      lastMessage: 'Need help',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.messages[0].text).toContain('Guest needs help (Facebook Messenger)');
    // Who and about what; the guest's own words stay in the app.
    expect(body.messages[0].text).toContain('Suda needs help in the chat.');
    expect(body.messages[0].text).not.toContain('Need help');
    expect(body.messages[0].text).not.toContain('(facebook)');
  });
});

async function signLineBody(raw: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  return btoa(String.fromCharCode(...bytes));
}

describe('LINE multi-resort provider routing', () => {
  const BOT_NORTH = 'U0000000000000000000000000000000a';
  const BOT_SOUTH = 'U0000000000000000000000000000000b';
  const BOT_UNKNOWN = 'U00000000000000000000000000000099';

  const linePayload = (destination: string | undefined, eventId: string, text = 'Hello') => ({
    ...(destination ? { destination } : {}),
    events: [{
      webhookEventId: eventId,
      type: 'message',
      source: { type: 'user', userId: 'U-guest-1' },
      replyToken: `rt-${eventId}`,
      timestamp: Date.now(),
      message: { id: `msg-${eventId}`, type: 'text', text },
    }],
  });

  it('verifies real HTTP /line/webhook against the claimed destination secret and blocks cross-bot, unknown, missing and malformed configs', async () => {
    vi.stubEnv('LINE_CHANNEL_SECRETS', JSON.stringify({ [BOT_NORTH]: 'sec-north', [BOT_SOUTH]: 'sec-south' }));
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKENS', JSON.stringify({ [BOT_NORTH]: 'tok-north', [BOT_SOUTH]: 'tok-south' }));
    // Even if a leftover legacy global secret is present, multi-account mode must never let it authenticate unknown accounts.
    vi.stubEnv('LINE_CHANNEL_SECRET', 'legacy-global-secret');

    const t = await createChatHarness(convexTest);
    const postLine = async (payload: object, secret: string) => {
      const raw = JSON.stringify(payload);
      return await t.fetch('/line/webhook', {
        method: 'POST',
        headers: { 'x-line-signature': await signLineBody(raw, secret) },
        body: raw,
      });
    };

    // Valid signatures for two different bot accounts succeed and create isolated conversations.
    expect((await postLine(linePayload(BOT_NORTH, 'evt-north'), 'sec-north')).status).toBe(200);
    expect((await postLine(linePayload(BOT_SOUTH, 'evt-south'), 'sec-south')).status).toBe(200);

    // Cross-bot signing fails with 401 before normalizing.
    expect((await postLine(linePayload(BOT_NORTH, 'evt-cross-1'), 'sec-south')).status).toBe(401);
    expect((await postLine(linePayload(BOT_SOUTH, 'evt-cross-2'), 'sec-north')).status).toBe(401);

    // Unknown destination cannot authenticate with another bot's secret or the legacy global secret.
    expect((await postLine(linePayload(BOT_UNKNOWN, 'evt-unk-1'), 'sec-north')).status).toBe(401);
    expect((await postLine(linePayload(BOT_UNKNOWN, 'evt-unk-2'), 'legacy-global-secret')).status).toBe(401);

    // Missing destination cannot authenticate in multi-account mode.
    expect((await postLine(linePayload(undefined, 'evt-empty-1'), 'sec-north')).status).toBe(401);
    expect((await postLine(linePayload(undefined, 'evt-empty-2'), 'legacy-global-secret')).status).toBe(401);

    // Only the two legitimately signed events were persisted.
    const events = await t.run(ctx => ctx.db.query('channelEvents').take(10));
    expect(events.map(e => [e.eventKey, e.accountId])).toEqual([
      ['evt-north', BOT_NORTH],
      ['evt-south', BOT_SOUTH],
    ]);
    const sessions = await t.run(ctx => ctx.db.query('conversations').take(10));
    expect(sessions).toHaveLength(2);
    expect(sessions.map(s => s.channelAccountId).sort()).toEqual([BOT_NORTH, BOT_SOUTH]);

    // Malformed LINE_CHANNEL_SECRETS fails closed even with LINE_CHANNEL_SECRET present.
    vi.stubEnv('LINE_CHANNEL_SECRETS', '{invalid-json');
    expect((await postLine(linePayload(BOT_NORTH, 'evt-bad-cfg'), 'legacy-global-secret')).status).toBe(401);

    // Multi-bot access tokens paired with only an unpinned legacy secret also fail closed.
    vi.stubEnv('LINE_CHANNEL_SECRETS', '');
    vi.stubEnv('LINE_CHANNEL_DESTINATION', '');
    expect((await postLine(linePayload(BOT_NORTH, 'evt-unpinned-multi'), 'legacy-global-secret')).status).toBe(401);

    // Pinned single-bot destination accepts only that destination and rejects others or missing destination.
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKENS', '');
    vi.stubEnv('LINE_CHANNEL_DESTINATION', BOT_NORTH);
    expect((await postLine(linePayload(BOT_NORTH, 'evt-pinned-ok'), 'legacy-global-secret')).status).toBe(200);
    expect((await postLine(linePayload(BOT_SOUTH, 'evt-pinned-wrong'), 'legacy-global-secret')).status).toBe(401);
    expect((await postLine(linePayload(undefined, 'evt-pinned-missing'), 'legacy-global-secret')).status).toBe(401);
  });

  it('uses each destination token for profile lookup, loading indicator, AI reply, and explicit-expiry push fallback while failing closed on unknown or ambiguous accounts', async () => {
    vi.stubEnv('LINE_CHANNEL_SECRETS', JSON.stringify({ [BOT_NORTH]: 'sec-north', [BOT_SOUTH]: 'sec-south' }));
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKENS', JSON.stringify({ [BOT_NORTH]: 'tok-north', [BOT_SOUTH]: 'tok-south' }));
    const t = await createChatHarness(convexTest);

    const recordCalls: Array<{ url: string; auth: string | null }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      recordCalls.push({ url, auth: headers.get('authorization') });
      if (url.includes('/v2/bot/profile/')) {
        return Response.json({ displayName: headers.get('authorization') === 'Bearer tok-north' ? 'North Guest' : 'South Guest' });
      }
      return Response.json({});
    });
    vi.stubGlobal('fetch', mockFetch);

    // Full worker run for two different LINE bots (follow events trigger profile, loading, and reply with no live LLM call).
    const postFollow = async (destination: string, secret: string, eventId: string) => {
      const raw = JSON.stringify({
        destination,
        events: [{ webhookEventId: eventId, type: 'follow', source: { type: 'user', userId: 'U-guest-1' }, replyToken: `rt-${eventId}`, timestamp: Date.now() }],
      });
      const res = await t.fetch('/line/webhook', {
        method: 'POST',
        headers: { 'x-line-signature': await signLineBody(raw, secret) },
        body: raw,
      });
      expect(res.status).toBe(200);
    };

    await postFollow(BOT_NORTH, 'sec-north', 'follow-north');
    await postFollow(BOT_SOUTH, 'sec-south', 'follow-south');
    const [northEvent, southEvent] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    await t.action(internal.messaging.worker.run, { eventId: northEvent._id });
    await t.action(internal.messaging.worker.run, { eventId: southEvent._id });

    expect(recordCalls.filter(c => c.auth === 'Bearer tok-north').map(c => new URL(c.url).pathname)).toEqual([
      '/v2/bot/profile/U-guest-1',
      '/v2/bot/chat/loading/start',
      '/v2/bot/message/reply',
    ]);
    expect(recordCalls.filter(c => c.auth === 'Bearer tok-south').map(c => new URL(c.url).pathname)).toEqual([
      '/v2/bot/profile/U-guest-1',
      '/v2/bot/chat/loading/start',
      '/v2/bot/message/reply',
    ]);

    // Explicit reply-token expiry fallback pushes with that event's destination token.
    const pushCalls: Array<{ url: string; auth: string | null }> = [];
    const expiryTransport: typeof fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('authorization');
      pushCalls.push({ url, auth });
      if (url.endsWith('/message/reply')) return new Response('{"message":"Reply token expired"}', { status: 400 });
      return Response.json({});
    };
    expect(await adapters.line.send({ event: southEvent, text: 'Welcome to South', siteUrl: 'https://resort.example', transport: expiryTransport })).toMatchObject({ state: 'sent' });
    expect(pushCalls).toEqual([
      { url: 'https://api.line.me/v2/bot/message/reply', auth: 'Bearer tok-south' },
      { url: 'https://api.line.me/v2/bot/message/push', auth: 'Bearer tok-south' },
    ]);

    // Unknown or empty legacy destination in multi-account mode never calls transport for send, loading, or profile.
    const unusedTransport = vi.fn<typeof fetch>();
    expect((await fetchChannelProfile('line', 'U-guest-1', BOT_UNKNOWN, unusedTransport)).name).toBeUndefined();
    expect((await fetchChannelProfile('line', 'U-guest-1', undefined, unusedTransport)).name).toBeUndefined();
    expect(await startLineLoadingIndicator('U-guest-1', { accountId: BOT_UNKNOWN, transport: unusedTransport })).toBe(false);
    expect(await startLineLoadingIndicator('U-guest-1', { accountId: undefined, transport: unusedTransport })).toBe(false);

    const unknownSend = await adapters.line.send({
      event: { ...northEvent, accountId: BOT_UNKNOWN },
      text: 'Hi',
      siteUrl: 'https://resort.example',
      transport: unusedTransport,
    });
    expect(unknownSend).toMatchObject({ state: 'rejected', retryable: false });
    expect(unknownSend.reason).toContain('LINE account mismatch');

    const legacyAmbiguousSend = await adapters.line.send({
      event: { ...northEvent, accountId: undefined },
      text: 'Hi',
      siteUrl: 'https://resort.example',
      transport: unusedTransport,
    });
    expect(legacyAmbiguousSend).toMatchObject({ state: 'rejected', retryable: false });
    expect(legacyAmbiguousSend.reason).toContain('multiple accounts are configured');
    expect(unusedTransport).not.toHaveBeenCalled();
  });

  it('fetches LINE push quota for the selected thread destination and guards legacy/ambiguous threads', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKENS', JSON.stringify({ [BOT_NORTH]: 'tok-north', [BOT_SOUTH]: 'tok-south' }));
    const t = await createChatHarness(convexTest);
    const admin = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner-line-multi' });

    const [northSession, southSession, legacySession, webSession] = await t.run(async ctx => [
      await ctx.db.insert('conversations', { channel: 'line', channelAccountId: BOT_NORTH, channelRecipientId: 'U-1', visitorId: `line:${BOT_NORTH}:U-1`, createdAt: Date.now() }),
      await ctx.db.insert('conversations', { channel: 'line', channelAccountId: BOT_SOUTH, channelRecipientId: 'U-2', visitorId: `line:${BOT_SOUTH}:U-2`, createdAt: Date.now() }),
      await ctx.db.insert('conversations', { channel: 'line', channelRecipientId: 'U-3', visitorId: 'line:U-3', createdAt: Date.now() }),
      await ctx.db.insert('conversations', { channel: 'web', visitorId: 'web:1', createdAt: Date.now() }),
    ]);

    const seenTokens: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      seenTokens.push(auth);
      if (auth === 'Bearer tok-north') {
        return url.endsWith('/quota') ? Response.json({ type: 'limited', value: 200 }) : Response.json({ totalUsage: 50 });
      }
      if (auth === 'Bearer tok-south') {
        return url.endsWith('/quota') ? Response.json({ type: 'limited', value: 200 }) : Response.json({ totalUsage: 190 });
      }
      return new Response('unauthorized', { status: 401 });
    }));

    expect(await admin.action(api.messaging.channels.line.getPushQuota, { sessionId: northSession })).toMatchObject({
      state: 'limited', limit: 200, used: 50, remaining: 150, low: false, exhausted: false,
    });
    expect(await admin.action(api.messaging.channels.line.getPushQuota, { sessionId: southSession })).toMatchObject({
      state: 'limited', limit: 200, used: 190, remaining: 10, low: true, exhausted: false,
    });
    expect(seenTokens).toEqual(['Bearer tok-north', 'Bearer tok-north', 'Bearer tok-south', 'Bearer tok-south']);

    // Empty legacy thread in multi-account mode without pinned destination fails safely without hitting LINE.
    await expect(admin.action(api.messaging.channels.line.getPushQuota, { sessionId: legacySession })).rejects.toThrow(/multiple accounts are configured/);
    await expect(admin.action(api.messaging.channels.line.getPushQuota, {})).rejects.toThrow(/multiple accounts are configured/);
    expect(await admin.action(api.messaging.channels.line.getPushQuota, { sessionId: webSession })).toEqual({ state: 'unconfigured' });
    expect(seenTokens).toHaveLength(4);

    // Pinning LINE_CHANNEL_DESTINATION lets legacy threads resolve cleanly to that destination's quota.
    vi.stubEnv('LINE_CHANNEL_DESTINATION', BOT_NORTH);
    expect(await admin.action(api.messaging.channels.line.getPushQuota, { sessionId: legacySession })).toMatchObject({
      state: 'limited', remaining: 150,
    });
  });

  it('returns the LINE destination on adminReply.claim, rejects mismatched/ambiguous threads before claiming, and keeps multi-account staff LINE alerts safe', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKENS', JSON.stringify({ [BOT_NORTH]: 'tok-north', [BOT_SOUTH]: 'tok-south' }));
    const t = await createChatHarness(convexTest);
    const admin = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner-line-claim' });

    const [northSession, scopedVisitorSession, legacySession, unknownSession] = await t.run(async ctx => [
      await ctx.db.insert('conversations', { channel: 'line', channelAccountId: BOT_NORTH, channelRecipientId: 'U-1', visitorId: `line:${BOT_NORTH}:U-1`, createdAt: Date.now() }),
      await ctx.db.insert('conversations', { channel: 'line', visitorId: `line:${BOT_SOUTH}:U-2`, createdAt: Date.now() }),
      await ctx.db.insert('conversations', { channel: 'line', channelRecipientId: 'U-3', visitorId: 'line:U-3', createdAt: Date.now() }),
      await ctx.db.insert('conversations', { channel: 'line', channelAccountId: BOT_UNKNOWN, channelRecipientId: 'U-4', visitorId: `line:${BOT_UNKNOWN}:U-4`, createdAt: Date.now() }),
    ]);

    expect(await admin.mutation(api.messaging.adminReply.claim, {
      sessionId: northSession,
      requestId: '00000000-0000-4000-8000-000000000101',
      content: 'Hello from North',
    })).toEqual({ state: 'new', channel: 'line', recipient: 'U-1', accountId: BOT_NORTH });

    expect(await admin.mutation(api.messaging.adminReply.claim, {
      sessionId: scopedVisitorSession,
      requestId: '00000000-0000-4000-8000-000000000102',
      content: 'Hello from South',
    })).toEqual({ state: 'new', channel: 'line', recipient: 'U-2', accountId: BOT_SOUTH });

    await expect(admin.mutation(api.messaging.adminReply.claim, {
      sessionId: legacySession,
      requestId: '00000000-0000-4000-8000-000000000103',
      content: 'Ambiguous reply',
    })).rejects.toThrow(/multiple accounts are configured/);

    await expect(admin.mutation(api.messaging.adminReply.claim, {
      sessionId: unknownSession,
      requestId: '00000000-0000-4000-8000-000000000104',
      content: 'Unknown bot reply',
    })).rejects.toThrow(/LINE account mismatch/);

    // Failed claims never write an adminReplyAttempts row.
    const attempts = await t.run(ctx => ctx.db.query('adminReplyAttempts').take(10));
    expect(attempts).toHaveLength(2);

    // Staff LINE alerts skip safely when multiple bots are configured without a pinned default destination.
    vi.stubEnv('STAFF_LINE_USER_ID', 'U-staff');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await t.action(internal.messaging.alerts.sendStaffAlert, {
      sessionId: northSession,
      channel: 'line',
      guestName: 'Suda',
      lastMessage: 'Need help',
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Pinning LINE_CHANNEL_DESTINATION routes staff alerts to that destination's token.
    vi.stubEnv('LINE_CHANNEL_DESTINATION', BOT_NORTH);
    await t.action(internal.messaging.alerts.sendStaffAlert, {
      sessionId: northSession,
      channel: 'line',
      guestName: 'Suda',
      lastMessage: 'Need help',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ authorization: 'Bearer tok-north' });
    warnSpy.mockRestore();
  });
});

describe('Meta P0 quick wins: profile fields/caching, typing signals, providerMessageIds, and WhatsApp parity', () => {
  it('requests Instagram name,username,profile_pic and Facebook first_name,last_name,name via fetchChannelProfile', async () => {
    vi.stubEnv('INSTAGRAM_ACCESS_TOKEN', 'ig-tok');
    vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fb-tok');

    const seenUrls: string[] = [];
    const igTransport = vi.fn<typeof fetch>(async input => {
      seenUrls.push(String(input));
      return Response.json({ name: 'Nadia', username: 'nadia.travels', profile_pic: 'https://cdn.example/p.jpg' });
    });
    const igProfile = await fetchChannelProfile('instagram', 'ig-u-1', 'ig-acct-1', igTransport);
    expect(igProfile).toEqual({ ok: true, attempted: true, name: 'Nadia', username: 'nadia.travels' });
    expect(seenUrls[0]).toContain('graph.instagram.com/v25.0/ig-u-1?fields=name,username,profile_pic');
    expect(seenUrls[0]).not.toContain('first_name');
    expect(seenUrls[0]).not.toContain('last_name');

    const fbTransport = vi.fn<typeof fetch>(async input => {
      seenUrls.push(String(input));
      return Response.json({ first_name: 'Ada', last_name: 'Lovelace' });
    });
    const fbProfile = await fetchChannelProfile('facebook', 'fb-u-1', 'fb-page-1', fbTransport);
    expect(fbProfile).toEqual({ ok: true, attempted: true, name: 'Ada Lovelace' });
    expect(seenUrls[1]).toContain('graph.facebook.com/v25.0/fb-u-1?fields=first_name,last_name,name');
  });

  it('stores visitorUsername without touching visitorContactHandle, caches profile failures for 24h, and never blocks dispatch on a hanging profile fetch', async () => {
    vi.stubEnv('INSTAGRAM_ACCESS_TOKEN', 'ig-tok');
    const t = await createChatHarness(convexTest);

    // 1. Successful IG profile lookup populates visitorName, visitorUsername, profileCheckedAt, adminSearchText; leaves visitorContactHandle undefined.
    const successFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('?fields=name,username,profile_pic')) {
        return Response.json({ name: 'Nadia', username: 'nadia.travels' });
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.sender_action) return Response.json({ recipient_id: 'ig-user-1' });
      return Response.json({ message_id: 'm_ig_1' });
    });
    vi.stubGlobal('fetch', successFetch);

    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'instagram',
      events: [{
        eventKey: 'ig-prof-1',
        recipient: 'ig-user-1',
        accountId: 'ig-acct-1',
        eventType: 'postback',
        postbackData: 'intent=contact&locale=en',
        messageText: 'Contact host',
        eventTimestamp: Date.now(),
      }],
    });
    const [evt1] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    await t.action(internal.messaging.worker.run, { eventId: evt1._id });

    const session1 = await t.run(ctx => ctx.db.get(evt1.sessionId!));
    expect(session1).toMatchObject({
      visitorName: 'Nadia',
      visitorUsername: 'nadia.travels',
      profileCheckedAt: expect.any(Number),
    });
    expect(session1?.visitorContactHandle).toBeUndefined();
    expect(session1?.adminSearchText).toContain('nadia');
    expect((await t.run(ctx => ctx.db.get(evt1._id)))?.providerMessageIds).toEqual(['m_ig_1']);

    // 2. Failed/consent-blocked profile lookup stamps profileCheckedAt so a second turn within 24h skips profile fetch.
    let profileCalls = 0;
    const failProfileFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('?fields=name,username,profile_pic')) {
        profileCalls++;
        return Response.json({ error: { code: 10 } }, { status: 403 });
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.sender_action) return Response.json({});
      return Response.json({ message_id: `m_ig_${profileCalls}` });
    });
    vi.stubGlobal('fetch', failProfileFetch);

    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'instagram',
      events: [{
        eventKey: 'ig-fail-prof-1',
        recipient: 'ig-user-blocked',
        accountId: 'ig-acct-1',
        eventType: 'postback',
        postbackData: 'intent=contact&locale=en',
        messageText: 'Contact host',
        eventTimestamp: Date.now(),
      }],
    });
    const blocked1 = (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(e => e.eventKey === 'ig-fail-prof-1')!;
    await t.action(internal.messaging.worker.run, { eventId: blocked1._id });
    expect(profileCalls).toBe(1);
    const blockedSession = await t.run(ctx => ctx.db.get(blocked1.sessionId!));
    expect(blockedSession?.visitorName).toBeUndefined();
    expect(blockedSession?.profileCheckedAt).toBeTypeOf('number');

    // Second turn within 24h makes 0 profile calls.
    await t.run(ctx => ctx.db.patch(blocked1.sessionId!, { aiPaused: false }));
    vi.setSystemTime(Date.now() + 60_000);
    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'instagram',
      events: [{
        eventKey: 'ig-fail-prof-2',
        recipient: 'ig-user-blocked',
        accountId: 'ig-acct-1',
        eventType: 'postback',
        postbackData: 'intent=contact&locale=en',
        messageText: 'Contact host',
        eventTimestamp: Date.now(),
      }],
    });
    const blocked2 = (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(e => e.eventKey === 'ig-fail-prof-2')!;
    await t.action(internal.messaging.worker.run, { eventId: blocked2._id });
    expect(profileCalls).toBe(1);

    // 3. Hanging profile fetch never blocks reply dispatch and is aborted cleanly on exit.
    let profileAborted = false;
    const hangingProfileFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('?fields=name,username,profile_pic')) {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            profileAborted = true;
            reject(new Error('Aborted'));
          }, { once: true });
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.sender_action) return Response.json({});
      return Response.json({ message_id: 'm_ig_fast' });
    });
    vi.stubGlobal('fetch', hangingProfileFetch);

    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'instagram',
      events: [{
        eventKey: 'ig-hang-prof',
        recipient: 'ig-user-hang',
        accountId: 'ig-acct-1',
        eventType: 'postback',
        postbackData: 'intent=contact&locale=en',
        messageText: 'Contact host',
        eventTimestamp: Date.now(),
      }],
    });
    const hangEvt = (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(e => e.eventKey === 'ig-hang-prof')!;
    await t.action(internal.messaging.worker.run, { eventId: hangEvt._id });
    expect(profileAborted).toBe(true);
    expect(await t.run(ctx => ctx.db.get(hangEvt._id))).toMatchObject({ status: 'replied', providerMessageIds: ['m_ig_fast'] });
  });

  it('sends mark_seen + typing_on with 15s refresh for Messenger/Instagram and read + typing_indicator for WhatsApp', async () => {
    const fbBodies: Array<Record<string, unknown>> = [];
    const fbTransport = vi.fn<typeof fetch>(async (_url, init) => {
      fbBodies.push(JSON.parse(String(init?.body)));
      return Response.json({ recipient_id: 'psid-1' });
    });
    const controller = new AbortController();
    const typingPromise = startMetaTypingIndicator('facebook', 'psid-1', {
      accountId: 'page-1',
      env: { FACEBOOK_ACCESS_TOKEN: 'fb-tok' },
      transport: fbTransport,
      controller,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(fbBodies).toEqual([
      { recipient: { id: 'psid-1' }, sender_action: 'mark_seen' },
      { recipient: { id: 'psid-1' }, sender_action: 'typing_on' },
    ]);
    await vi.advanceTimersByTimeAsync(META_TYPING_REFRESH_MS);
    expect(fbBodies).toHaveLength(3);
    expect(fbBodies[2]).toEqual({ recipient: { id: 'psid-1' }, sender_action: 'typing_on' });
    controller.abort();
    expect(await typingPromise).toBe(true);

    // WhatsApp sends status:'read' + typing_indicator only when eventKey starts with 'message:'.
    const waBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const waTransport = vi.fn<typeof fetch>(async (url, init) => {
      waBodies.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return Response.json({ success: true });
    });
    expect(await startMetaTypingIndicator('whatsapp', '66812345678', {
      accountId: 'phone-1',
      eventKey: 'message:wamid.HBgL123',
      env: { WHATSAPP_ACCESS_TOKEN: 'wa-tok' },
      transport: waTransport,
    })).toBe(true);
    expect(waBodies).toEqual([{
      url: 'https://graph.facebook.com/v25.0/phone-1/messages',
      body: {
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: 'wamid.HBgL123',
        typing_indicator: { type: 'text' },
      },
    }]);

    expect(await startMetaTypingIndicator('whatsapp', '66812345678', {
      accountId: 'phone-1',
      eventKey: 'derived:abc',
      env: { WHATSAPP_ACCESS_TOKEN: 'wa-tok' },
      transport: waTransport,
    })).toBe(false);
    expect(waTransport).toHaveBeenCalledTimes(1);

    // Wired in worker.run: WhatsApp fires read+typing once when newlyAdmitted, aborts lagging signal before dispatch, and persists wamid.
    vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'wa-tok');
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', 'phone-1');
    const t = await createChatHarness(convexTest);
    const eventsOrder: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>((_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.status === 'read') {
        expect(body).toMatchObject({
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: 'wamid.admit.1',
          typing_indicator: { type: 'text' },
        });
        eventsOrder.push('typing');
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => {
          eventsOrder.push('typing aborted');
          reject(new Error('Aborted'));
        }, { once: true }));
      }
      eventsOrder.push('reply');
      return Promise.resolve(Response.json({ messages: [{ id: 'wamid.reply.1' }] }));
    }));
    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'whatsapp',
      events: [{
        eventKey: 'message:wamid.admit.1',
        recipient: '66812345678',
        accountId: 'phone-1',
        profileName: 'Somchai',
        eventType: 'follow',
        eventTimestamp: Date.now(),
      }],
    });
    const [waEvt] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    await t.action(internal.messaging.worker.run, { eventId: waEvt._id });
    expect(eventsOrder).toEqual(['typing', 'typing aborted', 'reply']);
    expect(await t.run(ctx => ctx.db.get(waEvt._id))).toMatchObject({
      status: 'replied',
      providerMessageIds: ['wamid.reply.1'],
    });
  });

  it('captures multipart providerMessageIds for Messenger/Instagram and WhatsApp, and honors WhatsApp plainText + postbackData locale parity', async () => {
    vi.stubEnv('INSTAGRAM_ACCESS_TOKEN', 'ig-tok');
    vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'wa-tok');
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', 'wa-phone-1');
    const t = await createChatHarness(convexTest);

    // Multipart Instagram send collects every message_id.
    await t.mutation(internal.messaging.ingress.accept, {
      channel: 'instagram',
      events: [{ eventKey: 'ig-mp-1', recipient: 'ig-u-mp', accountId: 'ig-acct', eventType: 'message', messageText: 'Villas?' }],
    });
    const igEvent = (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(e => e.eventKey === 'ig-mp-1')!;
    let igSeq = 0;
    const igResult = await adapters.instagram.send({
      event: igEvent,
      text: 'See this villa.',
      card: sampleCard,
      siteUrl: 'https://resort.example',
      transport: async () => Response.json({ message_id: `m_ig_${++igSeq}` }),
    });
    expect(igResult).toMatchObject({ state: 'sent', providerMessageIds: ['m_ig_1', 'm_ig_2'] });

    // WhatsApp interactive reply preserves postbackData for valid IDs (never untrusted titles), resolves Thai locale via eventReplyLocale, honors plainText, and captures wamid.
    const waEvents = await adapters.whatsapp.normalize({
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: 'wa-phone-1' },
            contacts: [{ wa_id: '66812345678', profile: { name: 'Somchai' } }],
            messages: [{
              id: 'wamid.inbound.1',
              from: '66812345678',
              timestamp: String(Math.floor(Date.now() / 1000)),
              type: 'interactive',
              interactive: {
                type: 'list_reply',
                list_reply: { id: 'card:v2:s:thai-massage:th:90', title: 'Untrusted title' },
              },
            }],
          },
        }],
      }],
    });
    expect(waEvents[0]).toMatchObject({
      eventType: 'message',
      postbackData: 'card:v2:s:thai-massage:th:90',
      messageText: 'สนใจบริการ thai-massage · 90 นาที.',
    });
    expect(waEvents[0].messageText).not.toContain('Untrusted title');

    await t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events: waEvents });
    const waEvent = (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(e => e.eventKey === 'message:wamid.inbound.1')!;

    // plainText: true sends a single text payload even when a card is supplied.
    const waPayloads: Array<Record<string, unknown>> = [];
    const waPlainResult = await adapters.whatsapp.send({
      event: waEvent,
      text: 'One moment please',
      card: sampleCard,
      plainText: true,
      siteUrl: 'https://resort.example',
      transport: async (_url, init) => {
        waPayloads.push(JSON.parse(String(init?.body)));
        return Response.json({ messages: [{ id: 'wamid.out.plain' }] });
      },
    });
    expect(waPlainResult).toMatchObject({ state: 'sent', providerMessageIds: ['wamid.out.plain'] });
    expect(waPayloads).toHaveLength(1);
    expect(waPayloads[0]).toMatchObject({ type: 'text', text: { body: 'One moment please' } });

    // Rich card without explicit locale picks up Thai from postbackData via eventReplyLocale.
    const durationCard: ReplyCard = {
      kind: 'services',
      items: [{
        title: 'Thai Massage',
        lines: ['60 min', '90 min'],
        actions: [
          { type: 'message', label: '60 min', id: 'card:v2:s:thai-massage:th:60', text: '60 min' },
          { type: 'message', label: '90 min', id: 'card:v2:s:thai-massage:th:90', text: '90 min' },
        ],
      }],
    };
    const waRichPayloads: Array<Record<string, unknown>> = [];
    const waRichResult = await adapters.whatsapp.send({
      event: { ...waEvent, messageText: 'Choose a duration' },
      text: 'Choose a duration',
      card: durationCard,
      siteUrl: 'https://resort.example',
      transport: async (_url, init) => {
        waRichPayloads.push(JSON.parse(String(init?.body)));
        return Response.json({ messages: [{ id: 'wamid.out.rich' }] });
      },
    });
    expect(waRichResult).toMatchObject({ state: 'sent', providerMessageIds: ['wamid.out.rich'] });
    expect(waRichPayloads[0]).toMatchObject({
      type: 'interactive',
      interactive: { type: 'list', action: { button: 'เลือก' } },
    });
  });

  it('keeps non-Meta LINE push errors neutral and skips profile caching when token is unconfigured', async () => {
    const { providerRequest } = await import('./channels/adapter');
    const { fetchChannelProfile } = await import('./channels/profile');

    const line429 = await providerRequest(
      'https://api.line.me/v2/bot/message/push',
      'line-token',
      { to: 'U-1', messages: [{ type: 'text', text: 'hi' }] },
      async () => new Response(JSON.stringify({ message: 'Too many requests' }), { status: 429, headers: { 'retry-after': '12' } }),
    );
    expect(line429).toMatchObject({ state: 'rejected', status: 429, retryable: true, retryAfterMs: 12_000 });
    expect(line429.reason).not.toMatch(/meta/i);

    const lineOk = await providerRequest(
      'https://api.line.me/v2/bot/message/push',
      'line-token',
      { to: 'U-1', messages: [{ type: 'text', text: 'hi' }] },
      async () => Response.json({ sentMessages: [{ id: 'line-msg-1' }] }),
    );
    expect(lineOk).toMatchObject({ state: 'sent', providerMessageId: 'line-msg-1', providerMessageIds: ['line-msg-1'] });

    // Unconfigured Instagram token must return attempted: false so worker does not stamp profileCheckedAt.
    vi.stubEnv('INSTAGRAM_ACCESS_TOKEN', '');
    vi.stubEnv('INSTAGRAM_ACCESS_TOKENS', '');
    const unconfigured = await fetchChannelProfile('instagram', 'ig-user-99');
    expect(unconfigured).toEqual({ ok: false, attempted: false });
  });
});
