// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import { SMS_CONSENT_WORDING_V1 } from './shared/sms';
import { asAdmin, createHarness } from './testing/harness';
import { acceptTestEvent } from './testing/turn.test-support';

const sender = '+12025550100';
const guest = '+12025550101';

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function openOptedInSms() {
  vi.useFakeTimers();
  vi.stubEnv('SMS_CHANNEL_REPLY_ENABLED', '1');
  vi.stubEnv('SMS_CHANNEL_SENDERS', sender);
  vi.stubEnv('SMS_TWO_WAY_NUMBERS', sender);
  vi.stubEnv('TWILIO_ACCOUNT_SID', 'ACfixture');
  vi.stubEnv('TWILIO_AUTH_TOKEN', 'fixture');
  const t = createHarness(convexTest);
  const admin = await asAdmin(t);
  const { consentId } = await admin.mutation(
    api.messaging.smsPilot.recordSmsConsent,
    {
      phone: guest,
      accountAddress: sender,
      status: 'opted_in',
      source: 'written_form',
      wordingVersion: SMS_CONSENT_WORDING_V1.version,
    },
  );
  const { sessionId } = await admin.mutation(
    api.messaging.smsPilot.startSmsFollowUp,
    { consentId },
  );
  return { t, admin, consentId, sessionId };
}

it('dispatches a claimed SMS only once when concurrent delivery calls overlap', async () => {
  const { t, admin, sessionId } = await openOptedInSms();
  const requestId = 'f623e7c3-a135-4965-8a71-cccb833cd961';
  await admin.mutation(api.messaging.adminReply.claim, {
    sessionId,
    requestId,
    content: 'Your airport transfer is confirmed.',
  });
  const firstDispatchStarted = deferred<void>();
  const secondDispatchStarted = deferred<void>();
  const finishDispatch = deferred<Response>();
  const send = vi.fn((): Promise<Response> => {
    if (send.mock.calls.length === 1) firstDispatchStarted.resolve();
    else secondDispatchStarted.resolve();
    return finishDispatch.promise;
  });
  vi.stubGlobal('fetch', send);
  const first = admin.action(api.messaging.staffInbox.deliverReply, {
    requestId,
  });
  await Promise.race([firstDispatchStarted.promise, first]);
  const second = admin
    .action(api.messaging.staffInbox.deliverReply, { requestId })
    .catch(() => null);
  // Let the second call either reach the transport or report that dispatch is already in progress.
  await Promise.race([secondDispatchStarted.promise, second]);
  finishDispatch.resolve(Response.json({ sid: 'SMfixture' }));
  await Promise.all([first, second]);
  expect(send).toHaveBeenCalledTimes(1);
  const messages = await t.run((ctx) =>
    ctx.db
      .query('messages')
      .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
      .take(5),
  );
  expect(messages.filter((message) => message.source === 'admin')).toHaveLength(
    1,
  );
});

it('fails closed when the authoritative SMS consent row is missing', async () => {
  const { t, admin, sessionId, consentId } = await openOptedInSms();
  await t.run((ctx) => ctx.db.delete(consentId));
  expect(await t.run((ctx) => ctx.db.get(sessionId))).toMatchObject({
    smsConsent: { status: 'opted_in' },
  });
  await expect(
    admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: '051992a3-cc23-4497-8fd0-136bcaae7967',
      content: 'Your airport transfer is confirmed.',
    }),
  ).rejects.toThrow(/consent is not recorded/i);
});

it('leaves the newer guest turn waiting when a claimed reply becomes stale before dispatch', async () => {
  const { t, admin, sessionId } = await openOptedInSms();
  const requestId = 'add55d5b-7110-4cea-8329-fc318476f29d';
  await admin.mutation(api.messaging.adminReply.claim, {
    sessionId,
    requestId,
    content: 'We will arrange pickup.',
  });
  const latestGuestMessageId = await t.run(async (ctx) => {
    const messageId = await ctx.db.insert('messages', {
      sessionId,
      role: 'user',
      content: 'Please cancel the pickup.',
      timestamp: Date.now(),
    });
    await ctx.db.patch(sessionId, {
      latestGuestMessageId: messageId,
      inboxState: 'needs_staff',
      inboxReason: 'staff_reply',
    });
    return messageId;
  });
  const send = vi.fn(async () => Response.json({ sid: 'SMfixture' }));
  vi.stubGlobal('fetch', send);
  await expect(
    admin.action(api.messaging.staffInbox.deliverReply, { requestId }),
  ).rejects.toThrow(/new guest message/i);
  expect(send).not.toHaveBeenCalled();
  expect(await t.run((ctx) => ctx.db.get(sessionId))).toMatchObject({
    latestGuestMessageId,
    inboxState: 'needs_staff',
    inboxReason: 'staff_reply',
  });
  expect(
    await admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: 'fd1cf561-bf6e-447d-8fb4-fc3da0595d02',
      content: 'We will review the cancellation.',
      replyToMessageId: latestGuestMessageId,
    }),
  ).toMatchObject({ state: 'new' });
});

it('rechecks consent at dispatch when the guest opted out after the reply was claimed', async () => {
  const { t, admin, sessionId } = await openOptedInSms();
  const requestId = '8d64c912-5069-4502-8ece-9bf8ba7709a0';
  await admin.mutation(api.messaging.adminReply.claim, {
    sessionId,
    requestId,
    content: 'Your airport transfer is confirmed.',
  });
  await admin.mutation(api.messaging.smsPilot.recordSmsConsent, {
    phone: guest,
    accountAddress: sender,
    status: 'opted_out',
    source: 'staff_opt_out',
  });
  const send = vi.fn(async () => Response.json({ sid: 'SMfixture' }));
  vi.stubGlobal('fetch', send);
  await expect(
    admin.action(api.messaging.staffInbox.deliverReply, { requestId }),
  ).rejects.toThrow(/opted out/i);
  expect(send).not.toHaveBeenCalled();
  expect(await t.run((ctx) => ctx.db.get(sessionId))).toMatchObject({
    aiPaused: true,
    inboxState: 'needs_staff',
    smsConsent: { status: 'opted_out' },
  });
});

it('keeps the staff task and handoff open when after-window delivery is uncertain', async () => {
  vi.useFakeTimers();
  vi.stubEnv('MESSAGING_HUMAN_AGENT_CHANNELS', 'facebook');
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fixture');
  const t = createHarness(convexTest);
  const admin = await asAdmin(t);
  const turn = await acceptTestEvent(t, 'facebook', {
    eventKey: 'uncertain-manual-follow-up',
    recipient: 'test-recipient',
    eventType: 'message',
  });
  const { sessionId } = turn;
  const replyToMessageId = (await t.run((ctx) => ctx.db.get(turn.eventId)))
    ?.userMessageId;
  if (!sessionId || !replyToMessageId) throw new Error('Missing guest turn');
  vi.setSystemTime(Date.now() + 2 * 86_400_000);
  const staffTask = 'Confirm airport pickup time';
  const staffTaskDueAt = Date.now() + 3_600_000;
  const resolvedAt = Date.now() - 3_600_000;
  await t.run((ctx) =>
    ctx.db.patch(sessionId, {
      aiPaused: true,
      inboxHandoff: true,
      staffTask,
      staffTaskDueAt,
      resolutionSource: 'staff',
      resolvedAt,
    }),
  );
  const send = vi.fn(async () => new Response('', { status: 502 }));
  vi.stubGlobal('fetch', send);
  const args = {
    sessionId,
    replyToMessageId,
    requestId: '812fec95-f1c2-4858-8d1f-f8fb13691058',
    content: 'We are checking your pickup time.',
  };
  await expect(
    admin.action(api.messaging.adminReply.sendFollowUp, args),
  ).rejects.toThrow(/check the channel/i);
  await expect(
    admin.action(api.messaging.adminReply.sendFollowUp, args),
  ).rejects.toThrow(/already attempted/i);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await t.run((ctx) => ctx.db.get(sessionId))).toMatchObject({
    aiPaused: true,
    inboxHandoff: true,
    inboxState: 'needs_staff',
    inboxReason: 'send_failed',
    staffTask,
    staffTaskDueAt,
    resolutionSource: 'staff',
    resolvedAt,
  });
  const messages = await t.run((ctx) =>
    ctx.db
      .query('messages')
      .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
      .take(5),
  );
  expect(messages.filter((message) => message.source === 'admin')).toHaveLength(
    0,
  );
});
