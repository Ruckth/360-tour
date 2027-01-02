// @vitest-environment edge-runtime
import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { releaseBookingDates } from './bookings/private/availabilityWrites';
import { finishTestReply } from './testing/messages.test-support';
import { acceptTestEvent } from './testing/turn.test-support';
import { inboxProjection } from './messaging/inboxProjection';
import { insertFixture } from './testing/completeFixture.test-support';
import schema from './schema';
import { aiAnswersChatApps } from './testing/harness';
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const property = { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 20, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' as const };

it('releases only booking-owned availability rows, with bounded reads and atomic rollback', async () => {
  const t = convexTest(schema, modules);
  const bookingId = await t.run(async ctx => {
    const propertyId = await ctx.db.insert('properties', property);
    const id = await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Guest', guestPhone: '', checkIn: '2030-01-01', checkOut: '2030-01-03', guests: 1, nights: 2, subtotal: 20000, discountAmount: 0, total: 20000, currency: 'THB', status: 'confirmed', paymentStatus: 'pending', createdAt: 1 });
    for (let i = 0; i < 300; i++) await ctx.db.insert('availability', { propertyId, date: '2030-01-01', source: 'airbnb', status: 'blocked' });
    for (const date of ['2030-01-01', '2030-01-02']) await ctx.db.insert('availability', { propertyId, date, bookingId: id, source: 'direct', status: 'booked' });
    return id;
  });
  const release = () => t.run(async ctx => {
    const booking = (await ctx.db.get(bookingId))!;
    const before = await ctx.meta.getTransactionMetrics();
    await releaseBookingDates(ctx, booking);
    return (await ctx.meta.getTransactionMetrics()).documentsRead.used - before.documentsRead.used;
  });
  await expect(t.run(async ctx => { await releaseBookingDates(ctx, (await ctx.db.get(bookingId))!); throw new Error('rollback'); })).rejects.toThrow('rollback');
  expect(await release()).toBe(4);
  expect(await release()).toBe(0);
  expect(await t.run(ctx => ctx.db.query('availability').collect())).toHaveLength(300);
});

it('keeps inbox snapshots exact through durable retries, failure, profile changes, staff reply and newer ingress', async () => {
  const t = convexTest(schema, modules), admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
  await aiAnswersChatApps(t);
  const accepted = await acceptTestEvent(t, 'line', { eventKey: 'one', recipient: 'phase4-guest', eventType: 'message', messageText: 'Hello' });
  const sessionId = accepted.sessionId!;
  const check = () => t.run(async ctx => {
    const session = (await ctx.db.get(sessionId))!;
    expect(session).toMatchObject(await inboxProjection(ctx, session));
  });
  await check();
  await t.mutation(internal.messaging.worker.claim, { eventId: accepted.eventId, token: 'claim' });
  await check();
  await t.mutation(internal.messaging.worker.updateProfile, { eventId: accepted.eventId, claimToken: 'claim', name: 'Guest Name' });
  await check();
  await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: accepted.eventId, claimToken: 'claim', text: 'Hello there', model: 'test' });
  await t.mutation(internal.messaging.worker.beginDispatch, { eventId: accepted.eventId, claimToken: 'claim' });
  await check();
  await t.mutation(internal.messaging.worker.fail, { eventId: accepted.eventId, claimToken: 'claim', rejected: true });
  await check();
  vi.advanceTimersByTime(10000);
  await t.mutation(internal.messaging.worker.claim, { eventId: accepted.eventId, token: 'retry' });
  await t.mutation(internal.messaging.worker.beginDispatch, { eventId: accepted.eventId, claimToken: 'retry' });
  await t.mutation(internal.messaging.worker.fail, { eventId: accepted.eventId, claimToken: 'retry', uncertain: true });
  await check();
  const newer = await acceptTestEvent(t, 'line', { eventKey: 'two', recipient: 'phase4-guest', eventType: 'message', messageText: 'Another question' });
  expect(newer.sessionId).toBe(sessionId);
  await check();
  await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: '12532084-65b1-4fa8-86f9-82d8a9e73eef', content: 'We can help' });
  await check();
  await finishTestReply(admin, '12532084-65b1-4fa8-86f9-82d8a9e73eef');
  await check();
  const listed = await admin.query(api.messaging.adminChat.listSessions, { status: 'all', empty: 'non_empty' });
  expect(listed.sessions[0].latestMessage?.content).toBe('We can help');
  expect(listed.sessions[0].latestLineEvent?._id).toBe(newer.eventId);
});

it('keeps durable Web delivery evidence on its event through preparation and accepted completion', async () => {
  const t = convexTest(schema, modules);
  const { sessionId, guestToken } = await t.mutation(api.messaging.chat.createSession, { channel: 'web' });
  const { eventId } = await t.mutation(api.messaging.chat.sendMessage, { sessionId, guestToken, clientMessageId: crypto.randomUUID(), content: 'Hello' });
  const check = () => t.run(async ctx => {
    const session = (await ctx.db.get(sessionId))!;
    expect(session).toMatchObject(await inboxProjection(ctx, session));
    expect(session.lastDeliveryStatus).toBeNull();
    expect(await ctx.db.get(eventId)).toMatchObject({ sessionId, channel: 'web' });
  });
  await check();
  await t.mutation(internal.messaging.worker.claim, { eventId, token: 'web-claim' });
  await check();
  await t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken: 'web-claim', text: 'Welcome', model: 'test', outcome: 'answered' });
  await check();
  await t.mutation(internal.messaging.worker.commitTurn, { eventId, claimToken: 'web-claim' });
  await check();
  const session = await t.run(ctx => ctx.db.get(sessionId));
  expect(session).toMatchObject({ inboxState: 'done', lastDeliveryStatus: null, lastMessagePreview: { content: 'Welcome' } });
  expect(await t.run(ctx => ctx.db.get(eventId))).toMatchObject({ status: 'replied', dispatchState: 'sent' });
});

it('refreshes an eval transcript without introducing production admission or tasks', async () => {
  const t = convexTest(schema, modules);
  const sessionId = await t.mutation(internal.maintenance.chatEval.createSession, { channel: 'web' });
  await t.mutation(internal.maintenance.chatEval.writeMessage, { sessionId, role: 'user', content: 'First question' });
  expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ inboxState: 'needs_staff' });
  await t.mutation(internal.maintenance.chatEval.writeMessage, { sessionId, role: 'assistant', content: 'Eval answer' });
  await t.run(async ctx => {
    const session = (await ctx.db.get(sessionId))!;
    for (const [field, value] of Object.entries(await inboxProjection(ctx, session))) expect(Reflect.get(session, field)).toEqual(value);
    expect(session).toMatchObject({ lastMessagePreview: { role: 'assistant', content: 'Eval answer' } });
    expect(session).not.toHaveProperty('inboxState');
    expect(session).not.toHaveProperty('lastStaffAlertAt');
    expect(session).not.toHaveProperty('staffTask');
    expect(await ctx.db.query('rateLimits').collect()).toEqual([]);
    expect(await ctx.db.query('channelEvents').collect()).toEqual([]);
  });
});
