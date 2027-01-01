// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner } from '../testing/staff.test-support';
import { sha256 } from '../shared/displayTokens';
import { DAY_MS, resortDateTime } from '../shared/time';
import { issueTripLink, MAX_LIVE_LINKS, tripWindows, type TripLinkScope } from './private/tripAccess';
import { writeBooking } from './private/money';
import { tripRecoveryEmail } from './private/tripDelivery';
import { mergeSiteSettings } from '../shared/siteSettings';
import { escapeHtml } from '../lib/email';

const modules = import.meta.glob('/convex/**/*.ts');
const now = Date.UTC(2026, 10, 3, 5);
const day = (offset: number) => new Date(now + offset * DAY_MS).toISOString().slice(0, 10);
/** A stay date as the English email shows it ("Fri, Nov 13, 2026"), as on the guest's pages. */
const shown = (iso: string) =>
	new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
const guest = { guestName: 'Trip Guest', guestEmail: 'trip-guest@example.com', guestPhone: '+66812345678' };

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'true');
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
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

it('earlier links of a stay keep opening while its email and phone are the same; a contact change ends all made before it', async () => {
	const { t, book, issue, view, patch } = await setup();
	const { bookingId } = await book();
	const first = (await issue(bookingId))!, second = (await issue(bookingId))!;
	for (const link of [first, second]) expect(await view(link.token)).toMatchObject({ state: 'trip' });
	// Linking the stay to a customer profile changes neither.
	const customerId = await t.run((ctx) => ctx.db.insert('customers', { name: 'Trip Guest', createdBy: 'test', createdAt: now, updatedAt: now }));
	await patch(bookingId, { customerId });
	expect(await view(first.token)).toMatchObject({ state: 'trip' });
	// Written another way, the same number.
	await patch(bookingId, { guestPhone: '+66 81 234 5678', guestEmail: 'Trip-Guest@Example.com' });
	expect(await view(first.token)).toMatchObject({ state: 'trip' });
	await patch(bookingId, { guestEmail: 'someone-else@example.com' });
	for (const link of [first, second]) expect(await view(link.token)).toEqual(UNAVAILABLE);
	const third = (await issue(bookingId))!;
	expect(await view(third.token)).toMatchObject({ state: 'trip' });
	await patch(bookingId, { guestEmail: guest.guestEmail, guestPhone: '+66812345679' });
	for (const link of [first, second, third]) expect(await view(link.token)).toEqual(UNAVAILABLE);
});

it('a cancelled stay keeps its earlier links open: they say it is cancelled and ask for nothing', async () => {
	const { t, book, issue, view } = await setup();
	const { bookingId } = await book();
	const first = (await issue(bookingId))!, receipt = (await issue(bookingId, 'receipt_view'))!;
	await t.run(async (ctx) => writeBooking(ctx, (await ctx.db.get(bookingId))!, { status: 'cancelled', cancelledAt: now }, { actor: 'test', kind: 'cancelled' }));
	expect(await view(first.token)).toMatchObject({ state: 'trip', stage: 'cancelled', awaitingPayment: false, money: { total: null, owed: 0 } });
	expect((await view(receipt.token)).state).toBe('receipts');
});

it('a link from before links carried their contact closes when a new one is made', async () => {
	const { t, book, issue, view, patch } = await setup();
	const { bookingId } = await book();
	const old = (await issue(bookingId))!;
	await t.run((ctx) => ctx.db.patch(old.grantId, { sentTo: undefined }));
	await patch(bookingId, { guestEmail: 'someone-else@example.com' });
	await issue(bookingId);
	expect(await view(old.token)).toEqual(UNAVAILABLE);
});

it(`at most ${MAX_LIVE_LINKS} links of a stay are live, and a staff revoke closes all of them`, async () => {
	const { t, book, issue, view } = await setup();
	const { bookingId } = await book();
	const links = [];
	for (let i = 0; i <= MAX_LIVE_LINKS; i += 1) links.push((await issue(bookingId))!);
	expect(await view(links[0].token)).toEqual(UNAVAILABLE);
	for (const link of [links[1], links[MAX_LIVE_LINKS]]) expect(await view(link.token)).toMatchObject({ state: 'trip' });
	await t.mutation(internal.bookings.trip.revokeTripLinks, { bookingId });
	for (const link of links) expect(await view(link.token)).toEqual(UNAVAILABLE);
});

it('every link that does not work gets the same answer', async () => {
	const { t, book, issue, view } = await setup();
	const { bookingId } = await book();
	const first = (await issue(bookingId))!;
	expect(first).toMatchObject({ version: 1, token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
	expect(await view(first.token)).toMatchObject({ state: 'trip', propertyName: 'Pool Villa' });

	const second = (await issue(bookingId))!;
	expect(second.version).toBe(2);
	expect(await view(second.token)).toMatchObject({ state: 'trip' });

	for (const token of ['', 'short', `${second.token}x`, second.token.toUpperCase(), 'A'.repeat(43), `${second.token.slice(0, 42)}!`]) {
		expect(await view(token), token).toEqual(UNAVAILABLE);
	}

	// Only the hash is stored.
	const grants = await t.run((ctx) => ctx.db.query('tripLinkGrants').collect());
	expect(JSON.stringify(grants)).not.toContain(second.token);
	expect(grants.map((grant) => [grant.version, grant.revokedReason])).toEqual([[1, undefined], [2, undefined]]);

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

it('a finalized ranged stay skips re-pricing on trip.view even if the villa maximum later exceeds MAX_MONEY over its nights', async () => {
	const { t, issue, view, patch } = await setup();
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
	const propertyId = (await t.run((ctx) => ctx.db.query('properties').first()))!._id;
	const range = { minimum: 300000, maximum: 450000, deposit: 50000, conditions: 'Pool access changes the nightly rate.' };
	await owner.mutation(api.catalog.properties.update, { propertyId, rangedPrice: range });
	const booking = await t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', checkIn: day(10), checkOut: day(21), guests: 2, ...guest });
	const link = (await issue(booking.bookingId))!;
	// Finalized at the desk (no online rangeReview) with a remaining balance of ฿5,000.
	await patch(booking.bookingId, {
		status: 'confirmed', total: 3_500_000, subtotal: 3_500_000, amountPaid: 3_000_000,
		rangeFinal: { rate: 318182, condition: 'Standard', at: now, by: 'owner@example.com' },
	});
	// Raising the villa maximum to MAX_PRICE (100,000,000) makes 11 * maximum > MAX_MONEY (1,000,000,000).
	await owner.mutation(api.catalog.properties.update, { propertyId, rangedPrice: { ...range, minimum: 50_000_000, maximum: 100_000_000 } });
	expect(await view(link.token)).toMatchObject({ state: 'trip', money: { total: 3_500_000, paid: 3_000_000, owed: 500_000 } });
});

it('the success page gets My trip\'s times and calendar id, the net paid after refunds, and nothing without its token', async () => {
	const { t, book, issue, view, patch } = await setup();
	const booking = await book();
	const trip = (await view((await issue(booking.bookingId))!.token)) as Extract<Awaited<ReturnType<typeof view>>, { state: 'trip' }>;
	const successPage = (accessToken: string) => t.query(api.bookings.bookings.getById, { id: booking.bookingId, accessToken });
	expect(await successPage(booking.accessToken)).toMatchObject({
		checkInLocal: trip.checkInLocal, checkOutLocal: trip.checkOutLocal, calendarId: trip.calendarId, calendarSequence: trip.calendarSequence, amountPaid: 0,
	});
	await patch(booking.bookingId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: 22000, amountRefunded: 4000 });
	expect((await successPage(booking.accessToken))!.amountPaid).toBe(18000);
	await expect(successPage('wrong')).rejects.toThrow();
});

it('the stage follows the resort clock and the recorded stay, and the calendar fields stay stable', async () => {
	const { book, issue, view, patch } = await setup();
	const booking = await book();
	const link = (await issue(booking.bookingId))!;
	const before = (await view(link.token)) as Extract<Awaited<ReturnType<typeof view>>, { state: 'trip' }>;
	// The open page goes on by these (tests/unit/trip-stage.test.ts).
	expect(before).toMatchObject({ stage: 'before', startsAt: resortDateTime(day(10), before.checkInLocal), endsAt: resortDateTime(day(12), before.checkOutLocal) });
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
	// A new link still needs the switch.
	expect(await issue(b.bookingId)).toMatchObject({ version: 2 });
});

it('revokeTripLinks chains across cursor pages when more than 200 live grants exist, leaving expired and replaced rows intact', async () => {
	const { t, book } = await setup();
	const { bookingId } = await book(day(10), day(12));
	const liveTotal = 205;
	await t.run(async (ctx) => {
		for (let i = 0; i < liveTotal; i += 1) {
			await ctx.db.insert('tripLinkGrants', {
				tokenHash: `live-hash-${String(i).padStart(4, '0')}`, bookingId, scope: 'trip_view', version: i + 1,
				issuedAt: now, issuedBy: 'test', expiresAt: now + (i + 1) * DAY_MS,
			});
		}
		await ctx.db.insert('tripLinkGrants', {
			tokenHash: 'expired-hash', bookingId, scope: 'trip_view', version: 999,
			issuedAt: now - 10 * DAY_MS, issuedBy: 'test', expiresAt: now - DAY_MS,
		});
		await ctx.db.insert('tripLinkGrants', {
			tokenHash: 'replaced-hash', bookingId, scope: 'trip_view', version: 1000,
			issuedAt: now, issuedBy: 'test', expiresAt: now + 300 * DAY_MS, revokedAt: now - 1000, revokedReason: 'replaced',
		});
	});
	const first = await t.mutation(internal.bookings.trip.revokeTripLinks, {});
	expect(first).toEqual({ revoked: 200 });
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	const all = await t.run((ctx) => ctx.db.query('tripLinkGrants').collect());
	expect(all.filter((grant) => grant.tokenHash.startsWith('live-hash-')).every((grant) => grant.revokedReason === 'revoked')).toBe(true);
	expect(all.find((grant) => grant.tokenHash === 'expired-hash')!.revokedAt).toBeUndefined();
	expect(all.find((grant) => grant.tokenHash === 'replaced-hash')!.revokedReason).toBe('replaced');
});

// ---------------------------------------------------------------- Find my trip (W2a-2)

const RECOVERY_ENV = {
	RESEND_API_KEY: 're_test_only', EMAIL_FROM: 'stay@example.com', SITE_URL: 'https://resort.example',
	TRIP_RECOVERY_HASH_SECRET: 'test-recovery-hash-secret',
} as const;
const CLIENT = 'c0ffee00-0000-4000-8000-000000000001';
type Mail = { from: string; to: string; subject: string; html: string; text: string; key: string | null };
/** The stay's check-in as the English email's intro shows it. */
const checkInOf = (mail: Mail) => /your stay at .+?, (.+?) to /.exec(mail.text)![1];

/**
 * Stubs the email provider: each send answers with an id, except the first `failures` My trip sends,
 * which fail with a provider error that quotes the address. Keeps every My trip call's key and body.
 */
function stubMail(failures = 0) {
	const trips: Mail[] = [];
	const calls: { key: string | null; body: string }[] = [];
	vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
		const json = (value: unknown, status: number) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
		const body = String(init?.body);
		const key = new Headers(init?.headers).get('Idempotency-Key');
		if (!key?.startsWith('trip-recovery/')) return json({ id: 'other-email' }, 200);
		calls.push({ key, body });
		if (calls.length <= failures) return json({ name: 'internal_server_error', message: 'Could not send to trip-guest@example.com' }, 500);
		trips.push({ ...(JSON.parse(body) as Omit<Mail, 'key'>), key });
		return json({ id: `email-${calls.length}` }, 200);
	}));
	return { trips, calls };
}

async function recovery() {
	for (const [name, value] of Object.entries(RECOVERY_ENV)) vi.stubEnv(name, value);
	const base = await setup();
	const { t } = base;
	const ask = (email: string, extra: { locale?: string; client?: string } = {}) =>
		t.mutation(api.bookings.tripRecovery.request, { email, locale: 'en', client: CLIENT, ...extra });
	/** Lets time pass; only what the server scheduled runs. */
	const wait = async (ms = 1) => {
		vi.advanceTimersByTime(ms);
		await t.finishInProgressScheduledFunctions();
	};
	/** Request → dispatch → first send. */
	const settle = async () => {
		for (let step = 0; step < 3; step += 1) await wait();
	};
	const deliveries = () => t.run((ctx) => ctx.db.query('tripRecoveryDeliveries').collect());
	const grants = (bookingId: Id<'bookings'>) => t.run((ctx) => ctx.db.query('tripLinkGrants')
		.withIndex('by_bookingId_and_scope_and_version', (q) => q.eq('bookingId', bookingId).eq('scope', 'trip_view')).collect());
	const tokenIn = (mail: Mail) => /\/trip\/([A-Za-z0-9_-]{43})(?:\s|$)/.exec(mail.text)![1];
	return { ...base, ask, wait, settle, deliveries, grants, tokenIn };
}

it('Find my trip answers the same for any email, and emails a fresh link only to the address stored on the stay', async () => {
	const mail = stubMail();
	const { t, book, issue, view, ask, settle, deliveries, grants, tokenIn } = await recovery();
	const { bookingId } = await book();
	const old = (await issue(bookingId))!;

	const unknown = await ask('nobody@example.com');
	const known = await ask('  Trip-Guest@Example.COM ', { client: 'c0ffee00-0000-4000-8000-000000000002' });
	expect(unknown).toEqual({ state: 'sent' });
	expect(known).toEqual(unknown);
	await settle();

	expect(mail.trips).toHaveLength(1);
	const [sent] = mail.trips;
	expect(sent).toMatchObject({ to: 'trip-guest@example.com', from: '"Auralis Cove Retreat" <stay@example.com>', subject: 'Your My trip link' });
	expect(sent.text).toContain(`Pool Villa, ${shown(day(10))} to ${shown(day(12))}`);
	expect(sent.text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
	expect(sent.html).toContain(`href="https://resort.example/trip/${tokenIn(sent)}"`);
	expect(sent.html).not.toMatch(/offer|unsubscribe|discount/i); // transactional only

	// The new link opens the stay, and so does the one the guest already had.
	expect(await view(tokenIn(sent))).toMatchObject({ state: 'trip', propertyName: 'Pool Villa' });
	expect(await view(old.token)).toMatchObject({ state: 'trip' });
	expect((await grants(bookingId)).map((grant) => [grant.version, grant.issuedBy, grant.revokedReason])).toEqual([[1, 'test', undefined], [2, 'recovery', undefined]]);

	// One row for the one stay; once sent it holds no secret, and the limits hold no address.
	const rows = await deliveries();
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({
		bookingId, state: 'sent', attempts: 1, providerId: 'email-1', sentAt: expect.any(Number), recipient: 'trip-guest@example.com', locale: 'en',
	});
	expect(rows[0].envelope).toBeUndefined();
	expect(JSON.stringify(rows)).not.toContain(tokenIn(sent));
	const limits = await t.run((ctx) => ctx.db.query('rateLimits').collect());
	const recoveryKeys = limits.map((row) => row.key).filter((key) => key.startsWith('trip-recovery:'));
	// Two addresses (an hour and a day each), two sessions, the site's request breaker and its email budget.
	expect(recoveryKeys).toHaveLength(8);
	expect(recoveryKeys.join(' ')).not.toMatch(/@|example|c0ffee/i);
});

it('the email is in the language the stay was booked in, else the asking page\'s; it links to that language, dates the stay for it and escapes the villa name', async () => {
	const mail = stubMail();
	const { t, book, patch, ask, wait, settle, tokenIn } = await recovery();
	const { bookingId } = await book();
	await patch(bookingId, { status: 'confirmed' }); // an unpaid hold lapses after 30 minutes
	const propertyId = (await t.run((ctx) => ctx.db.get(bookingId)))!.propertyId;
	await t.run((ctx) => ctx.db.patch(propertyId, { name: 'Pool <Villa> & "Spa"' }));
	// A stay with no saved language (staff and older stays): the page that asked.
	await ask('trip-guest@example.com', { locale: 'th' });
	await settle();
	await wait(15 * 60_000); // past the stay's cooldown
	await ask('trip-guest@example.com', { locale: 'xx' });
	await settle();
	// A stay booked in German gets German, whichever page asks.
	await patch(bookingId, { guestLocale: 'de' });
	await wait(15 * 60_000);
	await ask('trip-guest@example.com', { locale: 'th' });
	await settle();
	const [thai, fallback, german] = mail.trips;
	expect(thai.subject).toBe('ลิงก์ ทริปของฉัน ของคุณ');
	expect(thai.html).toContain(`href="https://resort.example/th/trip/${tokenIn(thai)}"`);
	expect(thai.html).toContain('Pool &lt;Villa&gt; &amp; &quot;Spa&quot;');
	expect(thai.html).not.toContain('<Villa>');
	// The Buddhist-calendar year, as the Thai pages show it.
	expect(thai.text).toContain('13 พ.ย. 2569');
	expect(fallback.subject).toBe('Your My trip link');
	expect(fallback.text).toContain(`https://resort.example/trip/${tokenIn(fallback)}`);
	expect(german.subject).toBe('Ihr Link zu „Meine Reise“');
	expect(german.html).toContain(`href="https://resort.example/de/trip/${tokenIn(german)}"`);
	expect(german.text).toContain('13. Nov. 2026');
	expect((await t.run((ctx) => ctx.db.query('tripRecoveryDeliveries').collect())).map((row) => row.locale)).toEqual(['th', 'en', 'de']);
});

it('tries are limited per address (an hour and a day), per browser session and by a site breaker, the same whether or not a stay uses the email', async () => {
	stubMail();
	const { t, book, ask, wait } = await recovery();
	await book();
	for (const email of ['trip-guest@example.com', 'nobody@example.com']) {
		for (let index = 0; index < 3; index += 1) {
			expect(await ask(email, { client: `session-${email.length}-${index}-0000000000` })).toEqual({ state: 'sent' });
		}
		expect(await ask(email, { client: 'another-session-0000000000' })).toEqual({ state: 'limited' });
	}
	const session = 'one-session-00000000000000';
	for (let index = 0; index < 10; index += 1) expect(await ask(`guest${index}@example.com`, { client: session })).toEqual({ state: 'sent' });
	expect(await ask('guest10@example.com', { client: session })).toEqual({ state: 'limited' });

	// The site breaker sits far above real use (the email budget that matters is counted in the dispatch).
	await t.run(async (ctx) => {
		const site = await ctx.db.query('rateLimits').withIndex('by_key', (q) => q.eq('key', 'trip-recovery:global')).unique();
		expect(site!.count).toBe(16);
		await ctx.db.patch(site!._id, { count: 5000 });
	});
	expect(await ask('fresh@example.com', { client: 'fresh-session-000000000000' })).toEqual({ state: 'limited' });

	// Malformed input is refused before anything is counted or read.
	const limitRows = () => t.run((ctx) => ctx.db.query('rateLimits').collect());
	const counted = await limitRows();
	expect(await ask('not-an-email')).toEqual({ state: 'invalid' });
	expect(await ask(`${'a'.repeat(250)}@example.com`)).toEqual({ state: 'invalid' });
	expect(await ask('trip-guest@example.com', { client: 'short' })).toEqual({ state: 'invalid' });
	expect(await limitRows()).toEqual(counted);

	await wait(60 * 60_000); // an hour later the hourly limits start again
	expect(await ask('trip-guest@example.com', { client: session })).toEqual({ state: 'sent' });
	expect(await ask('trip-guest@example.com', { client: session })).toEqual({ state: 'sent' });
	await wait(60 * 60_000); // but an address gets five tries a day
	expect(await ask('trip-guest@example.com', { client: session })).toEqual({ state: 'limited' });
});

it('the guestTripView switch: off offers no form and starts nothing', async () => {
	const mail = stubMail();
	const { t, book, ask, wait, settle, deliveries } = await recovery();
	await book();
	const status = () => t.query(api.bookings.tripRecovery.status, {});
	expect(await status()).toEqual({ available: true });
	const off: [string, string, string][] = [
		['GUEST_TRIP_VIEW_ENABLED', '', 'true'], ['GUEST_TRIP_VIEW_ENABLED', 'false', 'true'],
		['SITE_URL', 'http://resort.example', RECOVERY_ENV.SITE_URL], ['RESEND_API_KEY', '', RECOVERY_ENV.RESEND_API_KEY],
		['EMAIL_FROM', '', RECOVERY_ENV.EMAIL_FROM],
		['TRIP_RECOVERY_HASH_SECRET', '', RECOVERY_ENV.TRIP_RECOVERY_HASH_SECRET],
		['TRIP_RECOVERY_HASH_SECRET', '   ', RECOVERY_ENV.TRIP_RECOVERY_HASH_SECRET],
	];
	for (const [name, value, restore] of off) {
		vi.stubEnv(name, value);
		expect(await status(), name).toEqual({ available: false });
		expect(await ask('trip-guest@example.com'), name).toEqual({ state: 'off' });
		vi.stubEnv(name, restore);
	}
	await settle();
	expect(await deliveries()).toEqual([]);

	// On, an accepted request is sent.
	expect(await ask('trip-guest@example.com')).toEqual({ state: 'sent' });
	await settle();
	expect(mail.trips).toHaveLength(1);
	expect((await deliveries()).map((row) => row.state)).toEqual(['sent']);

	// Asked, but not yet a dispatch when the switch goes off: nothing is queued.
	vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'true');
	await ask('trip-guest@example.com');
	vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'false');
	await settle();
	expect(await deliveries()).toHaveLength(1);
	expect(mail.trips).toHaveLength(1);

	// Asked, but hash secret removed before dispatch runs: dispatch refuses safely and queues nothing.
	vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'true');
	await wait(15 * 60_000);
	await ask('trip-guest@example.com', { client: 'c0ffee00-0000-4000-8000-000000000009' });
	vi.stubEnv('TRIP_RECOVERY_HASH_SECRET', '');
	await settle();
	expect(await deliveries()).toHaveLength(1);
	expect(mail.trips).toHaveLength(1);
});

it('keys addressHash with TRIP_RECOVERY_HASH_SECRET HMAC rather than unkeyed sha256', async () => {
	stubMail();
	const { t, ask } = await recovery();
	const email = 'trip-guest@example.com';
	const unkeyed = await sha256(`trip-recovery-to:v1:${email}`);
	expect(await ask(email, { client: 'c0ffee00-0000-4000-8000-000000000010' })).toEqual({ state: 'sent' });
	const keyFor = async () => (await t.run((ctx) => ctx.db.query('rateLimits').collect()))
		.map((row) => row.key)
		.filter((key) => key.startsWith('trip-recovery:to:'));
	const [firstKey] = await keyFor();
	expect(firstKey).toMatch(/^trip-recovery:to:[0-9a-f]{64}$/);
	expect(firstKey).not.toBe(`trip-recovery:to:${unkeyed}`);

	vi.stubEnv('TRIP_RECOVERY_HASH_SECRET', 'rotated-recovery-hash-secret');
	expect(await ask(email, { client: 'c0ffee00-0000-4000-8000-000000000011' })).toEqual({ state: 'sent' });
	const keys = await keyFor();
	expect(keys).toHaveLength(2);
	expect(keys[1]).not.toBe(firstKey);
});

it('an older link keeps working, and every retry sends the same email under the same key', async () => {
	const mail = stubMail(2);
	const { book, issue, view, ask, wait, settle, deliveries, tokenIn } = await recovery();
	const { bookingId } = await book();
	const old = (await issue(bookingId))!;
	await ask('trip-guest@example.com');
	await settle();
	expect((await deliveries())[0]).toMatchObject({ state: 'retry', attempts: 1, issue: 'provider:internal_server_error' });
	expect(await view(old.token)).toMatchObject({ state: 'trip' });

	await wait(60_000);
	expect((await deliveries())[0]).toMatchObject({ state: 'retry', attempts: 2 });
	expect(await view(old.token)).toMatchObject({ state: 'trip' });

	await wait(2 * 60_000);
	const [row] = await deliveries();
	expect(row).toMatchObject({ bookingId, state: 'sent', attempts: 3, providerId: 'email-3' });
	expect(row.issue).toBeUndefined();
	expect(row.envelope).toBeUndefined();
	expect(mail.calls).toHaveLength(3);
	expect(new Set(mail.calls.map((call) => call.key))).toEqual(new Set([`trip-recovery/${row._id}`]));
	expect(new Set(mail.calls.map((call) => call.body)).size).toBe(1);
	expect(await view(old.token)).toMatchObject({ state: 'trip' });
	expect(await view(tokenIn(mail.trips[0]))).toMatchObject({ state: 'trip' });
});

it('a send that never goes out withdraws its link and leaves the old one working', async () => {
	stubMail(Number.POSITIVE_INFINITY);
	const { book, issue, view, ask, wait, settle, deliveries, grants } = await recovery();
	const { bookingId } = await book();
	const old = (await issue(bookingId))!;
	await ask('trip-guest@example.com');
	await settle();
	for (const pause of [60_000, 2 * 60_000, 4 * 60_000]) await wait(pause);
	const [row] = await deliveries();
	expect(row).toMatchObject({ state: 'failed', attempts: 4, issue: 'provider:internal_server_error' });
	expect(row.envelope).toBeUndefined();
	expect((await grants(bookingId)).map((grant) => [grant.version, grant.revokedAt])).toEqual([[1, undefined]]);
	expect(await view(old.token)).toMatchObject({ state: 'trip' });
});

it('a stopped worker is retried after its lease with the same email, and a stale attempt sends nothing', async () => {
	const mail = stubMail();
	const { t, book, ask, wait, deliveries } = await recovery();
	await book();
	await ask('trip-guest@example.com');
	await wait(); // the dispatch queues the send
	const [queued] = await deliveries();
	// A worker took attempt 1 and stopped before recording an answer.
	const taken = await t.mutation(internal.bookings.tripRecovery.prepareSend, { deliveryId: queued._id, attempt: 0 });
	expect(taken).toMatchObject({ attempt: 1, idempotencyKey: `trip-recovery/${queued._id}` });
	await wait(); // the scheduled send for attempt 0 is now stale
	expect(mail.calls).toHaveLength(0);
	await wait(5 * 60_000); // the lease runs out
	expect((await deliveries())[0]).toMatchObject({ state: 'retry', attempts: 1, issue: 'worker_stopped' });
	await wait(60_000);
	expect((await deliveries())[0]).toMatchObject({ state: 'sent', attempts: 2 });
	expect(mail.calls).toHaveLength(1);
	expect(JSON.parse(mail.calls[0].body)).toMatchObject({ to: taken!.envelope.to, html: taken!.envelope.html });
});

it('a second request while a send is on its way rides on it, and a stay whose address changed gets nothing', async () => {
	const mail = stubMail();
	const { book, issue, view, patch, ask, wait, settle, deliveries } = await recovery();
	const { bookingId } = await book();
	await ask('trip-guest@example.com');
	await ask('trip-guest@example.com', { client: 'c0ffee00-0000-4000-8000-000000000002' });
	await settle();
	expect(mail.trips).toHaveLength(1);
	expect(await deliveries()).toHaveLength(1);

	await wait(15 * 60_000); // past the stay's cooldown
	const current = (await issue(bookingId))!;
	await ask('trip-guest@example.com', { client: 'c0ffee00-0000-4000-8000-000000000003' });
	await wait(); // accepted for trip-guest@example.com
	await patch(bookingId, { guestEmail: 'someone-else@example.com', guestEmailNormalized: 'someone-else@example.com' });
	await settle();
	expect(mail.trips).toHaveLength(1);
	expect((await deliveries()).map((row) => [row.state, row.issue])).toEqual([['sent', undefined], ['failed', 'recipient_changed']]);
	expect(await view(current.token)).toEqual(UNAVAILABLE);
});

it('a guest who is being erased is sent no link, and the answer to the request is the same', async () => {
	const mail = stubMail();
	const { t, book, patch, ask, settle, deliveries, grants } = await recovery();
	const { bookingId } = await book();
	const customerId = await t.run((ctx) => ctx.db.insert('customers', { name: 'Example Guest', createdBy: 'test', createdAt: now, updatedAt: now, erasingAt: now }));
	await patch(bookingId, { customerId });
	expect(await ask('trip-guest@example.com')).toEqual({ state: 'sent' });
	await settle();
	expect(mail.trips).toHaveLength(0);
	expect((await deliveries()).map((row) => [row.state, row.issue])).toEqual([['failed', 'link_unavailable']]);
	expect(await grants(bookingId)).toEqual([]);
});

it('emails at most three stays, newest first, only while their receipts are open and never one marked for no guest email', async () => {
	const mail = stubMail();
	const { book, patch, ask, wait, settle } = await recovery();
	const stays: Id<'bookings'>[] = [];
	for (let index = 0; index < 6; index += 1) {
		if (index === 5) await wait(60 * 60_000); // the booking form allows five an hour per email
		stays.push((await book(day(20 + 3 * index), day(22 + 3 * index))).bookingId);
		await patch(stays[index], { status: 'confirmed' }); // an unpaid hold lapses after 30 minutes
	}
	await patch(stays[5], { guestEmailsOff: true });
	await patch(stays[4], { checkIn: day(-400), checkOut: day(-398) }); // receipts closed
	await ask('trip-guest@example.com');
	await settle();
	expect(mail.trips.map(checkInOf)).toEqual([day(29), day(26), day(23)].map(shown));
	expect(mail.trips.every((sent) => sent.to === 'trip-guest@example.com')).toBe(true);
});

it('ended sends are deleted a week after the request, and a step the scheduler lost is restarted', async () => {
	const mail = stubMail();
	const { t, book, ask, wait, settle, deliveries } = await recovery();
	const { bookingId } = await book();
	await ask('trip-guest@example.com');
	await settle();
	expect(await deliveries()).toHaveLength(1);
	await wait(6 * DAY_MS);
	expect(await deliveries()).toHaveLength(1);
	await wait(DAY_MS); // the sweep set for the deletion time
	expect(await deliveries()).toEqual([]);

	const lost = Date.now() - 60 * 60_000;
	await t.run((ctx) => ctx.db.insert('tripRecoveryDeliveries', {
		dispatchKey: `trip_recovery:${bookingId}`, kind: 'trip_recovery', bookingId, recipient: 'trip-guest@example.com', locale: 'en',
		state: 'queued', attempts: 0, nextAt: lost, createdAt: lost,
	}));
	await t.mutation(internal.bookings.tripRecovery.sweepDeliveries, {});
	await settle();
	expect((await deliveries()).map((row) => row.state)).toEqual(['sent']);
	expect(mail.trips).toHaveLength(2);
});

it('holds that lapsed unpaid get no email, and live stays come before cancelled and past ones', async () => {
	const mail = stubMail();
	const { t, book, patch, ask, wait, settle } = await recovery();
	// The audit's probe: a paid stay, then three newer checkouts the guest abandoned.
	const paid = await book(day(10), day(12));
	await patch(paid.bookingId, { status: 'confirmed', paymentStatus: 'paid' });
	const holds: Id<'bookings'>[] = [];
	for (const offset of [40, 43, 46]) holds.push((await book(day(offset), day(offset + 2))).bookingId);
	await wait(2 * DAY_MS); // expiry maintenance releases the three holds
	expect(await t.run(async (ctx) => Promise.all(holds.map(async (id) => (await ctx.db.get(id))!.cancelledBy)))).toEqual(Array(3).fill('system:expiry'));
	await ask('trip-guest@example.com');
	await settle();
	expect(mail.trips.map(checkInOf)).toEqual([day(10)].map(shown));

	// Newer, one of each: a cancelled stay that was paid, a past stay, and an unpaid hold still open.
	const cancelledPaid = (await book(day(50), day(52))).bookingId;
	await patch(cancelledPaid, { status: 'cancelled', cancelledBy: 'guest', amountPaid: 10000, amountRefunded: 10000 });
	const past = (await book(day(55), day(57))).bookingId;
	await patch(past, { status: 'confirmed', checkIn: day(-60), checkOut: day(-58) }); // trip view closed, receipts open
	await book(day(60), day(62));
	await wait(15 * 60_000); // past the paid stay's cooldown
	await ask('trip-guest@example.com');
	await settle();
	// The confirmed stay before the newer unpaid hold, then the paid cancellation; the past stay misses out.
	expect(mail.trips.slice(1).map(checkInOf)).toEqual([day(10), day(60), day(50)].map(shown));
});

it('the site budget counts emails, not requests: requests for unknown addresses never lock a guest out', async () => {
	const mail = stubMail();
	const { t, book, view, ask, wait, settle, deliveries, tokenIn } = await recovery();
	await book();
	for (let index = 0; index < 300; index += 1) {
		const sent = await ask(`stranger${index}@example.org`, { client: `attacker-session-${String(index).padStart(6, '0')}` });
		expect(sent).toEqual({ state: 'sent' });
	}
	expect(await ask('trip-guest@example.com', { client: 'real-guest-session-000000' })).toEqual({ state: 'sent' });
	await settle();
	expect(mail.trips.map((sent) => sent.to)).toEqual(['trip-guest@example.com']);
	const link = tokenIn(mail.trips[0]);

	// Past the hourly email budget the guest still hears "sent"; the dispatch is dropped with a fixed reason for staff.
	await t.run(async (ctx) => {
		const budget = await ctx.db.query('rateLimits').withIndex('by_key', (q) => q.eq('key', 'trip-recovery:sends')).unique();
		expect(budget!.count).toBe(1);
		await ctx.db.patch(budget!._id, { count: 300 });
	});
	await wait(15 * 60_000);
	expect(await ask('trip-guest@example.com', { client: 'real-guest-session-000001' })).toEqual({ state: 'sent' });
	await settle();
	expect(mail.trips).toHaveLength(1);
	expect((await deliveries()).map((row) => [row.state, row.issue, row.grantId])).toEqual([
		['sent', undefined, expect.anything()], ['failed', 'site_budget', undefined],
	]);
	expect(await view(link)).toMatchObject({ state: 'trip' });
});

it('a stay emailed in the last 15 minutes is not emailed again, and gets at most three dispatches a day', async () => {
	const mail = stubMail();
	const { book, patch, view, ask, wait, settle, deliveries, tokenIn } = await recovery();
	await patch((await book()).bookingId, { status: 'confirmed' }); // an unpaid hold lapses after 30 minutes
	const asked = (index: number) => ask('trip-guest@example.com', { client: `cooldown-session-${index}-000000` });
	await asked(1);
	await settle();
	expect(mail.trips).toHaveLength(1);
	await wait(5 * 60_000);
	expect(await asked(2)).toEqual({ state: 'sent' });
	await settle();
	expect(mail.trips).toHaveLength(1);
	expect(await deliveries()).toHaveLength(1);
	expect(await view(tokenIn(mail.trips[0]))).toMatchObject({ state: 'trip' });

	for (const index of [3, 4]) {
		await wait(60 * 60_000);
		await asked(index);
		await settle();
	}
	expect(mail.trips).toHaveLength(3);
	await wait(60 * 60_000);
	expect(await asked(5)).toEqual({ state: 'sent' });
	await settle();
	expect(mail.trips).toHaveLength(3);
	expect(await deliveries()).toHaveLength(3);
	expect(await view(tokenIn(mail.trips[2]))).toMatchObject({ state: 'trip' });
});

it('a dispatch ends without sending when email is not set up, links are off, or its stay is gone', async () => {
	const mail = stubMail();
	const { t, book, ask, wait, deliveries, grants } = await recovery();
	const { bookingId } = await book();
	const cases: [string, () => Promise<unknown>][] = [
		['not_configured', async () => vi.stubEnv('EMAIL_FROM', '')],
		['link_unavailable', async () => vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'false')],
		['stay_gone', () => t.run((ctx) => ctx.db.delete(bookingId))],
	];
	for (const [issue, change] of cases) {
		await ask('trip-guest@example.com');
		await wait(); // the dispatch queues the send
		await change();
		await wait(); // the send ends here
		expect((await deliveries()).slice(-1)[0], issue).toMatchObject({ state: 'failed', attempts: 0, issue });
		vi.stubEnv('EMAIL_FROM', RECOVERY_ENV.EMAIL_FROM);
		vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'true');
	}
	expect(mail.calls).toHaveLength(0);
	expect(await grants(bookingId)).toEqual([]);
});

it('a first send older than the provider key lasts is not retried, and both links stay live', async () => {
	stubMail(Number.POSITIVE_INFINITY);
	const { t, book, issue, view, ask, wait, settle, deliveries, grants } = await recovery();
	const { bookingId } = await book();
	const old = (await issue(bookingId))!;
	await ask('trip-guest@example.com');
	await settle();
	const [row] = await deliveries();
	expect(row).toMatchObject({ state: 'retry', attempts: 1 });
	// The provider may have accepted that first attempt after all, now more than 23 hours ago.
	await t.run((ctx) => ctx.db.patch(row._id, { firstSendAt: Date.now() - 23 * 60 * 60_000 }));
	await wait(60_000);
	const [ended] = await deliveries();
	expect(ended).toMatchObject({ state: 'failed', attempts: 1, issue: 'outcome_unknown' });
	expect(ended.envelope).toBeUndefined();
	expect((await grants(bookingId)).map((grant) => [grant.version, grant.revokedAt])).toEqual([[1, undefined], [2, undefined]]);
	expect(await view(old.token)).toMatchObject({ state: 'trip' });
});

it('lapsed holds fill only their own part of the lookup, so ten of them never hide a paid stay', async () => {
	const mail = stubMail();
	const { book, patch, ask, wait, settle } = await recovery();
	// The audit's probe: a paid stay, then ten holds on its address (the booking form allows five an hour).
	const paid = await book(day(10), day(12));
	await patch(paid.bookingId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: 20000 });
	for (let index = 0; index < 10; index += 1) {
		if (index % 5 === 0) await wait(60 * 60_000); // the paid stay used one of the first hour's five
		await book(day(30 + 3 * index), day(32 + 3 * index));
	}
	await wait(2 * DAY_MS); // all ten lapse
	await ask('trip-guest@example.com');
	await settle();
	expect(mail.trips.map(checkInOf)).toEqual([day(10)].map(shown));
});

it('a dispatch that sent nothing does not use up a stay\'s three emails a day', async () => {
	const mail = stubMail();
	const { t, book, patch, ask, wait, settle, deliveries } = await recovery();
	await patch((await book()).bookingId, { status: 'confirmed' });
	await t.run((ctx) => ctx.db.insert('rateLimits', { key: 'trip-recovery:sends', count: 300, expiresAt: Date.now() + 60 * 60_000 }));
	for (let index = 0; index < 3; index += 1) {
		await ask('trip-guest@example.com', { client: `budget-session-${index}-0000000` });
		await settle();
	}
	expect((await deliveries()).map((row) => row.issue)).toEqual(['site_budget', 'site_budget', 'site_budget']);
	await wait(2 * 60 * 60_000); // the site budget is free again
	await ask('trip-guest@example.com', { client: 'budget-session-3-0000000' });
	await settle();
	expect(mail.trips).toHaveLength(1);
	expect((await deliveries()).slice(-1)[0]).toMatchObject({ state: 'sent' });
});

it('a recovery email whose link was closed before it was accepted is not recorded as sent (W2a-2 NIT 4)', async () => {
	const mail = stubMail();
	const { t, book, ask, wait, settle, deliveries, grants } = await recovery();
	const { bookingId } = await book();
	await ask('trip-guest@example.com');
	await wait(); // the dispatch queues the send
	const [row] = await deliveries();
	const prepared = (await t.mutation(internal.bookings.tripRecovery.prepareSend, { deliveryId: row._id, attempt: 0 }))!;
	await t.mutation(internal.bookings.trip.revokeTripLinks, { bookingId }); // every link closed, the in-flight one included
	await t.mutation(internal.bookings.tripRecovery.finishSend, { deliveryId: row._id, attempt: prepared.attempt, providerId: 'email-raced' });
	expect((await deliveries())[0]).toMatchObject({ state: 'failed', issue: 'link_replaced', providerId: 'email-raced' });
	expect((await deliveries())[0].envelope).toBeUndefined();
	expect((await grants(bookingId)).filter((grant) => grant.revokedAt === undefined)).toHaveLength(0);
	// It holds no cooldown: the guest can ask again at once and gets a working link.
	await ask('trip-guest@example.com', { client: 'c0ffee00-0000-4000-8000-000000000009' });
	await settle();
	expect(mail.trips).toHaveLength(1);
	expect((await deliveries()).map((delivery) => delivery.state)).toEqual(['failed', 'sent']);
});

it('the email takes a villa name as it is, never as a pattern or a placeholder', () => {
	const villa = "Villa $' & $& Co {checkIn} $1";
	const email = tripRecoveryEmail({
		locale: 'en', link: 'https://resort.example/trip/x', villa, checkIn: '2026-11-13', checkOut: '2026-11-15', settings: mergeSiteSettings(null),
	});
	expect(email.text).toContain(`Here is a fresh link to your stay at ${villa}, Fri, Nov 13, 2026 to Sun, Nov 15, 2026.`);
	expect(email.html).toContain(`your stay at ${escapeHtml(villa)}, Fri, Nov 13, 2026 to Sun, Nov 15, 2026.`);
});

it('lapsed holds never hide a stay that was paid and then cancelled, even one that lapsed itself', async () => {
	const mail = stubMail();
	const { t, book, patch, ask, wait, settle } = await recovery();
	// The audit's probe: a paid stay the guest cancelled, then newer holds on its address that lapse.
	const refunded = (await book(day(10), day(12))).bookingId;
	await patch(refunded, { status: 'cancelled', cancelledBy: 'guest', amountPaid: 20000, amountRefunded: 20000 });
	const holds: Id<'bookings'>[] = [];
	for (let index = 0; index < 6; index += 1) {
		if (index === 4) await wait(60 * 60_000); // the booking form allows five an hour per email
		holds.push((await book(day(30 + 3 * index), day(32 + 3 * index))).bookingId);
	}
	await wait(2 * DAY_MS); // all six lapse
	// A deposit that arrived after its hold lapsed: still `system:expiry`, with money to refund.
	await patch(holds[0], { amountPaid: 5000 });
	expect((await t.run((ctx) => ctx.db.get(holds[0])))!.cancelledBy).toBe('system:expiry');
	await ask('trip-guest@example.com');
	await settle();
	expect(mail.trips.map(checkInOf)).toEqual([day(30), day(10)].map(shown));
});

it('the cooldown runs from when the email was accepted, not from the request', async () => {
	const mail = stubMail(1);
	const { book, ask, wait, settle, deliveries } = await recovery();
	await book();
	await ask('trip-guest@example.com', { client: 'cooldown-from-sent-0-0000' });
	await settle(); // the first attempt fails
	await wait(60_000); // the retry is accepted a minute after the request
	const [sent] = await deliveries();
	expect(sent).toMatchObject({ state: 'sent', attempts: 2 });
	expect(sent.sentAt! - sent.createdAt).toBeGreaterThanOrEqual(60_000);
	await wait(14 * 60_000 + 30_000); // 15½ minutes after the request, 14½ after the send
	await ask('trip-guest@example.com', { client: 'cooldown-from-sent-1-0000' });
	await settle();
	expect(mail.trips).toHaveLength(1);
	expect(await deliveries()).toHaveLength(1);
	await wait(60_000); // now past 15 minutes from the send
	await ask('trip-guest@example.com', { client: 'cooldown-from-sent-2-0000' });
	await settle();
	expect(mail.trips).toHaveLength(2);
});
