// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { BOOKING_TERMS_FINGERPRINT, BOOKING_TERMS_VERSION, textFingerprint } from './bookings/private/bookingTerms';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./bookings/payments/config', async original => ({ ...await original<typeof import('./bookings/payments/config')>(), cardOfferedTo: async () => true }));

const modules = import.meta.glob('./**/*.ts');
const now = Date.UTC(2026, 10, 3, 5);
const day = (offset: number) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
const stay = { propertySlug: 'villa', checkIn: day(10), checkOut: day(12), guests: 2, guestName: 'Guest', guestPhone: '+66812345678' };
const POLICY = 'Free cancellation up to 7 days before check-in.';
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
	const { sessionId } = await t.run(async (ctx) => {
		await ctx.db.insert('properties', {
			slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 4,
			bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
		});
		await ctx.db.insert('siteSettings', { key: 'default', cancellationPolicy: POLICY, updatedAt: now, updatedByEmail: 'owner@example.com' });
		const branchId = await seedTestBranch(ctx);
		for (const role of ['manager', 'cashier'] as const) {
			await ctx.db.insert('staffGrants', { branchIds: [branchId], role, email: `${role}@example.com`, tokenIdentifier: role, createdAt: now, updatedAt: now, updatedByEmail: 'owner@example.com' });
		}
		return { sessionId: await ctx.db.insert('conversations', { channel: 'web', visitorId: 'guest', createdAt: now }) };
	});
	const staff = (role: 'manager' | 'cashier') => t.withIdentity({ emailVerified: true, email: `${role}@example.com`, tokenIdentifier: role });
	const setPolicy = (text: string) => t.run(async (ctx) => {
		const row = (await ctx.db.query('siteSettings').withIndex('by_key', (q) => q.eq('key', 'default')).unique())!;
		await ctx.db.patch(row._id, { cancellationPolicy: text });
	});
	const booking = (id: Id<'bookings'>) => t.run((ctx) => ctx.db.get(id)).then((b) => b!);
	const history = (bookingId: Id<'bookings'>) =>
		owner.query(api.bookings.admin.bookingHistory, { bookingId, paginationOpts: { numItems: 20, cursor: null } }).then((p) => p.page);
	return { t, owner, staff, sessionId, setPolicy, booking, history };
}

async function code(promise: Promise<unknown>) {
	const error = await promise.then(() => null, (reason: unknown) => reason);
	expect(error).toBeInstanceOf(ConvexError);
	return (error as ConvexError<{ code: string }>).data.code;
}

describe('booking form', () => {
	it('stores the exact version and policy the guest agreed to, and a later policy edit leaves it unchanged', async () => {
		const { t, setPolicy, booking, history } = await setup();
		const terms = await t.query(api.bookings.bookings.getBookingTerms, {});
		expect(terms).toEqual({ version: `${BOOKING_TERMS_VERSION}.${BOOKING_TERMS_FINGERPRINT}.${textFingerprint(POLICY)}`, cancellationPolicy: POLICY });
		const { bookingId } = await t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: 'g@example.com', acceptedTerms: { version: terms.version, locale: 'th' } });
		const expected = { version: terms.version, termsVersion: BOOKING_TERMS_VERSION, locale: 'th', cancellationPolicy: POLICY, acceptedAt: now, via: 'booking_form' };
		expect((await booking(bookingId)).termsAcceptance).toEqual(expected);
		expect((await history(bookingId)).find((row) => row.kind === 'created')?.after).toMatchObject({ termsAcceptance: expected });
		await setPolicy('No refunds.');
		expect((await booking(bookingId)).termsAcceptance).toEqual(expected);
	});

	it('refuses a version the guest no longer sees and books nothing', async () => {
		const { t, setPolicy } = await setup();
		const { version } = await t.query(api.bookings.bookings.getBookingTerms, {});
		await setPolicy('No refunds.');
		expect(await code(t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: 'g@example.com', acceptedTerms: { version, locale: 'en' } }))).toBe('terms_changed');
		expect(await t.run((ctx) => ctx.db.query('bookings').take(5))).toHaveLength(0);
	});

	it('B3: the terms version ignores the hold and times, so the form sends the policy revision; a moved revision books nothing', async () => {
		const { t, owner, booking } = await setup();
		const shown = await t.query(api.bookings.bookings.getBookingTerms, {});
		const before = (await t.query(api.settings.settings.publicProfile, {})).guestPolicy;
		await owner.mutation(api.settings.settings.update, { bookingRules: { unpaidHoldMinutes: 45 } });
		await owner.mutation(api.settings.settings.update, { business: { checkInTime: '15:00' } });
		// The version names the terms wording and the cancellation text only: unchanged by the hold and times.
		expect((await t.query(api.bookings.bookings.getBookingTerms, {})).version).toBe(shown.version);
		const after = (await t.query(api.settings.settings.publicProfile, {})).guestPolicy;
		expect(after).toMatchObject({ newStayHoldMinutes: 45, checkInLocal: '15:00', policyRevision: before.policyRevision + 2 });
		const agreed = { ...stay, guestEmail: 'g@example.com', acceptedTerms: { version: shown.version, locale: 'en' } };
		expect(await code(t.mutation(api.bookings.bookings.create, { ...agreed, policyRevision: before.policyRevision }))).toBe('policy_changed');
		expect(await t.run((ctx) => ctx.db.query('bookings').take(5))).toHaveLength(0);
		// Agreeing again under the current revision books; the stay keeps that revision and its times.
		const { bookingId } = await t.mutation(api.bookings.bookings.create, { ...agreed, policyRevision: after.policyRevision });
		expect((await booking(bookingId)).policySnapshot).toMatchObject({ policyRevision: after.policyRevision, checkInLocal: '15:00' });
		// An older page sends no revision and still books, as before.
		const older = await t.mutation(api.bookings.bookings.create, { ...agreed, checkIn: day(20), checkOut: day(22), guestEmail: 'h@example.com', guestPhone: '+66812345679' });
		expect((await booking(older.bookingId)).termsAcceptance?.version).toBe(shown.version);
	});

	it('B3: terms_changed still wins when the cancellation text and the hold changed in one save', async () => {
		const { t, owner } = await setup();
		const shown = await t.query(api.bookings.bookings.getBookingTerms, {});
		const before = (await t.query(api.settings.settings.publicProfile, {})).guestPolicy.policyRevision;
		await owner.mutation(api.settings.settings.update, { business: { cancellationPolicy: 'No refunds.' }, bookingRules: { unpaidHoldMinutes: 45 } });
		expect((await t.query(api.settings.settings.publicProfile, {})).guestPolicy.policyRevision).toBe(before + 1);
		expect(await code(t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: 'g@example.com', acceptedTerms: { version: shown.version, locale: 'en' }, policyRevision: before }))).toBe('terms_changed');
		expect(await t.run((ctx) => ctx.db.query('bookings').take(5))).toHaveLength(0);
	});

	it('B3: a stale revision leaves no retry record, and replays of a booked credential return the same single stay', async () => {
		const { t, owner } = await setup();
		const shown = await t.query(api.bookings.bookings.getBookingTerms, {});
		const stale = (await t.query(api.settings.settings.publicProfile, {})).guestPolicy.policyRevision;
		await owner.mutation(api.settings.settings.update, { bookingRules: { unpaidHoldMinutes: 45 } });
		const current = (await t.query(api.settings.settings.publicProfile, {})).guestPolicy.policyRevision;
		const counts = () => t.run(async (ctx) => ({
			bookings: (await ctx.db.query('bookings').take(5)).length,
			attempts: (await ctx.db.query('bookingCreateAttempts').take(5)).length,
		}));
		const args = { ...stay, guestEmail: 'g@example.com', retryCredential: 'A'.repeat(43), acceptedTerms: { version: shown.version, locale: 'en' } };
		expect(await code(t.mutation(api.bookings.bookings.create, { ...args, policyRevision: stale }))).toBe('policy_changed');
		expect(await counts()).toEqual({ bookings: 0, attempts: 0 });
		const first = await t.mutation(api.bookings.bookings.create, { ...args, policyRevision: current });
		// The response is lost and the tab replays after the policy moved again: the same stay comes back,
		// whatever revision the replay carries, and nothing is booked twice.
		await owner.mutation(api.settings.settings.update, { bookingRules: { unpaidHoldMinutes: 60 } });
		for (const policyRevision of [current, stale, undefined]) {
			expect((await t.mutation(api.bookings.bookings.create, { ...args, policyRevision })).bookingId).toBe(first.bookingId);
		}
		expect(await counts()).toEqual({ bookings: 1, attempts: 1 });
		// A new credential with the now-stale revision is refused.
		const fresh = { ...args, retryCredential: 'B'.repeat(43), checkIn: day(20), checkOut: day(22), guestEmail: 'h@example.com', guestPhone: '+66812345679' };
		expect(await code(t.mutation(api.bookings.bookings.create, { ...fresh, policyRevision: current }))).toBe('policy_changed');
		expect(await counts()).toEqual({ bookings: 1, attempts: 1 });
	});

	it('records nothing when no agreement was sent, and never claims one for an unknown locale', async () => {
		const { t, booking } = await setup();
		const { bookingId } = await t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: 'g@example.com' });
		expect((await booking(bookingId)).termsAcceptance).toBeUndefined();
		const { version } = await t.query(api.bookings.bookings.getBookingTerms, {});
		for (const locale of ['zz', '<script>']) {
			expect(await code(t.mutation(api.bookings.bookings.create, { ...stay, checkIn: day(20), checkOut: day(22), guestEmail: 'h@example.com', guestPhone: '+66812345679', acceptedTerms: { version, locale } }))).toBe('invalid_terms_locale');
		}
	});
});

describe('chat and proposal link', () => {
	it('a chat-only confirmation records nothing; agreeing on the proposal page later records it once', async () => {
		const { t, sessionId, booking, history, setPolicy } = await setup();
		const { confirmToken } = await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		const chat = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		if (chat.needsReview) throw new Error('unexpected review');
		expect((await booking(chat.bookingId)).termsAcceptance).toBeUndefined();

		const summary = (await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken }))!;
		expect(summary).toMatchObject({ cancellationPolicy: POLICY, termsVersion: `${BOOKING_TERMS_VERSION}.${BOOKING_TERMS_FINGERPRINT}.${textFingerprint(POLICY)}` });
		const replay = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken, acceptedTerms: { version: summary.termsVersion, locale: 'ko' } });
		expect(replay).toMatchObject({ bookingId: chat.bookingId, alreadyConfirmed: true });
		const first = (await booking(chat.bookingId)).termsAcceptance;
		expect(first).toMatchObject({ via: 'proposal_link', locale: 'ko', cancellationPolicy: POLICY });
		expect((await history(chat.bookingId)).filter((row) => row.kind === 'terms_accepted')).toHaveLength(1);

		// A retry uses the original agreement even after staff change the policy.
		await setPolicy('No refunds.');
		const current = (await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken }))!;
		expect(current).toMatchObject({ termsVersion: first?.version, termsAlreadyAccepted: true, cancellationPolicy: POLICY });
		await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken });
		expect((await booking(chat.bookingId)).termsAcceptance).toEqual(first);
		expect((await history(chat.bookingId)).filter((row) => row.kind === 'terms_accepted')).toHaveLength(1);
	});

	it('confirming on the proposal page stores the acceptance on the new booking; a stale page is refused', async () => {
		const { t, sessionId, booking, setPolicy } = await setup();
		const { confirmToken } = await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		const summary = (await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken }))!;
		await setPolicy('No refunds.');
		expect(await code(t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken, acceptedTerms: { version: summary.termsVersion, locale: 'en' } }))).toBe('terms_changed');
		expect(await t.run((ctx) => ctx.db.query('bookings').take(5))).toHaveLength(0);

		const fresh = (await t.query(api.bookings.bookings.getConfirmProposal, { token: confirmToken }))!;
		const result = await t.mutation(api.bookings.bookings.confirmProposal, { token: confirmToken, acceptedTerms: { version: fresh.termsVersion, locale: 'en' } });
		if (result.needsReview) throw new Error('unexpected review');
		expect((await booking(result.bookingId)).termsAcceptance).toMatchObject({ via: 'proposal_link', cancellationPolicy: 'No refunds.' });
	});
});

describe('payment link', () => {
	it('validates the token and terms before checkout, records the first agreement and preserves it on retry', async () => {
		const { t, sessionId, booking, history, setPolicy } = await setup();
		await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		const chat = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		if (chat.needsReview) throw new Error('unexpected review');
		const { bookingId, accessToken } = chat;
		const load = () => t.query(api.bookings.bookings.getById, { id: bookingId, accessToken });
		const displayed = (await load())!.pendingTerms!;
		expect(displayed.cancellationPolicy).toBe(POLICY);
		const begin = (version: string, token = accessToken) => t.mutation(internal.bookings.payments.stripe.beginCheckout,
			{ bookingId, accessToken: token, siteUrl: 'https://example.com', acceptedTerms: { version, locale: 'fr' } });
		await expect(begin(displayed.version, 'wrong')).rejects.toThrow('Booking access denied');
		expect(await code(begin('not-the-version-shown'))).toBe('terms_changed');
		expect((await booking(bookingId)).checkoutRequest).toBeUndefined();
		expect((await booking(bookingId)).termsAcceptance).toBeUndefined();
		// W11: the stay keeps the policy it was booked under, so a later Settings change doesn't move what the guest agrees to.
		await setPolicy('New policy');
		expect((await load())!.pendingTerms).toEqual(displayed);
		await begin(displayed.version);
		await setPolicy('Later policy');
		await begin(displayed.version);
		expect((await booking(bookingId)).termsAcceptance).toMatchObject({ version: displayed.version, cancellationPolicy: POLICY, via: 'payment_link', locale: 'fr' });
		expect((await booking(bookingId)).termsAcceptance?.cancellationPolicy).toBe((await booking(bookingId)).policySnapshot?.cancellationText);
		expect((await history(bookingId)).filter(row => row.kind === 'terms_accepted')).toHaveLength(1);
		expect((await load())!.pendingTerms).toBeUndefined();
	});

	it('asks a stay from before policy snapshots to agree to the current policy, and again once it changes', async () => {
		const { t, sessionId, booking, setPolicy } = await setup();
		await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		const chat = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		if (chat.needsReview) throw new Error('unexpected review');
		const { bookingId, accessToken } = chat;
		await t.run((ctx) => ctx.db.patch(bookingId, { policySnapshot: undefined }));
		const load = () => t.query(api.bookings.bookings.getById, { id: bookingId, accessToken });
		const begin = (version: string) => t.mutation(internal.bookings.payments.stripe.beginCheckout,
			{ bookingId, accessToken, siteUrl: 'https://example.com', acceptedTerms: { version, locale: 'en' } });
		const displayed = (await load())!.pendingTerms!;
		await setPolicy('New policy');
		expect(await code(begin(displayed.version))).toBe('terms_changed');
		const fresh = (await load())!.pendingTerms!;
		await begin(fresh.version);
		expect((await booking(bookingId)).termsAcceptance).toMatchObject({ cancellationPolicy: 'New policy', via: 'payment_link' });
	});
});

describe('staff', () => {
	it('staff-created bookings claim no acceptance and keep the policy saved when booked', async () => {
		const { owner } = await setup();
		const bookingId = await owner.mutation(api.bookings.commands.createBooking.createBooking, stay);
		const detail = (await owner.query(api.bookings.admin.getForAdmin, { bookingId }))!;
		expect(detail).toMatchObject({ termsAcceptance: null, savedCancellationPolicy: POLICY, currentCancellationPolicy: POLICY, cancellationException: null });
	});

	it('shows staff the saved policy a chat stay was booked under after Settings change, and today\'s only for older stays (W11)', async () => {
		const { t, owner, sessionId, setPolicy } = await setup();
		await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		const chat = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		if (chat.needsReview) throw new Error('unexpected review');
		await setPolicy('No refunds.');
		const detail = (await owner.query(api.bookings.admin.getForAdmin, { bookingId: chat.bookingId }))!;
		expect(detail).toMatchObject({ termsAcceptance: null, savedCancellationPolicy: POLICY, currentCancellationPolicy: 'No refunds.' });
		// The guest reads the same text on the pay page.
		expect((await t.query(api.bookings.bookings.getById, { id: chat.bookingId, accessToken: chat.accessToken }))?.terms).toEqual({ saved: true, cancellationText: POLICY });
		await t.run((ctx) => ctx.db.patch(chat.bookingId, { policySnapshot: undefined }));
		expect((await owner.query(api.bookings.admin.getForAdmin, { bookingId: chat.bookingId }))?.savedCancellationPolicy).toBeNull();
	});

	it('a manager cancels as a policy exception with a reason, audited; reopen clears it but history keeps it', async () => {
		const { owner, staff, booking, history } = await setup();
		const bookingId = await owner.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
		const manager = staff('manager');
		const revision = (await booking(bookingId)).revision ?? 0;
		await expect(manager.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: revision, policyExceptionReason: '   ' })).rejects.toThrow('reason for the cancellation policy exception');
		await expect(staff('cashier').mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: revision, policyExceptionReason: 'Storm' })).rejects.toThrow('Not authorized');
		await manager.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: revision, policyExceptionReason: ' Airport closed by storm ' });
		const exception = { reason: 'Airport closed by storm', by: 'manager@example.com', at: now };
		expect((await booking(bookingId)).cancellationException).toEqual(exception);
		const cancelled = (await history(bookingId)).find((row) => row.kind === 'cancelled')!;
		expect(cancelled).toMatchObject({ actor: 'manager@example.com', before: { cancellationException: null }, after: { cancellationException: exception } });

		await owner.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId, expectedRevision: (await booking(bookingId)).revision ?? 0, confirmed: true, reason: 'Rebooked' });
		expect((await booking(bookingId)).cancellationException).toBeUndefined();
		expect((await history(bookingId)).find((row) => row.kind === 'reopened')).toMatchObject({ before: { cancellationException: exception }, after: { cancellationException: null } });
	});

	it('an ordinary cancellation records no exception', async () => {
		const { owner, booking } = await setup();
		const bookingId = await owner.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
		await owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: (await booking(bookingId)).revision ?? 0, reason: 'Guest asked' });
		expect(await booking(bookingId)).toMatchObject({ status: 'cancelled', cancelReason: 'Guest asked' });
		expect((await booking(bookingId)).cancellationException).toBeUndefined();
	});
});
