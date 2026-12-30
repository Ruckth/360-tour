import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import schema from './schema';
import { BOOKING_RULE_DEFAULTS, publicBookingRules, type BookingRules } from './shared/siteSettings';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./bookings/payments/config', async original => ({ ...await original<typeof import('./bookings/payments/config')>(), cardOfferedTo: async () => true }));

const modules = import.meta.glob('./**/*.ts');
const now = Date.UTC(2026, 10, 3, 5); // Noon in Bangkok.
const minute = 60_000;
const day = (offset: number) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
const stay = {
	propertySlug: 'villa',
	checkIn: day(10),
	checkOut: day(12),
	guests: 2,
	guestName: 'Guest',
	guestPhone: '+66812345678'
};
const webStay = { ...stay, guestEmail: 'guest@example.com' };
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

async function setup(rules?: Partial<BookingRules>) {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const { propertyId, sessionId } = await t.run(async (ctx) => ({
		propertyId: await ctx.db.insert('properties', {
			slug: 'villa',
			name: 'Pool Villa',
			tagline: '',
			description: '',
			pricePerNight: 10000,
			currency: 'THB',
			maxGuests: 4,
			bedrooms: 1,
			bathrooms: 1,
			area: 40,
			images: [],
			amenities: [],
			tourRoomIds: [],
			directDiscountPercent: 0,
			status: 'active'
		}),
		sessionId: await ctx.db.insert('conversations', { channel: 'web', visitorId: 'guest', createdAt: now })
	}));
	if (rules) await admin.mutation(api.settings.settings.update, { bookingRules: rules });
	const prepare = () => t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
	return { t, admin, propertyId, sessionId, prepare };
}

async function startCheckout(
	t: ReturnType<typeof convexTest>,
	booking: { bookingId: import('./_generated/dataModel').Id<'bookings'>; accessToken: string },
	save = true
) {
	const { request } = await t.mutation(internal.bookings.payments.stripe.beginCheckout, { ...booking, siteUrl: 'https://example.com' });
	if (!request) throw new Error('Missing checkout request');
	if (save)
		await t.mutation(internal.bookings.payments.stripe.saveCheckoutSession, {
			...booking,
			sessionId: 'cs_test',
			url: 'https://checkout.stripe.com/test',
			expiresAt: request.expiresAt,
			attempt: request.attempt,
			total: request.total,
			currency: request.currency,
			checkIn: request.checkIn,
			checkOut: request.checkOut
		});
	return request;
}

const complete = (t: ReturnType<typeof convexTest>, bookingId: import('./_generated/dataModel').Id<'bookings'>) =>
	t.mutation(internal.bookings.payments.stripe.completeCheckout, {
		bookingId,
		sessionId: 'cs_test',
		amountTotal: 20000,
		currency: 'thb',
		paymentIntentId: 'pi_test'
	});

describe('booking rule settings', () => {
	it('resolves defaults for missing settings and partially saved rules', async () => {
		const { t, admin } = await setup();
		expect((await admin.query(api.settings.settings.get, {})).bookingRules).toEqual(BOOKING_RULE_DEFAULTS);
		await admin.mutation(api.settings.settings.update, { bookingRules: { minNights: 2 } });
		const published = (await t.query(api.settings.settings.publicProfile, {})).bookingRules;
		expect(published).toEqual(publicBookingRules({ ...BOOKING_RULE_DEFAULTS, minNights: 2 }));
		// Booking-rate limits stay off the public profile.
		expect(published).not.toHaveProperty('guestBookingsPerHour');
		expect(published).not.toHaveProperty('siteBookingsPerHour');
		// Nor how the spa fills its day.
		for (const key of ['beds', 'whenBedsFull', 'firstPlace']) expect(published).not.toHaveProperty(key);
	});
	it.each([
		{ unpaidHoldMinutes: 9 },
		{ unpaidHoldMinutes: 1441 },
		{ unpaidHoldMinutes: 10.5 },
		{ chatQuoteValidityMinutes: 0 },
		{ chatQuoteValidityMinutes: 1441 },
		{ preArrivalDaysBefore: 0 },
		{ preArrivalDaysBefore: 31 },
		{ reviewDaysAfter: 0 },
		{ reviewDaysAfter: 8 },
		{ minNights: 0 },
		{ minNights: 366 },
		{ maxAdvanceDays: -1 },
		{ maxAdvanceDays: 731 },
		{ guestBookingsPerHour: 0 },
		{ guestBookingsPerHour: 201 },
		{ guestBookingsPerHour: 2.5 },
		{ siteBookingsPerHour: 9 },
		{ siteBookingsPerHour: 5001 },
		{ beds: -1 },
		{ beds: 100 },
		{ beds: 2.5 },
		{ whenBedsFull: 'sometimes' as never },
		{ firstPlace: 'random' as never },
		{ sameDayCutoff: '24:00' },
		{ sameDayCutoff: '9:00' },
		{ sameDayCutoff: '12:60' },
		{ minNights: NaN },
		{ unpaidHoldMinutes: Infinity }
	])('rejects invalid values %j on the server without writing settings', async (bookingRules) => {
		const { t, admin } = await setup();
		await expect(admin.mutation(api.settings.settings.update, { bookingRules })).rejects.toThrow();
		expect(await t.run((ctx) => ctx.db.query('siteSettings').first())).toBeNull();
	});
	it('revisions and restores booking rules through configuration history', async () => {
		const { t, admin } = await setup({ minNights: 3, sameDayCutoff: '18:00' });
		const entry = (await t.run((ctx) =>
			ctx.db
				.query('recordChanges')
				.withIndex('by_entityType_and_entityId_and_recordedAt', (q) =>
					q.eq('entityType', 'settings').eq('entityId', 'default')
				)
				.first()
		))!;
		await admin.mutation(api.settings.settings.update, {
			bookingRules: { minNights: 4, sameDayCutoff: '' },
			expectedRevision: 1
		});
		await expect(
			admin.mutation(api.settings.settings.update, { bookingRules: { minNights: 5 }, expectedRevision: 1 })
		).rejects.toThrow('Settings changed');
		const restored = await admin.mutation(api.settings.settings.restore, {
			historyId: entry._id,
			side: 'after',
			expectedRevision: 2
		});
		expect(restored).toMatchObject({ revision: 3, bookingRules: { minNights: 3, sameDayCutoff: '18:00' } });
	});
	it('keeps the massage rules in history, and gives an entry from before them their defaults', async () => {
		const massage = { beds: 6, whenBedsFull: 'never', firstPlace: 'fair_turns' } as const;
		const { t, admin } = await setup(massage);
		const entries = () => t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'settings').eq('entityId', 'default')).collect());
		const [entry] = await entries();
		expect([entry.before, entry.after]).toMatchObject([{ bookingRules: { beds: 0, whenBedsFull: 'warn', firstPlace: 'soonest' } }, { bookingRules: massage }]);
		await admin.mutation(api.settings.settings.update, { bookingRules: { beds: 0, firstPlace: 'soonest' } });
		expect((await admin.query(api.settings.settings.get, {})).bookingRules).toMatchObject({ ...massage, beds: 0, firstPlace: 'soonest' });
		expect(await admin.mutation(api.settings.settings.restore, { historyId: entry._id, side: 'after', expectedRevision: 2 })).toMatchObject({ bookingRules: massage });
		// Saved before anybody could count beds.
		const older = structuredClone(entry.after) as { bookingRules: Record<string, unknown> };
		for (const key of Object.keys(massage)) delete older.bookingRules[key];
		await t.run(ctx => ctx.db.patch(entry._id, { after: older }));
		expect(await admin.mutation(api.settings.settings.restore, { historyId: entry._id, side: 'after', expectedRevision: 3 })).toMatchObject({ bookingRules: { beds: 0, whenBedsFull: 'warn', firstPlace: 'soonest' } });
	});
});

const cases = [
	{ rule: { minNights: 3 }, dates: {}, error: 'Minimum stay is 3 nights' },
	{ rule: { maxAdvanceDays: 5 }, dates: {}, error: 'within 5 days' },
	{
		rule: { sameDayCutoff: '12:00' },
		dates: { checkIn: day(0), checkOut: day(2) },
		error: 'Same-day check-in closes at 12:00'
	}
];
for (const path of ['web', 'chatPrepare', 'chatConfirm', 'link'] as const) {
	describe(`guest rules on ${path}`, () => {
		it.each(cases)('enforces $error and exempts staff-created bookings', async ({ rule, dates, error }) => {
			const { t, admin, sessionId } = await setup();
			const input = { ...stay, ...dates };
			let token = '';
			if (path === 'chatConfirm' || path === 'link')
				token = (await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...input })).confirmToken;
			await admin.mutation(api.settings.settings.update, { bookingRules: rule });
			const attempt =
				path === 'web'
					? t.mutation(api.bookings.bookings.create, { ...input, guestEmail: 'guest@example.com' })
					: path === 'chatPrepare'
						? t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...input })
						: path === 'chatConfirm'
							? t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId })
							: t.mutation(api.bookings.bookings.confirmProposal, { token });
			await expect(attempt).rejects.toThrow(error);
			expect(await t.run((ctx) => ctx.db.query('bookings').take(10))).toHaveLength(0);
			await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, input)).resolves.toBeTruthy();
		});
	});
}
it('uses Bangkok calendar days across UTC midnight and permits dates before cutoff', async () => {
	const { t } = await setup({ sameDayCutoff: '03:00', maxAdvanceDays: 0 });
	vi.setSystemTime(Date.UTC(2026, 10, 3, 19)); // Nov 4, 02:00 locally.
	await expect(
		t.mutation(api.bookings.bookings.create, { ...webStay, checkIn: day(1), checkOut: day(3) })
	).resolves.toBeTruthy();
});

describe('precise unpaid holds', () => {
	it('holds guest dates immediately and schedules the configured deadline', async () => {
		const { t } = await setup({ unpaidHoldMinutes: 20 });
		const { bookingId } = await t.mutation(api.bookings.bookings.create, webStay);
		const jobs = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
		expect(jobs.some((job) => job.name === 'bookings/maintenance:expireBookingHold' && job.scheduledTime === now + 20 * minute)).toBe(
			true
		);
		await expect(t.mutation(api.bookings.bookings.create, { ...webStay, guestEmail: 'other@example.com' })).rejects.toThrow(
			/no longer available|blocked/
		);
		vi.setSystemTime(now + 20 * minute - 1);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: 0 });
		expect((await t.run((ctx) => ctx.db.get(bookingId)))?.status).toBe('pending');
		vi.setSystemTime(now + 20 * minute);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: 0 });
		expect((await t.run((ctx) => ctx.db.get(bookingId)))?.status).toBe('cancelled');
		expect(await t.run((ctx) => ctx.db.query('availability').take(10))).toHaveLength(0);
	});
	it('executes the scheduled expiry without an hourly cron', async () => {
		const { t } = await setup({ unpaidHoldMinutes: 10 });
		const { bookingId } = await t.mutation(api.bookings.bookings.create, webStay);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await t.run((ctx) => ctx.db.get(bookingId)))?.status).toBe('cancelled');
	});
	it.each([false, true])(
		'protects an in-progress checkout (saved session: %s) and ends at its expiry',
		async (saved) => {
			const { t } = await setup({ unpaidHoldMinutes: 10 });
			const booking = await t.mutation(api.bookings.bookings.create, webStay);
			vi.setSystemTime(now + 9 * minute);
			const request = await startCheckout(t, booking, saved);
			vi.setSystemTime(now + 10 * minute);
			await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: booking.bookingId, expectedRevision: 0 });
			expect(await t.mutation(internal.bookings.maintenance.expirePending, {})).toBe(0);
			expect((await t.run((ctx) => ctx.db.get(booking.bookingId)))?.status).toBe('pending');
			vi.setSystemTime(request.expiresAt);
			await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: booking.bookingId, expectedRevision: 0 });
			expect((await t.run((ctx) => ctx.db.get(booking.bookingId)))?.status).toBe('cancelled');
		}
	);
	it('does not cancel paid or host-created bookings with an old scheduled job', async () => {
		const { t, admin } = await setup({ unpaidHoldMinutes: 10 });
		const booking = await t.mutation(api.bookings.bookings.create, webStay);
		await startCheckout(t, booking);
		await complete(t, booking.bookingId);
		const hostId = await admin.mutation(api.bookings.commands.createBooking.createBooking, {
			...stay,
			checkIn: day(20),
			checkOut: day(22)
		});
		const changed = await t.mutation(api.bookings.bookings.create, { ...webStay, checkIn: day(30), checkOut: day(32) });
		await t.run((ctx) => ctx.db.patch(changed.bookingId, { revision: 1 }));
		vi.setSystemTime(now + 120 * minute);
		for (const bookingId of [booking.bookingId, hostId, changed.bookingId])
			await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: 0 });
		expect((await t.run((ctx) => ctx.db.get(booking.bookingId)))?.status).toBe('confirmed');
		expect((await t.run((ctx) => ctx.db.get(hostId)))?.status).toBe('pending');
		expect((await t.run((ctx) => ctx.db.get(changed.bookingId)))?.status).toBe('cancelled');
	});
	it('uses settings in the hourly backstop and rejects starting checkout after the hold', async () => {
		const { t, admin } = await setup({ unpaidHoldMinutes: 20 });
		const booking = await t.mutation(api.bookings.bookings.create, webStay);
		const hostId = await admin.mutation(api.bookings.commands.createBooking.createBooking, {
			...stay,
			checkIn: day(20),
			checkOut: day(22)
		});
		vi.setSystemTime(now + 21 * minute);
		await expect(startCheckout(t, booking)).rejects.toThrow('Booking expired');
		expect(await t.mutation(internal.bookings.maintenance.expirePending, {})).toBe(1);
		expect((await t.run((ctx) => ctx.db.get(hostId)))?.status).toBe('pending');
	});
	it.each(['hold', 'checkout'] as const)('recovers a delayed paid webhook after %s expiry once', async (kind) => {
		const { t } = await setup({ unpaidHoldMinutes: 10 });
		const booking = await t.mutation(api.bookings.bookings.create, webStay);
		const request = await startCheckout(t, booking);
		vi.setSystemTime(request.expiresAt + 1);
		if (kind === 'hold')
			await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: booking.bookingId, expectedRevision: 0 });
		else await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId: booking.bookingId, sessionId: 'cs_test' });
		await complete(t, booking.bookingId);
		await complete(t, booking.bookingId);
		expect(await t.run((ctx) => ctx.db.get(booking.bookingId))).toMatchObject({
			status: 'confirmed',
			paymentStatus: 'paid'
		});
		expect(await t.run((ctx) => ctx.db.query('bookingPayments').take(10))).toHaveLength(1);
	});
	it('refuses delayed payment recovery if another stay took the dates', async () => {
		const { t, admin } = await setup();
		const booking = await t.mutation(api.bookings.bookings.create, webStay);
		const request = await startCheckout(t, booking);
		vi.setSystemTime(request.expiresAt + 1);
		await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId: booking.bookingId, sessionId: 'cs_test' });
		await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
		await expect(complete(t, booking.bookingId)).rejects.toThrow('no longer available');
		expect((await t.run((ctx) => ctx.db.get(booking.bookingId)))?.status).toBe('cancelled');
		expect(await t.run((ctx) => ctx.db.query('bookingPayments').take(10))).toHaveLength(0);
	});
	it('keeps a longer base hold when Stripe expires before it', async () => {
		const { t } = await setup({ unpaidHoldMinutes: 120 });
		const booking = await t.mutation(api.bookings.bookings.create, webStay);
		const request = await startCheckout(t, booking);
		vi.setSystemTime(request.expiresAt + 1);
		await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId: booking.bookingId, sessionId: 'cs_test' });
		expect((await t.run((ctx) => ctx.db.get(booking.bookingId)))?.status).toBe('pending');
	});
});

describe('hold rollout and staff edits', () => {
	it.each([
		{ initial: 120, updated: 10 },
		{ initial: 10, updated: 120 }
	])('preserves the promised $initial minute hold after changing settings to $updated', async ({ initial, updated }) => {
		const { t, admin } = await setup({ unpaidHoldMinutes: initial });
		const { bookingId } = await t.mutation(api.bookings.bookings.create, webStay);
		await admin.mutation(api.settings.settings.update, { bookingRules: { unpaidHoldMinutes: updated } });
		vi.setSystemTime(now + initial * minute - 1);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: 0 });
		expect((await t.run((ctx) => ctx.db.get(bookingId)))?.status).toBe('pending');
		vi.setSystemTime(now + initial * minute);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: 0 });
		expect((await t.run((ctx) => ctx.db.get(bookingId)))?.status).toBe('cancelled');
	});
	it('keeps a legacy booking for its original 24 hours after rollout', async () => {
		const { t, propertyId } = await setup({ unpaidHoldMinutes: 10 });
		const bookingId = await t.run((ctx) => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Legacy guest', guestPhone: '+66812345678',
			checkIn: stay.checkIn, checkOut: stay.checkOut, guests: 2, nights: 2,
			subtotal: 20000, discountAmount: 0, total: 20000, currency: 'THB',
			paymentStatus: 'pending', status: 'pending', source: 'web', createdAt: now
		}));
		vi.setSystemTime(now + 60 * minute);
		expect(await t.mutation(internal.bookings.maintenance.expirePending, {})).toBe(0);
		expect((await t.run((ctx) => ctx.db.get(bookingId)))?.status).toBe('pending');
		vi.setSystemTime(now + 24 * 60 * minute + 1);
		expect(await t.mutation(internal.bookings.maintenance.expirePending, {})).toBe(1);
		expect((await t.run((ctx) => ctx.db.get(bookingId)))?.status).toBe('cancelled');
	});
	it('allows a legacy booking to start checkout inside its original 24 hour window', async () => {
		const { t, propertyId } = await setup();
		const accessToken = 'legacy-access-token';
		const bookingId = await t.run((ctx) => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Legacy guest', guestPhone: '+66812345678',
			checkIn: stay.checkIn, checkOut: stay.checkOut, guests: 2, nights: 2,
			subtotal: 20000, discountAmount: 0, total: 20000, currency: 'THB', accessToken,
			paymentStatus: 'pending', status: 'pending', source: 'web', createdAt: now
		}));
		vi.setSystemTime(now + 60 * minute);
		await expect(startCheckout(t, { bookingId, accessToken })).resolves.toMatchObject({ total: 20000 });
	});
	it('preserves an active Stripe extension after the hold setting changes', async () => {
		const { t, admin } = await setup({ unpaidHoldMinutes: 10 });
		const booking = await t.mutation(api.bookings.bookings.create, webStay);
		const request = await startCheckout(t, booking);
		await admin.mutation(api.settings.settings.update, { bookingRules: { unpaidHoldMinutes: 120 } });
		vi.setSystemTime(request.expiresAt - 1);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: booking.bookingId, expectedRevision: 0 });
		expect((await t.run((ctx) => ctx.db.get(booking.bookingId)))?.status).toBe('pending');
		vi.setSystemTime(request.expiresAt);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: booking.bookingId, expectedRevision: 0 });
		expect((await t.run((ctx) => ctx.db.get(booking.bookingId)))?.status).toBe('cancelled');
	});
	it('keeps a pending guest hold when staff correct contact details', async () => {
		const { t, admin, propertyId } = await setup();
		const { bookingId } = await t.mutation(api.bookings.bookings.create, webStay);
		await admin.mutation(api.bookings.commands.editBooking.editBooking, {
			bookingId, propertyId, checkIn: stay.checkIn, checkOut: stay.checkOut,
			guests: 2, guestName: 'Corrected guest', guestPhone: stay.guestPhone,
			expectedRevision: 0, notifyGuest: false
		});
		expect(await t.run((ctx) => ctx.db.query('availability').take(10))).toHaveLength(2);
		await expect(t.mutation(api.bookings.bookings.create, { ...webStay, guestEmail: 'other@example.com' }))
			.rejects.toThrow(/no longer available|blocked/);
	});
	it('still expires at the promised time after staff add a note', async () => {
		const { t, admin } = await setup({ unpaidHoldMinutes: 10 });
		const { bookingId } = await t.mutation(api.bookings.bookings.create, webStay);
		await admin.mutation(api.bookings.commands.updateNotes.updateNotes, { bookingId, notes: 'Guest called reception', expectedRevision: 0 });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await t.run((ctx) => ctx.db.get(bookingId)))?.status).toBe('cancelled');
		expect(await t.run((ctx) => ctx.db.query('availability').take(10))).toHaveLength(0);
	});
});

describe('the guest policy a stay was booked under', () => {
	it('freezes the cancellation text and times on a new stay; later Settings changes leave it alone', async () => {
		const { t, admin } = await setup();
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: 'Full refund up to 7 days before arrival.' } });
		const terms = await t.query(api.bookings.bookings.getBookingTerms, {});
		const { bookingId } = await t.mutation(api.bookings.bookings.create, { ...webStay, acceptedTerms: { version: terms.version, locale: 'en' } });
		const booking = await t.run((ctx) => ctx.db.get(bookingId));
		expect(booking?.policySnapshot).toEqual({ policyRevision: 1, cancellationText: 'Full refund up to 7 days before arrival.', checkInLocal: '14:00', checkOutLocal: '11:00', at: now });
		// One text: what the guest agreed to on the form is the policy the stay keeps.
		expect(booking?.termsAcceptance?.cancellationPolicy).toBe(booking?.policySnapshot?.cancellationText);
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: 'No refunds.', checkInTime: '15:00' } });
		expect((await t.run((ctx) => ctx.db.get(bookingId)))?.policySnapshot).toEqual(booking?.policySnapshot);
	});

	it('shows the summary the current policy, and a booked chat guest the text they booked under', async () => {
		const { t, admin, prepare } = await setup();
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: 'Old rule.' }, bookingRules: { unpaidHoldMinutes: 40 } });
		const prepared = await prepare();
		const { guestPolicy } = await t.query(api.settings.settings.publicProfile, {});
		// The chat summary carries what the guest reads before saying yes.
		expect(prepared).toMatchObject({ cancellationPolicy: 'Old rule.', unpaidHoldMinutes: 40 });
		expect(await t.query(api.bookings.bookings.getConfirmProposal, { token: prepared.confirmToken })).toMatchObject({
			cancellationPolicy: guestPolicy.cancellationText, unpaidHoldMinutes: guestPolicy.newStayHoldMinutes
		});
		const confirmed = await t.mutation(api.bookings.bookings.confirmProposal, { token: prepared.confirmToken });
		if (confirmed.needsReview) throw new Error('Expected a confirmed booking');
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: 'New rule.' } });
		expect(await t.query(api.bookings.bookings.getConfirmProposal, { token: prepared.confirmToken })).toMatchObject({ cancellationPolicy: 'Old rule.' });
		expect((await t.query(api.settings.settings.publicProfile, {})).guestPolicy.cancellationText).toBe('New rule.');
	});

	it('asks a chat guest again when the policy changes between the summary and their yes', async () => {
		const { t, admin, prepare, sessionId } = await setup();
		const first = await prepare();
		expect(first).toMatchObject({ cancellationPolicy: 'Free cancellation up to 48 hours before check-in.', unpaidHoldMinutes: 30 });
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: 'New rule.' } });
		const again = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		expect(again).toMatchObject({ needsReview: true, policyChanged: true, quote: { cancellationPolicy: 'New rule.' } });
		expect(await t.run((ctx) => ctx.db.query('bookings').take(1))).toHaveLength(0);
		vi.setSystemTime(now + 1);
		const booked = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		if (booked.needsReview) throw new Error('Expected a booking under the reviewed policy');
		expect((await t.run((ctx) => ctx.db.get(booked.bookingId)))?.policySnapshot).toMatchObject({ policyRevision: 1, cancellationText: 'New rule.' });
	});

	it('refreshes a chat summary from before policy revisions instead of booking it on a yes', async () => {
		const { t, prepare, sessionId } = await setup();
		await prepare();
		await t.run(async (ctx) => {
			const session = await ctx.db.get(sessionId);
			const { policyRevision, ...legacy } = session!.pendingBookingQuote!;
			expect(policyRevision).toBe(0);
			await ctx.db.patch(sessionId, { pendingBookingQuote: legacy });
		});
		const again = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		expect(again).toMatchObject({ needsReview: true, policyChanged: true, quote: { cancellationPolicy: 'Free cancellation up to 48 hours before check-in.', unpaidHoldMinutes: 30 } });
		expect(await t.run((ctx) => ctx.db.query('bookings').take(1))).toHaveLength(0);
	});

	it('asks again on the Confirm & pay page when the policy moved after the summary was prepared', async () => {
		const { t, admin, prepare } = await setup();
		const { confirmToken } = await prepare();
		await admin.mutation(api.settings.settings.update, { bookingRules: { unpaidHoldMinutes: 45 } });
		const shown = await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken });
		const review = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken, acceptedTerms: { version: shown!.termsVersion, locale: 'en' } });
		if (!review.needsReview) throw new Error('Expected a new summary');
		expect(review).toMatchObject({ policyChanged: true, quote: { unpaidHoldMinutes: 45 } });
		expect(await t.run((ctx) => ctx.db.query('bookings').take(1))).toHaveLength(0);
		const again = await t.query(api.bookings.bookings.getConfirmProposal, { token: review.quote.confirmToken });
		const booked = await t.mutation(api.bookings.bookings.confirmProposal, { token: review.quote.confirmToken, acceptedTerms: { version: again!.termsVersion, locale: 'en' } });
		if (booked.needsReview) throw new Error('Expected a booking');
		const stay = await t.run((ctx) => ctx.db.get(booked.bookingId));
		expect(stay?.policySnapshot).toMatchObject({ policyRevision: 1 });
		expect(stay?.unpaidHoldExpiresAt).toBe(now + 45 * 60_000);
	});

	it('shows the saved terms on the pay page and in the chat stay lookup, and takes agreement to them, not today\'s', async () => {
		const { t, admin, propertyId, prepare, sessionId } = await setup();
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: 'Booked rule.' } });
		const { confirmToken } = await prepare();
		// Confirmed in chat: no agreement yet, so the pay page asks for one.
		const confirmed = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		if (confirmed.needsReview) throw new Error('Expected a booking');
		void confirmToken;
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: 'Later rule.' } });
		const pay = await t.query(api.bookings.bookings.getById, { id: confirmed.bookingId, accessToken: confirmed.accessToken });
		expect(pay?.terms).toEqual({ saved: true, cancellationText: 'Booked rule.' });
		expect(pay?.pendingTerms).toMatchObject({ cancellationPolicy: 'Booked rule.' });
		const [listed] = await t.query(internal.bookings.bookings.listChatGuestBookings, { sessionId });
		expect(listed.cancellationTerms).toEqual({ saved: true, cancellationText: 'Booked rule.' });
		// Agreeing on the pay page records the text the stay was booked under, even though Settings moved on.
		await t.mutation(internal.bookings.payments.stripe.beginCheckout, {
			bookingId: confirmed.bookingId, accessToken: confirmed.accessToken, siteUrl: 'https://example.com', acceptedTerms: { version: pay!.pendingTerms!.version, locale: 'en' },
		});
		expect((await t.run((ctx) => ctx.db.get(confirmed.bookingId)))?.termsAcceptance).toMatchObject({ cancellationPolicy: 'Booked rule.', via: 'payment_link' });
		// A saved blank policy is "none"; a stay from before snapshots is "not available", never today's text.
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: '' } });
		const blank = await t.mutation(api.bookings.bookings.create, { ...webStay, checkIn: day(20), checkOut: day(22) });
		expect((await t.query(api.bookings.bookings.getById, { id: blank.bookingId, accessToken: blank.accessToken }))?.terms).toEqual({ saved: true, cancellationText: null });
		const legacyToken = 'legacy-terms-token';
		const legacy = await t.run((ctx) => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Legacy guest', guestPhone: '+66812345678', checkIn: day(30), checkOut: day(32), guests: 2, nights: 2,
			subtotal: 20000, discountAmount: 0, total: 20000, currency: 'THB', accessToken: legacyToken, paymentStatus: 'pending', status: 'confirmed', source: 'web', createdAt: now
		}));
		expect((await t.query(api.bookings.bookings.getById, { id: legacy, accessToken: legacyToken }))?.terms).toEqual({ saved: false });
	});

	it('charges a confirmed all-in rate exactly as quoted, with nothing added at payment', async () => {
		const { t, admin } = await setup();
		await admin.mutation(api.settings.settings.update, { switches: { allInRates: true } });
		expect((await t.query(api.settings.settings.publicProfile, {})).allInRates).toBe(true);
		const booking = await t.mutation(api.bookings.bookings.create, webStay);
		// 2 nights at the gross ฿100 rate: the quote, the booking and the checkout request agree to the satang.
		expect((await t.run((ctx) => ctx.db.get(booking.bookingId)))?.total).toBe(20000);
		const request = await startCheckout(t, booking, false);
		expect(request.total).toBe(20000);
	});
});

describe('proposal confirm links', () => {
	it('GET preview reads have no booking, availability, order, session or scheduler side effects', async () => {
		const { t, sessionId, prepare } = await setup();
		const { confirmToken } = await prepare();
		const snapshot = () =>
			t.run(async (ctx) => ({
				bookings: await ctx.db.query('bookings').take(10),
				availability: await ctx.db.query('availability').take(10),
				orders: await ctx.db.query('orders').take(10),
				session: await ctx.db.get(sessionId),
				jobs: await ctx.db.system.query('_scheduled_functions').collect()
			}));
		const before = await snapshot();
		expect(await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken })).toMatchObject({
			property: 'Pool Villa',
			total: 20000,
			guests: 2,
			unpaidHoldMinutes: 30,
			cancellationPolicy: expect.any(String)
		});
		await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken });
		expect(await snapshot()).toEqual(before);
		expect(before.bookings).toHaveLength(0);
	});
	it.each([false, true])(
		'shares exactly one booking with repeated chat yes and link confirmation (chat first: %s)',
		async (chatFirst) => {
			const { t, sessionId, prepare } = await setup();
			const { confirmToken } = await prepare();
			const chat = () => t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
			const link = () => t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken });
			const first = await (chatFirst ? chat() : link());
			if (first.needsReview) throw new Error("Expected a confirmed booking");
			const repeats = await Promise.all([link(), chat(), link()]);
			expect(
				repeats.every((result) => !result.needsReview && result.bookingId === first.bookingId && result.accessToken === first.accessToken)
			).toBe(true);
			expect(await t.run((ctx) => ctx.db.query('bookings').take(10))).toHaveLength(1);
			expect(await t.run((ctx) => ctx.db.query('orders').take(10))).toHaveLength(1);
		}
	);
	it('expires exactly with the configurable chat validity, for query and mutation', async () => {
		const { t, sessionId, prepare } = await setup({ chatQuoteValidityMinutes: 2 });
		const { confirmToken, expiresAt } = await prepare();
		expect(expiresAt).toBe(now + 2 * minute);
		vi.setSystemTime(expiresAt);
		expect(await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken })).toBeNull();
		await expect(t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken })).rejects.toThrow(
			'summary has expired'
		);
		await expect(t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId })).rejects.toThrow('expired');
		expect(await t.run((ctx) => ctx.db.query('bookings').take(10))).toHaveLength(0);
	});
	it('rejects malformed, forged, altered-expiry and replaced-proposal links', async () => {
		const { t, prepare } = await setup();
		const { confirmToken } = await prepare();
		const parts = confirmToken.split('.');
		parts[2] = String(Number(parts[2]) + minute);
		const forged = confirmToken.slice(0, -1) + (confirmToken.endsWith('a') ? 'b' : 'a');
		for (const token of ['', 'bad.token', parts.join('.'), forged]) {
			expect(await t.query(api.bookings.bookings.getConfirmProposal, { token })).toBeNull();
			await expect(t.mutation(api.bookings.bookings.confirmProposal, { token })).rejects.toThrow('summary has expired');
		}
		await prepare();
		expect(await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken })).toBeNull();
	});
	it('names an expiry only for a verified current proposal; everything else is neutral', async () => {
		const { t, prepare } = await setup({ chatQuoteValidityMinutes: 2 });
		const { confirmToken, expiresAt } = await prepare();
		const status = (token: string) => t.query(api.bookings.bookings.getConfirmProposalStatus, { token });
		const parts = confirmToken.split('.');
		const forged = confirmToken.slice(0, -1) + (confirmToken.endsWith('a') ? 'b' : 'a');
		vi.setSystemTime(expiresAt);
		expect(await status(confirmToken)).toBe('summary_expired');
		for (const token of ['', 'bad.token', [parts[0], parts[1], String(Number(parts[2]) - minute), parts[3]].join('.'), forged]) {
			expect(await status(token)).toBe('unavailable');
		}
		await prepare();
		expect(await status(confirmToken)).toBe('unavailable');
	});
	it('tells a verified confirmed link apart: settled, hold expired, or still payable', async () => {
		const { t, prepare } = await setup();
		const { confirmToken } = await prepare();
		const status = () => t.query(api.bookings.bookings.getConfirmProposalStatus, { token: confirmToken });
		const first = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken });
		if (first.needsReview) throw new Error('Expected a confirmed booking');
		expect(await status()).toBe('unavailable');
		await t.run((ctx) => ctx.db.patch(first.bookingId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: first.total }));
		expect(await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken })).toBeNull();
		expect(await status()).toBe('settled');
		await t.run((ctx) => ctx.db.patch(first.bookingId, { status: 'cancelled', paymentStatus: 'pending', amountPaid: 0, cancelledBy: 'system:expiry' }));
		expect(await status()).toBe('hold_expired');
		await t.run((ctx) => ctx.db.patch(first.bookingId, { cancelledBy: 'staff' }));
		expect(await status()).toBe('unavailable');
	});
	it('keeps a confirmed link usable for payment after the summary window', async () => {
		const { t, prepare } = await setup({ chatQuoteValidityMinutes: 2 });
		const { confirmToken, expiresAt } = await prepare();
		const first = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken });
		if (first.needsReview) throw new Error("Expected a confirmed booking");
		vi.setSystemTime(expiresAt + minute);
		expect(await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken })).not.toBeNull();
		const again = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken });
		if (again.needsReview) throw new Error("Expected a confirmed booking");
		expect(again.bookingId).toBe(first.bookingId);
		expect(await t.run((ctx) => ctx.db.query('bookings').take(10))).toHaveLength(1);
	});
	it('lets the guest confirm by link after staff took over, while AI confirmation stays blocked', async () => {
		const { t, sessionId, prepare } = await setup();
		const { confirmToken } = await prepare();
		await t.run((ctx) => ctx.db.patch(sessionId, { aiPaused: true }));
		await expect(t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId })).rejects.toThrow('paused');
		const booking = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken });
		if (booking.needsReview) throw new Error("Expected a confirmed booking");
		expect(booking.alreadyConfirmed).toBe(false);
	});
	it.each(['cancelled', 'expired', 'paid'] as const)('does not offer a payable proposal after the booking is %s', async (state) => {
		const { t, admin, prepare } = await setup({ unpaidHoldMinutes: 10 });
		const { confirmToken } = await prepare();
		const booking = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken });
		if (booking.needsReview) throw new Error("Expected a confirmed booking");
		if (state === 'cancelled') {
			await admin.mutation(api.bookings.commands.updateBooking.updateBooking, {
				bookingId: booking.bookingId, action: 'cancel', expectedRevision: 0, notifyGuest: false, reason: 'Guest requested cancellation'
			});
		} else if (state === 'paid') {
			await startCheckout(t, { bookingId: booking.bookingId, accessToken: booking.accessToken });
			await complete(t, booking.bookingId);
		} else {
			// The deadline itself must be enforced even when the scheduled job has not run yet.
			vi.setSystemTime(now + 10 * minute);
		}
		expect(await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken })).toBeNull();
		await expect(t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken })).rejects.toThrow();
	});
	it('shows the current held booking after staff correct its stay and price', async () => {
		const { t, admin, prepare, propertyId } = await setup();
		const { confirmToken } = await prepare();
		const confirmed = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken });
		if (confirmed.needsReview) throw new Error("Expected a confirmed booking");
		const { bookingId } = confirmed;
		await admin.mutation(api.bookings.commands.editBooking.editBooking, {
			bookingId, propertyId, checkIn: day(15), checkOut: day(18), guests: 3,
			guestName: stay.guestName, guestPhone: stay.guestPhone, expectedRevision: 0, notifyGuest: false
		});
		expect(await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken })).toMatchObject({
			checkIn: day(15), checkOut: day(18), nights: 3, guests: 3, total: 30000, currency: 'THB'
		});
	});
	it('rejects a changed price without creating anything', async () => {
		const { t, prepare, propertyId } = await setup();
		const { confirmToken } = await prepare();
		await t.run((ctx) => ctx.db.patch(propertyId, { pricePerNight: 15000 }));
		await expect(t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken })).resolves.toMatchObject({ needsReview: true });
		expect(await t.run((ctx) => ctx.db.query('bookings').take(10))).toHaveLength(0);
	});
	it('continues from link confirmation into the existing Stripe action', async () => {
		const { t, prepare } = await setup();
		const { confirmToken } = await prepare();
		vi.stubEnv('STRIPE_SECRET_KEY', 'test');
		vi.stubEnv('SITE_URL', 'https://example.com');
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({ id: 'cs_test', url: 'https://checkout.stripe.com/test', expires_at: now / 1000 + 3600 })
					)
			)
		);
		const confirmed = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken });
		if (confirmed.needsReview) throw new Error("Expected a confirmed booking");
		const { bookingId, accessToken } = confirmed;
		expect(await t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken })).toEqual({
			url: 'https://checkout.stripe.com/test'
		});
	});
});

it('follows configured pre-arrival and review windows, with catch-up and one-time claims', async () => {
	const { t, propertyId } = await setup({ preArrivalDaysBefore: 5, reviewDaysAfter: 3 });
	vi.stubEnv('RESEND_API_KEY', 'test');
	vi.stubEnv('EMAIL_FROM', 'test@example.com');
	const ids = await t.run(async (ctx) => {
		const base = {
			propertyId,
			guestName: 'Guest',
			guestPhone: '123',
			guestEmail: 'guest@example.com',
			guests: 1,
			nights: 1,
			subtotal: 10000,
			discountAmount: 0,
			total: 10000,
			currency: 'THB',
			paymentStatus: 'paid' as const,
			status: 'confirmed' as const,
			createdAt: now
		};
		const result = [];
		await ctx.db.insert('reviewRequestStart', { key: 'default', since: 0 });
		for (const offset of [-8, -7, -4, -3, -2, -1, 0, 1, 2, 5, 6])
			result.push(await insertFixture(ctx, 'bookings', { ...base, checkIn: day(offset), checkOut: day(offset), ...(offset < 0 ? { stayStatus: 'checked_out' as const } : {}) }));
		return result;
	});
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival', today: day(0) })).toBe(3);
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'review', today: day(0) })).toBe(3);
	const rows = await t.run(async (ctx) => Promise.all(ids.map((id) => ctx.db.get(id))));
	expect(rows.filter((row) => row?.preArrivalEmailQueuedAt).map((row) => row!.checkIn)).toEqual([
		day(1),
		day(2),
		day(5)
	]);
	expect(rows.filter((row) => row?.reviewEmailQueuedAt).map((row) => row!.checkOut)).toEqual([
		day(-7),
		day(-4),
		day(-3)
	]);
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'review', today: day(0) })).toBe(0);
});

it('each claimed pre-arrival and review email goes into the outbox once, never to a stay marked for no guest email', async () => {
	const { t, propertyId } = await setup({ preArrivalDaysBefore: 5, reviewDaysAfter: 3 });
	vi.stubEnv('RESEND_API_KEY', 'test');
	vi.stubEnv('EMAIL_FROM', 'test@example.com');
	vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'email' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
	await t.run(async (ctx) => {
		const base = {
			propertyId, guestName: 'Guest', guestPhone: '123', guestEmail: 'guest@example.com', guests: 1, nights: 1, subtotal: 10000,
			discountAmount: 0, total: 10000, currency: 'THB', paymentStatus: 'paid' as const, status: 'confirmed' as const, createdAt: now,
		};
		await insertFixture(ctx, 'bookings', { ...base, checkIn: day(2), checkOut: day(3) });
		await insertFixture(ctx, 'bookings', { ...base, checkIn: day(3), checkOut: day(4), guestEmailsOff: true });
		await ctx.db.insert('reviewRequestStart', { key: 'default', since: 0 });
		await insertFixture(ctx, 'bookings', { ...base, checkIn: day(-5), checkOut: day(-4), stayStatus: 'checked_out' });
	});
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival', today: day(0) })).toBe(2);
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'review', today: day(0) })).toBe(1);
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival', today: day(0) })).toBe(0);
	const jobs = await t.run((ctx) => ctx.db.query('guestEmailDeliveries').collect());
	expect(jobs.map((job) => [job.kind, job.state]).sort()).toEqual([['post_stay', 'sent'], ['pre_arrival', 'sent']]);
});

describe('guest booking recovery', () => {
  it('resumes the same payable hold after reload and validates retries before checking availability', async () => {
    const { t } = await setup({ unpaidHoldMinutes: 10 });
    const retryCredential = 'x'.repeat(43);
    const args = { ...webStay, retryCredential, quotedTotal: 18500 };
    const original = await t.mutation(api.bookings.bookings.create, args);
    const recover = (credential: string) => t.mutation(api.bookings.bookings.resumeGuestBooking, { credential });
    expect(await recover(retryCredential)).toEqual({ ...original, quotedTotal: 18500 });
    expect(await recover('y'.repeat(43))).toBeNull();
    expect(await t.mutation(api.bookings.bookings.create, { ...args, quotedTotal: 21000 })).toEqual(original);
    await expect(t.mutation(api.bookings.bookings.create, { ...args, guests: 1 })).rejects.toThrow('already sent with other details');
    expect(await t.run(ctx => ctx.db.query('bookings').take(5))).toHaveLength(1);
    vi.setSystemTime(now + 11 * minute);
    expect(await recover(retryCredential)).toBe('closed');
    await expect(t.mutation(api.bookings.bookings.create, args)).rejects.toThrow('no longer payable');
  });
});

describe('late Stripe captures', () => {
  const firstPage = { paginationOpts: { numItems: 25, cursor: null } };
  it('locks desk edits and tender while the Stripe session request is in flight', async () => {
    const { t, admin, propertyId } = await setup();
    const booking = await t.mutation(api.bookings.bookings.create, webStay);
    const req = await startCheckout(t, booking, false);
    const before = await t.run(ctx => ctx.db.get(booking.bookingId));
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, {
      bookingId: booking.bookingId, propertyId, guestName: 'Changed guest', guestPhone: stay.guestPhone,
      checkIn: stay.checkIn, checkOut: stay.checkOut, guests: stay.guests,
    })).rejects.toThrow('Stripe checkout open');
    await expect(admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
      bookingId: booking.bookingId, expectedRevision: before!.revision ?? 0,
      expectedAmount: req.total, method: 'cash', idempotencyKey: 'desk-payment-during-checkout',
    })).rejects.toThrow('active Stripe checkout');
  });

  it.each([false, true])('applies the same capture once to an unchanged expired desk checkout (confirmed %s)', async confirmed => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed });
    const accessToken = (await t.run(ctx => ctx.db.get(bookingId)))!.accessToken!;
    const req = await startCheckout(t, { bookingId, accessToken });
    vi.setSystemTime(req.expiresAt + 1);
    await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId, sessionId: 'cs_test' });
    const event = { bookingId, sessionId: 'cs_test', amountTotal: req.total, currency: 'thb', paymentIntentId: 'pi_late' };
    await t.mutation(internal.bookings.payments.stripe.receiveCheckout, event);
    await t.mutation(internal.bookings.payments.stripe.receiveCheckout, event);
    expect(await t.run(ctx => ctx.db.query('bookingPayments').take(5))).toHaveLength(1);
    expect(await t.run(ctx => ctx.db.query('stripeCaptureReviews').take(5))).toHaveLength(0);
  });

  it.each(['edited', 'retained session', 'legacy session'] as const)('quarantines a payment for different same-price dates on a partially paid stay (%s)', async mode => {
    const { t, admin, propertyId } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    const booking = await t.run(async ctx => {
      await ctx.db.patch(bookingId, { amountPaid: 5000, paymentStatus: 'paid' });
      return (await ctx.db.get(bookingId))!;
    });
    const req = await startCheckout(t, { bookingId, accessToken: booking.accessToken! });
    vi.setSystemTime(req.expiresAt + 1);
    const editedDates = { checkIn: day(14), checkOut: day(16) };
    if (mode === 'edited') {
      await admin.mutation(api.bookings.commands.editBooking.editBooking, {
        bookingId, propertyId, ...editedDates, guests: stay.guests, guestName: stay.guestName, guestPhone: stay.guestPhone,
      });
      expect((await t.run(ctx => ctx.db.get(bookingId)))?.stripeCheckoutSessionId).toBeUndefined();
    } else {
      // Earlier editors left the original session ID on partially paid stays.
      await t.run(async ctx => {
        await ctx.db.patch(bookingId, editedDates);
        if (mode === 'legacy session') {
          const attempt = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', 'cs_test')).unique();
          await ctx.db.delete(attempt!._id);
        }
      });
    }
    await t.mutation(internal.bookings.payments.stripe.receiveCheckout, {
      bookingId, sessionId: 'cs_test', amountTotal: req.total, currency: 'thb', paymentIntentId: 'pi_original_dates',
    });
    expect(await t.run(ctx => ctx.db.query('bookingPayments').take(5))).toEqual([]);
    expect(await t.run(ctx => ctx.db.get(bookingId))).toMatchObject({ ...editedDates, amountPaid: 5000, total: 20000 });
    expect((await admin.query(api.bookings.payments.stripe.pendingCaptureReviews, firstPage)).page).toMatchObject([{ reason: 'Checkout session mismatch' }]);
  });

  it('pages through open reviews without requiring earlier items to be resolved', async () => {
    const { t, admin } = await setup();
    await t.run(async ctx => {
      for (let i = 0; i < 27; i++) await ctx.db.insert('stripeCaptureReviews', {
        bookingReference: 'booking', sessionId: `cs_${i}`, paymentIntentId: `pi_${i}`, amount: 100, currency: 'thb', status: 'open', reason: 'Booking missing',
      });
    });
    const first = await admin.query(api.bookings.payments.stripe.pendingCaptureReviews, firstPage);
    expect(first.page).toHaveLength(25);
    expect(first.isDone).toBe(false);
    const second = await admin.query(api.bookings.payments.stripe.pendingCaptureReviews, {
      paginationOpts: { numItems: 25, cursor: first.continueCursor },
    });
    expect(second.page).toHaveLength(2);
    expect(second.isDone).toBe(true);
    expect(new Set([...first.page, ...second.page].map(r => r.sessionId)).size).toBe(27);
    await expect(admin.query(api.bookings.payments.stripe.pendingCaptureReviews, {
      paginationOpts: { numItems: 1000, cursor: null },
    })).rejects.toThrow('Page size');
  });

  it('keeps a sold night with its new booking and queues one resolvable staff review for the captured payment', async () => {
    const { t, admin } = await setup();
    const original = await t.mutation(api.bookings.bookings.create, webStay);
    const req = await startCheckout(t, original);
    vi.setSystemTime(req.expiresAt + 1);
    await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId: original.bookingId, sessionId: 'cs_test' });
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    const event = { bookingId: original.bookingId, sessionId: 'cs_test', amountTotal: req.total, currency: 'thb', paymentIntentId: 'pi_conflict' };
    await t.mutation(internal.bookings.payments.stripe.receiveCheckout, event);
    await t.mutation(internal.bookings.payments.stripe.receiveCheckout, event);
    expect(await t.run(ctx => ctx.db.get(original.bookingId))).toMatchObject({ status: 'cancelled' });
    expect(await t.run(ctx => ctx.db.query('bookingPayments').take(5))).toHaveLength(0);
    const { page: reviews } = await admin.query(api.bookings.payments.stripe.pendingCaptureReviews, firstPage);
    expect(reviews).toHaveLength(1);
    const identity = { email: 'manager-other@example.com', tokenIdentifier: 'other-manager', emailVerified: true };
    await t.run(async ctx => ctx.db.insert('staffGrants', {
      role: 'manager', email: identity.email, tokenIdentifier: identity.tokenIdentifier, branchIds: [await seedTestBranch(ctx, 'other-branch')],
      createdAt: now, updatedAt: now, updatedByEmail: 'admin@example.com',
    }));
    const otherManager = t.withIdentity(identity);
    expect(await otherManager.query(api.bookings.payments.stripe.pendingCaptureReviews, firstPage)).toEqual({ page: [], isDone: true, continueCursor: '' });
    await expect(otherManager.mutation(api.bookings.payments.stripe.resolveCaptureReview, {
      id: reviews[0]._id, resolution: 'Secondary branch resolution',
    })).rejects.toThrow('Review unavailable');
    expect((await admin.query(api.bookings.payments.stripe.pendingCaptureReviews, firstPage)).page).toHaveLength(1);
    await admin.mutation(api.bookings.payments.stripe.resolveCaptureReview, { id: reviews[0]._id, resolution: 'Refunded in Stripe' });
    await t.mutation(internal.bookings.payments.stripe.receiveCheckout, event);
    expect((await admin.query(api.bookings.payments.stripe.pendingCaptureReviews, firstPage)).page).toEqual([]);
  });
});
