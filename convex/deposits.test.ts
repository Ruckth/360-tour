// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';

/* A deposit recorded at the desk: part of what a stay owes. It never confirms the stay, and no timer lets a stay with money on it go. */
vi.mock('./bookings/payments/config', async original => ({ ...await original<typeof import('./bookings/payments/config')>(), cardOfferedTo: async () => true }));
const modules = import.meta.glob('./**/*.ts');
const NOW = Date.UTC(2026, 10, 3, 5), MINUTE = 60_000, DAY = 86_400_000;
const day = (n: number) => new Date(NOW + n * DAY).toISOString().slice(0, 10);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function setup() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	await t.run(ctx => ctx.db.insert('properties', {
		slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 10_000, currency: 'THB', maxGuests: 4, bedrooms: 1, bathrooms: 1, area: 40,
		images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
	}));
	await admin.mutation(api.settings.settings.update, { bookingRules: { unpaidHoldMinutes: 20 } });
	const stay = { propertySlug: 'villa', checkIn: day(10), checkOut: day(12), guests: 2, guestName: 'Sample Guest', guestPhone: '+66812345678' };
	const web = async (fields = {}) => t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: 'guest@example.com', ...fields });
	const desk = (fields = {}) => admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: false, ...fields });
	const get = async (id: Id<'bookings'>) => (await t.run(ctx => ctx.db.get(id)))!;
	let attempt = 0;
	/** What a person at the desk sees as the balance, and what they got. */
	const pay = async (bookingId: Id<'bookings'>, amount?: number, fields = {}) => {
		const booking = await get(bookingId);
		return await admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
			bookingId, expectedRevision: booking.revision ?? 0, expectedAmount: booking.total - (booking.amountPaid ?? 0), method: 'transfer', idempotencyKey: `deposit-attempt-${++attempt}`,
			...(amount === undefined ? {} : { amount }), ...fields
		});
	};
	const nights = () => t.run(async ctx => (await ctx.db.query('availability').collect()).filter(row => row.status === 'booked').map(row => row.date).sort());
	/** Every timer there is for a hold, long after it. */
	const timers = async (bookingId: Id<'bookings'>) => {
		vi.setSystemTime(Date.now() + 40 * DAY / 10);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: 0 });
		await t.mutation(internal.bookings.maintenance.expirePending, {});
	};
	return { t, admin, web, desk, get, pay, nights, timers };
}

describe('a deposit at the desk', () => {
	it('takes a part of the balance, keeps the status and the rest stays owed; the rest confirms the stay', async () => {
		const { desk, pay, get, nights } = await setup();
		const id = await desk();
		expect(await nights()).toEqual([]);
		await pay(id, 6_000);
		expect(await get(id)).toMatchObject({ status: 'pending', paymentStatus: 'pending', amountPaid: 6_000, total: 20_000 });
		// Its nights are the guest's now, for the website and the other sites too.
		expect(await nights()).toEqual([day(10), day(11)]);
		await pay(id);
		expect(await get(id)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', amountPaid: 20_000 });
	});

	it('is never more than what is owed, never nothing, and counts once however often it is sent', async () => {
		const { desk, pay, get, t } = await setup();
		const id = await desk();
		for (const amount of [20_001, 0, -5, 10.5]) await expect(pay(id, amount)).rejects.toThrow();
		expect((await get(id)).amountPaid).toBe(0);
		await pay(id, 6_000, { idempotencyKey: 'the-same-attempt' });
		await expect(pay(id, 6_000, { idempotencyKey: 'the-same-attempt' })).resolves.toMatchObject({ replayed: true });
		// The answer to the first press got lost and another amount was typed before the second: it says what counted.
		await expect(pay(id, 8_000, { idempotencyKey: 'the-same-attempt' })).rejects.toThrow(/already recorded as ฿60/);
		await expect(pay(id, undefined, { idempotencyKey: 'the-same-attempt' })).rejects.toThrow(/already recorded as ฿60/);
		// Somebody else recorded money meanwhile: the balance reviewed is not the balance.
		await expect(pay(id, 6_000, { expectedAmount: 20_000 })).rejects.toThrow(/now owes/);
		expect((await get(id)).amountPaid).toBe(6_000);
		expect(await t.run(ctx => ctx.db.query('bookingPayments').collect())).toHaveLength(1);
	});

	it('leaves a confirmed stay confirmed, and Confirm booking confirms one with a deposit', async () => {
		const { desk, pay, get, admin } = await setup();
		const confirmed = await desk({ confirmed: true });
		await pay(confirmed, 6_000);
		expect(await get(confirmed)).toMatchObject({ status: 'confirmed', paymentStatus: 'pending', amountPaid: 6_000 });
		const pending = await desk({ checkIn: day(20), checkOut: day(22) });
		await pay(pending, 6_000);
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: pending, action: 'confirm', expectedRevision: (await get(pending)).revision });
		expect(await get(pending)).toMatchObject({ status: 'confirmed', paymentStatus: 'pending', amountPaid: 6_000 });
	});
});

describe('no timer lets a stay with money on it go', () => {
	it.each(['web', 'desk'] as const)('a pending %s stay with a deposit is there after every timer', async (kind) => {
		const { web, desk, pay, get, nights, timers, t } = await setup();
		const id = kind === 'web' ? (await web()).bookingId : await desk();
		await pay(id, 1);
		await timers(id);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await get(id)).status).toBe('pending');
		expect(await nights()).toEqual([day(10), day(11)]);
	});

	it('an online stay without one still goes, and so does one whose deposit was entered by mistake, after a fresh hold', async () => {
		const { web, pay, get, nights, admin, t } = await setup();
		const plain = (await web()).bookingId, wrong = (await web({ checkIn: day(20), checkOut: day(22), guestEmail: 'other@example.com' })).bookingId;
		await pay(wrong, 6_000);
		vi.setSystemTime(NOW + 30 * MINUTE);
		await t.mutation(internal.bookings.maintenance.expirePending, {});
		expect((await get(plain)).status).toBe('cancelled');
		expect((await get(wrong)).status).toBe('pending');
		const [payment] = await t.run(ctx => ctx.db.query('bookingPayments').collect());
		await admin.mutation(api.bookings.commands.cancelPayment.cancelPayment, { bookingId: wrong, expectedRevision: (await get(wrong)).revision!, paymentId: payment._id, reason: 'Wrong stay' });
		await t.mutation(internal.bookings.maintenance.expirePending, {});
		expect((await get(wrong)).status).toBe('pending');
		vi.setSystemTime(NOW + 51 * MINUTE);
		await t.mutation(internal.bookings.maintenance.expirePending, {});
		expect((await get(wrong)).status).toBe('cancelled');
		expect(await nights()).toEqual([]);
	});

	it('a desk stay gives its nights back when its deposit was a mistake', async () => {
		const { desk, pay, get, nights, admin, t } = await setup();
		const id = await desk();
		await pay(id, 6_000);
		const [payment] = await t.run(ctx => ctx.db.query('bookingPayments').collect());
		await admin.mutation(api.bookings.commands.cancelPayment.cancelPayment, { bookingId: id, expectedRevision: (await get(id)).revision!, paymentId: payment._id, reason: 'Wrong stay' });
		expect(await nights()).toEqual([]);
		expect(await get(id)).toMatchObject({ status: 'pending', amountPaid: 0 });
	});

	it.each(['web', 'desk'] as const)('a card page for the rest that nobody finishes leaves a %s stay and its nights alone', async (kind) => {
		const { web, desk, pay, get, nights, t } = await setup();
		const id = kind === 'web' ? (await web()).bookingId : await desk();
		await pay(id, 6_000);
		await t.run(ctx => ctx.db.patch(id, { stripeCheckoutSessionId: 'cs_rest', stripeCheckoutExpiresAt: NOW + 60 * MINUTE }));
		vi.setSystemTime(NOW + 61 * MINUTE);
		await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId: id, sessionId: 'cs_rest' });
		const after = await get(id);
		expect(after).toMatchObject({ status: 'pending', paymentStatus: 'pending', amountPaid: 6_000 });
		expect(after.stripeCheckoutSessionId).toBeUndefined();
		expect(await nights()).toEqual([day(10), day(11)]);
	});

	it('moves with its nights when staff change the dates', async () => {
		const { desk, pay, get, nights, admin } = await setup();
		const id = await desk();
		await pay(id, 6_000);
		const { propertyId, guestName, guestPhone, guests, revision } = await get(id);
		await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: id, propertyId, guestName, guestPhone, guests, checkIn: day(14), checkOut: day(16), expectedRevision: revision });
		expect(await nights()).toEqual([day(14), day(15)]);
	});
});
