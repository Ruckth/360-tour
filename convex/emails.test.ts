import { recordTestGuest } from './testing/messages.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { asTestOwner } from './testing/staff.test-support';
import { queueBookingEmails } from './bookings/private/confirmationDelivery';
import { api, internal } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const today = day(0);

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

// The booking pages print `${currencyPrefix}${satangToBaht(total).toLocaleString()}`; both emails must match.
it.each([
	{ total: 1_234_500, printed: '฿12,345' },
	{ total: 1_234_567, printed: '฿12,345.67' },
	{ total: 0, printed: '฿0' },
])('prints the same satang total $printed in the guest and owner confirmations', async ({ total, printed }) => {
	vi.useFakeTimers();
	try {
		vi.stubEnv('RESEND_API_KEY', 're_test_only');
		vi.stubEnv('EMAIL_FROM', 'booking@example.com');
		vi.stubEnv('OWNER_NOTIFICATION_EMAIL', 'owner@example.com');
		const html: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
			html.push(JSON.parse(String(init?.body)).html);
			return new Response(JSON.stringify({ id: 'test-email' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
		}));
		const { t, bookingId } = await bookingTest();
		await t.run(async ctx => {
			await ctx.db.patch(bookingId, { total });
			await queueBookingEmails(ctx, (await ctx.db.get(bookingId))!);
		});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(html).toHaveLength(2);
		for (const body of html) expect(body).toContain(printed);
	} finally { vi.useRealTimers(); }
});

it('prints the booking-updated total in baht', async () => {
	vi.useFakeTimers();
	try {
		vi.stubEnv('RESEND_API_KEY', 're_test_only');
		vi.stubEnv('EMAIL_FROM', 'booking@example.com');
		const html: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
			html.push(JSON.parse(String(init?.body)).html);
			return new Response(JSON.stringify({ id: 'test-email' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
		}));
		const { t, bookingId } = await bookingTest();
		await t.run(async ctx => await ctx.db.patch(bookingId, { total: 1_234_567 }));
		expect(await t.mutation(internal.bookings.emails.sendBookingUpdated, { bookingId })).toBe(true);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(html).toHaveLength(1);
		expect(html[0]).toMatch(/>Total<\/td><td[^>]*>฿12,345\.67<\/td>/);
	} finally { vi.useRealTimers(); }
});

async function bookingTest(checkInOffset = 2, checkOutOffset = 5) {
	const t = convexTest(schema, modules);
	const bookingId = await t.run(async (ctx) => {
		const propertyId = await ctx.db.insert('properties', {
			slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000,
			currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40,
			images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
		});
		// Review requests have run for a long time, and the desk checked out whoever has left.
		await ctx.db.insert('reviewRequestStart', { key: 'default', since: 0 });
		return await insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '123',
			checkIn: day(checkInOffset), checkOut: day(checkOutOffset), guests: 1, nights: 3, subtotal: 30000,
			discountAmount: 0, total: 30000, currency: 'THB', paymentStatus: 'paid',
			status: 'confirmed', createdAt: Date.now(), ...(checkOutOffset < 0 ? { stayStatus: 'checked_out' as const } : {})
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
	expect(await t.mutation(internal.bookings.emails.sendPreArrival, { bookingId })).toBe(false);
	const claimed = await bookingTest();
	expect(await claimed.t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival', today })).toBe(1);
	await claimed.t.run(async ctx => await ctx.db.patch(claimed.bookingId, { status: 'cancelled' }));
	expect(await claimed.t.mutation(internal.bookings.emails.sendPreArrival, { bookingId: claimed.bookingId })).toBe(false);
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
	await expect(t.mutation(internal.bookings.emails.sendCancellation, { bookingId })).resolves.toBe(true);
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'review' })).toBe(0);
	const sessionId = await t.run(async ctx => await ctx.db.insert('conversations', { channel: 'line', createdAt: Date.now() }));
	await expect(t.action(internal.messaging.alerts.sendStaffAlert, { sessionId, channel: 'line', guestName: 'Guest', lastMessage: 'Help' })).resolves.toBeNull();
});

it.each([false, true])('keeps the guest confirmation eligible after an owner-only send only for tracked bookings (legacy: %s)', async legacy => {
	vi.useFakeTimers();
	try {
		vi.stubEnv('OWNER_NOTIFICATION_EMAIL', 'owner@example.com');
		const { t, bookingId } = await bookingTest();
		const admin = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true });
		await t.run(ctx => ctx.db.patch(bookingId, {
			paymentStatus: 'pending', amountPaid: 0,
			...(legacy ? { confirmationEmailsQueuedAt: 0 } : {}),
		}));
		const resend = api.bookings.commands.resendBookingEmails.resendBookingEmails;
		const detail = async () => (await admin.query(api.bookings.admin.getForAdmin, { bookingId }))!;
		const missing = legacy ? 'unknown' : 'unsent';
		expect((await detail()).confirmationDeliveries.map(row => row.status)).toEqual([missing, missing]);
		if (legacy) {
			await admin.mutation(resend, { bookingId, recipient: 'owner' });
			expect((await detail()).confirmationDeliveries[1].status).toBe('unknown');
		}
		await admin.mutation(resend, { bookingId, recipient: 'owner', providerChecked: legacy });
		const beforePayment = await detail();
		expect(beforePayment.confirmationEmailed).toBe(legacy);
		expect(beforePayment.confirmationDeliveries).toMatchObject([
			{ recipient: 'guest', status: missing }, { recipient: 'owner', status: 'queued' },
		]);
		await admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
			bookingId, expectedRevision: beforePayment.revision, expectedAmount: beforePayment.money.owed,
			method: 'cash', idempotencyKey: 'pay-after-owner', notifyGuest: true,
		});
		const afterPayment = (await detail()).confirmationDeliveries;
		expect(afterPayment[0]).toMatchObject({ recipient: 'guest', status: legacy ? 'unknown' : 'queued' });
		expect(afterPayment[1]).toEqual(beforePayment.confirmationDeliveries[1]);
		await t.run(async ctx => queueBookingEmails(ctx, (await ctx.db.get(bookingId))!));
		await admin.mutation(resend, { bookingId });
		expect((await detail()).confirmationDeliveries).toEqual(afterPayment);
	} finally { vi.useRealTimers(); }
});
