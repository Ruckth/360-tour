// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import type { FunctionArgs, RegisteredQuery } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import schema from './schema';
import { resolveCommerceSettings } from './commerce/model';
import { customerBalances, customerTimeline, customerUnpaid } from './pos/customerHistory';
import { mergePage, TIMELINE_PAGE } from './pos/private/customerTimeline';
import { stillToCollect } from './shared/orderMath';
import { resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const DAY = 86_400_000;
const resortDay = (days = 0) => resortTodayIso(Date.now() + days * DAY);
/** An issued instrument's stored terms: every default setting but the sale switches, payment mode and revision. */
const { saleSwitches, paymentsMode, revision: settingsRevision, ...terms } = resolveCommerceSettings(null);
void saleSwitches;
void paymentsMode;

// Convex hides _handler from its public declaration; tests call it with a real local DB to watch its reads.
function handler<A extends Record<string, unknown>, R>(fn: RegisteredQuery<'public', A, R>): (ctx: QueryCtx, args: A) => R {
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

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

async function setup(options: { transactionLimits?: boolean } = {}) {
	const t = convexTest({ schema, modules, ...options });
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [branchId] });
	await manager.mutation(api.auth.staffAccess.claimInvite, {});
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'pool-villa', name: 'Pool Villa', tagline: 'Private stay', description: '', pricePerNight: 1000000, currency: 'THB', maxGuests: 4,
		bedrooms: 2, bathrooms: 2, area: 180, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const create = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
	const timeline = (customerId: Id<'customers'>, cursor: string | null = null) => owner.query(api.pos.customerHistory.customerTimeline, { customerId, cursor });
	const merge = (sourceId: Id<'customers'>, destinationId: Id<'customers'>, sourceRevision = 0, destinationRevision = 0) =>
		owner.mutation(api.pos.customers.mergeCustomers, { sourceId, destinationId, sourceRevision, destinationRevision, reason: 'Same guest', idempotencyKey: `merge-${sourceId}-${destinationId}` });
	const stay = (ctx: MutationCtx, customerId: Id<'customers'>, checkIn: string, checkOut: string, fields: Partial<Doc<'bookings'>> = {}) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Guest', guestPhone: '0812345678', checkIn, checkOut, guests: 2, nights: 2, subtotal: 400000, discountAmount: 0, total: 400000,
		currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0, customerId, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' }, ...fields,
	});
	const receipt = (ctx: MutationCtx, customerId: Id<'customers'>, paidAt: number, fields: Partial<Doc<'orders'>> = {}) =>
		insertFixture(ctx, 'orders', { customerId, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: paidAt, updatedAt: paidAt, paidAt, ...fields });
	const tender = (ctx: MutationCtx, orderId: Id<'orders'>, amount: number) =>
		ctx.db.insert('orderPayments', { orderId, method: 'cash', amount, idempotencyKey: `${orderId}:cash`, createdBy: 'owner@example.com', createdAt: 1 });
	const service = async (ctx: MutationCtx) => {
		const serviceId = await ctx.db.insert('services', { slug: 'spa', name: 'Spa', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 107000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
		const staffId = await ctx.db.insert('staff', { name: 'Nok', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
		return { serviceId, staffId };
	};
	const visit = (ctx: MutationCtx, ids: { serviceId: Id<'services'>; staffId: Id<'staff'> }, end: number, fields: Partial<Doc<'appointments'>>) => insertFixture(ctx, 'appointments', {
		...ids, start: end - 3_600_000, end, blockedUntil: end, guestName: 'Guest', guestPhone: '0800000000', source: 'admin', status: 'completed',
		paymentStatus: 'paid', price: 107000, currency: 'THB', confirmationCode: `APPT-${end}`, accessToken: 'test-only', createdAt: 1, serviceNameSnapshot: 'Thai massage', staffNameSnapshot: 'Nok', ...fields,
	});
	/** A package grant owned by `ownerId` with `left` of `total` sessions, ending `expiresAt`, issued at `issuedAt`. */
	const grant = async (ctx: MutationCtx, ownerId: Id<'customers'>, fields: { total: number; left: number; expiresAt: number; issuedAt: number; usedAt?: number; pause?: boolean }) => {
		const orderId = await receipt(ctx, ownerId, fields.issuedAt - 1000);
		const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'package', name: 'Spa 5', qty: 1, unitPrice: 500000, currency: 'THB', createdAt: fields.issuedAt });
		const packageId = await ctx.db.insert('packages', { name: 'Spa 5', status: 'active', sort: 0, revision: 0 });
		const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: 'Spa 5', price: 500000, validityDays: 180, allowTransfer: true, contents: [], estimatedSplit: [] });
		const grantId = await ctx.db.insert('sessionGrants', {
			ownerId, packageVersionId, branchId, orderId, lineId, contentKey: 'massage', total: fields.total, used: fields.total - fields.left, paidUnits: fields.left, goodwillUnits: 0,
			paidShare: 500000, returnedUnits: 0, expiresAt: fields.expiresAt, issuedTerms: { expiresAt: fields.expiresAt, serviceIds: [], allowTransfer: true },
			settingsRevision, terms, revision: 1, grantServiceIds: [], ...(fields.pause ? { pause: { startedAt: fields.issuedAt } } : {}),
		});
		await ctx.db.insert('sessionUses', { grantId, kind: 'issue', sourceKey: `issue:${grantId}`, createdAt: fields.issuedAt, actor: 'owner', guestFact: 'Sessions purchased', before: { paid: 0, goodwill: 0 }, after: { paid: fields.total, goodwill: 0 } });
		if (fields.usedAt) await ctx.db.insert('sessionUses', { grantId, kind: 'use', sourceKey: `use:${grantId}`, createdAt: fields.usedAt, actor: 'owner', guestFact: 'Used for a visit', before: { paid: fields.left + 1, goodwill: 0 }, after: { paid: fields.left, goodwill: 0 } });
		return grantId;
	};
	/** A gift voucher owned by `customerId` with `left` of `face`, ending `expiresAt` (null: never). */
	const voucher = async (ctx: MutationCtx, customerId: Id<'customers'>, fields: { face: number; left: number; expiresAt: number | null; issuedAt: number; spentAt?: number; name?: string }) => {
		const orderId = await receipt(ctx, customerId, fields.issuedAt - 1000);
		const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'voucher', name: 'Gift voucher', qty: 1, unitPrice: fields.face, currency: 'THB', createdAt: fields.issuedAt });
		const voucherId = await ctx.db.insert('vouchers', {
			faceValue: fields.face, paidBalance: fields.left, goodwillBalance: 0, status: 'active', branchId, customerId, ...(fields.name ? { name: fields.name } : {}),
			source: { kind: 'sale', orderId, lineId }, issuedExpiresAt: fields.expiresAt, effectiveExpiresAt: fields.expiresAt, revision: 1, settingsRevision, terms,
		});
		await ctx.db.insert('voucherEntries', { voucherId, kind: 'issue', sourceKey: `issue:${voucherId}`, createdAt: fields.issuedAt, actor: 'owner', guestFact: 'Voucher purchased', before: { paid: 0, goodwill: 0 }, after: { paid: fields.face, goodwill: 0 } });
		if (fields.spentAt) await ctx.db.insert('voucherEntries', { voucherId, kind: 'spend', sourceKey: `spend:${voucherId}`, createdAt: fields.spentAt, actor: 'owner', guestFact: 'Used at checkout', before: { paid: fields.face, goodwill: 0 }, after: { paid: fields.left, goodwill: 0 } });
		return voucherId;
	};
	return { t, owner, manager, branchId, propertyId, create, timeline, merge, stay, receipt, tender, service, visit, grant, voucher };
}

describe('timeline', () => {
	it('lists stays, receipts with refunds and voids, visits, package and voucher events and profile changes, newest first', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const now = Date.now();
		const ids = await s.t.run(async ctx => {
			const stayId = await s.stay(ctx, customerId, resortDay(-10), resortDay(-8));
			const paid = await s.receipt(ctx, customerId, now - 5 * DAY, { receiptNumber: 12, total: 100000 });
			await s.tender(ctx, paid, 100000);
			const lineId = await insertFixture(ctx, 'orderLines', { orderId: paid, kind: 'extra', name: 'Water', qty: 1, unitPrice: 100000, currency: 'THB', createdAt: 1 });
			await ctx.db.insert('orderRefunds', { orderId: paid, lineId, method: 'cash', amount: 30000, currency: 'THB', reason: 'Refund', idempotencyKey: 'refund-1', createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: now - 4 * DAY, businessDate: resortDay(-4) });
			const voided = await s.receipt(ctx, customerId, now - 3 * DAY, { status: 'void', voidUnreceived: true, receiptNumber: 13 });
			const visitId = await s.visit(ctx, await s.service(ctx), now - 2 * DAY, { reportCustomerId: customerId });
			// Not a visit that happened: left out.
			await s.visit(ctx, await s.service(ctx), now - 2 * DAY + 1, { reportCustomerId: customerId, status: 'booked', confirmationCode: 'BOOKED' });
			await s.grant(ctx, customerId, { total: 5, left: 4, expiresAt: now + 100 * DAY, issuedAt: now - 20 * DAY, usedAt: now - DAY });
			// An open bill is on the Money card, not in the history.
			await insertFixture(ctx, 'orders', { customerId, status: 'draft', hasItems: true, itemCount: 1, total: 1000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: now, updatedAt: now });
			return { stayId, paid, voided, visitId };
		});
		const result = await s.timeline(customerId);
		expect(result.partial).toBe(false);
		expect(result.next).toBeNull();
		expect(result.events.map(event => event.kind)).toEqual(['profile', 'package', 'visit', 'receipt', 'receipt', 'stay', 'package', 'receipt']);
		expect(result.events.map(event => event.at)).toEqual([...result.events.map(event => event.at)].sort((a, b) => b - a));
		expect(result.events.find(event => event.key === ids.paid)).toMatchObject({ kind: 'receipt', title: 'Receipt R-000012', total: 100000, refunded: 30000, voided: false });
		expect(result.events.find(event => event.key === ids.voided)).toMatchObject({ kind: 'receipt', voided: true, noMoneyReceived: true, refunded: 0 });
		expect(result.events.find(event => event.key === ids.visitId)).toMatchObject({ kind: 'visit', service: 'Thai massage', staff: 'Nok', status: 'completed', from: null });
		expect(result.events.find(event => event.key === ids.stayId)).toMatchObject({ kind: 'stay', property: 'Pool Villa', checkIn: resortDay(-10) });
		expect(result.events.filter(event => event.kind === 'package').map(event => 'change' in event && event.change)).toEqual(['use', 'issue']);
		expect(result.events[0]).toMatchObject({ kind: 'profile', change: 'created' });
	});

	it('pages with fixed manual pages and no paginate, showing every event once in order, ties kept together', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const now = Date.now();
		await s.t.run(async ctx => {
			for (let i = 0; i < 37; i++) await s.receipt(ctx, customerId, now - (i + 1) * 3_600_000);
			// Five receipts at one instant straddle the first page's end.
			for (let i = 0; i < 5; i++) await s.receipt(ctx, customerId, now - 19.5 * 3_600_000);
			for (let i = 0; i < 12; i++) await s.stay(ctx, customerId, resortDay(-i * 3 - 1), resortDay(-i * 3));
			const ids = await s.service(ctx);
			for (let i = 0; i < 9; i++) await s.visit(ctx, ids, now - i * 5 * 3_600_000 - 1000, { reportCustomerId: customerId, confirmationCode: `V-${i}` });
		});
		const keys: string[] = [];
		const times: number[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const result = await s.owner.run(async ctx => {
				const calls = countPaginate(ctx);
				const page = await handler(customerTimeline)(ctx, { customerId, cursor });
				vi.restoreAllMocks();
				expect(calls()).toBe(0);
				return page;
			});
			expect(result.partial).toBe(false);
			expect(result.events.length).toBeGreaterThan(0);
			keys.push(...result.events.map(event => event.key));
			times.push(...result.events.map(event => event.at));
			cursor = result.next;
			pages++;
		} while (cursor !== null && pages < 20);
		// 42 receipts, 12 stays, 9 visits and the profile's created row.
		expect(keys).toHaveLength(42 + 12 + 9 + 1);
		expect(new Set(keys).size).toBe(keys.length);
		expect(times).toEqual([...times].sort((a, b) => b - a));
		expect(pages).toBeGreaterThanOrEqual(4);
	});

	it('merges source ranges without skipping an event a full range has not reached yet', () => {
		const event = (at: number, key: string) => ({ at, key, build: async () => null });
		const full = { events: Array.from({ length: TIMELINE_PAGE + 1 }, (_, i) => event(1000 - i, `a${i}`)), full: true, lastAt: 1000 - TIMELINE_PAGE };
		// The short source's older event waits until the full one has passed its time.
		const short = { events: [event(999.5, 'b0'), event(900, 'b1')], full: false, lastAt: 900 };
		const first = mergePage([full, short], null);
		expect(first.page.map(row => row.key)).toEqual(['a0', 'b0', ...Array.from({ length: TIMELINE_PAGE - 2 }, (_, i) => `a${i + 1}`)]);
		expect(first.next).toEqual({ before: first.page[first.page.length - 1].at, inclusive: false });
		// More than a page at one instant: shown together, then moved past.
		const tied = { events: Array.from({ length: TIMELINE_PAGE + 1 }, (_, i) => event(500, `t${i}`)), full: true, lastAt: 500 };
		const stuck = mergePage([tied], { before: 500, inclusive: true });
		expect(stuck).toMatchObject({ stuck: true, next: { before: 500, inclusive: false } });
		expect(stuck.page).toHaveLength(TIMELINE_PAGE + 1);
	});

	it('includes profiles merged in through the whole merge chain, with merges and stay link changes', async () => {
		const s = await setup();
		const [a, b, c] = [await s.create('Mia A'), await s.create('Mia B'), await s.create('Mia C')];
		const now = Date.now();
		const visitId = await s.t.run(async ctx => s.visit(ctx, await s.service(ctx), now - DAY, { reportCustomerId: a }));
		const bookingId = await s.owner.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'pool-villa', guestName: 'Mia', guestPhone: '+66 81 111 2222', checkIn: resortDay(5), checkOut: resortDay(7), guests: 2, confirmed: true, notifyGuest: false });
		await s.owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId, customerId: a, expected: { customerId: null, source: null, review: false } });
		await s.merge(a, b);
		await s.merge(b, c, 1, 0);
		const result = await s.timeline(c);
		expect(result.partial).toBe(false);
		// A's visit keeps A's id after both merges; it shows on C, naming where it came from.
		expect(result.events.find(event => event.key === visitId)).toMatchObject({ kind: 'visit', from: 'Mia A' });
		// The stay moved with the merges; its link changes show too.
		expect(result.events.find(event => event.kind === 'stay')).toMatchObject({ bookingId, from: null });
		expect(result.events.filter(event => event.kind === 'link').map(event => 'change' in event && event.change)).toEqual(expect.arrayContaining(['linked', 'merged']));
		const merges = result.events.filter(event => event.kind === 'profile' && event.change === 'merged');
		expect(merges).toEqual([expect.objectContaining({ other: { id: b, name: 'Mia B', into: false }, movedStays: 1 })]);
	});

	it('stays within Convex transaction limits for a very long merge chain and says the page is partial', { timeout: 120_000 }, async () => {
		const s = await setup({ transactionLimits: true });
		const root = await s.create('Heavy');
		// 25 merged profiles with 100 stays each: their link history alone is more ranges than one page may read.
		for (let p = 0; p < 25; p++) {
			await s.t.run(async ctx => {
				const alias = await ctx.db.insert('customers', { name: `Alias ${p}`, revision: 1, mergedInto: root, mergedAt: 1, archivedAt: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
				for (let i = 0; i < 100; i++) await s.stay(ctx, alias, resortDay(-400 + i), resortDay(-399 + i));
			});
		}
		const result = await s.timeline(root);
		expect(result.partial).toBe(true);
		expect(result.events.length).toBeGreaterThan(0);
	});

	it('is for company-wide staff with the customers capability only', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const refused = 'Customers is open to company-wide staff only until customers have branches.';
		await expect(s.manager.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null })).rejects.toThrow(refused);
		await expect(s.manager.query(api.pos.customerHistory.customerBalances, { customerId })).rejects.toThrow(refused);
		await expect(s.manager.query(api.pos.customerHistory.customerUnpaid, { customerId })).rejects.toThrow(refused);
		await expect(s.t.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null })).rejects.toThrow();
		await expect(s.timeline(customerId, 'not-a-cursor')).rejects.toThrow('This page link is out of date');
	});
});

describe('packages & vouchers', () => {
	it('shows balances, end dates and last use, marks those ending within 30 days, and follows merges to the kept customer', async () => {
		const s = await setup();
		const [source, kept] = [await s.create('Mia old'), await s.create('Mia')];
		const now = Date.now();
		const ids = await s.t.run(async ctx => ({
			soon: await s.grant(ctx, source, { total: 5, left: 3, expiresAt: now + 10 * DAY, issuedAt: now - 30 * DAY, usedAt: now - 2 * DAY }),
			later: await s.voucher(ctx, source, { face: 300000, left: 120000, expiresAt: now + 200 * DAY, issuedAt: now - 10 * DAY, spentAt: now - DAY, name: 'Birthday gift' }),
			used: await s.grant(ctx, kept, { total: 2, left: 0, expiresAt: now + 50 * DAY, issuedAt: now - 5 * DAY }),
			ended: await s.voucher(ctx, kept, { face: 100000, left: 100000, expiresAt: now - DAY, issuedAt: now - 400 * DAY }),
			paused: await s.grant(ctx, kept, { total: 3, left: 3, expiresAt: now + 5 * DAY, issuedAt: now - 5 * DAY, pause: true }),
			open: await s.voucher(ctx, kept, { face: 50000, left: 50000, expiresAt: null, issuedAt: now - 3 * DAY }),
		}));
		await s.merge(source, kept);
		const ledger = await s.owner.query(api.pos.customerHistory.customerBalances, { customerId: kept });
		expect(ledger.partial).toBe(false);
		// Usable first, soonest end first (no end last), then the rest.
		expect(ledger.items.map(item => item.id)).toEqual([ids.paused, ids.soon, ids.later, ids.open, ids.used, ids.ended]);
		const item = (id: string) => ledger.items.find(row => row.id === id)!;
		expect(item(ids.soon)).toMatchObject({ kind: 'package', label: 'Spa 5', balance: 3, total: 5, state: 'active', expiringSoon: true, lastUsedAt: now - 2 * DAY, from: 'Mia old', branch: expect.any(String) });
		expect(item(ids.soon).validThrough).toBe(now + 10 * DAY - 1);
		expect(item(ids.later)).toMatchObject({ kind: 'voucher', label: 'Birthday gift', balance: 120000, state: 'active', expiringSoon: false, lastUsedAt: now - DAY, from: 'Mia old' });
		// A paused package's end doesn't run out while paused, so it isn't flagged.
		expect(item(ids.paused)).toMatchObject({ state: 'paused', expiringSoon: false });
		expect(item(ids.used)).toMatchObject({ state: 'used', balance: 0, expiringSoon: false, lastUsedAt: null, from: null });
		expect(item(ids.ended)).toMatchObject({ state: 'expired', expiringSoon: false });
		expect(item(ids.open)).toMatchObject({ validThrough: null, expiringSoon: false });
		expect(ledger.summary).toEqual({ voucherBalance: 170000, sessions: 6, instruments: 4, expiringSoon: 1 });
		// The merged profile's timeline events follow it too.
		const history = await s.timeline(kept);
		expect(history.events.filter(event => event.kind === 'package' && event.from === 'Mia old').map(event => 'change' in event && event.change)).toEqual(['use', 'issue']);
		expect(history.events.find(event => event.kind === 'voucher' && event.change === 'spend')).toMatchObject({ label: 'Birthday gift', before: 300000, after: 120000 });
	});
});

describe('unpaid', () => {
	async function bills() {
		const s = await setup();
		const customerId = await s.create('Mia');
		const hours = { workingHours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '00:00', end: '23:59' })), breaks: [] };
		const nok = await s.owner.mutation(api.services.commands.createStaff.createStaff, { name: 'Nok', role: 'Therapist', color: '#abc', ...hours });
		const serviceId = await s.owner.mutation(api.services.commands.createService.createService, {
			slug: 'thai-massage', name: 'Thai massage', description: '', category: 'Massage', durationMin: 60, bufferMin: 15, price: 120000, currency: 'THB', staffIds: [nok],
		});
		const { couponId } = await s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'SPA-500', benefit: { kind: 'fixed', amount: 50000 }, scope: 'services', minEligibleSubtotal: 150000, terms: 'Spa only.' });
		await s.owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
		const add = (item: FunctionArgs<typeof api.pos.commands.addItem.addItem>['item'], orderId?: Id<'orders'>) => s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item });
		const link = (orderId: Id<'orders'>) => s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
		const view = async (orderId: Id<'orders'>) => (await s.owner.query(api.pos.orders.getOrder, { orderId, view: 'checkout' }))!;
		const unpaid = () => s.owner.query(api.pos.customerHistory.customerUnpaid, { customerId });
		return { ...s, customerId, serviceId, add, link, view, unpaid };
	}

	it("prices every open bill as Checkout shows it: discounts, coupons, appointments, attached stays and deposits", async () => {
		const s = await bills();
		// Discounts and a coupon: two services, one with a staff discount, and the coupon's row shares.
		const { orderId: coupon, lineId } = await s.add({ kind: 'service', serviceId: s.serviceId });
		await s.add({ kind: 'service', serviceId: s.serviceId }, coupon);
		await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId, discount: { type: 'percent', value: 1250 } });
		await s.owner.mutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon, { orderId: coupon, code: 'spa-500' });
		await s.link(coupon);
		// An appointment on the bill.
		const start = Date.now() + 3 * 3_600_000;
		const appointmentId = await s.t.run(async ctx => insertFixture(ctx, 'appointments', {
			serviceId: s.serviceId, staffId: (await ctx.db.query('staff').first())!._id, start, end: start + 3_600_000, blockedUntil: start + 4_500_000, guestName: 'Mia', guestPhone: '+66 82 000 1111',
			source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 120000, currency: 'THB', confirmationCode: 'SVC-1', accessToken: 'tok', createdAt: Date.now(),
		}));
		const { orderId: visit } = await s.owner.mutation(api.pos.commands.attach.attach, { appointmentId, customerId: s.customerId });
		// An attached stay with a deposit paid online, plus an extra.
		const bookingId = await s.t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId: s.propertyId, guestName: 'Mia', guestPhone: '+66 81 234 5678', checkIn: resortDay(1), checkOut: resortDay(4), guests: 2, nights: 3, subtotal: 3000000, discountAmount: 0,
			total: 3000000, currency: 'THB', amountPaid: 1000000, paymentStatus: 'pending', status: 'confirmed', confirmationCode: 'CONF-MIA', createdAt: Date.now(),
		}));
		const { orderId: stay } = await s.owner.mutation(api.pos.commands.attach.attach, { bookingId, customerId: s.customerId });
		await s.add({ kind: 'extra', name: 'Water', price: 5000 }, stay);
		// A plain bill of extras with an amount discount.
		const { orderId: extras, lineId: water } = await s.add({ kind: 'extra', name: 'Water', price: 7000 });
		await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: water, qtyChange: 2 });
		await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: water, discount: { type: 'amount', value: 1001 } });
		await s.link(extras);

		const result = await s.unpaid();
		const expected = new Map<string, number>();
		for (const orderId of [coupon, visit, stay, extras]) expected.set(orderId, (await s.view(orderId)).totals.due);
		expect(result.bills.map(bill => [bill._id, bill.due])).toEqual(expect.arrayContaining([...expected.entries()]));
		expect(result.bills).toHaveLength(4);
		expect((await s.view(coupon)).totals.coupon).toBe(50000);
		expect((await s.view(stay)).totals.deposit).toBe(1000000);
		expect(result).toMatchObject({ counted: 4, moreBills: false, otherCurrency: false, needsCheck: 0 });
		expect(result.total).toBe([...expected.values()].reduce((sum, due) => sum + due, 0));
	});

	it('takes what a split payment in progress has already taken off the bill, as Checkout does', async () => {
		const s = await bills();
		const { orderId } = await s.add({ kind: 'extra', name: 'Tea', price: 60000 });
		await s.link(orderId);
		await s.t.run(ctx => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'attempts' }));
		const tillId = (await s.owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey: 'test-payment-device-aaaa', loadedMode: 'attempts', loadedRevision: 0 })).tillId;
		const order = (await s.view(orderId)).order;
		const customer = (await s.t.run(ctx => ctx.db.get(s.customerId)))!;
		const load = { tillId, deviceKey: 'test-payment-device-aaaa', loadedMode: 'attempts' as const, loadedRevision: 0 };
		const started = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
			orderId, tillId, tabKey: 'test-payment-tab-aaaaaaaa', load, clientKey: 'attempt-a', expectedRevision: order.revision, expectedDue: 60000,
			businessDate: resortTodayIso(), customers: [{ customerId: s.customerId, revision: customer.revision ?? 0 }], vouchers: [],
			legs: [{ key: 'card-1', method: 'card', amount: 20000 }, { key: 'cash-1', method: 'cash', amount: 40000 }],
		});
		if (started.status !== 'ready') throw new Error(JSON.stringify(started));
		const owner = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey: 'test-payment-tab-aaaaaaaa' };
		await s.owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...owner, load, legKey: 'card-1' });
		await s.owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...owner, legKey: 'card-1', outcome: 'taken' });
		const attempt = (await s.t.run(ctx => ctx.db.get(started.attempt.attemptId)))!;
		const result = await s.unpaid();
		expect(result.bills).toEqual([expect.objectContaining({ _id: orderId, due: 40000, paying: true, check: false })]);
		expect(result.bills[0].due).toBe(stillToCollect(attempt.reviewedRequest.due, attempt.reviewedRequest.vouchers, attempt.legs));
		expect(result.total).toBe(40000);
		// A payment that stopped collecting can't be priced here: listed, not added up.
		await s.t.run(ctx => ctx.db.patch(attempt._id, { status: 'refused' }));
		expect(await s.unpaid()).toMatchObject({ total: 0, counted: 0, needsCheck: 1, bills: [expect.objectContaining({ check: true })] });
	});

	it('counts the latest 20 open bills, flags more and other currencies, and stays within its read bounds', async () => {
		const s = await bills();
		await s.t.run(async ctx => {
			for (let i = 0; i < 21; i++) {
				const orderId = await insertFixture(ctx, 'orders', { customerId: s.customerId, status: 'draft', hasItems: true, itemCount: 1, total: 1000, due: 1000, currency: i === 20 ? 'USD' : 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: i, updatedAt: i, orderNumber: i + 1 });
				await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Water', qty: 1, unitPrice: 1000, currency: i === 20 ? 'USD' : 'THB', createdAt: i });
			}
		});
		const result = await s.owner.run(async ctx => {
			const calls = countPaginate(ctx);
			const value = await handler(customerUnpaid)(ctx, { customerId: s.customerId });
			vi.restoreAllMocks();
			expect(calls()).toBe(0);
			return value;
		});
		expect(result.bills).toHaveLength(20);
		// The newest (USD) bill is listed but not added up.
		expect(result).toMatchObject({ moreBills: true, otherCurrency: true, counted: 19, total: 19 * 1000 });
	});
});

describe('balances read bounds', () => {
	it('reads no paginate and marks the ledger partial past 50 instruments a profile', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const now = Date.now();
		await s.t.run(async ctx => { for (let i = 0; i < 51; i++) await s.voucher(ctx, customerId, { face: 1000, left: 1000, expiresAt: now + (i + 40) * DAY, issuedAt: now - i }); });
		const result = await s.owner.run(async ctx => {
			const calls = countPaginate(ctx);
			const value = await handler(customerBalances)(ctx, { customerId });
			vi.restoreAllMocks();
			expect(calls()).toBe(0);
			return value;
		});
		expect(result.items).toHaveLength(50);
		expect(result.partial).toBe(true);
	});
});

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
