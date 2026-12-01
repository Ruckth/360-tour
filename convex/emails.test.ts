import { recordTestGuest } from './testing/messages.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const today = day(0);

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

it.each([false, true])('sends confirmation through the real Resend SDK using fetch (provider error: %s)', async (providerError) => {
	vi.stubEnv('RESEND_API_KEY', 're_test_only');
	vi.stubEnv('EMAIL_FROM', 'booking@example.com');
	const fetchMock = vi.fn(async () => new Response(JSON.stringify(providerError
		? { name: 'validation_error', message: 'Sender not verified' }
		: { id: 'test-email' }), {
		status: providerError ? 422 : 200,
		headers: { 'Content-Type': 'application/json' }
	}));
	vi.stubGlobal('fetch', fetchMock);
	const t = convexTest(schema, modules);
	const result = await t.action(internal.bookings.emails.sendBookingConfirmation, {
		guestName: 'Guest <script>', guestEmail: 'guest@example.com', propertyName: 'Pool Villa',
		checkIn: '2027-01-10', checkOut: '2027-01-12', nights: 2, guests: 2, total: 30000, currency: 'THB'
	});
	expect(result).toEqual(providerError ? { sent: false, reason: 'Sender not verified' } : { sent: true });
	expect(fetchMock).toHaveBeenCalledOnce();
	const [url, init] = vi.mocked(fetch).mock.calls[0];
	expect(url).toBe('https://api.resend.com/emails');
	expect(init?.method).toBe('POST');
	expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer re_test_only');
	const payload = JSON.parse(String(init?.body));
	expect(payload).toMatchObject({
		from: '"Auralis Cove Retreat" <booking@example.com>',
		to: 'guest@example.com',
		subject: 'Booking Confirmed: Pool Villa (2027-01-10 - 2027-01-12)'
	});
	expect(payload.html).toContain('Guest &lt;script&gt;');
});

// The booking pages print `${currencyPrefix}${satangToBaht(total).toLocaleString()}`; both emails must match.
it.each([
	{ total: 1_234_500, currency: 'THB', printed: '฿12,345' },
	{ total: 1_234_567, currency: 'THB', printed: '฿12,345.67' },
	{ total: 0, currency: 'THB', printed: '฿0' },
	{ total: 30_000, currency: 'USD', printed: 'USD 300' }
])('prints the same satang total $printed in the guest and owner emails', async ({ total, currency, printed }) => {
	vi.stubEnv('RESEND_API_KEY', 're_test_only');
	vi.stubEnv('EMAIL_FROM', 'booking@example.com');
	vi.stubEnv('OWNER_NOTIFICATION_EMAIL', 'owner@example.com');
	const html: string[] = [];
	vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
		html.push(JSON.parse(String(init?.body)).html);
		return new Response(JSON.stringify({ id: 'test-email' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
	}));
	const t = convexTest(schema, modules);
	const booking = {
		guestName: 'Guest', guestEmail: 'guest@example.com', propertyName: 'Pool Villa',
		checkIn: '2027-01-10', checkOut: '2027-01-12', nights: 2, guests: 2, total, currency
	};
	expect(await t.action(internal.bookings.emails.sendBookingConfirmation, booking)).toEqual({ sent: true });
	expect(await t.action(internal.bookings.emails.sendOwnerNotification, { ...booking, guestPhone: '+66812345678' })).toEqual({ sent: true });
	const totals = html.map(body => body.match(/>(?:Total|Revenue)<\/td>\s*<td[^>]*>\s*([^<]*?)\s*<\/td>/)?.[1]);
	expect(totals).toEqual([printed, printed]);
});

it('prints the booking-updated total in baht', async () => {
	vi.stubEnv('RESEND_API_KEY', 're_test_only');
	vi.stubEnv('EMAIL_FROM', 'booking@example.com');
	const html: string[] = [];
	vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
		html.push(JSON.parse(String(init?.body)).html);
		return new Response(JSON.stringify({ id: 'test-email' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
	}));
	const { t, bookingId } = await bookingTest();
	await t.run(async ctx => await ctx.db.patch(bookingId, { total: 1_234_567 }));
	expect(await t.action(internal.bookings.emails.sendBookingUpdated, { bookingId })).toEqual({ sent: true });
	expect(html).toHaveLength(1);
	expect(html[0]).toContain('<li>Total: ฿12,345.67</li>');
});

async function bookingTest(checkInOffset = 2, checkOutOffset = 5) {
	const t = convexTest(schema, modules);
	const bookingId = await t.run(async (ctx) => {
		const propertyId = await ctx.db.insert('properties', {
			slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000,
			currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40,
			images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
		});
		return await insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '123',
			checkIn: day(checkInOffset), checkOut: day(checkOutOffset), guests: 1, nights: 3, subtotal: 30000,
			discountAmount: 0, total: 30000, currency: 'THB', paymentStatus: 'paid',
			status: 'confirmed', createdAt: Date.now()
		});
	});
	return { t, bookingId };
}

it('throttles staff alerts for a session to one per 30 minutes', async () => {
	const t = convexTest(schema, modules);
	const sessionId = await t.run(async ctx => await ctx.db.insert('conversations', {
		channel: 'web', visitorName: 'Guest', createdAt: Date.now()
	}));
	await recordTestGuest(t, { sessionId,  content: 'I need a human agent' });
	const first = await t.run(async ctx => (await ctx.db.get(sessionId))?.lastStaffAlertAt);
	expect(first).toBeTruthy();
	await recordTestGuest(t, { sessionId,  content: 'Please connect me to someone' });
	await t.mutation(internal.concierge.knowledge.recordUnknownQuestion, { sessionId, userQuestion: 'What is the answer?' });
	expect(await t.run(async ctx => (await ctx.db.get(sessionId))?.lastStaffAlertAt)).toBe(first);
	const stale = Date.now() - 31 * 60 * 1000;
	await t.run(async ctx => await ctx.db.patch(sessionId, { lastStaffAlertAt: stale }));
	await recordTestGuest(t, { sessionId,  content: 'I need a human agent' });
	expect(await t.run(async ctx => (await ctx.db.get(sessionId))?.lastStaffAlertAt)).toBeGreaterThan(stale);
});

it('claims each lifecycle email once across repeated cron runs', async () => {
	vi.stubEnv('RESEND_API_KEY', 'test');
	vi.stubEnv('EMAIL_FROM', 'test@example.com');
	const { t, bookingId } = await bookingTest();
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival', today })).toBe(1);
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival', today })).toBe(0);
	expect((await t.run(async ctx => await ctx.db.get(bookingId)))?.preArrivalEmailQueuedAt).toBeTruthy();
	const past = await bookingTest(-4, -1);
	expect(await past.t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'review', today })).toBe(1);
	expect(await past.t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'review', today })).toBe(0);
	expect((await past.t.run(async ctx => await ctx.db.get(past.bookingId)))?.reviewEmailQueuedAt).toBeTruthy();
});

it('skips pre-arrival mail when the booking is cancelled before the cron', async () => {
	vi.stubEnv('RESEND_API_KEY', 'test');
	vi.stubEnv('EMAIL_FROM', 'test@example.com');
	const { t, bookingId } = await bookingTest();
	await t.run(async ctx => await ctx.db.patch(bookingId, { status: 'cancelled' }));
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival', today })).toBe(0);
	expect(await t.action(internal.bookings.emails.sendPreArrival, { bookingId })).toEqual({ sent: false, reason: 'booking_not_eligible' });
	const claimed = await bookingTest();
	expect(await claimed.t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival', today })).toBe(1);
	await claimed.t.run(async ctx => await ctx.db.patch(claimed.bookingId, { status: 'cancelled' }));
	expect(await claimed.t.action(internal.bookings.emails.sendPreArrival, { bookingId: claimed.bookingId })).toEqual({ sent: false, reason: 'booking_not_eligible' });
});

it('detects staff requests without flagging booking questions', async () => {
	const { asksForStaff } = await import('./messaging/staffRequests');
	expect(asksForStaff('Can I talk to the host?')).toBe(true);
	expect(asksForStaff('Is there someone I can speak to?')).toBe(true);
	expect(asksForStaff('ขอคุยกับพนักงาน')).toBe(true);
	expect(asksForStaff('ติดต่อแอดมินได้ไหม')).toBe(true);
	expect(asksForStaff('Kann ich mit einem Mitarbeiter sprechen?')).toBe(true);
	expect(asksForStaff('Quiero hablar con una persona')).toBe(true);
	expect(asksForStaff('Je veux parler à quelqu\'un')).toBe(true);
	expect(asksForStaff('Хочу поговорить с человеком')).toBe(true);
	expect(asksForStaff('转人工')).toBe(true);
	expect(asksForStaff('スタッフと話したい')).toBe(true);
	expect(asksForStaff('직원과 통화하고 싶어요')).toBe(true);
	expect(asksForStaff('How much do I need to pay per person?')).toBe(false);
	expect(asksForStaff('Can we talk about the price per person?')).toBe(false);
	expect(asksForStaff('We want a villa for 4 people')).toBe(false);
	expect(asksForStaff('มีพนักงานทำความสะอาดไหม')).toBe(false);
	expect(asksForStaff('직원이 있나요?')).toBe(false);
	expect(asksForStaff('Gibt es Mitarbeiter vor Ort?')).toBe(false);
});

it('caps staff alerts globally so anonymous sessions cannot flood the owner', async () => {
	const t = convexTest(schema, modules);
	await t.run(async ctx => await ctx.db.insert('rateLimits', { key: 'staff-alert:global', count: 30, expiresAt: Date.now() + 60 * 60 * 1000 }));
	const sessionId = await t.run(async ctx => await ctx.db.insert('conversations', { channel: 'web', createdAt: Date.now() }));
	await recordTestGuest(t, { sessionId,  content: 'I need a human agent' });
	expect(await t.run(async ctx => (await ctx.db.get(sessionId))?.lastStaffAlertAt)).toBeFalsy();
});

it('uses a rolling hour for the global staff alert cap', async () => {
	const t = convexTest(schema, modules);
	const now = Date.now();
	await t.run(async ctx => await ctx.db.insert('rateLimits', {
		key: 'staff-alert:global', count: 30, expiresAt: now + 60 * 60 * 1000,
		timestamps: [now - 61 * 60 * 1000, ...Array(29).fill(now - 30 * 60 * 1000)]
	}));
	const sessionId = await t.run(async ctx => await ctx.db.insert('conversations', { channel: 'web', createdAt: now }));
	await recordTestGuest(t, { sessionId,  content: 'I need a human agent' });
	expect(await t.run(async ctx => (await ctx.db.get(sessionId))?.lastStaffAlertAt)).toBeTruthy();
	const limit = await t.run(async ctx => await ctx.db.query('rateLimits')
		.withIndex('by_key', q => q.eq('key', 'staff-alert:global')).unique());
	expect(limit?.timestamps).toHaveLength(30);
});

it('treats missing email configuration as a non-fatal skip', async () => {
	vi.stubEnv('RESEND_API_KEY', '');
	vi.stubEnv('EMAIL_FROM', '');
	const { t, bookingId } = await bookingTest();
	await t.run(async ctx => await ctx.db.patch(bookingId, { cancellationEmailQueuedAt: Date.now(), status: 'cancelled' }));
	expect(await t.action(internal.bookings.emails.sendCancellation, { bookingId })).toEqual({ sent: false, reason: 'missing_config' });
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'review' })).toBe(0);
	const sessionId = await t.run(async ctx => await ctx.db.insert('conversations', { channel: 'line', createdAt: Date.now() }));
	await expect(t.action(internal.messaging.alerts.sendStaffAlert, { sessionId, channel: 'line', guestName: 'Guest', lastMessage: 'Help' })).resolves.toBeNull();
});
