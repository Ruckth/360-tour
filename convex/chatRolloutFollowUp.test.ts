// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import { asAdmin, createHarness, guestSession } from './testing/harness';
import { finishTestReply } from './testing/messages.test-support';
import { acceptTestEvent } from './testing/turn.test-support';
import {
  deliverFollowUp,
  permittedFollowUp,
  staticUtilityTemplate,
} from './messaging/followUpDelivery';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const day = 86_400_000;

it('limits the staff tag to approved channels after the standard window and before seven days', () => {
  const env = {
    MESSAGING_HUMAN_AGENT_CHANNELS: 'facebook',
    FACEBOOK_ACCESS_TOKEN: 'fixture',
  };
  expect(permittedFollowUp('facebook', 0, day, env)).toBeNull();
  expect(permittedFollowUp('facebook', 0, day + 1, env)).toBe('manual');
  expect(permittedFollowUp('facebook', 0, 7 * day, env)).toBeNull();
  expect(permittedFollowUp('instagram', 0, day + 1, env)).toBeNull();
  expect(permittedFollowUp('web', 0, day + 1, env)).toBeNull();
});

it('filters inactive, promotional and parameterized templates before exposing a sendable message', () => {
  const item = {
    name: 'callback',
    language: 'en',
    status: 'APPROVED',
    category: 'UTILITY',
    components: [{ type: 'BODY', text: 'Your request is ready.' }],
  };
  expect(staticUtilityTemplate(item)).toEqual({
    name: 'callback',
    language: 'en',
    text: 'Your request is ready.',
  });
  expect(staticUtilityTemplate({ ...item, status: 'PAUSED' })).toBeNull();
  expect(staticUtilityTemplate({ ...item, category: 'MARKETING' })).toBeNull();
  expect(
    staticUtilityTemplate({
      ...item,
      components: [{ type: 'BODY', text: 'Hello {{1}}' }],
    }),
  ).toBeNull();
});

it('revalidates staff eligibility, sends once with the manual tag, and records the accepted reply', async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv('MESSAGING_HUMAN_AGENT_CHANNELS', 'facebook');
    vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fixture');
    const t = createHarness(convexTest);
    const owner = await asAdmin(t);
    const { sessionId, eventId } = await acceptTestEvent(t, 'facebook', {
      eventKey: 'recent-guest',
      recipient: 'test-recipient',
      eventType: 'message',
    });
    if (!sessionId) throw new Error('Missing test conversation');
    const replyToMessageId = (await t.run((ctx) => ctx.db.get(eventId)))
      ?.userMessageId;
    if (!replyToMessageId) throw new Error('Missing test turn');
    vi.setSystemTime(Date.now() + 2 * day);
    const args = {
      sessionId,
      content: 'Your booking question has been reviewed.',
      requestId: 'bbaf139d-bed0-4191-8f54-84c64d2d59f9',
      replyToMessageId,
    };
    expect(
      await owner.action(api.messaging.adminReply.followUpOptions, {
        sessionId,
      }),
    ).toEqual({ mode: 'manual', templates: [] });
    await expect(
      t.action(api.messaging.adminReply.sendFollowUp, args),
    ).rejects.toThrow();
    await expect(
      owner.mutation(api.messaging.adminReply.claim, args),
    ).rejects.toThrow('24 hours');
    const send = vi.fn(async () => Response.json({ message_id: 'fixture' }));
    vi.stubGlobal('fetch', send);
    await owner.action(api.messaging.adminReply.sendFollowUp, args);
    await owner.action(api.messaging.adminReply.sendFollowUp, args);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.stringContaining('graph.facebook.com'),
      expect.objectContaining({
        body: expect.stringContaining('"tag":"HUMAN_AGENT"'),
      }),
    );
    const messages = await t.run((ctx) =>
      ctx.db
        .query('messages')
        .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
        .collect(),
    );
    expect(messages.filter((row) => row.source === 'admin')).toHaveLength(1);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it('returns aggregate counts only and records a desk assessment of a specific accepted answer', async () => {
  const t = createHarness(convexTest);
  const owner = await asAdmin(t);
  const guest = await guestSession(t);
  const privateText = 'fixture-private-guest@example.test';
  const turn = await t.mutation(api.messaging.chat.sendMessage, {
    ...guest,
    content: privateText,
    clientMessageId: crypto.randomUUID(),
  });
  const answerId = await t.run(async (ctx) => {
    const message = await ctx.db.insert('messages', {
      sessionId: guest.sessionId,
      role: 'assistant',
      content: privateText,
      timestamp: Date.now(),
      replyToMessageId: turn.userMessageId,
    });
    await ctx.db.patch(turn.eventId, {
      status: 'replied',
      responseOutcome: 'answered',
      assistantMessageId: message,
    });
    return message;
  });
  await expect(
    t.query(api.messaging.adminChat.chatQuality, {}),
  ).rejects.toThrow();
  await expect(
    t.mutation(api.messaging.adminChat.reviewAnswerEvidence, {
      messageId: answerId,
      supported: false,
    }),
  ).rejects.toThrow();
  await owner.mutation(api.messaging.adminChat.reviewAnswerEvidence, {
    messageId: answerId,
    supported: false,
  });
  const result = await owner.query(api.messaging.adminChat.chatQuality, {});
  expect(result).toMatchObject({
    sampled: 1,
    answered: 1,
    reviewed: 1,
    supported: 0,
    waitP50: null,
  });
  expect(JSON.stringify(result)).not.toContain(privateText);
  await expect(
    owner.mutation(api.messaging.adminChat.reviewAnswerEvidence, {
      messageId: turn.userMessageId,
      supported: true,
    }),
  ).rejects.toThrow();
});

it('records an explicit callback exactly once, survives a lost response and rejects other guest credentials', async () => {
  const t = createHarness(convexTest);
  const guest = await guestSession(t);
  const other = await guestSession(t);
  const args = { ...guest, requestId: crypto.randomUUID(), locale: 'th' };
  await expect(
    t.mutation(api.messaging.chat.requestCallback, {
      ...args,
      guestToken: other.guestToken,
    }),
  ).rejects.toThrow();
  const first = await t.mutation(api.messaging.chat.requestCallback, args);
  expect(await t.mutation(api.messaging.chat.requestCallback, args)).toEqual(
    first,
  );
  expect(
    await t.mutation(api.messaging.chat.requestCallback, {
      ...args,
      requestId: crypto.randomUUID(),
    }),
  ).toEqual(first);
  expect(await t.query(api.messaging.chat.getSession, guest)).toMatchObject({
    handoffAccepted: true,
    aiPaused: true,
    staffReplyHours: 0,
  });
  expect(
    (await t.query(api.messaging.chat.getMessages, guest)).map(
      (m) => m.content,
    ),
  ).toEqual(['ขอให้ติดต่อกลับ']);
  const callbackEvents = await t.run((ctx) =>
    ctx.db
      .query('channelEvents')
      .withIndex('by_channel_and_sessionId', (q) =>
        q.eq('channel', 'web').eq('sessionId', guest.sessionId),
      )
      .collect(),
  );
  expect(callbackEvents).toHaveLength(1);
  expect(callbackEvents[0]).toMatchObject({
    status: 'ignored',
    responseOutcome: 'needs_staff',
  });
});

it('shows only desk-eligible assignee names and keeps revoked grants out of the picker', async () => {
  const t = createHarness(convexTest);
  const owner = await asAdmin(t);
  await t.run(async (ctx) => {
    const branch = await ctx.db.query('branches').first();
    const fields = {
      branchIds: branch ? [branch._id] : [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      updatedByEmail: 'owner@example.test',
    };
    await ctx.db.insert('staffGrants', {
      ...fields,
      role: 'owner',
      email: 'eligible@example.test',
      tokenIdentifier: 'id:eligible',
      displayName: 'Mali',
    });
    await ctx.db.insert('staffGrants', {
      ...fields,
      role: 'cashier',
      email: 'denied@example.test',
      tokenIdentifier: 'id:denied',
    });
    await ctx.db.insert('staffGrants', {
      ...fields,
      role: 'owner',
      email: 'invited@example.test',
    });
  });
  const args = { paginationOpts: { cursor: null, numItems: 40 } };
  await expect(
    t.query(api.messaging.adminChat.assignees, args),
  ).rejects.toThrow();
  const result = await owner.query(api.messaging.adminChat.assignees, args);
  expect(result.page).toContainEqual({
    email: 'eligible@example.test',
    name: 'Mali',
  });
  expect(
    result.page.some((row) =>
      ['denied@example.test', 'invited@example.test'].includes(row.email),
    ),
  ).toBe(false);
});

it('rejects Messenger, Instagram and WhatsApp account mismatches before sending after-window follow-ups and supports per-account tokens', async () => {
  const fbEnv = {
    MESSAGING_HUMAN_AGENT_CHANNELS: 'facebook,instagram',
    FACEBOOK_ACCESS_TOKEN: 'fb-tok',
    FACEBOOK_PAGE_ID: 'page-1',
    INSTAGRAM_ACCESS_TOKEN: 'ig-tok',
    INSTAGRAM_ACCOUNT_ID: 'ig-1',
    WHATSAPP_ACCESS_TOKEN: 'wa-tok',
    WHATSAPP_PHONE_NUMBER_ID: 'wa-phone-1',
    WHATSAPP_BUSINESS_ACCOUNT_ID: '123456',
  };
  expect(permittedFollowUp('facebook', 0, day + 1, fbEnv, 'page-1')).toBe('manual');
  expect(permittedFollowUp('facebook', 0, day + 1, fbEnv, 'page-2')).toBeNull();
  expect(permittedFollowUp('instagram', 0, day + 1, fbEnv, 'ig-1')).toBe('manual');
  expect(permittedFollowUp('instagram', 0, day + 1, fbEnv, 'ig-2')).toBeNull();
  expect(permittedFollowUp('whatsapp', 0, day + 1, fbEnv, 'wa-phone-1')).toBe('utility');
  expect(permittedFollowUp('whatsapp', 0, day + 1, fbEnv, 'wa-phone-2')).toBeNull();

  const send = vi.fn<typeof fetch>(async () => Response.json({ message_id: 'ok' }));
  await expect(
    deliverFollowUp('facebook', 'psid-1', 'Hi', undefined, fbEnv, 'page-2', send),
  ).rejects.toThrow(/Facebook Messenger account mismatch/);
  await expect(
    deliverFollowUp('instagram', 'ig-user', 'Hi', undefined, fbEnv, 'ig-2', send),
  ).rejects.toThrow(/Instagram account mismatch/);
  await expect(
    deliverFollowUp(
      'whatsapp',
      '66812345678',
      'Your request is ready.',
      { name: 'callback', language: 'en', text: 'Your request is ready.' },
      fbEnv,
      'wa-phone-2',
      send,
    ),
  ).rejects.toThrow(/WhatsApp account mismatch/);
  expect(send).not.toHaveBeenCalled();

  // Multi-account token map routes to the matching account and token.
  const multiEnv = {
    MESSAGING_HUMAN_AGENT_CHANNELS: 'instagram',
    INSTAGRAM_ACCESS_TOKENS: JSON.stringify({ 'ig-1': 'tok-1', 'ig-2': 'tok-2' }),
  };
  expect(permittedFollowUp('instagram', 0, day + 1, multiEnv, 'ig-2')).toBe('manual');
  expect(permittedFollowUp('instagram', 0, day + 1, multiEnv, 'ig-3')).toBeNull();
  // The returned provider message id lets delivery statuses find this follow-up.
  expect(await deliverFollowUp('instagram', 'ig-user', 'Hi', undefined, multiEnv, 'ig-2', send)).toBe('ok');
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toBe('https://graph.instagram.com/v25.0/ig-2/messages');
  expect(send.mock.calls[0][1]?.headers).toMatchObject({ authorization: 'Bearer tok-2' });

  // Non-OK Meta responses surface classified reason while preserving `returned HTTP <status>.` for adminReply.ts.
  const failingSend = vi.fn<typeof fetch>(async () =>
    Response.json({ error: { code: 10, error_subcode: 2018278, fbtrace_id: 'fu-trace-1' } }, { status: 400 }),
  );
  await expect(
    deliverFollowUp('instagram', 'ig-user', 'Hi', undefined, multiEnv, 'ig-2', failingSend),
  ).rejects.toThrow(/Instagram returned HTTP 400\. .*Meta code 10\/2018278.*trace fu-trace-1/);
  await expect(
    deliverFollowUp('instagram', 'ig-user', 'Hi', undefined, multiEnv, 'ig-2', vi.fn<typeof fetch>(async () => new Response('Bad Gateway', { status: 502 }))),
  ).rejects.toThrow('Instagram returned HTTP 502. Provider did not confirm delivery. Check the channel before trying again.');
  // No HTTP answer at all: adminReply shows its generic "could not be confirmed" text.
  const offline = deliverFollowUp('instagram', 'ig-user', 'Hi', undefined, multiEnv, 'ig-2', vi.fn<typeof fetch>(async () => { throw new TypeError('fetch failed'); }));
  await expect(offline).rejects.toThrow();
  await expect(offline).rejects.not.toThrow(/returned HTTP/);
});

it('rejects oversized Instagram follow-ups before claiming, uses human-friendly 24h wording, and preserves channel on replay', async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv('MESSAGING_HUMAN_AGENT_CHANNELS', 'instagram');
    vi.stubEnv('INSTAGRAM_ACCESS_TOKEN', 'ig-tok');
    const t = createHarness(convexTest);
    const owner = await asAdmin(t);
    const { sessionId, eventId } = await acceptTestEvent(t, 'instagram', {
      eventKey: 'ig-after-window',
      recipient: 'ig-guest',
      accountId: 'ig-acct-1',
      eventType: 'message',
    });
    if (!sessionId) throw new Error('Missing test conversation');
    const replyToMessageId = (await t.run(ctx => ctx.db.get(eventId)))?.userMessageId;
    if (!replyToMessageId) throw new Error('Missing test turn');

    // Inside window: claim, complete, and verify idempotent replay preserves channel name (never null).
    const firstClaim = await owner.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: 'f93555ba-0381-4bbc-8eea-c6454d34200e',
      content: 'Welcome!',
      replyToMessageId,
    });
    expect(firstClaim).toMatchObject({ state: 'new', channel: 'instagram', accountId: 'ig-acct-1' });
    await finishTestReply(owner, 'f93555ba-0381-4bbc-8eea-c6454d34200e');
    const replayClaim = await owner.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: 'f93555ba-0381-4bbc-8eea-c6454d34200e',
      content: 'Welcome!',
      replyToMessageId,
    });
    expect(replayClaim).toMatchObject({ state: 'sent', channel: 'instagram' });

    // After 24h window: normal claim uses human-friendly channel name, and >1,000-byte Instagram follow-up fails before claiming.
    vi.setSystemTime(Date.now() + 2 * day);
    await expect(
      owner.mutation(api.messaging.adminReply.claim, {
        sessionId,
        requestId: 'd1c32778-39ec-4965-830c-0ec01b9a40ca',
        content: 'Too late',
        replyToMessageId,
      }),
    ).rejects.toThrow('Instagram allows a free-text reply only within 24 hours');

    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    await expect(
      owner.action(api.messaging.adminReply.sendFollowUp, {
        sessionId,
        requestId: '93a339da-d0fb-4b1b-8a37-50c49739b13a',
        replyToMessageId,
        content: 'ก'.repeat(340), // 1,020 UTF-8 bytes
      }),
    ).rejects.toThrow('Instagram follow-ups are limited to 1,000 UTF-8 bytes.');
    expect(send).not.toHaveBeenCalled();
    const attempt = await t.run(ctx =>
      ctx.db.query('adminReplyAttempts').withIndex('by_requestId', q => q.eq('requestId', 'ig-too-many-bytes')).unique(),
    );
    expect(attempt).toBeNull();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});
