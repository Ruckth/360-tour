// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import { asAdmin, createHarness, guestSession } from './testing/harness';
import { acceptTestEvent } from './testing/turn.test-support';
import {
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
      requestId: 'staff-reviewed-once',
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
