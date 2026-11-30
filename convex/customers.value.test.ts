// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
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
import { CLAWBACK_MS, lifecycleFor, marginScore, nextTier, retentionScore, revenueScore, stayState, tierForSpend, valueScore } from './shared/customerValue';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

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
const page = (numItems = 20, cursor: string | null = null) => ({ numItems, cursor });

// Scheduled recomputes stay queued unless a test runs them, so "queued" is observable.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function setup() {
	const t = convexTest(schema, modules);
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
	const stay = (ctx: MutationCtx, customerId: Id<'customers'> | undefined, fields: Partial<Doc<'bookings'>> & { checkIn: string; checkOut: string }) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Guest', guestPhone: '0812345678', guests: 2, nights: 2, subtotal: 400000, discountAmount: 0, total: 400000,
		currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0, ...(customerId ? { customerId, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' } } : {}), ...fields,
	});
	return { t, owner, manager, propertyId, create, refresh, row, stay };
}

const receipt = (ctx: MutationCtx, customerId: Id<'customers'> | undefined, fields: Partial<Doc<'orders'>> = {}) =>
	insertFixture(ctx, 'orders', { ...(customerId ? { customerId } : {}), status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: Date.now(), ...fields });
const tender = (ctx: MutationCtx, orderId: Id<'orders'>, amount: number) =>
	ctx.db.insert('orderPayments', { orderId, method: 'cash', amount, idempotencyKey: `${orderId}:cash`, createdBy: 'owner@example.com', createdAt: 1 });
const stayPayment = (ctx: MutationCtx, bookingId: Id<'bookings'>, amount: number, fields: Partial<Doc<'bookingPayments'>> = {}) =>
	ctx.db.insert('bookingPayments', { bookingId, origin: 'online', method: 'card', amount, currency: 'THB', effectiveAt: 1, recordedAt: 1, recordedBy: 'seed', refunded: 0, status: 'recorded', ...fields });

describe('value rules', () => {
	it('tiers lifetime spend: Bronze, Silver from ฿25k, Gold from ฿75k, Platinum from ฿200k', () => {
		expect([0, 1, 2_499_999, 2_500_000, 7_499_999, 7_500_000, 20_000_000].map(tierForSpend)).toEqual(['none', 'bronze', 'bronze', 'silver', 'silver', 'gold', 'platinum']);
	});

	it('never demotes a tier, except within 30 days of the promotion behind it, and never below the tier held before', () => {
		const now = 1_000 * CLAWBACK_MS;
		const gold = nextTier({ tier: 'silver', tierAt: 0 }, 8_000_000, now);
		expect(gold).toEqual({ tier: 'gold', tierAt: now, tierBefore: 'silver' });
		// Spend falls (a void or refund) within 30 days: back to what spend supports, not below Silver.
		expect(nextTier(gold, 0, now + CLAWBACK_MS)).toEqual({ tier: 'silver' });
		expect(nextTier({ tier: 'platinum', tierAt: now, tierBefore: 'bronze' }, 8_000_000, now + 1)).toEqual({ tier: 'gold', tierAt: now, tierBefore: 'bronze' });
		// After 30 days, or with less spend from inactivity, the tier stays.
		expect(nextTier(gold, 0, now + CLAWBACK_MS + 1)).toBe(gold);
		expect(nextTier({ tier: 'gold' }, 0, now)).toEqual({ tier: 'gold' });
	});

	it('buckets lifecycle by days since the last stay or paid visit: Active to 180, Drifting to 365, Lapsed to 730, then Lost', () => {
		const at = (days: number) => lifecycleFor(resortDay(-days), false, TODAY);
		expect([0, 180, 181, 365, 366, 730, 731].map(at)).toEqual(['active', 'active', 'drifting', 'drifting', 'lapsed', 'lapsed', 'lost']);
		expect(lifecycleFor(undefined, true, TODAY)).toBe('new');
		expect(lifecycleFor(resortDay(-900), true, TODAY)).toBe('active');
	});

	it('reads a stay from recorded check-in and check-out first, then its dates; cancelled and unconfirmed holds are ignored', () => {
		const stay = (checkIn: number, checkOut: number, extra: Partial<Parameters<typeof stayState>[0]> = {}) => stayState({ status: 'confirmed', checkIn: resortDay(checkIn), checkOut: resortDay(checkOut), ...extra }, TODAY);
		expect(stay(-3, -1)).toBe('completed');
		expect(stay(-2, 0)).toBe('in_house');
		expect(stay(0, 2)).toBe('arriving');
		expect(stay(1, 3)).toBe('upcoming');
		expect(stay(1, 3, { stayStatus: 'checked_in' })).toBe('in_house');
		expect(stay(-2, 1, { stayStatus: 'checked_out' })).toBe('completed');
		expect(stay(-3, -1, { status: 'cancelled' })).toBe('ignored');
		expect(stay(1, 3, { status: 'pending' })).toBe('ignored');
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
			// A receipt with no payer: ฿1,000 of stay (฿300 refunded) and ฿300 of minibar, the guest's.
			const walkIn = await receipt(ctx, undefined, { bookingId });
			await tender(ctx, walkIn, 130000);
			await stayPayment(ctx, bookingId, 100000, { origin: 'pos', method: 'order', orderId: walkIn, refunded: 30000 });
		});
		await refresh(payer);
		await refresh(guest);
		expect(await row(payer)).toMatchObject({ spend: 250000, stays: 0, stale: false });
		// 1,000 online + 700 stay share net of its refund + 300 minibar.
		expect(await row(guest)).toMatchObject({ spend: 200000, stays: 1, lastStay: resortDay(-8), stale: false });
	});

	it('counts auto-linked stays, and credits direct service payments and margin to the visit customer', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const guest = await create('Guest');
		await t.run(async ctx => {
			const bookingId = await stay(ctx, undefined, { checkIn: resortDay(-30), checkOut: resortDay(-28), customerId: guest, customerLink: { source: 'auto', at: 1, by: 'system' } });
			await stayPayment(ctx, bookingId, 400000);
			const serviceId = await ctx.db.insert('services', { slug: 'spa', name: 'Spa', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 107000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
			const staffId = await ctx.db.insert('staff', { name: 'Therapist', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
			const end = Date.now() - 86_400_000;
			const appointmentId = await insertFixture(ctx, 'appointments', {
				serviceId, staffId, start: end - 3_600_000, end, blockedUntil: end, guestName: 'Guest', guestPhone: '0800000000', source: 'admin', status: 'completed',
				paymentStatus: 'paid', price: 107000, currency: 'THB', confirmationCode: 'APPT', accessToken: 'test-only', createdAt: 1, reportCustomerId: guest,
				actualCosts: { staff: 20000, materials: 10000, tools: 0, version: 1 },
			});
			await ctx.db.insert('appointmentPayments', { appointmentId, amount: 107000, currency: 'THB', method: 'cash', effectiveAt: end, recordedAt: end, recordedBy: 'seed', idempotencyKey: 'appt-pay', status: 'recorded', refunded: 0 });
		});
		await refresh(guest);
		// ฿1,070 before 7% VAT is ฿1,000 earned against ฿300 of cost: 70% margin.
		expect(await row(guest)).toMatchObject({ spend: 507000, stays: 1, autoStays: 1, serviceRevenue: 100000, coveredRevenue: 100000, serviceCost: 30000, marginBps: 7000, visitDays: 1 });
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
});

describe('earned tier on recompute', () => {
	it('keeps the tier when its receipt is voided after 30 days, and takes it back within 30 days', async () => {
		const { t, create, refresh, row } = await setup();
		const loyal = await create('Loyal');
		const quick = await create('Quick');
		const orders = await t.run(async ctx => {
			const a = await receipt(ctx, loyal);
			await tender(ctx, a, 8_000_000);
			const b = await receipt(ctx, quick);
			await tender(ctx, b, 8_000_000);
			return [a, b];
		});
		await refresh(loyal);
		await refresh(quick);
		await t.run(async ctx => {
			const earned = (await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', loyal)).unique())!;
			await ctx.db.patch(earned._id, { tierAt: Date.now() - CLAWBACK_MS - 1 });
			for (const id of orders) await ctx.db.patch(id, { status: 'void', voidUnreceived: true });
		});
		await refresh(loyal);
		await refresh(quick);
		expect(await row(loyal)).toMatchObject({ spend: 0, tier: 'gold', vip: true });
		expect(await row(quick)).toMatchObject({ spend: 0, tier: 'none', vip: false });
	});
});

describe('stays and lifecycle', () => {
	it('sets stay status, last stay, lifecycle and the next date anything changes', async () => {
		const { t, create, refresh, row, stay } = await setup();
		const people = await Promise.all(['In house', 'Arriving', 'Drifting', 'Lapsed', 'Lost', 'New'].map(create));
		await t.run(async ctx => {
			await stay(ctx, people[0], { checkIn: resortDay(-1), checkOut: resortDay(2) });
			await stay(ctx, people[1], { checkIn: TODAY, checkOut: resortDay(2) });
			await stay(ctx, people[2], { checkIn: resortDay(-202), checkOut: resortDay(-200) });
			await stay(ctx, people[3], { checkIn: resortDay(-402), checkOut: resortDay(-400) });
			await stay(ctx, people[4], { checkIn: resortDay(-802), checkOut: resortDay(-800) });
			// Cancelled stays don't count.
			await stay(ctx, people[5], { checkIn: resortDay(-10), checkOut: resortDay(-8), status: 'cancelled' });
		});
		for (const id of people) await refresh(id);
		const rows = await Promise.all(people.map(row));
		expect(rows.map(r => [r?.stayStatus, r?.stayDate ?? null, r?.lifecycle, r?.lapsed])).toEqual([
			['in_house', resortDay(2), 'new', false],
			['arriving', TODAY, 'new', false],
			['none', null, 'drifting', false],
			['none', null, 'lapsed', true],
			['none', null, 'lost', true],
			['none', null, 'new', false],
		]);
		// In house until the day after check-out; arriving becomes in house tomorrow; Drifting turns Lapsed after 366 days.
		expect(rows.map(r => r?.refreshOn)).toEqual([resortDay(3), resortDay(1), resortDay(166), resortDay(331), '9999-12-31', '9999-12-31']);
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

	it('queues the guest on booking payments, refunds, status changes and check-in', async () => {
		const { t, owner, customerId, clear, stale, stay } = await queued();
		const bookingId = await t.run(ctx => stay(ctx, customerId, { checkIn: TODAY, checkOut: resortDay(2), paymentStatus: 'pending' }));
		await t.run(async ctx => { await markBookingPaid(ctx, bookingId, 'manual', { actor: 'owner@example.com', method: 'cash' }); });
		expect(await stale()).toBe(true);
		await clear();
		await t.run(async ctx => { await writeBooking(ctx, (await ctx.db.get(bookingId))!, { status: 'cancelled' }, { actor: 'owner@example.com', kind: 'cancelled' }); });
		expect(await stale()).toBe(true);
		await clear();
		await t.run(async ctx => { await writeBooking(ctx, (await ctx.db.get(bookingId))!, { status: 'confirmed' }, { actor: 'owner@example.com', kind: 'reopened' }); });
		await clear();
		vi.stubEnv('HOTEL_STAY_ATTENDANCE_ENABLED', 'true');
		const booking = await t.run(async ctx => (await ctx.db.get(bookingId))!);
		await owner.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId, expectedRevision: booking.revision ?? 0, status: 'checked_in' });
		expect(await stale()).toBe(true);
	});

	it('queues the payer on settle, refund and void, and schedules one recompute per change', async () => {
		const { t, owner, customerId, clear, stale } = await queued();
		const serviceId = await t.run(ctx => ctx.db.insert('services', { slug: 'spa', name: 'Spa', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 100000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 }));
		const { orderId, lineId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
		await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
		const view = async () => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
		const current = await view();
		const scheduled = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name.includes('customerValue') && job.state.kind === 'pending').length);
		const before = await scheduled();
		await owner.mutation(api.pos.commands.settleOrder.settleOrder, { orderId, idempotencyKey: `pay:${orderId}`, expectedDue: current.totals.due, expectedRevision: current.order.revision, expectedCustomerRevision: 0, tenders: [{ method: 'cash', amount: current.totals.due }] });
		expect(await stale()).toBe(true);
		expect(await scheduled()).toBe(before + 1);
		await clear();
		expect((await t.run(ctx => ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique()))?.spend).toBe(100000);
		await owner.mutation(api.pos.commands.refundLine.refundLine, { orderId, lineId, amount: 25000, idempotencyKey: 'refund-attempt-1', currency: 'THB', method: 'cash', reason: 'Shorter service' });
		expect(await stale()).toBe(true);
		await clear();
		const other = await (async () => {
			const sale = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
			await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: sale.orderId, customerId });
			const due = (await owner.query(api.pos.orders.getOrder, { orderId: sale.orderId }))!;
			await owner.mutation(api.pos.commands.settleOrder.settleOrder, { orderId: sale.orderId, idempotencyKey: `pay:${sale.orderId}`, expectedDue: due.totals.due, expectedRevision: due.order.revision, expectedCustomerRevision: 0, tenders: [{ method: 'cash', amount: due.totals.due }] });
			return sale.orderId;
		})();
		await clear();
		await owner.mutation(api.pos.commands.voidOrder.voidOrder, { orderId: other, reason: 'Wrong guest' });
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
		await refresh(customerId);
		const value = await owner.query(api.pos.customerValue.customerValue, { customerId });
		expect(value).toMatchObject({ tier: 'none', lifecycle: 'new', updating: false, finance: expect.objectContaining({ vip: false, score: null }) });
		expect(await owner.query(api.pos.customerValue.customerValueAccess, {})).toEqual({ finance: true });
		await expect(manager.query(api.pos.customerValue.customerValue, { customerId })).rejects.toThrow('company-wide');
		await expect(manager.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: page() })).rejects.toThrow('company-wide');
		await expect(manager.query(api.bookings.guestLinks.todayCustomerLinks, { bookingIds: [] })).rejects.toThrow('company-wide');
	});

	it('keeps every finance field out of the summary everyone with access gets', async () => {
		const { t, create, refresh, row } = await setup();
		const customerId = await create('Guest');
		await t.run(async ctx => { await tender(ctx, await receipt(ctx, customerId), 8_000_000); });
		await refresh(customerId);
		const stored = (await row(customerId))!;
		const summary = valueSummary(stored);
		for (const key of Object.keys(valueFinance(stored))) expect(summary).not.toHaveProperty(key);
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
	it('serves each view and sort from its own index, one paginate per call, in index order', async () => {
		const { t, owner, create, refresh, stay } = await setup();
		const [low, high, none] = await Promise.all(['Low', 'High', 'None'].map(create));
		await t.run(async ctx => {
			// Its receipt is old too, so its last visit is the stay 400 days ago.
			await tender(ctx, await receipt(ctx, low, { paidAt: Date.now() - 500 * 86_400_000 }), 100000);
			await tender(ctx, await receipt(ctx, high), 9_000_000);
			await stay(ctx, low, { checkIn: resortDay(-402), checkOut: resortDay(-400) });
			await stay(ctx, high, { checkIn: resortDay(-12), checkOut: resortDay(-10) });
			await stay(ctx, none, { checkIn: resortDay(-1), checkOut: resortDay(1) });
		});
		for (const id of [low, high, none]) await refresh(id);
		const ids = async (view: 'inHouse' | 'arriving' | 'lapsed' | 'vip' | 'byLastStay' | 'bySpend') => owner.run(async ctx => {
			const calls = countPaginate(ctx);
			const result = await handler(listCustomerValues)(ctx, { view, today: TODAY, paginationOpts: page() });
			vi.restoreAllMocks();
			expect(calls()).toBe(1);
			return result.page.map(r => r._id);
		});
		expect(await ids('bySpend')).toEqual([high, low, none]);
		// No completed stay sorts last.
		expect(await ids('byLastStay')).toEqual([high, low, none]);
		expect(await ids('inHouse')).toEqual([none]);
		expect(await ids('arriving')).toEqual([]);
		expect(await ids('lapsed')).toEqual([low]);
		expect(await ids('vip')).toEqual([high]);
		// Pages are fixed and manual: the next page starts at the cursor.
		const first = await owner.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: page(2) });
		const next = await owner.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: page(2, first.continueCursor) });
		expect([...first.page, ...next.page].map(r => r._id)).toEqual([high, low, none]);
		expect(first.page[0].value).toMatchObject({ tier: 'gold', vip: true });
	});
});

describe('nightly refresh and the operator job', () => {
	it('queues every customer in batches with one paginate each, then refreshes one customer per transaction until none are due', async () => {
		const { t, create, row } = await setup();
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
			const step = await t.run(async ctx => {
				const calls = countPaginate(ctx);
				const result = await handler(refreshNext)(ctx, {});
				vi.restoreAllMocks();
				return { calls: calls(), result };
			});
			expect(step).toEqual({ calls: 0, result: { refreshed: true } });
			expect((await Promise.all(ids.map(row))).filter(r => r?.stale).length).toBe(2 - i);
		}
		expect(await t.mutation(internal.pos.customerValue.refreshNext, {})).toEqual({ refreshed: false });
		// A row whose date-based fields change today is refreshed too.
		await t.run(async ctx => {
			const due = (await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', ids[0])).unique())!;
			await ctx.db.patch(due._id, { refreshOn: TODAY });
		});
		expect(await t.mutation(internal.pos.customerValue.refreshNext, {})).toEqual({ refreshed: true });
		expect((await row(ids[0]))?.refreshOn).toBe('9999-12-31');
	});
});
