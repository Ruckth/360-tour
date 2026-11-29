// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';
import { BOOKING_RULE_DEFAULTS } from './shared/siteSettings';

const modules = import.meta.glob('./**/*.ts');
const now = Date.UTC(2026, 10, 3, 5);
const day = (offset: number) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

async function villa(minNights = BOOKING_RULE_DEFAULTS.minNights) {
	const t = convexTest(schema, modules);
	await t.run(async (ctx) => {
		await ctx.db.insert('properties', {
			slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 4,
			bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
		});
		await ctx.db.insert('siteSettings', { key: 'default', bookingRules: { ...BOOKING_RULE_DEFAULTS, minNights }, updatedAt: now, updatedByEmail: 'owner@example.com' });
	});
	return t;
}

let guest = 0;
function book(t: Awaited<ReturnType<typeof villa>>, checkIn: string, checkOut: string) {
	guest += 1; // Separate contact per call: bookings are rate limited per email and phone.
	return t.mutation(api.bookings.bookings.create, {
		propertySlug: 'villa', checkIn, checkOut, guests: 2,
		guestName: 'Guest', guestEmail: `refusal-${guest}@example.com`, guestPhone: `+668123456${String(guest).padStart(2, '0')}`
	});
}

async function refusal(promise: Promise<unknown>) {
	const error = await promise.then(() => null, (reason: unknown) => reason);
	expect(error).toBeInstanceOf(ConvexError);
	return (error as ConvexError<{ code: string; reason: Record<string, string | number> }>).data;
}

it('dates taken between the form check and the write are refused with a code the form can explain', async () => {
	const t = await villa();
	await book(t, day(10), day(12));
	expect(await refusal(book(t, day(11), day(13)))).toMatchObject({ code: 'stay_refused', reason: { code: 'dates_unavailable' } });
});

it('booking-rule refusals carry the rule and its value', async () => {
	const t = await villa(3);
	expect(await refusal(book(t, day(10), day(12)))).toMatchObject({ code: 'stay_refused', reason: { code: 'min_nights', minNights: 3 } });
	expect(await refusal(book(t, day(400), day(403)))).toMatchObject({
		code: 'stay_refused', reason: { code: 'too_far_ahead', maxAdvanceDays: BOOKING_RULE_DEFAULTS.maxAdvanceDays }
	});
});

it('unexpected failures stay unexpected (no refusal code)', async () => {
	const t = await villa();
	const error = await t.mutation(api.bookings.bookings.create, {
		propertySlug: 'missing-villa', checkIn: day(10), checkOut: day(12), guests: 2,
		guestName: 'Guest', guestEmail: 'unexpected@example.com', guestPhone: '+66812345699'
	}).then(() => null, (reason: unknown) => reason);
	expect(error).toBeInstanceOf(Error);
	expect(error).not.toBeInstanceOf(ConvexError);
});
