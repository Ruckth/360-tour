// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { asAdmin, createHarness, guestSession } from './testing/harness';
import { handoffAcceptedReply, staffReplyHoursFor } from './shared/handoffCopy';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-04T06:00:00Z')); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

const villa = (slug: string) => ({ slug, name: slug, tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1,
  bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' as const });

async function setup() {
  const t = createHarness(convexTest);
  const admin = await asAdmin(t);
  const [north, south] = await t.run(async ctx => [await ctx.db.insert('properties', villa('north')), await ctx.db.insert('properties', villa('south'))]);
  await admin.mutation(api.catalog.adminProperties.setStaffReplyHours, { propertyId: north, hours: 2 });
  return { t, admin, north, south };
}

async function chat(t: ReturnType<typeof createHarness>, propertySlug?: string) {
  const guest = await guestSession(t, propertySlug ? { propertySlug } : {});
  const send = (content: string) => t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content });
  const request = (replyToMessageId: Awaited<ReturnType<typeof send>>['userMessageId']) =>
    t.mutation(internal.messaging.staffHandoff.alertStaffForHandoff, { sessionId: guest.sessionId, lastMessage: 'callback', replyToMessageId });
  const read = () => t.query(api.messaging.chat.getSession, guest);
  return { guest, send, request, read };
}

it('acknowledges only the latest accepted turn, never a takeover or a stale request', async () => {
  const { t, admin } = await setup();
  const { guest, send, request, read } = await chat(t, 'north');
  const stale = await send('What time is check-out?');
  const latest = await send('I also have a booking question.');

  await admin.mutation(api.messaging.adminChat.setAiPaused, { sessionId: guest.sessionId, paused: true });
  expect(await read()).toMatchObject({ aiPaused: true, handoffAccepted: false });

  expect(await request(stale.userMessageId)).toBe(false);
  expect(await read()).toMatchObject({ handoffAccepted: false });

  expect(await request(latest.userMessageId)).toBe(true);
  expect(await read()).toMatchObject({ handoffAccepted: true, staffReplyHours: 2 });

  await send('Hello?');
  expect(await read()).toMatchObject({ handoffAccepted: false });
});

it('keeps an accepted request acknowledged when the staff alert is throttled', async () => {
  const { t } = await setup();
  const { send, request, read } = await chat(t, 'north');
  const first = await send('Question one');
  expect(await request(first.userMessageId)).toBe(true);
  const second = await send('Question two');
  // Inside the 30-minute alert cooldown: no new alert, but the request is recorded for staff.
  expect(await request(second.userMessageId)).toBe(true);
  expect(await read()).toMatchObject({ handoffAccepted: true });
  const alerts = await t.run(ctx => ctx.db.query('rateLimits').withIndex('by_key', q => q.eq('key', 'staff-alert:global')).unique());
  expect(alerts?.timestamps).toHaveLength(1);
});

it('isolates callback times between resorts in one deployment, with no time when unknown', async () => {
  const { t } = await setup();
  const sessions = [];
  for (const slug of ['north', 'south', undefined]) {
    const { send, request, read } = await chat(t, slug);
    const turn = await send('Please call me back.');
    expect(await request(turn.userMessageId)).toBe(true);
    sessions.push(await read());
  }
  expect(sessions).toMatchObject([
    { handoffAccepted: true, staffReplyHours: 2 },
    { handoffAccepted: true, staffReplyHours: 0 },
    { handoffAccepted: true, staffReplyHours: 0 },
  ]);
  expect(handoffAcceptedReply('en', sessions[0].staffReplyHours)).toBe('We’ll ask the right person at the resort to get back to you as soon as possible, within 2 hours. Sorry for the inconvenience.');
  expect(handoffAcceptedReply('en', sessions[1].staffReplyHours)).toBe('We’ll ask the right person at the resort to get back to you as soon as possible. Sorry for the inconvenience.');
  expect(staffReplyHoursFor([{ slug: 'north', staffReplyHours: 2 }], 'south')).toBe(0);
});

it('validates and clears a resort callback time', async () => {
  const { t, admin, north } = await setup();
  for (const hours of [0, 1.5, 73]) {
    await expect(admin.mutation(api.catalog.adminProperties.setStaffReplyHours, { propertyId: north, hours })).rejects.toThrow('whole hours');
  }
  await admin.mutation(api.catalog.adminProperties.setStaffReplyHours, { propertyId: north, hours: null });
  expect(await t.run(ctx => ctx.db.get(north))).not.toHaveProperty('staffReplyHours');
});

it('keeps the time already promised when the resort edits future callback times', async () => {
  const {t, admin, north} = await setup();
  await admin.mutation(api.catalog.adminProperties.setStaffReplyHours, {propertyId: north, hours: 2});
  const property = await t.run(ctx => ctx.db.get(north));
  const guest = await guestSession(t, {propertySlug: property!.slug});
  await t.mutation(api.messaging.chat.requestCallback, {...guest, requestId: crypto.randomUUID(), locale: 'en'});
  await admin.mutation(api.catalog.adminProperties.setStaffReplyHours, {propertyId: north, hours: 6});
  expect(await t.query(api.messaging.chat.getSession, guest)).toMatchObject({handoffAccepted: true, staffReplyHours: 2});
  const next = await guestSession(t, {propertySlug: property!.slug});
  await t.mutation(api.messaging.chat.requestCallback, {...next, requestId: crypto.randomUUID(), locale:'en'});
  expect(await t.query(api.messaging.chat.getSession,next)).toMatchObject({handoffAccepted:true,staffReplyHours:6});
});

it('allows a desk email follow-up only with the guest’s active permission for the saved address', async () => {
  const t = createHarness(convexTest);
  const admin = await asAdmin(t);
  const guest = await guestSession(t);
  const email = 'hana.sato@example.test';
  const contact = (address: string, allowEmailFollowUp?: boolean) => t.mutation(api.messaging.chat.identifyVisitor,
    { ...guest, email: address, allowEmailFollowUp });
  const desk = async () => (await admin.query(api.messaging.adminChat.getSessionDetail, {sessionId: guest.sessionId}))?.session;

  await contact(email);
  expect(await desk()).toMatchObject({ visitorEmail: email });
  expect(await desk()).not.toHaveProperty('emailFollowUpAddress');
  await contact(email, true);
  expect(await desk()).toMatchObject({ visitorEmail: email, emailFollowUpAddress: email });
  expect(await desk()).not.toHaveProperty('emailFollowUpConsent');
  expect(await t.query(api.messaging.chat.getSession, guest)).not.toHaveProperty('emailFollowUpConsent');

  await t.run(ctx => ctx.db.patch(guest.sessionId, {visitorEmail: 'hana.new@example.test'}));
  expect(await desk()).not.toHaveProperty('emailFollowUpAddress');
  await contact(email, false);
  expect(await desk()).not.toHaveProperty('emailFollowUpAddress');
  expect(await t.run(ctx => ctx.db.get(guest.sessionId))).not.toHaveProperty('emailFollowUpConsent');
});
