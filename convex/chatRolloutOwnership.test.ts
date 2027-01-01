// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { asAdmin, createHarness, guestSession, aiAnswersChatApps } from './testing/harness';
import { seedTestBranch } from './testing/staff.test-support';
import { acceptTestEvent } from './testing/turn.test-support';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T06:00:00Z'));
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('keeps a real chat-desk grant usable and rejects an assignment after its expected assignee changes', async () => {
  const t = createHarness(convexTest);
  const owner = await asAdmin(t);
  const guest = await guestSession(t);
  const manager = { email: 'manager@example.test', emailVerified: true, tokenIdentifier: 'issuer|manager' };
  const cashier = { email: 'cashier@example.test', emailVerified: true, tokenIdentifier: 'issuer|cashier' };
  await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const fields = { branchIds: [branchId], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'test-owner@example.test' };
    await ctx.db.insert('staffGrants', { ...fields, email: manager.email, tokenIdentifier: manager.tokenIdentifier, role: 'manager' });
    await ctx.db.insert('staffGrants', { ...fields, email: cashier.email, tokenIdentifier: cashier.tokenIdentifier, role: 'cashier' });
  });

  await expect(t.withIdentity(manager).query(api.messaging.adminChat.getSessionDetail, { sessionId: guest.sessionId })).resolves.toMatchObject({ session: { _id: guest.sessionId } });
  await expect(t.withIdentity(cashier).query(api.messaging.adminChat.getSessionDetail, { sessionId: guest.sessionId })).rejects.toThrow();
  await expect(owner.mutation(api.messaging.adminChat.assignSession, { sessionId: guest.sessionId, email: cashier.email, expectedEmail: null })).rejects.toThrow('does not have access');
  await owner.mutation(api.messaging.adminChat.assignSession, { sessionId: guest.sessionId, email: manager.email, expectedEmail: null });
  await expect(owner.mutation(api.messaging.adminChat.assignSession, { sessionId: guest.sessionId, email: 'admin@example.com', expectedEmail: null })).rejects.toThrow('Assignment changed');
});

it('fences an old staff draft when a newer guest turn arrives', async () => {
  const t = createHarness(convexTest);
  const admin = await asAdmin(t);
  const guest = await guestSession(t);
  const send = (content: string) => t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content });
  const first = await send('Can I check out late?');
  await send('Actually I need an early check-out.');

  await expect(admin.mutation(api.messaging.adminReply.claim, {
    sessionId: guest.sessionId,
    requestId: '14508480-54e9-4b54-85c3-cf0ce0a647e0',
    content: 'Here are the late check-out options.',
    replyToMessageId: first.userMessageId,
  })).rejects.toThrow('A new guest message arrived');
  expect((await t.query(api.messaging.chat.getMessages, guest)).map(message => message.role)).toEqual(['user', 'user']);
  expect(await t.run(ctx => ctx.db.query('adminReplyAttempts').take(2))).toHaveLength(0);
});

it('blocks provider delivery after staff take over between prepare and begin', async () => {
  const t = createHarness(convexTest);
  const admin = await asAdmin(t);
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'test-token');
  const transport = vi.fn();
  vi.stubGlobal('fetch', transport);
  await aiAnswersChatApps(t);
  const { sessionId, eventId } = await acceptTestEvent(t, 'facebook', {
    eventKey: 'takeover-fixture',
    eventType: 'message',
    eventTimestamp: Date.now(),
    recipient: 'recipient-one',
    profileName: 'Guest',
  });
  if (!sessionId) throw new Error('Expected a guest conversation');
  const claimToken = 'takeover-claim';
  await t.mutation(internal.messaging.worker.claim, { eventId, token: claimToken });
  await t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken, text: 'A prepared answer', model: 'test' });
  await admin.mutation(api.messaging.adminChat.setAiPaused, { sessionId, paused: true, expectedPaused: false });

  expect(await t.mutation(internal.messaging.worker.beginDispatch, { eventId, claimToken })).toBe(false);
  await t.action(internal.messaging.worker.run, { eventId });
  expect(transport).not.toHaveBeenCalled();
  const detail = await admin.query(api.messaging.adminChat.getSessionDetail, { sessionId });
  expect(detail?.session).toMatchObject({ aiPaused: true });
  expect(await t.run(ctx => ctx.db.get(eventId))).not.toHaveProperty('deliveryStartedAt');
});

it('keeps a prepared but unaccepted answer out of both public guest queries', async () => {
  const t = createHarness(convexTest);
  const admin = await asAdmin(t);
  const guest = await guestSession(t);
  const content = 'What time is check-out?';
  const turn = await t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content });
  const claimToken = 'guest-privacy-claim';
  const withheldText = 'Staff-only draft with source reference private-check-out-revision-718';
  await t.mutation(internal.messaging.worker.claim, { eventId: turn.eventId, token: claimToken });
  await t.mutation(internal.messaging.worker.prepareDispatch, {
    eventId: turn.eventId,
    claimToken,
    text: withheldText,
    model: 'test',
  });
  await admin.mutation(api.messaging.adminChat.setAiPaused, { sessionId: guest.sessionId, paused: true });

  const [session, transcript] = await Promise.all([
    t.query(api.messaging.chat.getSession, guest),
    t.query(api.messaging.chat.getMessages, guest),
  ]);
  expect(JSON.stringify(session)).not.toContain(withheldText);
  expect(transcript.map(message => message.content)).toEqual([content]);
  expect(await t.run(ctx => ctx.db.get(turn.eventId))).toMatchObject({ responseText: withheldText });
});

it('exposes the configured reply time only as guidance until the latest handoff is accepted', async () => {
  const t = createHarness(convexTest);
  await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const admin = await asAdmin(t);
  const property = await t.run(ctx => ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', 'pool-villa')).unique());
  if (!property) throw new Error('Expected pool villa fixture');
  await admin.mutation(api.catalog.adminProperties.setStaffReplyHours, { propertyId: property._id, hours: 3 });
  const guest = await guestSession(t, { propertyId: property._id });
  const send = (content: string) => t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content });
  const stale = await send('What time is check-out?');
  const latest = await send('I also have a booking question.');
  await admin.mutation(api.messaging.adminChat.setAiPaused, { sessionId: guest.sessionId, paused: true });
  const read = () => t.query(api.messaging.chat.getSession, guest);
  expect(await read()).toMatchObject({ aiPaused: true, handoffAccepted: false, staffReplyHours: 3 });

  const request = (replyToMessageId: typeof latest.userMessageId) => t.mutation(internal.messaging.staffHandoff.alertStaffForHandoff, {
    sessionId: guest.sessionId,
    lastMessage: 'Can I speak to staff?',
    replyToMessageId,
  });
  expect(await request(stale.userMessageId)).toBe(false);
  expect(await read()).toMatchObject({ handoffAccepted: false });
  expect(await request(latest.userMessageId)).toBe(true);
  expect(await read()).toMatchObject({ handoffAccepted: true, staffReplyHours: 3 });
});

it('uses the associated resort’s callback time for each conversation and leaves unset resorts untimed', async () => {
  const t = createHarness(convexTest);
  await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const admin = await asAdmin(t);
  const properties = await t.run(ctx => ctx.db.query('properties').take(3));
  if (properties.length !== 3) throw new Error('Expected three resort fixtures');
  await admin.mutation(api.catalog.adminProperties.setStaffReplyHours, { propertyId: properties[0]._id, hours: 1 });
  await admin.mutation(api.catalog.adminProperties.setStaffReplyHours, { propertyId: properties[1]._id, hours: 5 });
  const guestViews = [];
  for (const property of properties) {
    const guest = await guestSession(t, { propertyId: property._id });
    const content = 'I have a question about my stay.';
    const turn = await t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content });
    expect(await t.mutation(internal.messaging.staffHandoff.alertStaffForHandoff, {
      sessionId: guest.sessionId,
      lastMessage: content,
      replyToMessageId: turn.userMessageId,
    })).toBe(true);
    guestViews.push(await t.query(api.messaging.chat.getSession, guest));
  }

  expect(guestViews).toMatchObject([
    { handoffAccepted: true, staffReplyHours: 1 },
    { handoffAccepted: true, staffReplyHours: 5 },
    { handoffAccepted: true, staffReplyHours: 0 },
  ]);
});

it('reports only queued AI replies after staff pause and resume a web conversation', async () => {
  const t = createHarness(convexTest);
  const guest = await guestSession(t);
  const admin = await asAdmin(t);
  const setPaused = (paused: boolean) => admin.mutation(api.messaging.adminChat.setAiPaused, { sessionId: guest.sessionId, paused });
  const send = (content: string) => t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content });
  const read = () => t.query(api.messaging.chat.getSession, guest);

  await setPaused(true);
  await send('A question for staff');
  await setPaused(false);
  expect((await read()).pendingReplyMessageId).toBeUndefined();

  const queued = await send('A new question');
  expect((await read()).pendingReplyMessageId).toBe(queued.userMessageId);
  await setPaused(true);
  expect((await read()).pendingReplyMessageId).toBeUndefined();
});
