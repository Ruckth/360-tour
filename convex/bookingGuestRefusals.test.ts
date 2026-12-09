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

async function villa(minNights = BOOKING_RULE_DEFAULTS.minNights, sameDayCutoff = BOOKING_RULE_DEFAULTS.sameDayCutoff) {
	const t = convexTest(schema, modules);
	await t.run(async (ctx) => {
		await ctx.db.insert('properties', {
			slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 4,
			bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
		});
		await ctx.db.insert('siteSettings', { key: 'default', bookingRules: { ...BOOKING_RULE_DEFAULTS, minNights, sameDayCutoff }, updatedAt: now, updatedByEmail: 'owner@example.com' });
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
	return (error as ConvexError<{ code: string; reason: Record<string, string | number>; message: string }>).data;
}

const datesUnavailable = {
	code: 'stay_refused', reason: { code: 'dates_unavailable' }, message: 'These dates are no longer available. Please choose different dates.'
};

it('a held stay and a confirmed (blocked) night refuse with identical public data', async () => {
	const t = await villa();
	await book(t, day(10), day(12)); // An unpaid hold.
	const held = await refusal(book(t, day(11), day(13)));
	await t.run(async (ctx) => {
		const villaRow = (await ctx.db.query('properties').withIndex('by_slug', (q) => q.eq('slug', 'villa')).unique())!;
		await ctx.db.insert('availability', { propertyId: villaRow._id, date: day(20), status: 'booked', source: 'direct' });
	});
	const confirmed = await refusal(book(t, day(20), day(22)));
	expect(held).toEqual(datesUnavailable);
	expect(confirmed).toEqual(held);
});

it('each booking-rule refusal returns its exact payload', async () => {
	const t = await villa(3);
	expect(await refusal(book(t, day(10), day(12)))).toEqual({ code: 'stay_refused', reason: { code: 'min_nights', minNights: 3 }, message: 'Minimum stay is 3 nights.' });
	expect(await refusal(book(t, day(400), day(403)))).toEqual({
		code: 'stay_refused', reason: { code: 'too_far_ahead', maxAdvanceDays: BOOKING_RULE_DEFAULTS.maxAdvanceDays },
		message: `Check-in must be within ${BOOKING_RULE_DEFAULTS.maxAdvanceDays} days.`
	});
});

it('same-day check-in after the cutoff is refused with its code', async () => {
	// 05:00 UTC is 12:00 in Bangkok, after a 10:00 cutoff; today's resort date is day(0).
	const t = await villa(1, '10:00');
	expect(await refusal(book(t, day(0), day(1)))).toEqual({
		code: 'stay_refused', reason: { code: 'same_day_closed' }, message: 'Same-day check-in closes at 10:00 resort time.'
	});
});

it('a check-in that rolled past Bangkok midnight is a coded date refusal', async () => {
	const t = await villa();
	expect(await refusal(book(t, day(-1), day(1)))).toEqual({
		code: 'stay_refused', reason: { code: 'dates_unavailable' }, message: 'Check-in date cannot be in the past'
	});
});

it('a villa archived between the form check and the write is a coded villa refusal', async () => {
	const t = await villa();
	await t.run(async (ctx) => {
		const villaRow = (await ctx.db.query('properties').withIndex('by_slug', (q) => q.eq('slug', 'villa')).unique())!;
		await ctx.db.patch(villaRow._id, { status: 'archived' });
	});
	expect(await refusal(book(t, day(10), day(12)))).toEqual({
		code: 'stay_refused', reason: { code: 'villa_unavailable' }, message: 'Property is not available for booking'
	});
});

it('a missing villa is a readable refusal without a stay refusal code', async () => {
	const t = await villa();
	const error = await t.mutation(api.bookings.bookings.create, {
		propertySlug: 'missing-villa', checkIn: day(10), checkOut: day(12), guests: 2,
		guestName: 'Guest', guestEmail: 'unexpected@example.com', guestPhone: '+66812345699'
	}).then(() => null, (reason: unknown) => reason);
	expect(error).toBeInstanceOf(ConvexError);
	expect((error as ConvexError<{ code: string; message: string }>).data).toEqual({ code: 'not_found', message: 'Property not found' });
});
