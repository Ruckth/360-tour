// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { omit } from 'convex-helpers';
import type { RegisteredMutation, RegisteredQuery } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import schema from './schema';
import { writeBooking } from './bookings/private/money';
import { markBookingPaid } from './bookings/private/stays';
import { listCustomerValues, refreshNext, writeCustomerValues } from './pos/customerValue';
import { valueFinance, valueSummary } from './pos/private/customerValue';
import { createAppointmentRecord, recordAppointmentChange } from './services/model';
import { classifyReceipt } from './pos/private/orderNet';
import { CLAWBACK_MS, lifecycleFor, marginScore, mergeTiers, nextTier, retentionScore, revenueScore, scoreToday, stayState, tierBasis, tierForSpend, valueScore, valueToday } from './shared/customerValue';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { takePayment } from './testing/takePayment.test-support';

// Convex hides _handler from its public declaration; tests call it with a real local DB to watch its reads.
function handler<A extends Record<string, unknown>, R>(fn: RegisteredQuery<'public', A, R> | RegisteredMutation<'internal', A, R>): (ctx: QueryCtx | MutationCtx, args: A) => R {
	return Reflect.get(fn, '_handler');
}

/** Counts paginate() calls through any query chain built from ctx.db.query: production Convex allows one per function. */
function countPaginate(ctx: QueryCtx) {
	let calls = 0;
	const query = ctx.db.query.bind(ctx.db);
	const wrap = <T extends object>(target: T): T => new Proxy(target, {
		get(object, property, receiver) {
			const value = Reflect.get(object, property, receiver);
			if (typeof value !== 'function') return value;
			return (...args: unknown[]) => {
				if (property === 'paginate') calls++;
				const out = value.apply(object, args);
				return out && typeof out === 'object' && typeof (out as { then?: unknown }).then !== 'function' ? wrap(out) : out;
			};
		},
	});
	vi.spyOn(ctx.db, 'query').mockImplementation(((table: Parameters<typeof query>[0]) => wrap(query(table))) as typeof ctx.db.query);
	return () => calls;
}

const modules = import.meta.glob('./**/*.ts');
/** The resort (UTC+7) date `days` from today. */
const resortDay = (days = 0) => new Date(Date.now() + 7 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const TODAY = resortDay();
const DAY = 86_400_000;
const page = (numItems = 20, cursor: string | null = null) => ({ numItems, cursor });
const NONE = { customerId: null, source: null, review: false };

// Scheduled recomputes stay queued unless a test runs them, so "queued" is observable.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function setup(options: { transactionLimits?: boolean } = {}) {
	const t = convexTest({ schema, modules, ...options });
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'pool-villa', name: 'Pool Villa', tagline: 'Private stay', description: '', pricePerNight: 1000000, currency: 'THB', maxGuests: 4,
		bedrooms: 2, bathrooms: 2, area: 180, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
	await manager.mutation(api.auth.staffAccess.claimInvite, {});
	const create = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
	const refresh = (customerId: Id<'customers'>) => t.mutation(internal.pos.customerValue.refreshOne, { customerId });
	const row = (customerId: Id<'customers'>) => t.run(ctx => ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique());
	const summary = async (customerId: Id<'customers'>, today = TODAY) => valueSummary((await row(customerId))!, today);
	const stay = (ctx: MutationCtx, customerId: Id<'customers'> | undefined, fields: Partial<Doc<'bookings'>> & { checkIn: string; checkOut: string }) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Guest', guestPhone: '0812345678', guests: 2, nights: 2, subtotal: 400000, discountAmount: 0, total: 400000,
		currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0, ...(customerId ? { customerId, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' } } : {}), ...fields,
	});
	/** A real admin booking, staff-linked to `guest`. */
	const book = async (guest: Id<'customers'>, from: number, to: number) => {
		const bookingId = await owner.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'pool-villa', guestName: 'Mia', guestPhone: '+66 81 111 2222', checkIn: resortDay(from), checkOut: resortDay(to), guests: 2, confirmed: true, notifyGuest: false });
		await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId, customerId: guest, expected: NONE });
		return bookingId;
	};
	const settle = async (orderId: Id<'orders'>, extra: Record<string, unknown> = {}) => {
		const view = (await owner.query(api.pos.orders.getOrder, { orderId }))!;
		await takePayment(owner, { orderId, idempotencyKey: `pay:${orderId}`, expectedDue: view.totals.due, expectedRevision: view.order.revision, tenders: [{ method: 'card', amount: view.totals.due }], ...extra });
		return view.totals.due;
	};
	return { t, owner, manager, propertyId, create, refresh, row, summary, stay, book, settle };
}

const receipt = (ctx: MutationCtx, customerId: Id<'customers'> | undefined, fields: Partial<Doc<'orders'>> = {}) =>
	insertFixture(ctx, 'orders', { ...(customerId ? { customerId } : {}), status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: Date.now(), ...fields });
const tender = (ctx: MutationCtx, orderId: Id<'orders'>, amount: number) =>
	ctx.db.insert('orderPayments', { orderId, method: 'cash', amount, idempotencyKey: `${orderId}:cash`, createdBy: 'owner@example.com', createdAt: 1 });
const stayPayment = (ctx: MutationCtx, bookingId: Id<'bookings'>, amount: number, fields: Partial<Doc<'bookingPayments'>> = {}) =>
	ctx.db.insert('bookingPayments', { bookingId, origin: 'online', method: 'card', amount, currency: 'THB', effectiveAt: 1, recordedAt: 1, recordedBy: 'seed', refunded: 0, status: 'recorded', ...fields });
const lineRefund = async (ctx: MutationCtx, orderId: Id<'orders'>, amount: number) => {
	const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'service', name: 'Massage', unitPrice: amount, currency: 'THB', qty: 1, createdAt: 1 });
	await ctx.db.insert('orderRefunds', { orderId, lineId, method: 'cash', amount, currency: 'THB', reason: 'Refund', idempotencyKey: `refund:${orderId}`, createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: 2, businessDate: TODAY });
};
async function service(ctx: MutationCtx) {
	const serviceId = await ctx.db.insert('services', { slug: 'spa', name: 'Spa', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 107000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
	const staffId = await ctx.db.insert('staff', { name: 'Therapist', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
	return { serviceId, staffId };
}
/** A completed visit attributed to `customerId`, paid at the desk (with its payment row) unless `paid` is false. */
async function visit(ctx: MutationCtx, customerId: Id<'customers'>, ids: { serviceId: Id<'services'>; staffId: Id<'staff'> }, paid = true, extra: { refunded?: boolean; costs?: boolean; status?: 'completed' | 'no_show' } = {}) {
	const end = Date.now() - DAY;
	const refunded = extra.refunded ?? false;
	const appointmentId = await insertFixture(ctx, 'appointments', {
		...ids, start: end - 3_600_000, end, blockedUntil: end, guestName: 'Guest', guestPhone: '0800000000', source: 'admin', status: extra.status ?? 'completed',
		paymentStatus: refunded ? 'refunded' : paid ? 'paid' : 'unpaid', price: 107000, currency: 'THB', confirmationCode: `APPT-${customerId}-${paid}-${refunded}`, accessToken: 'test-only', createdAt: 1, reportCustomerId: customerId,
		...(extra.costs === false ? {} : { actualCosts: { staff: 20000, materials: 10000, tools: 0, version: 1 } }),
	});
	if (paid) {
		const paymentId = await ctx.db.insert('appointmentPayments', { appointmentId, amount: 107000, currency: 'THB', method: 'cash', effectiveAt: end, recordedAt: end, recordedBy: 'seed', idempotencyKey: `appt-pay-${appointmentId}`, status: 'recorded', refunded: refunded ? 107000 : 0 });
		if (refunded) await ctx.db.insert('appointmentRefunds', { appointmentId, paymentId, amount: 107000, currency: 'THB', method: 'cash', reason: 'Refund', effectiveAt: end, recordedAt: end, recordedBy: 'seed', idempotencyKey: `appt-refund-${appointmentId}`, netBefore: 107000, netAfter: 0 });
	}
	return appointmentId;
}

describe('value rules', () => {
	it('tiers lifetime spend: Bronze, Silver from ฿25k, Gold from ฿75k, Platinum from ฿200k', () => {
		expect([0, 1, 2_499_999, 2_500_000, 7_499_999, 7_500_000, 20_000_000].map(tierForSpend)).toEqual(['none', 'bronze', 'bronze', 'silver', 'silver', 'gold', 'platinum']);
	});

	it('counts a partly refunded payment in the tier basis at what was paid, and a fully refunded one not at all', () => {
		expect([tierBasis(1000, 1000), tierBasis(1000, 600), tierBasis(1000, 0), tierBasis(1000, -5)]).toEqual([1000, 1000, 0, 0]);
	});

	it('keeps the highest tier reached, except within 30 days of the promotion behind it, never below the tier held before', () => {
		const now = 1_000 * CLAWBACK_MS;
		const gold = nextTier({ tier: 'silver', tierAt: 0 }, 8_000_000, now);
		// The floor keeps its own promotion time.
		expect(gold).toEqual({ tier: 'gold', tierAt: now, tierBefore: 'silver', floorAt: 0 });
		// The basis falls (a void, full refund or correction) within 30 days: back to what it supports, not below Silver.
		expect(nextTier(gold, 0, now + CLAWBACK_MS)).toEqual({ tier: 'silver', tierAt: 0 });
		expect(nextTier({ tier: 'platinum', tierAt: now, tierBefore: 'bronze' }, 8_000_000, now + 1)).toEqual({ tier: 'gold', tierAt: now, tierBefore: 'bronze' });
		// After 30 days the tier stays.
		expect(nextTier(gold, 0, now + CLAWBACK_MS + 1)).toBe(gold);
		expect(nextTier({ tier: 'gold' }, 0, now)).toEqual({ tier: 'gold' });
	});

	it('buckets lifecycle by days since the last stay or paid visit: Active to 180, Drifting to 365, Lapsed to 730, then Lost', () => {
		const at = (days: number) => lifecycleFor(resortDay(-days), false, TODAY);
		expect([0, 180, 181, 365, 366, 730, 731].map(at)).toEqual(['active', 'active', 'drifting', 'drifting', 'lapsed', 'lapsed', 'lost']);
		expect(lifecycleFor(undefined, true, TODAY)).toBe('new');
		expect(lifecycleFor(resortDay(-900), true, TODAY)).toBe('active');
	});

	it('reads a stay from recorded attendance first, then its dates; a checked-in stay stays in house past its check-out', () => {
		const stay = (checkIn: number, checkOut: number, extra: Partial<Parameters<typeof stayState>[0]> = {}) => stayState({ status: 'confirmed', checkIn: resortDay(checkIn), checkOut: resortDay(checkOut), ...extra }, TODAY);
		expect(stay(-3, -1)).toBe('completed');
		expect(stay(-2, 0)).toBe('in_house');
		expect(stay(0, 2)).toBe('arriving');
		expect(stay(1, 3)).toBe('upcoming');
		expect(stay(1, 3, { stayStatus: 'checked_in' })).toBe('in_house');
		expect(stay(-5, -2, { stayStatus: 'checked_in' })).toBe('in_house');
		expect(stay(-2, 1, { stayStatus: 'checked_out' })).toBe('completed');
		expect(stay(-3, -1, { status: 'cancelled' })).toBe('ignored');
		expect(stay(1, 3, { status: 'pending' })).toBe('ignored');
	});

	it('works lifecycle, stay status and the score out for the day they are read, so none of it goes stale', () => {
		const facts = { stays: 1, lastStay: resortDay(-170), visitDays: 0, spend: 3_000_000, checkedIn: false, coveredRevenue: 0, serviceCost: 0, heldIn: resortDay(20), heldOut: resortDay(22) };
		expect(valueToday(facts, TODAY)).toMatchObject({ stayStatus: 'upcoming', stayDate: resortDay(20), lifecycle: 'active', stays: 1 });
		expect(valueToday(facts, resortDay(21))).toMatchObject({ stayStatus: 'in_house', stayDate: resortDay(22) });
		// The held stay ended since the row was computed: it counts as completed, and a year later the guest is Lapsed.
		expect(valueToday(facts, resortDay(30))).toMatchObject({ stayStatus: 'none', stays: 2, lastStay: resortDay(22), lifecycle: 'active' });
		expect(valueToday(facts, resortDay(400))).toMatchObject({ lifecycle: 'lapsed' });
		const idle = { ...facts, heldIn: undefined, heldOut: undefined };
		expect([valueToday(idle, resortDay(10)).lifecycle, valueToday(idle, resortDay(11)).lifecycle]).toEqual(['active', 'drifting']);
		expect(scoreToday(idle, resortDay(250)).score!).toBeLessThan(scoreToday(idle, TODAY).score!);
	});

	it('scores 0–100 with fixed anchors and re-weights over the components that have data', () => {
		expect([0, 30_000_000, 90_000_000].map(revenueScore)).toEqual([0, 100, 100]);
		expect([2_000, 8_000].map(marginScore)).toEqual([0, 100]);
		expect(retentionScore({ daysSinceVisit: null, booked: false, stays: 0, visitDays: 0 })).toBe(0);
		expect(retentionScore({ daysSinceVisit: 10, booked: true, stays: 4, visitDays: 0 })).toBe(100);
		expect(valueScore({ spend: 0, stays: 0, booked: false, revenue: 0, retention: 0, marginCoverageBps: 0 })).toBeUndefined();
		// No margin: Revenue 35 and Retention 30 only.
		expect(valueScore({ spend: 1, stays: 0, booked: false, revenue: 100, retention: 0, marginCoverageBps: 0 })).toBe(Math.round(3500 / 65));
		// Margin counts in proportion to the revenue it covers.
		expect(valueScore({ spend: 1, stays: 0, booked: false, revenue: 0, retention: 0, margin: 100, marginCoverageBps: 5_000 })).toBe(Math.round(1000 / 75));
	});
});

describe('credit rules', () => {
	it('credits the payer with their receipt and its stay share, and the guest with money that has no payer, each payment once', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const payer = await create('Payer');
		const guest = await create('Guest');
		await t.run(async ctx => {
			const bookingId = await stay(ctx, guest, { checkIn: resortDay(-10), checkOut: resortDay(-8) });
			// ฿1,000 paid online: the guest's.
			await stayPayment(ctx, bookingId, 100000);
			// A receipt the payer settled: ฿2,000 of stay and ฿500 of spa, all the payer's.
			const paid = await receipt(ctx, payer, { bookingId });
			await tender(ctx, paid, 250000);
			await stayPayment(ctx, bookingId, 200000, { origin: 'pos', method: 'order', orderId: paid });
			// A receipt with no payer for this one stay: ฿1,000 of stay (฿300 refunded) and ฿300 of minibar, the guest's.
			const walkIn = await receipt(ctx, undefined);
			await tender(ctx, walkIn, 130000);
			await stayPayment(ctx, bookingId, 100000, { origin: 'pos', method: 'order', orderId: walkIn, refunded: 30000 });
		});
		await refresh(payer);
		await refresh(guest);
		expect(await row(payer)).toMatchObject({ spend: 250000, basis: 250000, stays: 0, stale: false });
		// 1,000 online + 700 stay share net of its refund + 300 minibar; the partly refunded stay share counts in full in the basis.
		expect(await row(guest)).toMatchObject({ spend: 200000, basis: 230000, stays: 1, lastStay: resortDay(-8), stale: false });
	});

	it('finds a payerless receipt\'s stay through its room payment when the booking kept its own empty draft', async () => {
		const { t, owner, create, refresh, row, book, settle } = await setup();
		const guest = await create('Guest');
		const bookingId = await book(guest, 3, 5);
		const { serviceId } = await t.run(ctx => service(ctx));
		// The empty order made with the booking stays the booking's own, so the sale that charges the room gets no bookingId.
		await t.run(ctx => insertFixture(ctx, 'orders', { status: 'draft', bookingId, currency: 'THB', itemCount: 0, total: 0, due: 0, hasItems: false, revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 }));
		const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
		await owner.mutation(api.pos.commands.attach.attach, { orderId, bookingId });
		const paid = await settle(orderId);
		expect((await t.run(ctx => ctx.db.get(orderId)))!.bookingId).toBeUndefined();
		await refresh(guest);
		// The room and the spa: the receipt paid this one stay, so its remainder is the guest's too.
		expect(await row(guest)).toMatchObject({ spend: paid, visitDays: 1 });
	});

	it('leaves a payerless receipt\'s remainder unattributed when it paid several stays, each stay share to its own guest', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const [first, second] = await Promise.all(['First', 'Second'].map(create));
		await t.run(async ctx => {
			const a = await stay(ctx, first, { checkIn: resortDay(-10), checkOut: resortDay(-8) });
			const b = await stay(ctx, second, { checkIn: resortDay(-10), checkOut: resortDay(-8) });
			const shared = await receipt(ctx, undefined);
			await tender(ctx, shared, 300000);
			await stayPayment(ctx, a, 100000, { origin: 'pos', method: 'order', orderId: shared });
			await stayPayment(ctx, b, 100000, { origin: 'pos', method: 'order', orderId: shared });
		});
		await refresh(first);
		await refresh(second);
		expect([(await row(first))?.spend, (await row(second))?.spend]).toEqual([100000, 100000]);
	});

	it('moves a stay receipt to its new payer when the payer is corrected, queueing the guest too, and never counts the stay as the payer\'s visit', async () => {
		const { owner, create, refresh, row, summary, book, settle } = await setup();
		const guest = await create('Guest');
		const payer = await create('Payer');
		const bookingId = await book(guest, 3, 5);
		const { orderId } = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
		const paid = await settle(orderId as Id<'orders'>);
		await refresh(guest);
		await refresh(payer);
		expect((await row(guest))?.spend).toBe(paid);
		await owner.mutation(api.pos.commands.amendOrderPayment.amendOrderPayment, { orderId: orderId as Id<'orders'>, reason: 'Paid by the organizer', expectedCorrectionRevision: 0, idempotencyKey: 'amend-payer-01', customer: { customerId: payer, expectedCustomerRevision: 0 } });
		expect([(await row(guest))?.stale, (await row(payer))?.stale]).toEqual([true, true]);
		await refresh(guest);
		await refresh(payer);
		expect([(await row(guest))?.spend, (await row(payer))?.spend]).toEqual([0, paid]);
		// Room money is the guest's stay, not the payer's visit: the payer stays New with no visit days.
		expect(await row(payer)).toMatchObject({ visitDays: 0, stays: 0 });
		expect((await summary(payer)).lifecycle).toBe('new');
		expect((await summary(guest)).stayStatus).toBe('upcoming');
	});

	it('counts auto-linked stays, direct service payments and margin from recognized revenue only (an unpaid visit adds nothing)', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const guest = await create('Guest');
		await t.run(async ctx => {
			const bookingId = await stay(ctx, undefined, { checkIn: resortDay(-30), checkOut: resortDay(-28), customerId: guest, customerLink: { source: 'auto', at: 1, by: 'system' } });
			await stayPayment(ctx, bookingId, 400000);
			const ids = await service(ctx);
			await visit(ctx, guest, ids);
			await visit(ctx, guest, ids, false);
		});
		await refresh(guest);
		// ฿1,070 before 7% VAT is ฿1,000 earned against ฿300 of cost: 70% margin. The unpaid visit adds neither revenue nor cost.
		expect(await row(guest)).toMatchObject({ spend: 507000, stays: 1, autoStays: 1, serviceRevenue: 100000, coveredRevenue: 100000, serviceCost: 30000, visitDays: 1 });
		expect(valueFinance((await row(guest))!, TODAY)).toMatchObject({ marginBps: 7000 });
	});

	it('moves a stay\'s value with its link, queueing both customers', async () => {
		const { t, owner, create, refresh, row, stay } = await setup();
		const first = await create('First');
		const second = await create('Second');
		const bookingId = await t.run(async ctx => {
			const id = await stay(ctx, first, { checkIn: resortDay(-5), checkOut: resortDay(-3) });
			await stayPayment(ctx, id, 50000);
			return id;
		});
		await refresh(first);
		await refresh(second);
		expect(await row(first)).toMatchObject({ spend: 50000, stale: false });
		await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId, customerId: second, expected: { customerId: first, source: 'staff', review: false } });
		expect([(await row(first))?.stale, (await row(second))?.stale]).toEqual([true, true]);
		await refresh(first);
		await refresh(second);
		expect([(await row(first))?.spend, (await row(second))?.spend]).toEqual([0, 50000]);
	});

	it('on merge removes the merged customer\'s row, keeps its earned tier on the kept customer and adds its receipts', async () => {
		const { t, owner, create, refresh, row } = await setup();
		const source = await create('Dup');
		const kept = await create('Kept');
		await t.run(async ctx => {
			await tender(ctx, await receipt(ctx, source), 8_000_000);
			await tender(ctx, await receipt(ctx, kept), 1_000_000);
		});
		await refresh(source);
		await refresh(kept);
		expect([(await row(source))?.tier, (await row(kept))?.tier]).toEqual(['gold', 'bronze']);
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-01' });
		expect(await row(source)).toBeNull();
		expect(await row(kept)).toMatchObject({ tier: 'gold', vip: true, stale: true });
		await refresh(kept);
		expect(await row(kept)).toMatchObject({ spend: 9_000_000, tier: 'gold', stale: false });
		// A recompute of the merged customer adds nothing back.
		await refresh(source);
		expect(await row(source)).toBeNull();
	});

	it('follows a merge chain: after A into B and B into C, C still counts A\'s visits and payments', async () => {
		const { t, owner, create, refresh, row } = await setup();
		const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(create));
		await t.run(async ctx => { await visit(ctx, a, await service(ctx)); });
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: a, destinationId: b, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-ab' });
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: b, destinationId: c, sourceRevision: 1, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-bc' });
		await refresh(c);
		expect(await row(c)).toMatchObject({ spend: 107000, serviceRevenue: 100000, visitDays: 1 });
	});
});

describe('earned tier on recompute', () => {
	it('keeps the tier through a partial refund, and through a void after 30 days; a void within 30 days takes it back', async () => {
		const { t, create, refresh, row } = await setup();
		const [loyal, quick, partly] = await Promise.all(['Loyal', 'Quick', 'Partly'].map(create));
		const orders = await t.run(async ctx => {
			const ids = [];
			for (const customerId of [loyal, quick, partly]) {
				const id = await receipt(ctx, customerId);
				await tender(ctx, id, 8_000_000);
				ids.push(id);
			}
			return ids;
		});
		for (const id of [loyal, quick, partly]) await refresh(id);
		await t.run(async ctx => {
			const earned = (await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', loyal)).unique())!;
			await ctx.db.patch(earned._id, { tierAt: Date.now() - CLAWBACK_MS - 1 });
			for (const id of orders.slice(0, 2)) await ctx.db.patch(id, { status: 'void', voidUnreceived: true });
			await lineRefund(ctx, orders[2], 1_000_000);
		});
		for (const id of [loyal, quick, partly]) await refresh(id);
		expect(await row(loyal)).toMatchObject({ spend: 0, tier: 'gold', vip: true });
		expect(await row(quick)).toMatchObject({ spend: 0, basis: 0, tier: 'none', vip: false });
		expect(await row(partly)).toMatchObject({ spend: 7_000_000, basis: 8_000_000, tier: 'gold' });
	});
});

describe('stays and lifecycle', () => {
	it('holds the stay in house or next, keeps an overdue checked-in guest in house, and refreshes the day after a held stay ends', async () => {
		const { t, create, refresh, row, summary, stay } = await setup();
		const people = await Promise.all(['In house', 'Arriving', 'Overdue', 'Drifting', 'Lapsed', 'Lost', 'Cancelled'].map(create));
		await t.run(async ctx => {
			await stay(ctx, people[0], { checkIn: resortDay(-1), checkOut: resortDay(2) });
			await stay(ctx, people[1], { checkIn: TODAY, checkOut: resortDay(2) });
			await stay(ctx, people[2], { checkIn: resortDay(-5), checkOut: resortDay(-2), stayStatus: 'checked_in' });
			await stay(ctx, people[3], { checkIn: resortDay(-202), checkOut: resortDay(-200) });
			await stay(ctx, people[4], { checkIn: resortDay(-402), checkOut: resortDay(-400) });
			await stay(ctx, people[5], { checkIn: resortDay(-802), checkOut: resortDay(-800) });
			await stay(ctx, people[6], { checkIn: resortDay(-10), checkOut: resortDay(-8), status: 'cancelled' });
		});
		for (const id of people) await refresh(id);
		const today = await Promise.all(people.map(id => summary(id)));
		expect(today.map(s => [s.stayStatus, s.stayDate, s.lifecycle, s.stays])).toEqual([
			['in_house', resortDay(2), 'new', 0],
			['arriving', TODAY, 'new', 0],
			['in_house', resortDay(-2), 'new', 0],
			['none', null, 'drifting', 1],
			['none', null, 'lapsed', 1],
			['none', null, 'lost', 1],
			['none', null, 'new', 0],
		]);
		const rows = await Promise.all(people.map(row));
		// The arriving guest's next check-in moves on the day after it, before that stay ends.
		expect(rows.map(r => r?.refreshOn)).toEqual([resortDay(3), resortDay(1), undefined, undefined, undefined, undefined, undefined]);
		// Without a recompute, the in-house guest's stay counts once it ends, and Drifting turns Lapsed after 366 days.
		expect(await summary(people[0], resortDay(5))).toMatchObject({ stayStatus: 'none', stays: 1, lastStay: resortDay(2), lifecycle: 'active' });
		expect((await summary(people[3], resortDay(166))).lifecycle).toBe('lapsed');
	});
});

describe('queueing a recompute', () => {
	async function queued() {
		const s = await setup();
		const customerId = await s.create('Guest');
		await s.refresh(customerId);
		const clear = async () => {
			await s.refresh(customerId);
			expect((await s.row(customerId))?.stale).toBe(false);
		};
		const stale = async () => (await s.row(customerId))?.stale;
		return { ...s, customerId, clear, stale };
	}

	it('queues the guest on booking payments, status changes and check-in, but not on a change it doesn\'t read', async () => {
		const { t, owner, customerId, clear, stale, stay } = await queued();
		const bookingId = await t.run(ctx => stay(ctx, customerId, { checkIn: TODAY, checkOut: resortDay(2), paymentStatus: 'pending' }));
		await t.run(async ctx => { await markBookingPaid(ctx, bookingId, 'manual', { actor: 'owner@example.com', method: 'cash' }); });
		expect(await stale()).toBe(true);
		await clear();
		// Refund evidence linked without a money change, as the Stripe link does.
		await t.run(async ctx => { await writeBooking(ctx, (await ctx.db.get(bookingId))!, {}, { actor: 'owner@example.com', kind: 'stripe_refund_linked' }); });
		expect(await stale()).toBe(false);
		await t.run(async ctx => { await writeBooking(ctx, (await ctx.db.get(bookingId))!, { status: 'cancelled' }, { actor: 'owner@example.com', kind: 'cancelled' }); });
		expect(await stale()).toBe(true);
		await clear();
		await t.run(async ctx => { await writeBooking(ctx, (await ctx.db.get(bookingId))!, { status: 'confirmed' }, { actor: 'owner@example.com', kind: 'reopened' }); });
		await clear();
		const booking = await t.run(async ctx => (await ctx.db.get(bookingId))!);
		await owner.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId, expectedRevision: booking.revision ?? 0, status: 'checked_in' });
		expect(await stale()).toBe(true);
	});

	it('queues the payer on settle, refund and void, and schedules one recompute per change', async () => {
		const { t, owner, customerId, clear, stale } = await queued();
		const { serviceId } = await t.run(ctx => service(ctx));
		const { orderId, lineId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
		await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
		const view = async () => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
		const current = await view();
		const scheduled = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name.includes('customerValue') && job.state.kind === 'pending').length);
		const before = await scheduled();
		await takePayment(owner, { orderId, idempotencyKey: `pay:${orderId}`, expectedDue: current.totals.due, expectedRevision: current.order.revision, expectedCustomerRevision: 0, tenders: [{ method: 'cash', amount: current.totals.due }] });
		expect(await stale()).toBe(true);
		expect(await scheduled()).toBe(before + 1);
		await clear();
		expect((await t.run(ctx => ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique()))?.spend).toBe(107000);
		await owner.mutation(api.pos.commands.refundLine.refundLine, { orderId, lineId, amount: 25000, idempotencyKey: 'refund-attempt-1', currency: 'THB', method: 'cash', reason: 'Shorter service' });
		expect(await stale()).toBe(true);
		await clear();
		const other = await (async () => {
			const sale = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
			await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: sale.orderId, customerId });
			const due = (await owner.query(api.pos.orders.getOrder, { orderId: sale.orderId }))!;
			await takePayment(owner, { orderId: sale.orderId, idempotencyKey: `pay:${sale.orderId}`, expectedDue: due.totals.due, expectedRevision: due.order.revision, expectedCustomerRevision: 0, tenders: [{ method: 'cash', amount: due.totals.due }] });
			return sale.orderId;
		})();
		await clear();
		await owner.mutation(api.pos.commands.voidOrder.voidOrder, { orderId: other, reason: 'Wrong guest' });
		expect(await stale()).toBe(true);
	});

	it('queues the guest a visit is booked for: they are not away any more', async () => {
		const { t, customerId, stale } = await queued();
		await t.run(async ctx => {
			const { serviceId, staffId } = await service(ctx);
			await ctx.db.patch(serviceId, { staffIds: [staffId] });
			await ctx.db.patch(staffId, { workingHours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, start: '00:00', end: '24:00' })) });
			expect(await createAppointmentRecord(ctx, { serviceId, staffId, start: Date.parse(`${resortDay(7)}T05:00:00Z`), attendeeId: customerId, guestName: 'Guest', guestPhone: '+66810000000', source: 'web' })).toMatchObject({ appointmentId: expect.any(String) });
		});
		expect(await stale()).toBe(true);
	});

	it('queues on archive and restore, and the row leaves the value views at once', async () => {
		const { owner, customerId, clear, stale, row } = await queued();
		await clear();
		await owner.mutation(api.pos.customers.setCustomerArchived, { customerId, archived: true, expectedRevision: 0 });
		expect(await row(customerId)).toMatchObject({ stale: true, active: false });
		expect(await stale()).toBe(true);
	});
});

describe('access', () => {
	it('is company-wide only; finance fields go only to finance, and the VIP view needs finance', async () => {
		const { owner, manager, create, refresh } = await setup();
		const customerId = await create('Guest');
		expect(await owner.query(api.pos.customerValue.customerValue, { customerId, today: TODAY })).toMatchObject({ counted: false, finance: null });
		await refresh(customerId);
		const value = await owner.query(api.pos.customerValue.customerValue, { customerId, today: TODAY });
		expect(value).toMatchObject({ counted: true, tier: 'none', lifecycle: 'new', updating: false, finance: expect.objectContaining({ vip: false, score: null }) });
		await expect(manager.query(api.pos.customerValue.customerValue, { customerId, today: TODAY })).rejects.toThrow('company-wide');
		await expect(manager.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: page() })).rejects.toThrow('company-wide');
		await expect(manager.query(api.bookings.guestLinks.todayCustomerLinks, { bookingIds: [] })).rejects.toThrow('company-wide');
	});

	it('keeps every finance field out of the summary everyone with access gets', async () => {
		const { t, create, refresh, row } = await setup();
		const customerId = await create('Guest');
		await t.run(async ctx => { await tender(ctx, await receipt(ctx, customerId), 8_000_000); });
		await refresh(customerId);
		const stored = (await row(customerId))!;
		const summary = valueSummary(stored, TODAY);
		for (const key of Object.keys(valueFinance(stored, TODAY))) expect(summary).not.toHaveProperty(key);
		expect(summary).toMatchObject({ tier: 'gold', spend: 8_000_000 });
	});

	it('gives the booking card and Today links the tier only', async () => {
		const { t, owner, create, refresh, stay } = await setup();
		const customerId = await create('Guest');
		await t.run(async ctx => { await tender(ctx, await receipt(ctx, customerId), 2_500_000); });
		await refresh(customerId);
		const bookingId = await t.run(ctx => stay(ctx, customerId, { checkIn: TODAY, checkOut: resortDay(2) }));
		const card = await owner.query(api.bookings.guestLinks.bookingCustomer, { bookingId });
		expect(card?.customer).toMatchObject({ _id: customerId, tier: 'silver' });
		expect(await owner.query(api.bookings.guestLinks.todayCustomerLinks, { bookingIds: [bookingId] })).toEqual([{ bookingId, customerId, tier: 'silver' }]);
		expect(JSON.stringify(card)).not.toMatch(/vip|score|spend/i);
	});
});

describe('directory views', () => {
	it('serves each view and sort from its own index compared with today, one paginate per call, in index order', async () => {
		const { t, owner, create, refresh, stay } = await setup();
		const [low, high, staying, overdue, arriving] = await Promise.all(['Low', 'High', 'Staying', 'Overdue', 'Arriving'].map(create));
		await t.run(async ctx => {
			// Its receipt is old too, so its last visit is the stay 400 days ago.
			await tender(ctx, await receipt(ctx, low, { paidAt: Date.now() - 500 * DAY }), 100000);
			await tender(ctx, await receipt(ctx, high), 9_000_000);
			await stay(ctx, low, { checkIn: resortDay(-402), checkOut: resortDay(-400) });
			await stay(ctx, high, { checkIn: resortDay(-12), checkOut: resortDay(-10) });
			await stay(ctx, high, { checkIn: resortDay(30), checkOut: resortDay(32) });
			await stay(ctx, staying, { checkIn: resortDay(-1), checkOut: resortDay(1) });
			await stay(ctx, overdue, { checkIn: resortDay(-5), checkOut: resortDay(-2), stayStatus: 'checked_in' });
			await stay(ctx, arriving, { checkIn: TODAY, checkOut: resortDay(3) });
		});
		for (const id of [low, high, staying, overdue, arriving]) await refresh(id);
		const ids = async (view: 'inHouse' | 'arriving' | 'lapsed' | 'vip' | 'byLastStay' | 'bySpend', today = TODAY) => owner.run(async ctx => {
			const calls = countPaginate(ctx);
			const result = await handler(listCustomerValues)(ctx, { view, today, paginationOpts: page() });
			vi.restoreAllMocks();
			expect(calls()).toBe(1);
			return result.page.map(r => r._id);
		});
		expect((await ids('bySpend')).slice(0, 2)).toEqual([high, low]);
		// No completed stay sorts last.
		expect((await ids('byLastStay')).slice(0, 2)).toEqual([high, low]);
		// An overdue guest still checked in stays in house; a booked future stay doesn't count.
		expect(await ids('inHouse')).toEqual([staying, overdue]);
		expect(await ids('arriving')).toEqual([arriving]);
		expect(await ids('lapsed')).toEqual([low]);
		expect(await ids('vip')).toEqual([high]);
		// Read later, without a recompute: the stay has ended, High has arrived.
		expect(await ids('inHouse', resortDay(31))).toEqual([high, overdue]);
		expect(await ids('arriving', resortDay(30))).toEqual([high]);
		// Pages are fixed and manual: the next page starts at the cursor.
		const first = await owner.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: page(2) });
		const next = await owner.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: page(2, first.continueCursor) });
		expect([...first.page, ...next.page].map(r => r._id).slice(0, 2)).toEqual([high, low]);
		expect(first.page[0].value).toMatchObject({ tier: 'gold', vip: true });
	});
});

describe('nightly refresh and the operator job', () => {
	/** One chain step: claims a row (no paginate); its recompute is scheduled separately. */
	const step = (t: ReturnType<typeof convexTest>, args: { rolling?: number; before?: number; after?: number }) => t.run(async ctx => {
		const calls = countPaginate(ctx);
		const result = await handler(refreshNext)(ctx, args);
		vi.restoreAllMocks();
		expect(calls()).toBe(0);
		return result;
	});

	it('queues every customer in batches with one paginate each, then claims one customer per step until none are due', async () => {
		const { t, create, refresh, row } = await setup();
		const ids = await Promise.all(['A', 'B', 'C'].map(create));
		// As before the job: no rows yet.
		await t.run(async ctx => { for (const r of await ctx.db.query('customerMetrics').collect()) await ctx.db.delete(r._id); });
		const job = await t.run(async ctx => {
			const calls = countPaginate(ctx);
			const result = await handler(writeCustomerValues)(ctx, { cursor: null });
			vi.restoreAllMocks();
			return { calls: calls(), result };
		});
		expect(job).toMatchObject({ calls: 1, result: { queued: 3, isDone: true } });
		expect((await Promise.all(ids.map(row))).map(r => r?.stale)).toEqual([true, true, true]);
		for (let i = 0; i < 3; i++) {
			const { refreshed, customerId } = await step(t, {});
			expect(refreshed).toBe(true);
			expect((await Promise.all(ids.map(row))).filter(r => r?.stale).length).toBe(2 - i);
			await refresh(customerId!);
		}
		expect((await step(t, {})).refreshed).toBe(false);
		// A row whose stays moved on by date is claimed too; its recompute sets its real next date.
		await t.run(async ctx => {
			const due = (await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', ids[0])).unique())!;
			await ctx.db.patch(due._id, { refreshOn: TODAY });
		});
		expect(await step(t, {})).toMatchObject({ refreshed: true, customerId: ids[0] });
		await refresh(ids[0]);
		expect((await row(ids[0]))?.refreshOn).toBeUndefined();
	});

	it('moves past a row whose recompute aborts: the claim and the recompute are separate transactions', async () => {
		const { t, create, row } = await setup();
		const [stuck, next] = await Promise.all(['Stuck', 'Next'].map(create));
		// Both queued. The first claim schedules the recompute and the next step, and marks the row attempted.
		const first = await step(t, {});
		expect(first.customerId).toBe(stuck);
		expect(await row(stuck)).toMatchObject({ stale: false, refreshOn: resortDay(1) });
		const scheduled = await t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending').map(job => job.name));
		expect(scheduled).toEqual(expect.arrayContaining([expect.stringContaining('refreshOne'), expect.stringContaining('refreshNext')]));
		// Its recompute never commits (convex-test can't hit the execution time limit, so it simply isn't run):
		// the chain still goes on to the next row, and the stuck one is tried again tomorrow.
		expect((await step(t, {})).customerId).toBe(next);
		expect((await step(t, {})).refreshed).toBe(false);
	});

	it('also recomputes the least recently computed rows nightly, at most the rolling count, each once', async () => {
		const { t, create, refresh, row } = await setup();
		const ids = await Promise.all(['A', 'B', 'C'].map(create));
		for (const id of ids) await refresh(id);
		await t.run(async ctx => {
			for (const [i, id] of ids.entries()) {
				const r = (await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', id)).unique())!;
				await ctx.db.patch(r._id, { computedAt: 1000 + i });
			}
		});
		const before = Date.now();
		// Each step passes on the computed time of the row it tried (`after`), as the chain does.
		const claim = async (args: { rolling: number; after?: number }) => {
			const result = await step(t, { ...args, before });
			if (result.customerId) await refresh(result.customerId);
			return result.refreshed;
		};
		expect(await claim({ rolling: 2 })).toBe(true);
		expect(await claim({ rolling: 1, after: 1000 })).toBe(true);
		expect(await claim({ rolling: 0, after: 1001 })).toBe(false);
		// The two oldest were recomputed; the third waits for another night.
		expect((await Promise.all(ids.map(row))).map(r => (r?.computedAt ?? 0) >= before)).toEqual([true, true, false]);
		// With rolling left, rows computed during this run aren't picked again.
		expect(await claim({ rolling: 5, after: 1001 })).toBe(true);
		expect(await claim({ rolling: 4, after: 1002 })).toBe(false);
	});
});

describe('read budget', { timeout: 120_000 }, () => {
	it('stops a heavy recompute within Convex transaction limits and marks it partial', async () => {
		const { t, create, refresh, row, propertyId } = await setup({ transactionLimits: true });
		const customerId = await create('Heavy');
		// 100 stays, each paid by 20 receipts with no payer (no single range over its cap): far more reads than one recompute may make.
		for (let batch = 0; batch < 100; batch += 5) {
			await t.run(async ctx => {
				for (let i = batch; i < batch + 5; i++) {
					const bookingId = await insertFixture(ctx, 'bookings', {
						propertyId, guestName: 'Guest', guestPhone: '0812345678', checkIn: resortDay(-400 + i * 3), checkOut: resortDay(-399 + i * 3), guests: 2, nights: 1, subtotal: 2000, discountAmount: 0, total: 2000,
						currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0, customerId, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' },
					});
					for (let p = 0; p < 20; p++) {
						const orderId = await receipt(ctx, undefined, { total: 100 });
						await stayPayment(ctx, bookingId, 100, { origin: 'pos', method: 'order', orderId });
					}
				}
			});
		}
		await refresh(customerId);
		expect(await row(customerId)).toMatchObject({ partial: true, stale: false });
	});
});

describe('audit round 2', () => {
	it('never lowers the tier on a partial recompute, even within 30 days of the promotion', async () => {
		const { t, create, refresh, row } = await setup();
		const customerId = await create('Regular');
		await t.run(async ctx => { await tender(ctx, await receipt(ctx, customerId), 8_000_000); });
		await refresh(customerId);
		expect((await row(customerId))?.tier).toBe('gold');
		// 100 newer receipts push the big one past the read cap, so this recompute sees only part of the basis.
		await t.run(async ctx => { for (let i = 0; i < 100; i++) await tender(ctx, await receipt(ctx, customerId), 100); });
		await refresh(customerId);
		expect(await row(customerId)).toMatchObject({ partial: true, basis: 10_000, tier: 'gold' });
	});

	it('counts every share of a receipt still partly paid at gross: refunded extras don\'t lower the stay share\'s basis', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const [payer, guest] = await Promise.all(['Payer', 'Guest'].map(create));
		await t.run(async ctx => {
			// The payer's ฿80k receipt: ฿70k of stay, ฿10k of extras refunded in full.
			const paid = await receipt(ctx, payer);
			await tender(ctx, paid, 8_000_000);
			await stayPayment(ctx, await stay(ctx, undefined, { checkIn: resortDay(-10), checkOut: resortDay(-8) }), 7_000_000, { origin: 'pos', method: 'order', orderId: paid });
			await lineRefund(ctx, paid, 1_000_000);
			// The same receipt with no payer, for the guest's one stay.
			const walkIn = await receipt(ctx, undefined);
			await tender(ctx, walkIn, 8_000_000);
			await stayPayment(ctx, await stay(ctx, guest, { checkIn: resortDay(-10), checkOut: resortDay(-8) }), 7_000_000, { origin: 'pos', method: 'order', orderId: walkIn });
			await lineRefund(ctx, walkIn, 1_000_000);
		});
		await refresh(payer);
		await refresh(guest);
		expect(await row(payer)).toMatchObject({ spend: 7_000_000, basis: 8_000_000, tier: 'gold' });
		expect(await row(guest)).toMatchObject({ spend: 7_000_000, basis: 8_000_000, tier: 'gold' });
	});

	it('raises the floor when a revertible higher tier merges in: a clawback stops at the kept customer\'s own tier', async () => {
		const now = 1_000 * CLAWBACK_MS;
		const merged = mergeTiers({ tier: 'gold' }, { tier: 'platinum', tierAt: now, tierBefore: 'bronze' });
		expect(merged).toEqual({ tier: 'platinum', tierAt: now, tierBefore: 'gold' });
		expect(nextTier(merged, 0, now + 1)).toEqual({ tier: 'gold' });
		expect(mergeTiers({ tier: 'gold' }, { tier: 'silver' })).toEqual({ tier: 'gold' });
		const { t, owner, create, refresh, row } = await setup();
		const [source, kept] = await Promise.all(['Dup', 'Kept'].map(create));
		await t.run(async ctx => {
			await tender(ctx, await receipt(ctx, source), 20_000_000);
			await tender(ctx, await receipt(ctx, kept), 8_000_000);
		});
		await refresh(source);
		await refresh(kept);
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-floor' });
		expect(await row(kept)).toMatchObject({ tier: 'platinum', tierBefore: 'gold' });
	});

	it('counts a receipt as the payer\'s visit only with a paid line that isn\'t a room', async () => {
		const { t, create, refresh, row, propertyId } = await setup();
		const [roomOnly, withSpa] = await Promise.all(['Room only', 'With spa'].map(create));
		await t.run(async ctx => {
			for (const [customerId, spa] of [[roomOnly, false], [withSpa, true]] as const) {
				const orderId = await receipt(ctx, customerId);
				await tender(ctx, orderId, spa ? 105000 : 100000);
				await insertFixture(ctx, 'orderLines', { orderId, kind: 'room', propertyId, name: 'Pool Villa', unitPrice: 100000, currency: 'THB', qty: 1, createdAt: 1 });
				if (spa) await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Massage oil', unitPrice: 5000, currency: 'THB', qty: 1, createdAt: 1 });
			}
		});
		await refresh(roomOnly);
		await refresh(withSpa);
		expect([(await row(roomOnly))?.visitDays, (await row(withSpa))?.visitDays]).toEqual([0, 1]);
	});

	it('lists a same-day villa transfer under Arriving as well as In house', async () => {
		const { t, owner, create, refresh, summary, stay } = await setup();
		const guest = await create('Mover');
		await t.run(async ctx => {
			await stay(ctx, guest, { checkIn: resortDay(-2), checkOut: TODAY });
			await stay(ctx, guest, { checkIn: TODAY, checkOut: resortDay(3) });
		});
		await refresh(guest);
		const view = (name: 'arriving' | 'inHouse') => owner.query(api.pos.customerValue.listCustomerValues, { view: name, today: TODAY, paginationOpts: page() }).then(r => r.page.map(p => p._id));
		expect(await view('arriving')).toEqual([guest]);
		expect(await view('inHouse')).toEqual([guest]);
		// Departing today comes first in the label.
		expect(await summary(guest)).toMatchObject({ stayStatus: 'in_house', stayDate: TODAY });
	});

	it('keeps a fully refunded delivered visit\'s cost in margin, and finds the cost schedule in force that day past 20 newer ones', async () => {
		const { t, create, refresh, row } = await setup();
		const [refunded, scheduled] = await Promise.all(['Refunded', 'Scheduled'].map(create));
		await t.run(async ctx => {
			const ids = await service(ctx);
			await visit(ctx, refunded, ids, true, { refunded: true });
			await visit(ctx, scheduled, ids, true, { costs: false });
			await ctx.db.insert('serviceCostSchedules', { serviceId: ids.serviceId, from: '2000-01-01', staff: 25000, materials: 5000, tools: 0, actor: 'seed', recordedAt: 1 });
			for (let i = 1; i <= 25; i++) await ctx.db.insert('serviceCostSchedules', { serviceId: ids.serviceId, from: resortDay(i), staff: 99000, materials: 0, tools: 0, actor: 'seed', recordedAt: 1 });
		});
		await refresh(refunded);
		await refresh(scheduled);
		expect(await row(refunded)).toMatchObject({ spend: 0, serviceRevenue: 0, coveredRevenue: 0, serviceCost: 30000, visitDays: 0 });
		expect(await row(scheduled)).toMatchObject({ serviceRevenue: 100000, coveredRevenue: 100000, serviceCost: 30000 });
	});

	it('refuses a date that isn\'t on the calendar, and never marks a stay with no next day due', async () => {
		const { t, owner, create, refresh, row, stay } = await setup();
		const customerId = await create('Guest');
		await expect(owner.query(api.pos.customerValue.customerValue, { customerId, today: '2026-13-01' })).rejects.toThrow('Invalid date');
		await expect(owner.query(api.pos.customerValue.listCustomerValues, { view: 'inHouse', today: '2026-02-30', paginationOpts: page() })).rejects.toThrow('Invalid date');
		await t.run(ctx => stay(ctx, customerId, { checkIn: resortDay(-1), checkOut: '9999-12-31' }));
		await refresh(customerId);
		expect((await row(customerId))?.refreshOn).toBeUndefined();
		expect(await t.mutation(internal.pos.customerValue.refreshNext, {})).toEqual({ refreshed: false });
	});

	it('queues the visit customer when a value field changes, not for a note', async () => {
		const { t, create, refresh, row } = await setup();
		const customerId = await create('Guest');
		const appointmentId = await t.run(async ctx => visit(ctx, customerId, await service(ctx)));
		await refresh(customerId);
		const change = (patch: { notes: string } | { price: number }) => t.run(async ctx => { await recordAppointmentChange(ctx, (await ctx.db.get(appointmentId))!, patch, { actor: 'owner@example.com', kind: 'details' }); });
		await change({ notes: 'Prefers a firm massage' });
		expect((await row(customerId))?.stale).toBe(false);
		await change({ price: 120000 });
		expect((await row(customerId))?.stale).toBe(true);
	});
});

describe('audit round 3', () => {
	it('classifies a receipt once: a payerless receipt\'s uncovered catalog room goes to nobody, only non-room money is a remainder', async () => {
		const { t, create, refresh, row, stay, propertyId } = await setup();
		const guest = await create('Guest');
		const orderId = await t.run(async ctx => {
			const bookingId = await stay(ctx, guest, { checkIn: resortDay(-10), checkOut: resortDay(-8) });
			// One receipt with no payer: a ฿10k stay share linked to the guest's booking, and a ฿70k villa sold from the catalog, not linked.
			const id = await receipt(ctx, undefined);
			await tender(ctx, id, 8_000_000);
			await insertFixture(ctx, 'orderLines', { orderId: id, kind: 'booking', bookingId, name: 'Stay', unitPrice: 1_000_000, currency: 'THB', qty: 1, createdAt: 1 });
			await insertFixture(ctx, 'orderLines', { orderId: id, kind: 'room', propertyId, name: 'Pool Villa', unitPrice: 7_000_000, currency: 'THB', qty: 1, createdAt: 1 });
			await stayPayment(ctx, bookingId, 1_000_000, { origin: 'pos', method: 'order', orderId: id });
			return id;
		});
		const classified = await t.run(async ctx => {
			const { stays, unlinkedRoom, nonRoom } = await classifyReceipt(ctx, (await ctx.db.get(orderId))!);
			return { stays: [...stays.values()], unlinkedRoom, nonRoom };
		});
		expect(classified).toEqual({
			stays: [{ gross: 1_000_000, net: 1_000_000 }], unlinkedRoom: { gross: 7_000_000, net: 7_000_000 }, nonRoom: { gross: 0, net: 0 },
		});
		await refresh(guest);
		expect(await row(guest)).toMatchObject({ spend: 1_000_000, visitDays: 0 });
	});

	it('doesn\'t count a fully refunded extra beside a villa as a visit', async () => {
		const { t, create, refresh, row, propertyId } = await setup();
		const payer = await create('Payer');
		await t.run(async ctx => {
			const orderId = await receipt(ctx, payer);
			await tender(ctx, orderId, 7_050_000);
			await insertFixture(ctx, 'orderLines', { orderId, kind: 'room', propertyId, name: 'Pool Villa', unitPrice: 7_000_000, currency: 'THB', qty: 1, createdAt: 1 });
			await lineRefund(ctx, orderId, 50_000);
		});
		await refresh(payer);
		expect(await row(payer)).toMatchObject({ spend: 7_000_000, visitDays: 0 });
	});

	it('counts a receipt with unread refund records toward spend at its known net, and nothing toward the tier', async () => {
		const { t, create, refresh, row } = await setup();
		const payer = await create('Payer');
		await t.run(async ctx => {
			const orderId = await receipt(ctx, payer);
			await tender(ctx, orderId, 8_000_000);
			const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'service', name: 'Massage', unitPrice: 8_000_000, currency: 'THB', qty: 1, createdAt: 1 });
			// 21 refunds of ฿3,800: one more than a receipt's read cap, so the last isn't seen.
			for (let i = 0; i < 21; i++) await ctx.db.insert('orderRefunds', { orderId, lineId, method: 'cash', amount: 380_000, currency: 'THB', reason: 'Refund', idempotencyKey: `refund:${i}`, createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: 2, businessDate: TODAY });
		});
		await refresh(payer);
		// Spend takes the known net ฿4,000 (80,000 - 20 × 3,800); the tier basis takes nothing from it.
		expect(await row(payer)).toMatchObject({ partial: true, spend: 400_000, basis: 0, tier: 'none' });
	});

	it('moves the next check-in on the day after it, even while an overdue stay is still checked in', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const guest = await create('Guest');
		const [next, later, after] = [resortDay(1), resortDay(10), resortDay(2)];
		await t.run(async ctx => {
			await stay(ctx, guest, { checkIn: resortDay(-5), checkOut: resortDay(-1), stayStatus: 'checked_in' });
			await stay(ctx, guest, { checkIn: next, checkOut: resortDay(3) });
			await stay(ctx, guest, { checkIn: later, checkOut: resortDay(12) });
		});
		await refresh(guest);
		expect(await row(guest)).toMatchObject({ nextIn: next, refreshOn: after });
		// Two days on, without a check-in recorded: the stay is in house by its dates, and the next check-in moves on.
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now + 2 * DAY);
		await refresh(guest);
		expect((await row(guest))?.nextIn).toBe(later);
	});

	it('keeps money paid for a visit later marked no-show, without a visit day or margin', async () => {
		const { t, create, refresh, row } = await setup();
		const guest = await create('Guest');
		await t.run(async ctx => { await visit(ctx, guest, await service(ctx), true, { status: 'no_show' }); });
		await refresh(guest);
		expect(await row(guest)).toMatchObject({ spend: 107000, visitDays: 0, serviceRevenue: 0, serviceCost: 0 });
	});

	it('keeps the stronger clawback protection when equal tiers merge', () => {
		const now = 1_000 * CLAWBACK_MS;
		expect(mergeTiers({ tier: 'gold', tierAt: now, tierBefore: 'none' }, { tier: 'gold' })).toEqual({ tier: 'gold' });
		expect(mergeTiers({ tier: 'gold', tierAt: now, tierBefore: 'none' }, { tier: 'gold', tierAt: now - DAY, tierBefore: 'silver' })).toEqual({ tier: 'gold', tierAt: now - DAY, tierBefore: 'silver' });
		expect(mergeTiers({ tier: 'gold' }, { tier: 'gold', tierAt: now, tierBefore: 'none' })).toEqual({ tier: 'gold' });
	});
});

describe('audit round 4', () => {
	it('keeps a payerless checkout\'s extras when the stay had a deposit (room money is the stay price less the deposit)', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const guest = await create('Guest');
		await t.run(async ctx => {
			const bookingId = await stay(ctx, guest, { checkIn: resortDay(-10), checkOut: resortDay(-8), total: 2_000_000 });
			// ฿20k stay with ฿5k paid before as a deposit, and ฿2k of extras: the receipt collects ฿17k.
			const orderId = await receipt(ctx, undefined);
			await tender(ctx, orderId, 1_700_000);
			await insertFixture(ctx, 'orderLines', { orderId, kind: 'booking', bookingId, name: 'Stay', unitPrice: 2_000_000, deposit: 500_000, currency: 'THB', qty: 1, createdAt: 1 });
			await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Dinner', unitPrice: 200_000, currency: 'THB', qty: 1, createdAt: 1 });
			await stayPayment(ctx, bookingId, 1_500_000, { origin: 'pos', method: 'order', orderId });
		});
		await refresh(guest);
		expect(await row(guest)).toMatchObject({ spend: 1_700_000, visitDays: 1 });
	});

	it('gives the tier nothing from a receipt whose refunds weren\'t all read, even when the known net would promote', async () => {
		const { t, create, refresh, row } = await setup();
		const payer = await create('Payer');
		await t.run(async ctx => {
			const orderId = await receipt(ctx, payer);
			await tender(ctx, orderId, 8_000_000);
			const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'service', name: 'Massage', unitPrice: 8_000_000, currency: 'THB', qty: 1, createdAt: 1 });
			// Twenty ฿10 refunds are read; the ฿79,800 refund after them isn't.
			for (let i = 0; i < 21; i++) await ctx.db.insert('orderRefunds', { orderId, lineId, method: 'cash', amount: i < 20 ? 1_000 : 7_980_000, currency: 'THB', reason: 'Refund', idempotencyKey: `refund:${i}`, createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: 2, businessDate: TODAY });
		});
		await refresh(payer);
		expect(await row(payer)).toMatchObject({ partial: true, spend: 7_980_000, basis: 0, tier: 'none' });
	});

	it('finds a catalog room on a receipt\'s 51st line, so its money stays room money', async () => {
		const { t, propertyId } = await setup();
		const orderId = await t.run(async ctx => {
			const id = await receipt(ctx, undefined);
			await tender(ctx, id, 7_050_000);
			for (let i = 0; i < 50; i++) await insertFixture(ctx, 'orderLines', { orderId: id, kind: 'extra', name: `Extra ${i}`, unitPrice: 1_000, currency: 'THB', qty: 1, createdAt: 1 });
			await insertFixture(ctx, 'orderLines', { orderId: id, kind: 'room', propertyId, name: 'Pool Villa', unitPrice: 7_000_000, currency: 'THB', qty: 1, createdAt: 1 });
			return id;
		});
		const classified = await t.run(async ctx => {
			const { unlinkedRoom, nonRoom, complete } = await classifyReceipt(ctx, (await ctx.db.get(orderId))!);
			return { unlinkedRoom, nonRoom, complete };
		});
		expect(classified).toEqual({ unlinkedRoom: { gross: 7_000_000, net: 7_000_000 }, nonRoom: { gross: 50_000, net: 50_000 }, complete: true });
	});
});

describe('final review', () => {
	it('counts a cancelled, mostly refunded stay at what was kept: no tier from money given back', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const [guest, payer] = await Promise.all(['Guest', 'Payer'].map(create));
		await t.run(async ctx => {
			// ฿100k paid online, the stay cancelled and ฿90k refunded under the cancellation policy.
			const online = await stay(ctx, guest, { checkIn: resortDay(20), checkOut: resortDay(22), status: 'cancelled', total: 10_000_000 });
			await stayPayment(ctx, online, 10_000_000, { refunded: 9_000_000 });
			// The same on a receipt the payer settled.
			const cancelled = await stay(ctx, undefined, { checkIn: resortDay(20), checkOut: resortDay(22), status: 'cancelled', total: 10_000_000 });
			const orderId = await receipt(ctx, payer);
			await tender(ctx, orderId, 10_000_000);
			await stayPayment(ctx, cancelled, 10_000_000, { origin: 'pos', method: 'order', orderId, refunded: 9_000_000 });
		});
		await refresh(guest);
		await refresh(payer);
		expect(await row(guest)).toMatchObject({ spend: 1_000_000, basis: 1_000_000, tier: 'bronze', vip: false });
		expect(await row(payer)).toMatchObject({ spend: 1_000_000, basis: 1_000_000, tier: 'bronze', vip: false });
	});

	it('keeps the floor\'s own promotion date when a clawback falls back to it, so the floor can be clawed back too', () => {
		const day = (n: number) => 1_000 * CLAWBACK_MS + n * DAY;
		const silver = nextTier({ tier: 'none' }, 3_000_000, day(1));
		const gold = nextTier(silver, 8_000_000, day(5));
		// Gold voided on day 6: back to Silver, still dated day 1.
		const back = nextTier(gold, 3_000_000, day(6));
		expect(back).toEqual({ tier: 'silver', tierAt: day(1), tierBefore: 'none' });
		// Silver's own money voided on day 7: inside Silver's window, so it goes too.
		expect(nextTier(back, 0, day(7))).toEqual({ tier: 'none' });
		// Gold voided straight to nothing on day 6: past Silver (still inside its window) in one recompute.
		expect(nextTier(gold, 0, day(6))).toEqual({ tier: 'none' });
		// Silver's window over by then: it stops at Silver.
		expect(nextTier(gold, 0, day(1) + CLAWBACK_MS + 1)).toEqual({ tier: 'silver', tierAt: day(1), tierBefore: 'none' });
	});
});

describe('advance payments and pre-merge round', () => {
	it('counts a prepaid stay toward spend now and toward the tier once it starts', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const [guest, payer] = await Promise.all(['Guest', 'Payer'].map(create));
		const checkIn = resortDay(30);
		await t.run(async ctx => {
			const online = await stay(ctx, guest, { checkIn, checkOut: resortDay(32), total: 8_000_000 });
			await stayPayment(ctx, online, 8_000_000);
			// The same prepayment on a receipt the payer settled.
			const other = await stay(ctx, undefined, { checkIn, checkOut: resortDay(32), total: 8_000_000 });
			const orderId = await receipt(ctx, payer);
			await tender(ctx, orderId, 8_000_000);
			await stayPayment(ctx, other, 8_000_000, { origin: 'pos', method: 'order', orderId });
		});
		for (const id of [guest, payer]) await refresh(id);
		// Paid, not yet a tier: both are recomputed the day the stay starts.
		for (const id of [guest, payer]) expect(await row(id)).toMatchObject({ spend: 8_000_000, basis: 0, tier: 'none', refreshOn: checkIn });
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now + 30 * DAY);
		for (const id of [guest, payer]) await refresh(id);
		for (const id of [guest, payer]) expect(await row(id)).toMatchObject({ spend: 8_000_000, basis: 8_000_000, tier: 'gold' });
	});

	it('never makes a prepaid then cancelled stay Gold: only the ฿10k fee kept counts', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const guest = await create('Guest');
		await t.run(async ctx => {
			const bookingId = await stay(ctx, guest, { checkIn: resortDay(90), checkOut: resortDay(92), total: 8_000_000, status: 'cancelled' });
			await stayPayment(ctx, bookingId, 8_000_000, { refunded: 7_000_000 });
		});
		await refresh(guest);
		expect(await row(guest)).toMatchObject({ spend: 1_000_000, basis: 1_000_000, tier: 'bronze' });
	});

	it('queues the payers of a booking\'s receipts when its status changes', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const payer = await create('Payer');
		const bookingId = await t.run(async ctx => {
			const id = await stay(ctx, undefined, { checkIn: resortDay(30), checkOut: resortDay(32) });
			const orderId = await receipt(ctx, payer);
			await tender(ctx, orderId, 400_000);
			await stayPayment(ctx, id, 400_000, { origin: 'pos', method: 'order', orderId });
			return id;
		});
		await refresh(payer);
		expect((await row(payer))?.stale).toBe(false);
		await t.run(async ctx => { await writeBooking(ctx, (await ctx.db.get(bookingId))!, { status: 'cancelled' }, { actor: 'owner@example.com', kind: 'cancelled' }); });
		expect((await row(payer))?.stale).toBe(true);
	});

	it('merges a revertible higher tier onto the kept customer\'s dated tier, keeping that date as the floor\'s', async () => {
		const now = 1_000 * CLAWBACK_MS;
		expect(mergeTiers({ tier: 'silver', tierAt: now - DAY, tierBefore: 'bronze' }, { tier: 'platinum', tierAt: now, tierBefore: 'none' }))
			.toEqual({ tier: 'platinum', tierAt: now, tierBefore: 'silver', floorAt: now - DAY, floorBefore: 'bronze' });
		const { t, owner, create, refresh, row } = await setup();
		const [source, kept] = await Promise.all(['Dup', 'Kept'].map(create));
		await t.run(async ctx => {
			await tender(ctx, await receipt(ctx, source), 20_000_000);
			await tender(ctx, await receipt(ctx, kept), 3_000_000);
		});
		await refresh(source);
		await refresh(kept);
		const keptBefore = (await row(kept))!;
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-dated' });
		expect(await row(kept)).toMatchObject({ tier: 'platinum', tierBefore: 'silver', floorAt: keptBefore.tierAt, floorBefore: 'none' });
	});
});

describe('Not back in 3, 6 or 12 months', () => {
	it('lists and counts whoever has been away that long with nothing booked, and leaves out a guest being erased', async () => {
		const s = await setup();
		const away = async (name: string, days: number) => {
			const id = await s.create(name);
			await s.refresh(id);
			await s.owner.run(async ctx => {
				const row = (await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', id)).unique())!;
				await ctx.db.patch(row._id, { active: true, quietFrom: resortDay(-days) });
			});
			return id;
		};
		const [recent, four, eight, long, gone] = [await away('Recent', 60), await away('Four', 120), await away('Eight', 240), await away('Long', 400), await away('Gone', 500)];
		await s.owner.run(ctx => ctx.db.patch(gone, { erasingAt: 1 }));
		const list = (months?: 3 | 6) => s.owner.query(api.pos.customerValue.listCustomerValues, { view: 'lapsed', today: TODAY, paginationOpts: page(), ...(months ? { quietMonths: months } : {}) })
			.then(result => result.page.map(row => row._id));
		// Without a choice it is the list it always was: over a year.
		expect(await list()).toEqual([long]);
		expect(await list(6)).toEqual([eight, long]);
		expect(await list(3)).toEqual([four, eight, long]);
		expect(await list(3)).not.toContain(recent);
		expect(await s.owner.query(api.pos.customerValue.notBackCounts, { today: TODAY })).toEqual({ 3: { count: 3, more: false }, 6: { count: 2, more: false }, 12: { count: 1, more: false } });
	});

	it('leaves out a guest with a massage booked ahead, until it is cancelled', async () => {
		const s = await setup();
		const id = await s.create('Booked Ahead');
		const appointmentId = await s.owner.run(async ctx => {
			await s.stay(ctx, id, { checkIn: resortDay(-122), checkOut: resortDay(-120) });
			const start = Date.now() + 7 * DAY;
			// In another currency too: it is about coming back, not about money.
			return insertFixture(ctx, 'appointments', { ...await service(ctx), attendeeId: id, guestName: 'Booked Ahead', guestPhone: '', status: 'booked', paymentStatus: 'unpaid', start, end: start + 3_600_000, blockedUntil: start + 3_600_000, source: 'admin', price: 150_000, currency: 'USD', confirmationCode: 'AHEAD', accessToken: 'test-only', createdAt: 1 });
		});
		const away = async () => {
			await s.refresh(id);
			const list = await s.owner.query(api.pos.customerValue.listCustomerValues, { view: 'lapsed', quietMonths: 3, today: TODAY, paginationOpts: page() });
			return [list.page.length, (await s.owner.query(api.pos.customerValue.notBackCounts, { today: TODAY }))[3].count];
		};
		expect(await away()).toEqual([0, 0]);
		await s.owner.run(ctx => ctx.db.patch(appointmentId, { status: 'cancelled' }));
		expect(await away()).toEqual([1, 1]);
	});

	it('says there are more than 500 instead of a wrong number', async () => {
		const s = await setup();
		const first = await s.create('First');
		await s.refresh(first);
		await s.owner.run(async ctx => {
			const stored = (await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', first)).unique())!;
			const row = omit(stored, ['_id', '_creationTime']);
			await ctx.db.patch(stored._id, { active: true, quietFrom: resortDay(-400) });
			for (let i = 0; i < 501; i++) await ctx.db.insert('customerMetrics', { ...row, active: true, quietFrom: resortDay(i < 100 ? -200 : -400) });
		});
		const counts = await s.owner.query(api.pos.customerValue.notBackCounts, { today: TODAY });
		expect(counts[12]).toEqual({ count: 402, more: false });
		expect(counts[6]).toEqual({ count: 500, more: true });
		expect(counts[3]).toEqual({ count: 500, more: true });
	});
});
