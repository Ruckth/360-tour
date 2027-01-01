// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { bookedNights, keepBookedNights, shownPrice } from './shared/pricing';
import { addDays } from './shared/dates';
import { resortTodayIso } from './shared/time';
import { asTestOwner } from './testing/staff.test-support';

const day = (days: number) => addDays(resortTodayIso(), days);
const modules = import.meta.glob('./**/*.ts');

/** A villa at ฿4,500 a night with 10% off, and a stay of three nights booked at it: ฿12,150. */
async function setup() {
	const t = convexTest(schema, modules);
	const villa = { tagline: '', description: '', pricePerNight: 450000, currency: 'THB', maxGuests: 4, bedrooms: 1, bathrooms: 1, area: 60, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 1000, status: 'active' as const };
	const [propertyId, other] = await t.run(async ctx => [
		await ctx.db.insert('properties', { ...villa, slug: 'ocean', name: 'Ocean Suite' }),
		await ctx.db.insert('properties', { ...villa, slug: 'garden', name: 'Garden Suite', pricePerNight: 300000 }),
	]);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
	const book = (extra: Record<string, unknown> = {}) => owner.mutation(api.bookings.commands.createBooking.createBooking, {
		propertySlug: 'ocean', guestName: 'Mia', guestPhone: '+66811112222', checkIn: day(10), checkOut: day(13), guests: 2, confirmed: true, ...extra,
	});
	const get = (id: Id<'bookings'>) => t.run(ctx => ctx.db.get(id)).then(row => row!);
	const quote = (bookingId: Id<'bookings'>, from: number, to: number, propertySlug = 'ocean') => owner.query(api.bookings.admin.quoteBookingEdit, { bookingId, propertySlug, checkIn: day(from), checkOut: day(to), guests: 2 });
	const move = async (bookingId: Id<'bookings'>, from: number, to: number, changes: Record<string, unknown> = {}) => {
		const b = await get(bookingId);
		await owner.mutation(api.bookings.commands.editBooking.editBooking, {
			bookingId, propertyId: b.propertyId, checkIn: day(from), checkOut: day(to), guests: b.guests, guestName: b.guestName, guestPhone: b.guestPhone,
			expectedRevision: b.revision ?? 0, ...changes,
		});
		return get(bookingId);
	};
	const rate = (pricePerNight: number, directDiscountPercent = 1000) => t.run(ctx => ctx.db.patch(propertyId, { pricePerNight, directDiscountPercent }));
	return { t, owner, propertyId, other, book, get, quote, move, rate };
}

describe('nights already booked keep their price', () => {
	it('moves a stay without repricing it after the rate rose', async () => {
		const s = await setup();
		const id = await s.book();
		expect((await s.get(id)).total).toBe(1215000);
		await s.rate(550000);
		expect(await s.quote(id, 11, 14)).toMatchObject({ total: 1215000, nights: { groups: [{ nights: 3, total: 1215000, added: false }], rateNow: 495000 } });
		expect(await s.move(id, 11, 14)).toMatchObject({ total: 1215000, subtotal: 1350000, discountAmount: 135000 });
	});

	it('charges one extra night at today\'s rate, and gives exactly that back', async () => {
		const s = await setup();
		const id = await s.book();
		await s.rate(550000);
		expect(await s.quote(id, 10, 14)).toMatchObject({ total: 1710000, nights: { groups: [{ nights: 3, total: 1215000, added: false }, { nights: 1, total: 495000, added: true }] } });
		const longer = await s.move(id, 10, 14, { expectedPrice: { total: 1710000, currency: 'THB' } });
		expect(longer).toMatchObject({ nights: 4, total: 1710000, subtotal: 1900000, discountAmount: 190000 });
		expect(longer.nightPrices).toHaveLength(2);
		await s.rate(600000);
		// A second extra night at a third rate, then both off again.
		expect((await s.move(id, 10, 15)).total).toBe(1710000 + 540000);
		expect((await s.move(id, 10, 14)).total).toBe(1710000);
		const back = await s.move(id, 10, 13);
		expect(back).toMatchObject({ total: 1215000, subtotal: 1350000 });
		expect(back.nightPrices).toBeUndefined();
	});

	it('shortens a stay at the price its nights were booked at', async () => {
		const s = await setup();
		const id = await s.book();
		await s.rate(550000);
		expect((await s.move(id, 10, 12)).total).toBe(810000);
	});

	it('prices another villa at that villa\'s own rate', async () => {
		const s = await setup();
		const id = await s.book();
		expect(await s.quote(id, 10, 13, 'garden')).toMatchObject({ total: 810000 });
		expect((await s.quote(id, 10, 13, 'garden')).nights).toBeUndefined();
		expect((await s.move(id, 10, 13, { propertyId: s.other })).total).toBe(810000);
	});

	it('keeps a coupon on the booked nights, also when the direct discount has since become better', async () => {
		const s = await setup();
		const { couponId } = await s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'STAY20', benefit: { kind: 'percent', percent: 2000 }, scope: 'accommodation' });
		await s.owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
		const id = await s.book({ couponCode: 'STAY20' });
		expect((await s.get(id)).total).toBe(1080000);
		// The rate rose and the direct discount is now 30%: the booked nights keep their price and their code.
		await s.rate(550000, 3000);
		expect(await s.move(id, 11, 14)).toMatchObject({ total: 1080000, promotion: { code: 'STAY20' } });
		await s.rate(550000, 1000);
		const longer = await s.move(id, 11, 15);
		expect(longer).toMatchObject({ subtotal: 1900000, discountAmount: 380000, total: 1520000 });
		expect(longer.nightPrices!.reduce((sum, group) => sum + group.discount, 0)).toBe(380000);
	});

	it('keeps a custom price, and has one price for all nights again after "villa rate"', async () => {
		const s = await setup();
		const id = await s.book();
		await s.rate(550000);
		await s.move(id, 10, 14);
		const custom = await s.move(id, 10, 14, { priceOverride: { total: 1500000, reason: 'Agreed price' } });
		expect(custom).toMatchObject({ total: 1500000 });
		expect(custom.nightPrices).toBeUndefined();
		await expect(s.quote(id, 10, 15)).rejects.toThrow(/Enter the price for the new stay/);
		expect((await s.move(id, 10, 14, { priceOverride: null })).total).toBe(1980000);
	});
});

it('a villa costs its direct price on the booking, the pay page, in Edit booking and at the till', async () => {
	const s = await setup(), guest = { guestName: 'Mia', guestEmail: 'mia@example.com', guestPhone: '+66811112222', guests: 2 };
	const price = async (id: Id<'properties'>, nights: number) => shownPrice((await s.t.run(ctx => ctx.db.get(id)))!, nights).price;
	const { bookingId, accessToken } = await s.t.mutation(api.bookings.bookings.create, { ...guest, propertySlug: 'ocean', checkIn: day(10), checkOut: day(13) });
	const paid = await s.t.query(api.bookings.bookings.getById, { id: bookingId, accessToken });
	expect([await price(s.propertyId, 3), paid!.total, paid!.amountDue]).toEqual([1215000, 1215000, 1215000]);
	// Moved to the other villa: what Edit booking quotes, and each night's rate, are that villa's direct price.
	expect((await s.quote(bookingId, 10, 13, 'garden')).total).toBe(await price(s.other, 3));
	expect((await s.quote(bookingId, 10, 14)).nights?.rateNow).toBe(await price(s.propertyId, 1));
	const { orderId } = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'room', propertyId: s.propertyId } });
	expect((await s.owner.query(api.pos.orders.getOrder, { orderId }))!.totals.due).toBe(await price(s.propertyId, 1));
});

describe('groups of nights', () => {
	const property = { pricePerNight: 10000, directDiscountPercent: 0, currency: 'THB' };
	it('reads a stay without groups, or with groups that no longer fit, as one', () => {
		expect(bookedNights({ nights: 3, subtotal: 100, total: 90 })).toEqual([{ nights: 3, subtotal: 100, discount: 10 }]);
		expect(bookedNights({ nights: 3, subtotal: 100, total: 90, nightPrices: [{ nights: 2, subtotal: 80, discount: 8 }, { nights: 2, subtotal: 40, discount: 4 }] })).toEqual([{ nights: 3, subtotal: 100, discount: 10 }]);
	});
	it('always adds up to whole satang, and to the old total when the nights are the same', () => {
		for (let nights = 1; nights <= 30; nights++) {
			const stay = { nights, subtotal: 100001 * nights, total: 100001 * nights - 7 * nights - 1 };
			const same = keepBookedNights(stay, property, nights);
			expect(same.subtotal - same.discount).toBe(stay.total);
			for (const next of [1, nights + 1, nights + 4]) {
				const kept = keepBookedNights(stay, property, next);
				expect(kept.groups.reduce((sum, group) => sum + group.nights, 0)).toBe(next);
				expect(Number.isSafeInteger(kept.subtotal) && Number.isSafeInteger(kept.discount)).toBe(true);
			}
		}
	});
});
