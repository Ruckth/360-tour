import { asTestOwner } from './testing/staff.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { fixtureGuestTokenHash } from './testing/fixtures.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { localDateTimeUtc } from './services/model';
import schema from './schema';
import type { BookingRules } from './shared/siteSettings';

const modules = import.meta.glob('./**/*.ts');
const date = '2026-09-25';
const at = (time: string) => localDateTimeUtc(date, time);
const phone = '66956823432';
/** The key form of `phone`: budgets are kept per canonical number. */
const phoneKey = '+66956823432';
const days = [0, 1, 2, 3, 4, 5, 6];
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); });

async function setup(rules?: Partial<BookingRules>) {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const { staffId, serviceId } = await t.run(async (ctx) => {
		const staffId = await ctx.db.insert('staff', {
			name: 'Mali Chen', role: 'Therapist', color: '#abc', status: 'active',
			workingHours: days.map((weekday) => ({ weekday, start: '09:00', end: '18:00' })),
			breaks: [], createdAt: Date.now(), updatedAt: Date.now()
		});
		const serviceId = await ctx.db.insert('services', {
			slug: 'thai-massage', name: 'Thai massage', description: 'One hour massage', category: 'Wellness',
			durationMin: 60, bufferMin: 15, price: 200000, currency: 'THB', staffIds: [staffId],
			status: 'active', createdAt: Date.now(), updatedAt: Date.now()
		});
		await ctx.db.insert('properties', {
			slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 4,
			bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
		});
		return { staffId, serviceId };
	});
	if (rules) await admin.mutation(api.settings.settings.update, { bookingRules: rules });
	/** One chat (new session each time) that prepares and confirms a service at `time` for the same guest phone. */
	const bookService = async (time: string) => {
		const sessionId = await t.run((ctx) => ctx.db.insert('conversations', {
			guestTokenHash: fixtureGuestTokenHash, channel: 'whatsapp', visitorId: `guest-${time}`, visitorPhone: phone, visitorName: 'Rugby', createdAt: Date.now()
		}));
		await t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, { sessionId, serviceSlug: 'thai-massage', date, time, guestName: 'Rugby' });
		return t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId });
	};
	let night = 10;
	/** A web villa booking for the same guest phone, on fresh nights each time. */
	const bookVilla = (guestPhone = phone, guestEmail = 'guest@example.com') => {
		const checkIn = new Date(Date.now() + night * 86_400_000).toISOString().slice(0, 10);
		const checkOut = new Date(Date.now() + (night + 1) * 86_400_000).toISOString().slice(0, 10);
		night += 2;
		return t.mutation(api.bookings.bookings.create, {
			propertySlug: 'villa', checkIn, checkOut, guests: 2, guestName: 'Guest', guestPhone, guestEmail
		});
	};
	const fillBudget = (key: string, count: number) =>
		t.run((ctx) => ctx.db.insert('rateLimits', { key, count, expiresAt: Date.now() + HOUR }));
	const budget = (key: string) =>
		t.run(async (ctx) => (await ctx.db.query('rateLimits').withIndex('by_key', (q) => q.eq('key', key)).unique())?.count ?? 0);
	const appointments = () => t.run((ctx) => ctx.db.query('appointments').take(20));
	/** Linked orders (`ensureLinkedOrder`) that confirmed appointments wrote. */
	const orders = () => t.run(async (ctx) => (await ctx.db.query('orders').take(20)).length);
	return { t, admin, staffId, serviceId, bookService, bookVilla, fillBudget, budget, appointments, orders };
}

describe('booking rate limits', () => {
	it('counts only successful service bookings: a taken slot spends nothing and a refusal rolls the appointment back', async () => {
		const s = await setup({ guestBookingsPerHour: 1 });
		const sessionId = await s.t.run((ctx) => ctx.db.insert('conversations', {
			guestTokenHash: fixtureGuestTokenHash, channel: 'whatsapp', visitorId: 'guest', visitorPhone: phone, createdAt: Date.now()
		}));
		await s.t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, { sessionId, serviceSlug: 'thai-massage', date, time: '14:00', guestName: 'Rugby' });
		await s.t.run((ctx) => insertFixture(ctx, 'appointments', {
			serviceId: s.serviceId, staffId: s.staffId, start: at('14:00'), end: at('15:00'), blockedUntil: at('15:15'),
			guestName: 'Other', guestPhone: '000', source: 'admin', status: 'booked', paymentStatus: 'unpaid',
			price: 200000, currency: 'THB', confirmationCode: 'SVC-OTHER', accessToken: 'token', createdAt: Date.now()
		}));
		await expect(s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId }))
			.resolves.toMatchObject({ error: expect.stringContaining('just taken') });
		expect(await s.budget(`service-booking-phone:${phoneKey}`)).toBe(0);
		expect(await s.budget('service-booking:global')).toBe(0);

		await expect(s.bookService('10:00')).resolves.toMatchObject({ confirmationCode: expect.stringMatching(/^SVC-/) });
		expect(await s.budget(`service-booking-phone:${phoneKey}`)).toBe(1);
		expect(await s.appointments()).toHaveLength(2);

		expect(await s.orders()).toBe(1);
		await expect(s.bookService('16:00')).rejects.toThrow('Too many requests');
		expect(await s.appointments()).toHaveLength(2);
		expect(await s.orders()).toBe(1);
		expect(await s.budget(`service-booking-phone:${phoneKey}`)).toBe(1);
		expect(await s.budget('service-booking:global')).toBe(1);
	});

	it('keeps villa and service budgets apart', async () => {
		const s = await setup();
		// Full villa budgets do not block a service booking.
		await s.fillBudget(`booking-phone:${phoneKey}`, 1000);
		await s.fillBudget('booking:global', 1000);
		await expect(s.bookService('10:00')).resolves.toMatchObject({ confirmationCode: expect.stringMatching(/^SVC-/) });
		await expect(s.bookVilla()).rejects.toThrow('Too many requests');

		// Full service budgets do not block a villa booking.
		const other = await setup();
		await other.fillBudget(`service-booking-phone:${phoneKey}`, 1000);
		await expect(other.bookVilla()).resolves.toMatchObject({ bookingId: expect.any(String) });
		await expect(other.bookService('10:00')).rejects.toThrow('Too many requests');
		await other.t.run(async (ctx) => {
			const row = await ctx.db.query('rateLimits').withIndex('by_key', (q) => q.eq('key', `service-booking-phone:${phoneKey}`)).unique();
			await ctx.db.delete(row!._id);
		});
		await other.fillBudget('service-booking:global', 200);
		await expect(other.bookService('10:00')).rejects.toThrow('Too many requests');
		expect(await other.appointments()).toHaveLength(0);
	});

	it('gives one number one budget however it is typed', async () => {
		const s = await setup({ guestBookingsPerHour: 1 });
		await expect(s.bookVilla(phone, 'a@example.com')).resolves.toMatchObject({ bookingId: expect.any(String) });
		await expect(s.bookVilla('095 682 3432', 'b@example.com')).rejects.toThrow('Too many requests');
		await expect(s.bookVilla('+66 95-682-3432', 'c@example.com')).rejects.toThrow('Too many requests');
	});

	it('reads both limits from Booking rules settings', async () => {
		const s = await setup({ guestBookingsPerHour: 2 });
		await s.bookVilla();
		await s.bookVilla();
		await expect(s.bookVilla()).rejects.toThrow('Too many requests');
		await s.admin.mutation(api.settings.settings.update, { bookingRules: { guestBookingsPerHour: 3 } });
		await expect(s.bookVilla()).resolves.toMatchObject({ bookingId: expect.any(String) });

		await s.fillBudget('service-booking:global', 10);
		await s.admin.mutation(api.settings.settings.update, { bookingRules: { siteBookingsPerHour: 10 } });
		await expect(s.bookService('10:00')).rejects.toThrow('Too many requests');
		await s.admin.mutation(api.settings.settings.update, { bookingRules: { siteBookingsPerHour: 11 } });
		await expect(s.bookService('10:00')).resolves.toMatchObject({ confirmationCode: expect.stringMatching(/^SVC-/) });
	});
});
