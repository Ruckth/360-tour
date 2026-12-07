// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner } from '../testing/staff.test-support';
import { DAY_MS, resortDateTime } from '../shared/time';
import { issueTripLink, tripWindows, type TripLinkScope } from './private/tripAccess';

const modules = import.meta.glob('/convex/**/*.ts');
const now = Date.UTC(2026, 10, 3, 5);
const day = (offset: number) => new Date(now + offset * DAY_MS).toISOString().slice(0, 10);
const guest = { guestName: 'Trip Guest', guestEmail: 'trip-guest@example.com', guestPhone: '+66812345678' };

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'true');
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

async function setup() {
	const t = convexTest(schema, modules);
	await t.run((ctx) =>
		ctx.db.insert('properties', {
			slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 4,
			bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		}),
	);
	const book = (checkIn = day(10), checkOut = day(12)) =>
		t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', checkIn, checkOut, guests: 3, ...guest });
	const issue = (bookingId: Id<'bookings'>, scope: TripLinkScope = 'trip_view') =>
		t.run((ctx) => issueTripLink(ctx, { bookingId, scope, actor: 'test' }));
	const view = (token: string) => t.query(api.bookings.trip.view, { token });
	const patch = (bookingId: Id<'bookings'>, fields: Partial<Doc<'bookings'>>) => t.run((ctx) => ctx.db.patch(bookingId, fields));
	return { t, book, issue, view, patch };
}

const UNAVAILABLE = { state: 'unavailable' };

it('every link that does not work gets the same answer, and only the newest link of a stay works', async () => {
	const { t, book, issue, view } = await setup();
	const { bookingId } = await book();
	const first = (await issue(bookingId))!;
	expect(first).toMatchObject({ version: 1, token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
	expect(await view(first.token)).toMatchObject({ state: 'trip', propertyName: 'Pool Villa' });

	const second = (await issue(bookingId))!;
	expect(second.version).toBe(2);
	expect(await view(first.token)).toEqual(UNAVAILABLE); // replaced
	expect(await view(second.token)).toMatchObject({ state: 'trip' });

	for (const token of ['', 'short', `${second.token}x`, second.token.toUpperCase(), 'A'.repeat(43), `${second.token.slice(0, 42)}!`]) {
		expect(await view(token), token).toEqual(UNAVAILABLE);
	}

	// Only the hash is stored.
	const grants = await t.run((ctx) => ctx.db.query('tripLinkGrants').collect());
	expect(JSON.stringify(grants)).not.toContain(second.token);
	expect(grants.map((grant) => [grant.version, grant.revokedReason])).toEqual([[1, 'replaced'], [2, undefined]]);

	await t.run((ctx) => ctx.db.patch(grants[1]._id, { revokedAt: Date.now(), revokedReason: 'revoked' }));
	expect(await view(second.token)).toEqual(UNAVAILABLE); // revoked

	const third = (await issue(bookingId))!;
	await t.run((ctx) => ctx.db.delete(bookingId));
	expect(await view(third.token)).toEqual(UNAVAILABLE); // stay gone
});

it('the guestTripView switch stops new links, while links already issued keep working', async () => {
	const { t, book, issue, view } = await setup();
	const { bookingId } = await book();
	const issued = (await issue(bookingId))!;
	vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'false');
	expect(await issue(bookingId)).toBeNull();
	vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', '');
	expect(await issue(bookingId)).toBeNull();
	expect(await t.run((ctx) => ctx.db.query('tripLinkGrants').collect())).toHaveLength(1);
	expect(await view(issued.token)).toMatchObject({ state: 'trip' });
});

it('a link opens its own stay only, even when another stay has the same payer, email and phone', async () => {
	const { book, issue, view } = await setup();
	const a = await book(day(10), day(12));
	const b = await book(day(20), day(23));
	const linkA = (await issue(a.bookingId))!;
	const linkB = (await issue(b.bookingId))!;
	const viewA = await view(linkA.token);
	const viewB = await view(linkB.token);
	expect(viewA).toMatchObject({ state: 'trip', checkIn: day(10), checkOut: day(12), nights: 2 });
	expect(viewB).toMatchObject({ state: 'trip', checkIn: day(20), checkOut: day(23), nights: 3 });
	expect(JSON.stringify(viewA)).not.toContain(day(20));
	expect(JSON.stringify(viewB)).not.toContain(day(10));
});

it('the answer holds no guest contact details, ids, the booking token or the link', async () => {
	const { book, issue, view } = await setup();
	const booking = await book();
	const link = (await issue(booking.bookingId))!;
	const text = JSON.stringify(await view(link.token));
	for (const secret of [guest.guestName, guest.guestEmail, '812345678', booking.bookingId, booking.accessToken, link.token]) {
		expect(text).not.toContain(secret);
	}
});

it('what is owed matches the pay page, before and after a part payment', async () => {
	const { t, book, issue, view, patch } = await setup();
	const booking = await book();
	const link = (await issue(booking.bookingId))!;
	const payPage = () => t.query(api.bookings.bookings.getById, { id: booking.bookingId, accessToken: booking.accessToken });
	const total = (await payPage())!.total;
	expect(await view(link.token)).toMatchObject({
		stage: 'before', awaitingPayment: true, money: { currency: 'THB', total, paid: 0, refunded: 0, owed: (await payPage())!.amountDue },
	});
	await patch(booking.bookingId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: total - 5000 });
	expect((await payPage())!.amountDue).toBe(5000);
	expect(await view(link.token)).toMatchObject({ awaitingPayment: false, money: { total, paid: total - 5000, owed: 5000 } });
	expect(Number.isInteger((await view(link.token) as { money: { owed: number } }).money.owed)).toBe(true);
});

it('a ranged stay the guest has not reviewed owes what the pay page charges, after the deposit changes', async () => {
	const { t, issue, view } = await setup();
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
	const propertyId = (await t.run((ctx) => ctx.db.query('properties').first()))!._id;
	const range = { minimum: 300000, maximum: 450000, deposit: 50000, conditions: 'Pool access changes the nightly rate.' };
	await owner.mutation(api.catalog.properties.update, { propertyId, rangedPrice: range });
	const booking = await t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', checkIn: day(10), checkOut: day(13), guests: 2, ...guest });
	const link = (await issue(booking.bookingId))!;
	const payPage = () => t.query(api.bookings.bookings.getById, { id: booking.bookingId, accessToken: booking.accessToken });
	expect(await payPage()).toMatchObject({ payState: 'payable', amountDue: 150000 });
	expect(await view(link.token)).toMatchObject({ money: { total: null, owed: 150000 } });

	await owner.mutation(api.catalog.properties.update, { propertyId, rangedPrice: { ...range, deposit: 80000 } });
	expect(await payPage()).toMatchObject({ payState: 'payable', amountDue: 240000 });
	expect(await view(link.token)).toMatchObject({ money: { owed: 240000 } });
});

it('the stage follows the resort clock and the recorded stay, and the calendar fields stay stable', async () => {
	const { book, issue, view, patch } = await setup();
	const booking = await book();
	const link = (await issue(booking.bookingId))!;
	const before = (await view(link.token)) as Extract<Awaited<ReturnType<typeof view>>, { state: 'trip' }>;
	expect(before.stage).toBe('before');
	await patch(booking.bookingId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: before.money.total! });

	vi.setSystemTime(resortDateTime(day(10), before.checkInLocal) - 60_000);
	expect(await view(link.token)).toMatchObject({ stage: 'before' });
	await patch(booking.bookingId, { stayStatus: 'checked_in' });
	expect(await view(link.token)).toMatchObject({ stage: 'during' });
	await patch(booking.bookingId, { stayStatus: undefined });
	vi.setSystemTime(resortDateTime(day(10), before.checkInLocal));
	expect(await view(link.token)).toMatchObject({ stage: 'during', money: { owed: 0 } });
	vi.setSystemTime(resortDateTime(day(12), before.checkOutLocal));
	const after = await view(link.token);
	expect(after).toMatchObject({ stage: 'after', calendarId: before.calendarId });
	expect((after as typeof before).calendarId).toMatch(/^[0-9a-f]{32}$/);
});

it('an unpaid hold that has lapsed reads as cancelled, with nothing to pay', async () => {
	const { book, issue, view } = await setup();
	const booking = await book();
	const link = (await issue(booking.bookingId))!;
	vi.setSystemTime(now + 2 * DAY_MS);
	expect(await view(link.token)).toMatchObject({ stage: 'cancelled', awaitingPayment: false, money: { total: null, owed: 0 } });
});

it('a cancelled stay shows what was paid and refunded, with each record and only a paid order\'s receipt number', async () => {
	const { t, book, issue, view, patch } = await setup();
	const booking = await book();
	const link = (await issue(booking.bookingId))!;
	const at = Date.now();
	await t.run(async (ctx) => {
		const order = (status: Doc<'orders'>['status'], receiptNumber: number) => ctx.db.insert('orders', {
			status, currency: 'THB', total: 10000, orderNumber: receiptNumber, receiptNumber, itemCount: 1, due: 0, hasItems: true,
			revision: 1, paidAt: at, createdAt: at, updatedAt: at, createdBy: 'staff@example.com',
		});
		const payment = (fields: Partial<Doc<'bookingPayments'>>) => ctx.db.insert('bookingPayments', {
			bookingId: booking.bookingId, origin: 'manual', amount: 10000, currency: 'THB', method: 'cash',
			effectiveAt: at, recordedAt: at, recordedBy: 'staff@example.com', refunded: 0, status: 'recorded', ...fields,
		});
		await payment({ origin: 'pos', method: 'order', orderId: await order('paid', 123), effectiveAt: at - 3000, recordedAt: at - 3000, refunded: 4000 });
		await payment({ origin: 'pos', method: 'order', orderId: await order('void', 124), effectiveAt: at - 2000, recordedAt: at - 2000 });
		await payment({ method: 'transfer', status: 'cancelled', effectiveAt: at - 1000, recordedAt: at - 1000 });
		await payment({ origin: 'online', method: 'stripe', amount: 2000, rangeRefund: { amount: 500, reason: 'r', refundedBefore: 0, status: 'pending' } });
		await ctx.db.insert('bookingRefunds', {
			bookingId: booking.bookingId, amount: 4000, currency: 'THB', method: 'transfer', reason: 'Cancelled', context: 'cancellation',
			effectiveAt: at + 1000, recordedAt: at + 1000, recordedBy: 'staff@example.com', idempotencyKey: 'refund-1', netBefore: 22000, netAfter: 18000,
		});
	});
	await patch(booking.bookingId, { status: 'cancelled', paymentStatus: 'paid', amountPaid: 22000, amountRefunded: 4000 });
	const cancelled = await view(link.token);
	expect(cancelled).toMatchObject({
		state: 'trip', stage: 'cancelled', awaitingPayment: false,
		// Paid is everything received (the payments below add up to it); net is what was kept.
		money: { total: null, paid: 22000, refunded: 4000, net: 18000, owed: 0, refundPending: 500 },
	});
	const { records, more } = (cancelled as Extract<typeof cancelled, { state: 'trip' }>).receipts;
	expect(more).toBe(false);
	expect(records.map(({ kind, method, amount, refunded, refundPending, receiptNumber }) => [kind, method, amount, refunded, refundPending, receiptNumber])).toEqual([
		['refund', 'transfer', 4000, 0, 0, null],
		['payment', 'online', 2000, 0, 500, null],
		['payment', 'desk', 10000, 0, 0, null], // the voided order's number no longer stands
		['payment', 'desk', 10000, 4000, 0, 'R-000123'],
	]);
	expect(JSON.stringify(records)).not.toMatch(/staff@example\.com|Cancelled/);
});

it('the trip view closes 30 days after check-out, then receipts alone until a year after, then nothing', async () => {
	const { t, book, issue, view, patch } = await setup();
	const booking = await book();
	const trip = (await issue(booking.bookingId))!;
	const receipts = (await issue(booking.bookingId, 'receipt_view'))!;
	await patch(booking.bookingId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: 20000 });
	const stay = (await t.run((ctx) => ctx.db.get(booking.bookingId)))!;
	const { viewUntil, receiptsUntil } = tripWindows(stay);
	expect(receipts.expiresAt).toBe(receiptsUntil);

	// A receipt grant never shows the stay page, even during the stay.
	const receiptsOnly = await view(receipts.token);
	expect(receiptsOnly).toMatchObject({ state: 'receipts', reason: 'receiptLink', propertyName: 'Pool Villa', checkIn: day(10), receiptsUntil });
	expect(receiptsOnly).not.toHaveProperty('money');
	expect(receiptsOnly).not.toHaveProperty('stage');

	vi.setSystemTime(viewUntil - 1);
	expect(await view(trip.token)).toMatchObject({ state: 'trip', stage: 'after', viewUntil });
	vi.setSystemTime(viewUntil);
	expect(await view(trip.token)).toMatchObject({ state: 'receipts', reason: 'ended' });
	expect(await view(receipts.token)).toMatchObject({ state: 'receipts', reason: 'receiptLink' });
	vi.setSystemTime(receiptsUntil - 1);
	expect(await view(receipts.token)).toMatchObject({ state: 'receipts' });
	vi.setSystemTime(receiptsUntil);
	expect(await view(trip.token)).toEqual(UNAVAILABLE);
	expect(await view(receipts.token)).toEqual(UNAVAILABLE);
	expect(await issue(booking.bookingId)).toBeNull();
});

it('moving check-out earlier closes the link sooner, and moving it later never stretches it past the grant', async () => {
	const { book, issue, view, patch } = await setup();
	const booking = await book();
	const link = (await issue(booking.bookingId))!;
	await patch(booking.bookingId, { checkOut: day(400) });
	vi.setSystemTime(link.expiresAt);
	expect(await view(link.token)).toEqual(UNAVAILABLE);
	vi.setSystemTime(now);
	await patch(booking.bookingId, { checkOut: day(11) });
	const moved = await view(link.token);
	expect(moved).toMatchObject({ state: 'trip', receiptsUntil: tripWindows({ checkOut: day(11) }).receiptsUntil });
});

it('more than a page of records says so, and reads stay bounded', async () => {
	const { t, book, issue, view } = await setup();
	const booking = await book();
	const link = (await issue(booking.bookingId))!;
	await t.run(async (ctx) => {
		for (let index = 0; index < 21; index += 1) {
			await ctx.db.insert('bookingPayments', {
				bookingId: booking.bookingId, origin: 'manual', amount: 100, currency: 'THB', method: 'cash',
				effectiveAt: now + index, recordedAt: now + index, recordedBy: 'staff@example.com', refunded: 0, status: 'recorded',
			});
		}
	});
	const answer = (await view(link.token)) as Extract<Awaited<ReturnType<typeof view>>, { state: 'trip' }>;
	expect(answer.receipts.records).toHaveLength(20);
	expect(answer.receipts.more).toBe(true);
	expect(answer.receipts.records[0].at).toBe(now + 20);
});

it('the purge deletes only grants past their last day', async () => {
	const { t, book, issue } = await setup();
	const old = await book(day(10), day(12));
	const live = await book(day(20), day(22));
	const oldLink = (await issue(old.bookingId))!;
	await issue(live.bookingId);
	vi.setSystemTime(oldLink.expiresAt);
	expect(await t.mutation(internal.bookings.trip.purgeExpiredTripLinks, {})).toEqual({ deleted: 1 });
	const left = await t.run((ctx) => ctx.db.query('tripLinkGrants').collect());
	expect(left.map((grant) => grant.bookingId)).toEqual([live.bookingId]);
});

it('the operator lever closes one stay\'s links, or every live link, and they answer like any wrong link', async () => {
	const { t, book, issue, view } = await setup();
	const a = await book(day(10), day(12));
	const b = await book(day(20), day(22));
	const tripA = (await issue(a.bookingId))!;
	const receiptsA = (await issue(a.bookingId, 'receipt_view'))!;
	const tripB = (await issue(b.bookingId))!;

	expect(await t.mutation(internal.bookings.trip.revokeTripLinks, { bookingId: a.bookingId })).toEqual({ revoked: 2 });
	expect(await view(tripA.token)).toEqual(UNAVAILABLE);
	expect(await view(receiptsA.token)).toEqual(UNAVAILABLE);
	expect(await view(tripB.token)).toMatchObject({ state: 'trip' });

	expect(await t.mutation(internal.bookings.trip.revokeTripLinks, {})).toEqual({ revoked: 1 });
	expect(await view(tripB.token)).toEqual(UNAVAILABLE);
	const grants = await t.run((ctx) => ctx.db.query('tripLinkGrants').collect());
	expect(grants.map((grant) => grant.revokedReason)).toEqual(['revoked', 'revoked', 'revoked']);
	// A new link still needs the switch, and replaces nothing that is live.
	expect(await issue(b.bookingId)).toMatchObject({ version: 2 });
});
