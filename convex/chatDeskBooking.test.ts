// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import schema from './schema';
import { recordTestGuest } from './testing/messages.test-support';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-01T03:00:00Z')); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it('ties a desk booking to the chat it came from, and words its summary in the guest language (A04: 448)', async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const { sessionId } = await t.mutation(api.messaging.chat.createSession, { channel: 'web' });
  await recordTestGuest(t, { sessionId, content: 'สวัสดีครับ อยากจองวิลล่าครับ' });
  expect(await owner.query(api.bookings.admin.chatBooking, { sessionId })).toEqual({ locale: 'th', summary: null });
  const [villa] = await t.query(api.catalog.properties.list, {});
  const bookingId = await owner.mutation(api.bookings.commands.createBooking.createBooking, {
    propertySlug: villa.slug, guestName: 'Sample Guest', guestPhone: '+66810000000', checkIn: '2026-11-13', checkOut: '2026-11-16', guests: 2,
    confirmed: true, notifyGuest: false, chatSessionId: sessionId,
  });
  const detail = await owner.query(api.messaging.adminChat.getSessionDetail, { sessionId });
  expect(detail?.linkedStay).toMatchObject({ bookingId, checkIn: '2026-11-13' });
  const summary = (await owner.query(api.bookings.admin.chatBooking, { sessionId }))!.summary!;
  const booking = (await t.run(ctx => ctx.db.get(bookingId)))!;
  for (const part of [villa.name, 'เช็กอิน: ', '2569', 'จำนวนผู้เข้าพัก: 2', `฿${(booking.total / 100).toLocaleString('en-US')}`, booking.confirmationCode!]) expect(summary).toContain(part);
  expect(summary).not.toContain('+668');
});
