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
import { countedReads, openBillDue } from './pos/private/openBills';
import { requireStaff } from './auth/model';
import { readCommerceSettings } from './commerce/model';
import { mergePage, TIMELINE_PAGE } from './pos/private/customerTimeline';
import { stillToCollect } from './shared/orderMath';
import { resortMidnight, resortTodayIso } from './shared/time';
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
	const grant = async (ctx: MutationCtx, ownerId: Id<'customers'>, fields: { total: number; left: number; expiresAt: number; issuedAt: number; usedAt?: number; pause?: boolean; name?: string; serviceIds?: Id<'services'>[] }) => {
		const name = fields.name ?? 'Spa 5';
		const orderId = await receipt(ctx, ownerId, fields.issuedAt - 1000);
		const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'package', name, qty: 1, unitPrice: 500000, currency: 'THB', createdAt: fields.issuedAt });
		const packageId = await ctx.db.insert('packages', { name, status: 'active', sort: 0, revision: 0 });
		const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name, price: 500000, validityDays: 180, allowTransfer: true, contents: [], estimatedSplit: [] });
		const grantId = await ctx.db.insert('sessionGrants', {
			ownerId, packageVersionId, branchId, orderId, lineId, contentKey: 'massage', total: fields.total, used: fields.total - fields.left, paidUnits: fields.left, goodwillUnits: 0,
			paidShare: 500000, returnedUnits: 0, expiresAt: fields.expiresAt, issuedTerms: { expiresAt: fields.expiresAt, serviceIds: fields.serviceIds ?? [], allowTransfer: true },
			settingsRevision, terms, revision: 1, grantServiceIds: [], ...(fields.pause ? { pause: { startedAt: fields.issuedAt } } : {}),
		});
		await ctx.db.insert('sessionUses', { grantId, kind: 'issue', sourceKey: `issue:${grantId}`, createdAt: fields.issuedAt, actor: 'owner', guestFact: 'Sessions purchased', before: { paid: 0, goodwill: 0 }, after: { paid: fields.total, goodwill: 0 } });
		if (fields.usedAt) await ctx.db.insert('sessionUses', { grantId, kind: 'use', sourceKey: `use:${grantId}`, createdAt: fields.usedAt, actor: 'owner', guestFact: 'Used for a visit', before: { paid: fields.left + 1, goodwill: 0 }, after: { paid: fields.left, goodwill: 0 } });
		return grantId;
	};
	/** A gift voucher owned by `customerId` with `left` of `face`, ending `expiresAt` (null: never). */
	const voucher = async (ctx: MutationCtx, customerId: Id<'customers'>, fields: { face: number; left: number; expiresAt: number | null; issuedAt: number; spentAt?: number; name?: string; pause?: boolean; held?: boolean }) => {
		const orderId = await receipt(ctx, customerId, fields.issuedAt - 1000);
		const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'voucher', name: 'Gift voucher', qty: 1, unitPrice: fields.face, currency: 'THB', createdAt: fields.issuedAt });
		const voucherId = await ctx.db.insert('vouchers', {
			faceValue: fields.face, paidBalance: fields.left, goodwillBalance: 0, status: 'active', branchId, customerId, ...(fields.name ? { name: fields.name } : {}),
			source: { kind: 'sale', orderId, lineId }, issuedExpiresAt: fields.expiresAt, effectiveExpiresAt: fields.expiresAt, revision: 1, settingsRevision, terms,
			...(fields.pause ? { pause: { startedAt: fields.issuedAt } } : {}), ...(fields.held ? { pendingReturnId: await heldBy(ctx, orderId) } : {}),
		});
		await ctx.db.insert('voucherEntries', { voucherId, kind: 'issue', sourceKey: `issue:${voucherId}`, createdAt: fields.issuedAt, actor: 'owner', guestFact: 'Voucher purchased', before: { paid: 0, goodwill: 0 }, after: { paid: fields.face, goodwill: 0 } });
		if (fields.spentAt) await ctx.db.insert('voucherEntries', { voucherId, kind: 'spend', sourceKey: `spend:${voucherId}`, createdAt: fields.spentAt, actor: 'owner', guestFact: 'Used at checkout', before: { paid: fields.face, goodwill: 0 }, after: { paid: fields.left, goodwill: 0 } });
		return voucherId;
	};
	/** A return in progress on the receipt, which holds the instrument it would credit. */
	const heldBy = (ctx: MutationCtx, orderId: Id<'orders'>) => ctx.db.insert('orderReturns', {
		orderId, key: `return:${orderId}`, fingerprint: 'f', parts: [], effectsApplied: [], claims: [], voucherCredits: [], status: 'authorized',
		operator: 'owner', tillId: 'till', operatorRevision: 0, reason: 'Changed mind', createdAt: 1,
	});
	/** Every page of a customer's timeline, in order. */
	const allEvents = async (customerId: Id<'customers'>) => {
		const events = [];
		let cursor: string | null = null;
		for (let page = 0; page < 20; page++) {
			const result: Awaited<ReturnType<typeof timeline>> = await timeline(customerId, cursor);
			events.push(...result.events);
			cursor = result.next;
			if (cursor === null) break;
		}
		return events;
	};
	const balances = (customerId: Id<'customers'>, today = resortDay(0)) => owner.query(api.pos.customerHistory.customerBalances, { customerId, today });
	return { t, owner, manager, branchId, propertyId, create, timeline, allEvents, merge, stay, receipt, tender, service, visit, grant, voucher, balances };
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

	it("counts a commerce return at its recorded value, voucher credit included, as Checkout's receipt does", async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const now = Date.now();
		const snapshot = (returnedAmount: number) => ({
			label: 'Spa oil', settingsRevision, terms, paidShare: 60000, vatBase: 60000, goodwillDiscounts: [], tenderCells: [{ kind: 'external' as const, amount: 60000 }],
			returnedUnits: returnedAmount ? 1 : 0, returnedAmount, contents: [], chosenVariants: [],
		});
		const [split, voucherOnly] = await s.t.run(async ctx => {
			// ฿600 returned: ฿400 paid out in cash, ฿200 credited to a voucher.
			const split = await s.receipt(ctx, customerId, now - 2 * DAY, { total: 60000, returnedTotal: 40000 });
			await s.tender(ctx, split, 60000);
			await insertFixture(ctx, 'orderLines', { orderId: split, kind: 'product', name: 'Spa oil', qty: 1, unitPrice: 60000, currency: 'THB', createdAt: 1, saleSnapshot: snapshot(60000) });
			// ฿200 returned to a voucher only: no cash out.
			const voucherOnly = await s.receipt(ctx, customerId, now - DAY, { total: 60000, returnedTotal: 0 });
			await s.tender(ctx, voucherOnly, 60000);
			await insertFixture(ctx, 'orderLines', { orderId: voucherOnly, kind: 'product', name: 'Spa oil', qty: 1, unitPrice: 60000, currency: 'THB', createdAt: 1, saleSnapshot: snapshot(20000) });
			return [split, voucherOnly];
		});
		const result = await s.timeline(customerId);
		expect(result.events.find(event => event.key === split)).toMatchObject({ refunded: 60000 });
		expect(result.events.find(event => event.key === voucherOnly)).toMatchObject({ refunded: 20000 });

		// A split return still open: ฿30 paid out, a second ฿20 payout pending, rows not written yet.
		const open = await s.t.run(async ctx => {
			const orderId = await s.receipt(ctx, customerId, now - 3 * DAY, { total: 60000, returnedTotal: 3000 });
			await s.tender(ctx, orderId, 60000);
			await insertFixture(ctx, 'orderLines', { orderId, kind: 'product', name: 'Spa oil', qty: 1, unitPrice: 60000, currency: 'THB', createdAt: 1, saleSnapshot: snapshot(0) });
			await ctx.db.insert('orderReturns', {
				orderId, key: `return:${orderId}`, fingerprint: 'f', parts: [], effectsApplied: [], voucherCredits: [], status: 'authorized',
				claims: [{ key: 'a', method: 'cash', amount: 3000, state: 'given', dueAt: 1, operator: 'owner' }, { key: 'b', method: 'transfer', amount: 2000, state: 'owed', dueAt: 1, operator: 'owner' }],
				operator: 'owner', tillId: 'till', operatorRevision: 1, reason: 'Changed mind', createdAt: now - 3 * DAY,
			});
			return orderId;
		});
		expect((await s.timeline(customerId)).events.find(event => event.key === open)).toMatchObject({ refunded: 3000 });

		// 21 refunds: the capped read can't see them all, so the refunds show as unknown rather than too low.
		const many = await s.t.run(async ctx => {
			const orderId = await s.receipt(ctx, customerId, now - 4 * DAY, { total: 210000 });
			await s.tender(ctx, orderId, 210000);
			const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Water', qty: 21, unitPrice: 10000, currency: 'THB', createdAt: 1 });
			for (let i = 0; i < 21; i++) {
				await ctx.db.insert('orderRefunds', { orderId, lineId, method: 'cash', amount: 1000, currency: 'THB', reason: 'Refund', idempotencyKey: `refund-${i}`, createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: now - 4 * DAY + i, businessDate: resortDay(-4) });
			}
			return orderId;
		});
		const truncated = await s.timeline(customerId);
		expect(truncated.events.find(event => event.key === many)).toMatchObject({ refunded: null });
		expect(truncated.partial).toBe(true);
	});

	it('pages with fixed manual pages and no paginate, showing every event once in order', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const now = Date.now();
		await s.t.run(async ctx => {
			for (let i = 0; i < 37; i++) await s.receipt(ctx, customerId, now - (i + 1) * 3_600_000);
			// Five receipts at one instant straddle the first page's end: the cursor resumes inside them.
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

	it('merges source ranges without skipping a row a full range has not reached yet', () => {
		const item = (at: number, source: string, ct: number, shown = true) => ({ position: { at, source, ct }, event: shown ? { key: `${source}${ct}`, build: async () => null } : null });
		const full = { items: Array.from({ length: TIMELINE_PAGE + 1 }, (_, i) => item(1000 - i, 'a', i)), full: true };
		// The short source's older row waits until the full one has read past it.
		const short = { items: [item(999.5, 'b', 0), item(900, 'b', 1)], full: false };
		const first = mergePage([full, short]);
		expect(first.page.map(row => row.event!.key)).toEqual(['a0', 'b0', ...Array.from({ length: TIMELINE_PAGE - 2 }, (_, i) => `a${i + 1}`)]);
		expect(first.next).toEqual({ at: 1000 - (TIMELINE_PAGE - 2), source: 'a', ct: TIMELINE_PAGE - 2 });
		// Rows at one instant are ordered by source, then newest `_creationTime`; a row with no event still moves the page on.
		const tied = { items: Array.from({ length: TIMELINE_PAGE + 1 }, (_, i) => item(500, 'c', 100 - i, i % 2 === 0)), full: true };
		const same = mergePage([tied, { items: [item(500, 'b', 1)], full: false }]);
		expect(same.page[0].position.source).toBe('b');
		expect(same.page).toHaveLength(TIMELINE_PAGE);
		expect(same.next).toEqual({ at: 500, source: 'c', ct: 100 - (TIMELINE_PAGE - 2) });
		expect([...new Set(same.page.map(row => row.position.at))]).toEqual([500]);
	});

	it('pages through more than a page of rows at one instant across several sources, each once, none skipped', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const day = resortDay(-3);
		const instant = resortMidnight(day);
		await s.t.run(async ctx => {
			const ids = await s.service(ctx);
			for (let i = 0; i < 22; i++) {
				await s.stay(ctx, customerId, day, resortDay(-1));
				await s.receipt(ctx, customerId, instant);
				await s.visit(ctx, ids, instant, { reportCustomerId: customerId, confirmationCode: `T-${i}` });
			}
		});
		const keys: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const result = await s.timeline(customerId, cursor);
			expect(result.partial).toBe(false);
			keys.push(...result.events.map(event => event.key));
			cursor = result.next;
			pages++;
		} while (cursor !== null && pages < 20);
		// 22 stays, receipts and visits at one instant, and the profile's created row.
		expect(keys).toHaveLength(66 + 1);
		expect(new Set(keys).size).toBe(keys.length);
		expect(pages).toBe(4);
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
		// Both merges show once each: B into C on C, and A into B from B (A's and B's copies as the merged one are left out).
		const merges = result.events.filter(event => event.kind === 'profile' && event.change === 'merged');
		expect(merges).toEqual([
			expect.objectContaining({ from: null, other: { id: b, name: 'Mia B', into: false }, movedStays: 1 }),
			expect.objectContaining({ from: 'Mia B', other: { id: a, name: 'Mia A', into: false }, movedStays: 1 }),
		]);
		expect(result.events.filter(event => event.kind === 'profile' && event.change === 'merge_started')).toHaveLength(2);
		expect(result.events.filter(event => event.kind === 'profile' && event.change === 'created').map(event => event.from).sort()).toEqual(['Mia A', 'Mia B', null]);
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
		// A newer receipt never empties the page: its refunds are read from the kept part of the budget, or marked unknown.
		const receiptId = await s.t.run(async ctx => {
			const orderId = await s.receipt(ctx, root, Date.now(), { receiptNumber: 99 });
			await s.tender(ctx, orderId, 100000);
			return orderId;
		});
		const after = await s.timeline(root);
		expect(after.partial).toBe(true);
		expect(after.events.length).toBeGreaterThanOrEqual(result.events.length);
		expect(after.events.find(event => event.key === receiptId)).toMatchObject({ kind: 'receipt', title: 'Receipt R-000099' });
	});

	it("reads the kept profile's own rows first, so a merge tree that uses up the budget still shows its receipts", async () => {
		const s = await setup();
		const root = await s.create('Kept');
		const receiptId = await s.t.run(async ctx => {
			const orderId = await s.receipt(ctx, root, Date.now() - DAY, { receiptNumber: 7 });
			await s.tender(ctx, orderId, 100000);
			// 150 merged profiles carrying large notes: discovering them alone passes the budget.
			const notes = 'x'.repeat(60_000);
			const alias = (into: Id<'customers'>, i: number) => ctx.db.insert('customers', { name: `Alias ${i}`, notes, revision: 1, mergedInto: into, mergedAt: 1, archivedAt: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
			const first = await alias(root, 0);
			for (let i = 1; i < 75; i++) await alias(root, i);
			for (let i = 75; i < 150; i++) await alias(first, i);
			return orderId;
		});
		const result = await s.timeline(root);
		expect(result.partial).toBe(true);
		expect(result.events.find(event => event.key === receiptId)).toMatchObject({ kind: 'receipt', title: 'Receipt R-000007' });
	});

	it('is for company-wide staff with the customers capability only', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const refused = 'Customers is open to company-wide staff only until customers have branches.';
		await expect(s.manager.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null })).rejects.toThrow(refused);
		await expect(s.manager.query(api.pos.customerHistory.customerBalances, { customerId, today: resortDay(0) })).rejects.toThrow(refused);
		await expect(s.manager.query(api.pos.customerHistory.customerUnpaid, { customerId, today: resortDay(0) })).rejects.toThrow(refused);
		await expect(s.t.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null })).rejects.toThrow();
		await expect(s.timeline(customerId, 'not-a-cursor')).rejects.toThrow('This page link is out of date');
		// A forged cursor is refused before any range is built from it.
		// Only the exact source kinds the server emits, and visit sources only for the statuses it reads.
		for (const forged of ['[1e100,1,"c-receipt:abc"]', '[1,1,"x"]', '[-1,1,"c-receipt:abc"]', '[1,1e100,"c-receipt:abc"]', '[1,1,"z-other:abc"]', '[1,1,"d-report:booked:abc"]', '[1,1,"c-receipt:ABC!"]']) {
			await expect(s.timeline(customerId, forged)).rejects.toThrow('This page link is out of date');
		}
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
			used: await s.grant(ctx, kept, { total: 2, left: 0, expiresAt: now + 50 * DAY, issuedAt: now - 5 * DAY, name: 'Used pack' }),
			ended: await s.voucher(ctx, kept, { face: 100000, left: 100000, expiresAt: now - DAY, issuedAt: now - 400 * DAY, name: 'Ended gift' }),
			paused: await s.grant(ctx, kept, { total: 3, left: 3, expiresAt: now + 5 * DAY, issuedAt: now - 5 * DAY, pause: true, name: 'Paused pack' }),
			open: await s.voucher(ctx, kept, { face: 50000, left: 50000, expiresAt: null, issuedAt: now - 3 * DAY, name: 'Open gift' }),
			// Checkout can't spend these now: one paused, one held by a return in progress.
			pausedVoucher: await s.voucher(ctx, kept, { face: 40000, left: 40000, expiresAt: now + 300 * DAY, issuedAt: now - 3 * DAY, pause: true, name: 'Paused gift' }),
			held: await s.voucher(ctx, kept, { face: 30000, left: 30000, expiresAt: now + 20 * DAY, issuedAt: now - 3 * DAY, held: true, name: 'Held gift' }),
		}));
		await s.merge(source, kept);
		const ledger = await s.balances(kept);
		expect(ledger.partial).toBe(false);
		// Spendable first, soonest end first (no end last); then paused or held; then the rest. Each row is keyed by its place, never an id.
		expect(ledger.items.map(item => item.label)).toEqual(['Spa 5', 'Birthday gift', 'Open gift', 'Paused pack', 'Held gift', 'Paused gift', 'Used pack', 'Ended gift']);
		expect(ledger.items.map(item => item.id)).toEqual(['package:0', 'voucher:1', 'voucher:2', 'package:3', 'voucher:4', 'voucher:5', 'package:6', 'voucher:7']);
		const item = (label: string) => ledger.items.find(row => row.label === label)!;
		expect(item('Spa 5')).toMatchObject({ kind: 'package', balance: 3, total: 5, state: 'active', expiringSoon: true, lastUsedAt: now - 2 * DAY, from: 'Mia old', branch: expect.any(String) });
		expect(item('Spa 5').validThrough).toBe(now + 10 * DAY - 1);
		expect(item('Birthday gift')).toMatchObject({ kind: 'voucher', balance: 120000, state: 'active', expiringSoon: false, lastUsedAt: now - DAY, from: 'Mia old' });
		// A paused package's end doesn't run out while paused, so it isn't flagged.
		expect(item('Paused pack')).toMatchObject({ state: 'paused', expiringSoon: false });
		expect(item('Used pack')).toMatchObject({ state: 'used', balance: 0, expiringSoon: false, lastUsedAt: null, from: null });
		expect(item('Ended gift')).toMatchObject({ state: 'expired', expiringSoon: false });
		expect(item('Open gift')).toMatchObject({ validThrough: null, expiringSoon: false });
		expect(item('Paused gift')).toMatchObject({ state: 'paused', balance: 40000 });
		expect(item('Held gift')).toMatchObject({ state: 'held', balance: 30000, expiringSoon: false });
		// No voucher or package id reaches the screen: not in the ledger, the timeline, or any page's cursor.
		const pages: unknown[] = [];
		let cursor: string | null = null;
		do {
			const page: Awaited<ReturnType<typeof s.timeline>> = await s.timeline(kept, cursor);
			pages.push(page);
			cursor = page.next;
		} while (cursor !== null && pages.length < 20);
		const shown = JSON.stringify([ledger, pages]);
		for (const id of Object.values(ids)) expect(shown).not.toContain(id);
		expect(pages.length).toBeGreaterThan(1);
		// Balances add up only what Checkout could spend now.
		expect(ledger.summary).toEqual({ voucherBalance: 170000, creditBalance: 0, creditUsable: false, sessions: 3, instruments: 3, expiringSoon: 1, incomplete: false });
		// The merged profile's timeline events follow it too.
		const history = { events: await s.allEvents(kept) };
		expect(history.events.filter(event => event.kind === 'package' && event.from === 'Mia old').map(event => 'change' in event && event.change)).toEqual(['use', 'issue']);
		expect(history.events.find(event => event.kind === 'voucher' && event.change === 'spend')).toMatchObject({ label: 'Birthday gift', before: 300000, after: 120000 });
	});

	it('reads spendable vouchers first, so older ended ones never crowd them out, and says when a cap cut the balance', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const now = Date.now();
		await s.t.run(async ctx => {
			// 51 old vouchers whose stored status is still active but which have ended.
			for (let i = 0; i < 51; i++) await s.voucher(ctx, customerId, { face: 1000, left: 1000, expiresAt: now - (i + 2) * DAY, issuedAt: now - 400 * DAY - i });
			await s.voucher(ctx, customerId, { face: 5000, left: 5000, expiresAt: now + 100 * DAY, issuedAt: now - DAY, name: 'Usable gift' });
		});
		const ledger = await s.balances(customerId);
		expect(ledger.items[0]).toMatchObject({ label: 'Usable gift', state: 'active' });
		expect(ledger.summary).toMatchObject({ voucherBalance: 5000, incomplete: false });
		expect(ledger.partial).toBe(true);
	});

	it('still lists the packages and vouchers it read when the read budget runs out', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const now = Date.now();
		await s.t.run(async ctx => {
			// Vouchers with very long names: reading 51 live and 51 ended ones passes the read budget.
			for (let i = 0; i < 55; i++) await s.voucher(ctx, customerId, { face: 1000, left: 1000, expiresAt: now + (i + 40) * DAY, issuedAt: now - i, name: `Live ${i} ${'x'.repeat(70_000)}` });
			for (let i = 0; i < 55; i++) await s.voucher(ctx, customerId, { face: 1000, left: 1000, expiresAt: now - (i + 2) * DAY, issuedAt: now - 400 * DAY - i, name: `Old ${i} ${'x'.repeat(70_000)}` });
		});
		const ledger = await s.balances(customerId);
		expect(ledger.partial).toBe(true);
		expect(ledger.items.length).toBeGreaterThan(0);
		expect(ledger.summary.voucherBalance).toBeGreaterThan(0);
	});

	it("works out ends for the caller's resort day, so a voucher ends at midnight without a refresh", async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		await s.t.run(ctx => s.voucher(ctx, customerId, { face: 5000, left: 5000, expiresAt: resortMidnight(resortDay(1)), issuedAt: Date.now() - DAY, name: 'Tonight gift' }));
		expect((await s.balances(customerId, resortDay(0))).items).toEqual([expect.objectContaining({ label: 'Tonight gift', state: 'active', expiringSoon: true })]);
		expect((await s.balances(customerId, resortDay(1))).items).toEqual([expect.objectContaining({ label: 'Tonight gift', state: 'expired', expiringSoon: false })]);
		await expect(s.balances(customerId, 'not-a-date')).rejects.toThrow('Invalid date');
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
		const unpaid = (today = resortDay(0)) => s.owner.query(api.pos.customerHistory.customerUnpaid, { customerId, today });
		return { ...s, customerId, serviceId, add, link, view, unpaid };
	}

	it('still adds up every bill that fits when the read budget runs out part way', async () => {
		const s = await bills();
		for (let i = 0; i < 20; i++) {
			const { orderId, lineId } = await s.add({ kind: 'extra', name: 'Water', price: 1000 });
			await s.link(orderId);
			// A very long name, so 17 bills fill the budget of 8 MiB.
			await s.t.run(ctx => ctx.db.patch(lineId, { name: 'x'.repeat(480_000) }));
		}
		expect(await s.unpaid()).toMatchObject({ counted: 17, unchecked: 3 });
	});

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
		expect(result).toMatchObject({ counted: 4, moreBills: false, otherCurrency: false, checkPayment: 0, reviewRows: 0, unchecked: 0 });
		expect(result.total).toBe([...expected.values()].reduce((sum, due) => sum + due, 0));

		// The stay changed since it was added: Checkout asks to update the row, so its old quote isn't added up.
		await s.t.run(ctx => ctx.db.patch(bookingId, { total: 3200000, subtotal: 3200000 }));
		expect((await s.view(stay)).lines.some(line => line.sourceIssue)).toBe(true);
		const changed = await s.unpaid();
		expect(changed.bills.find(bill => bill._id === stay)).toMatchObject({ state: 'reviewRows' });
		expect(changed).toMatchObject({ counted: 3, reviewRows: 1, total: result.total - expected.get(stay)! });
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
		// The card charge is sent but not confirmed: Checkout asks staff to check the terminal, so nothing is added up.
		expect(await s.unpaid()).toMatchObject({ total: 0, counted: 0, checkPayment: 1, bills: [expect.objectContaining({ state: 'checkPayment' })] });
		await s.owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...owner, legKey: 'card-1', outcome: 'taken' });
		const attempt = (await s.t.run(ctx => ctx.db.get(started.attempt.attemptId)))!;
		const result = await s.unpaid();
		expect(result.bills).toEqual([expect.objectContaining({ _id: orderId, due: 40000, state: 'paying' })]);
		expect(result.bills[0].due).toBe(stillToCollect(attempt.reviewedRequest.due, attempt.reviewedRequest.vouchers, attempt.legs));
		expect(result.total).toBe(40000);
		// A payment that stopped collecting can't be priced here: listed, not added up.
		await s.t.run(ctx => ctx.db.patch(attempt._id, { status: 'refused' }));
		expect(await s.unpaid()).toMatchObject({ total: 0, counted: 0, checkPayment: 1, bills: [expect.objectContaining({ state: 'checkPayment' })] });
	});

	it("never sends the ids of vouchers funding a payment in getOrder, only their total", async () => {
		const s = await bills();
		const { orderId } = await s.add({ kind: 'extra', name: 'Tea', price: 60000 });
		const voucherId = await s.t.run(async ctx => {
			const voucherId = await s.voucher(ctx, s.customerId, { face: 20000, left: 20000, expiresAt: null, issuedAt: Date.now() - DAY });
			const order = (await ctx.db.get(orderId))!;
			const attemptId = await ctx.db.insert('paymentAttempts', {
				orderId, key: 'attempt-v', fingerprint: 'f', status: 'collecting', owner: 'issuer|owner', tillId: 'till', ownerRevision: 0, createdAt: 1, updatedAt: 1,
				reviewedRequest: { revision: order.revision, due: 60000, customers: [], vouchers: [{ voucherId, paid: 12501, goodwill: 1000 }], businessDate: resortTodayIso(), settingsRevision: 0 },
				legs: [{ key: 'card-1', method: 'card', amount: 46499, state: 'planned' }],
			});
			await ctx.db.patch(orderId, { activeAttemptId: attemptId });
			return voucherId;
		});
		const view = await s.owner.query(api.pos.orders.getOrder, { orderId });
		expect(view?.paymentAttempt).toMatchObject({ voucherAmount: 13501 });
		expect(JSON.stringify(view)).not.toContain(voucherId);
	});

	it("leaves out a bill waiting for a manager's approval or whose coupon no longer fits, as Checkout refuses both", async () => {
		const s = await bills();
		const cashier = s.t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
		await s.owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier@example.com', role: 'cashier', branchIds: [s.branchId] });
		await cashier.mutation(api.auth.staffAccess.claimInvite, {});
		const { orderId: approval, lineId } = await s.add({ kind: 'extra', name: 'Tea', price: 60000 });
		await s.link(approval);
		await cashier.mutation(api.pos.staffApprovals.create, { orderId: approval, reason: 'Regular guest', payload: { kind: 'discount', lineId, discount: { type: 'percent', value: 2000 } } });
		const { orderId: coupon } = await s.add({ kind: 'service', serviceId: s.serviceId });
		await s.add({ kind: 'service', serviceId: s.serviceId }, coupon);
		await s.owner.mutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon, { orderId: coupon, code: 'spa-500' });
		await s.link(coupon);
		const before = await s.unpaid();
		expect(before.bills.find(bill => bill._id === approval)).toMatchObject({ state: 'awaitingApproval' });
		expect(before.bills.find(bill => bill._id === coupon)).toMatchObject({ state: 'due' });
		// The marketer pauses the coupon: payment would now refuse it, though the order still stores no problem.
		const couponId = (await s.t.run(ctx => ctx.db.get(coupon)))!.promotion!.couponId;
		await s.owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'paused' });
		expect((await s.t.run(ctx => ctx.db.get(coupon)))!.promotion!.problem).toBeUndefined();
		const after = await s.unpaid();
		expect(after.bills.find(bill => bill._id === coupon)).toMatchObject({ state: 'couponReview' });
		expect(after).toMatchObject({ total: 0, counted: 0, awaitingApproval: 1, couponReview: 1 });
		// A payment started but with nothing instructed yet can still be cancelled: the coupon is still checked.
		const view = (await s.view(coupon)).order;
		const attemptId = await s.t.run(async ctx => {
			const id = await ctx.db.insert('paymentAttempts', {
				orderId: coupon, key: 'attempt-coupon', fingerprint: 'f', status: 'collecting', owner: 'issuer|owner', tillId: 'till', ownerRevision: 0, createdAt: 1, updatedAt: 1,
				reviewedRequest: { revision: view.revision, due: view.due, customers: [], vouchers: [], businessDate: resortTodayIso(), settingsRevision: 0 },
				legs: [{ key: 'card-1', method: 'card', amount: view.due, state: 'planned' }],
			});
			await ctx.db.patch(coupon, { activeAttemptId: id });
			return id;
		});
		expect((await s.unpaid()).bills.find(bill => bill._id === coupon)).toMatchObject({ state: 'couponReview', due: view.due });
		// Once a part is instructed, its amount was fixed when the payment started: the coupon isn't checked again.
		await s.t.run(ctx => ctx.db.patch(attemptId, { legs: [{ key: 'card-1', method: 'card', amount: view.due, state: 'taken' }] }));
		expect((await s.unpaid()).bills.find(bill => bill._id === coupon)).toMatchObject({ state: 'paying', due: 0 });
	});

	it("leaves out a bill whose product no longer matches the catalogue, but still counts one only blocked by the checkout pause", async () => {
		const s = await bills();
		const variantId = await s.t.run(async ctx => {
			await ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'attempts',
				saleSwitches: { products: 'everyone', vouchers: 'off', sessionPackages: 'off', mixedPackages: 'off' }, cutover: { pausedAt: Date.now(), actor: 'owner@example.com' } });
			const categoryId = await ctx.db.insert('productCategories', { name: 'Spa', sort: 0 });
			const productId = await ctx.db.insert('products', { categoryId, name: 'Spa oil', status: 'active', vatProfile: 'standard', options: [], minPrice: 50000, maxPrice: 50000, variantCount: 1, sort: 0, revision: 0 });
			const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'Spa oil', price: 50000, status: 'active', revision: 0 });
			const orderId = await insertFixture(ctx, 'orders', { customerId: s.customerId, status: 'draft', hasItems: true, itemCount: 1, total: 50000, due: 50000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
			await insertFixture(ctx, 'orderLines', { orderId, kind: 'product', name: 'Spa oil', qty: 1, unitPrice: 50000, catalogUnitPrice: 50000, variantId, currency: 'THB', createdAt: 1 });
			return variantId;
		});
		// Paused for the payments cutover: payment waits, but the ฿500 is still owed.
		expect(await s.unpaid()).toMatchObject({ total: 50000, counted: 1, bills: [expect.objectContaining({ state: 'due' })] });
		// The variant is no longer sold: starting a payment would refuse it (catalogue_changed), so the amount isn't known.
		await s.t.run(ctx => ctx.db.patch(variantId, { status: 'archived' }));
		expect(await s.unpaid()).toMatchObject({ total: 0, counted: 0, reviewRows: 1, bills: [expect.objectContaining({ state: 'reviewRows' })] });
	});

	it("checks a coupon's dates for the caller's resort day, so one ending today is flagged from midnight", async () => {
		const s = await bills();
		const { couponId } = await s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'LAST-DAY', benefit: { kind: 'fixed', amount: 10000 }, scope: 'services', bookTo: resortDay(0), terms: 'Today only.' });
		await s.owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
		const { orderId } = await s.add({ kind: 'service', serviceId: s.serviceId });
		await s.owner.mutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon, { orderId, code: 'last-day' });
		await s.link(orderId);
		expect(await s.unpaid(resortDay(0))).toMatchObject({ couponReview: 0, bills: [expect.objectContaining({ state: 'due' })] });
		expect(await s.unpaid(resortDay(1))).toMatchObject({ couponReview: 1, bills: [expect.objectContaining({ state: 'couponReview' })] });
		await expect(s.unpaid('not-a-date')).rejects.toThrow('Invalid date');
	});

	it('leaves out a bill whose package session no longer covers the visit (coverage_changed)', async () => {
		const s = await bills();
		const { grantId } = await s.t.run(async ctx => {
			await ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'attempts' });
			const staffId = (await ctx.db.query('staff').first())!._id;
			const start = Date.now() + 3 * 3_600_000;
			const appointmentId = await insertFixture(ctx, 'appointments', {
				serviceId: s.serviceId, staffId, start, end: start + 3_600_000, blockedUntil: start + 4_500_000, guestName: 'Mia', guestPhone: '+66 82 000 1111', attendeeId: s.customerId,
				source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 120000, currency: 'THB', confirmationCode: 'SVC-COVER', accessToken: 'tok', createdAt: Date.now(),
			});
			const grantId = await s.grant(ctx, s.customerId, { total: 5, left: 5, expiresAt: Date.now() + 100 * DAY, issuedAt: Date.now() - DAY, serviceIds: [s.serviceId] });
			const orderId = await insertFixture(ctx, 'orders', { customerId: s.customerId, status: 'draft', hasItems: true, itemCount: 1, total: 0, due: 0, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
			await insertFixture(ctx, 'orderLines', {
				orderId, kind: 'appointment', name: 'Thai massage', qty: 1, unitPrice: 0, currency: 'THB', createdAt: 1, appointmentId, serviceId: s.serviceId, staffId, startAt: start, durationMin: 60,
				coverage: { grantId, attendeeId: s.customerId, priceBefore: 120000 },
			});
			return { grantId };
		});
		expect(await s.unpaid()).toMatchObject({ reviewRows: 0, bills: [expect.objectContaining({ state: 'due', due: 0 })] });
		// The package is paused: starting a payment refuses the covered visit, so the bill's amount isn't known.
		await s.t.run(ctx => ctx.db.patch(grantId, { pause: { startedAt: Date.now() } }));
		expect(await s.unpaid()).toMatchObject({ reviewRows: 1, counted: 0, bills: [expect.objectContaining({ state: 'reviewRows' })] });
	});

	it('plans the sale review the same whoever is looking: a switch open to managers only still counts', async () => {
		const s = await bills();
		const orderId = await s.t.run(async ctx => {
			await ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'attempts', saleSwitches: { products: 'managers', vouchers: 'off', sessionPackages: 'off', mixedPackages: 'off' } });
			const categoryId = await ctx.db.insert('productCategories', { name: 'Spa', sort: 0 });
			const productId = await ctx.db.insert('products', { categoryId, name: 'Spa oil', status: 'active', vatProfile: 'standard', options: [], minPrice: 50000, maxPrice: 50000, variantCount: 1, sort: 0, revision: 0 });
			const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'Spa oil', price: 50000, status: 'active', revision: 0 });
			const orderId = await insertFixture(ctx, 'orders', { customerId: s.customerId, status: 'draft', hasItems: true, itemCount: 1, total: 50000, due: 50000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
			await insertFixture(ctx, 'orderLines', { orderId, kind: 'product', name: 'Spa oil', qty: 1, unitPrice: 50000, catalogUnitPrice: 50000, variantId, currency: 'THB', createdAt: 1 });
			return orderId;
		});
		const states = await s.owner.run(async ctx => {
			const viewer = await requireStaff(ctx, 'customers');
			const order = (await ctx.db.get(orderId))!;
			const commerce = await readCommerceSettings(ctx);
			const stateFor = async (role: 'cashier' | 'manager' | 'owner') => (await openBillDue(ctx, order, countedReads(ctx), { commerce, cutover: true, attempts: true, actor: { ...viewer, role }, today: resortDay(0) })).state;
			return [await stateFor('cashier'), await stateFor('manager'), await stateFor('owner')];
		});
		// Who may collect only blocks collection: a cashier and a manager see the same Unpaid.
		expect(states).toEqual(['due', 'due', 'due']);
	});

	it('leaves out a bill whose direct pay panel may already have been paid, once the payments cutover started', async () => {
		const s = await bills();
		const { orderId } = await s.add({ kind: 'extra', name: 'Tea', price: 60000 });
		await s.link(orderId);
		const settingsId = await s.t.run(ctx => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'direct', cutoverStartedAt: Date.now() }));
		const order = (await s.view(orderId)).order;
		await s.t.run(async ctx => {
			const tillId = await ctx.db.insert('tills', { key: 'default' });
			await ctx.db.insert('directPaymentPanels', { tillId, panelKey: 'panel-1', orderId, actor: 'issuer|owner', openedAt: 1, instruction: { revision: order.revision, due: 60000, tenders: [{ method: 'card', amount: 60000 }], at: 1 } });
		});
		expect(await s.unpaid()).toMatchObject({ total: 0, checkPayment: 1, bills: [expect.objectContaining({ state: 'checkPayment' })] });
		// A panel reopened after the cutover is checked first even with no saved instruction (openDirectPanel's previous.check).
		await s.t.run(async ctx => {
			const panel = (await ctx.db.query('directPaymentPanels').first())!;
			await ctx.db.replace(panel._id, { tillId: panel.tillId, panelKey: panel.panelKey, orderId: panel.orderId, actor: panel.actor, openedAt: panel.openedAt, checking: true });
		});
		expect(await s.unpaid()).toMatchObject({ total: 0, checkPayment: 1 });
		// Before the cutover a direct payment is one step, so the bill is priced as usual.
		await s.t.run(ctx => ctx.db.patch(settingsId, { cutoverStartedAt: undefined }));
		expect(await s.unpaid()).toMatchObject({ total: 60000, checkPayment: 0, bills: [expect.objectContaining({ state: 'due' })] });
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
			const value = await handler(customerUnpaid)(ctx, { customerId: s.customerId, today: resortDay(0) });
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
			const value = await handler(customerBalances)(ctx, { customerId, today: resortDay(0) });
			vi.restoreAllMocks();
			expect(calls()).toBe(0);
			return value;
		});
		expect(result.items).toHaveLength(50);
		expect(result.partial).toBe(true);
		// 51 spendable vouchers: the one cut is spendable too, so the Balances total says it may be more.
		expect(result.summary.incomplete).toBe(true);
	});
});

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
