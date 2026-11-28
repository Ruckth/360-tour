// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const page = (numItems = 20, cursor: string | null = null) => ({ numItems, cursor });
const terms: NonNullable<Doc<'orderLines'>['saleSnapshot']>['terms'] = {
	preserveExpiredPackageValue: true, unusedFullRefundDays: 7, refundDueDays: { cashOrTransfer: 15, card: 45 },
	packageValidityDays: 180, voucherValidityDays: 365, allowSessionTransfer: true,
	packageSplit: 'voucherFaceValue', packageVatTiming: 'atSale', pointsVatTreatment: 'discount', pointsExpiryMonths: 12,
};

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	for (const [email, role, client] of [['manager@example.com', 'manager', manager], ['cashier@example.com', 'cashier', cashier]] as const) {
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
		await client.mutation(api.auth.staffAccess.claimInvite, {});
	}
	const create = (name: string, contact: { phone?: string; email?: string } = {}) => owner.mutation(api.pos.customers.createCustomer, { name, ...contact });
	const archive = (customerId: Id<'customers'>) => owner.mutation(api.pos.customers.setCustomerArchived, { customerId, archived: true, expectedRevision: 0 });
	const list = (query: string, archived = false, opts = page()) => owner.query(api.pos.customers.listCustomers, { query, archived, paginationOpts: opts });
	const money = (customerId: Id<'customers'>) => owner.query(api.pos.customers.customerMoney, { customerId });
	return { t, owner, manager, cashier, create, archive, list, money };
}

async function allPages(fetch: (cursor: string | null) => Promise<{ page: { _id: Id<'customers'> }[]; isDone: boolean; continueCursor: string }>) {
	const ids: Id<'customers'>[] = [];
	let cursor: string | null = null;
	for (let i = 0; i < 20; i++) {
		const result = await fetch(cursor);
		ids.push(...result.page.map(row => row._id));
		if (result.isDone) return ids;
		cursor = result.continueCursor;
	}
	throw new Error('Too many pages');
}

const paidOrder = (ctx: MutationCtx, customerId: Id<'customers'>, fields: Partial<Doc<'orders'>> = {}) =>
	insertFixture(ctx, 'orders', { customerId, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1, ...fields });
const payment = (ctx: MutationCtx, orderId: Id<'orders'>, method: 'cash' | 'card', amount: number) =>
	ctx.db.insert('orderPayments', { orderId, method, amount, idempotencyKey: `${orderId}:${method}`, createdBy: 'owner@example.com', createdAt: 1 });

describe('Customers directory access', () => {
	it('is for company-wide staff only; branch managers, cashiers and signed-out callers are refused', async () => {
		const { t, manager, cashier, create, list, money } = await setup();
		const customerId = await create('Nicha Sutham', { phone: '081 234 4821', email: 'nicha@example.com' });
		const { page: rows } = await list('');
		expect(rows).toEqual([expect.objectContaining({ name: 'Nicha Sutham', contactHint: 'Phone ending 4821', archived: false, mergedInto: null, lastOrderAt: null })]);
		expect(JSON.stringify(rows)).not.toContain('nicha@example.com');
		expect(JSON.stringify(rows)).not.toContain('081');
		expect(await money(customerId)).toMatchObject({ posSpend: 0 });
		const args = { query: '', archived: false, paginationOpts: page() };
		await expect(manager.query(api.pos.customers.listCustomers, args)).rejects.toThrow('company-wide');
		await expect(manager.query(api.pos.customers.customerMoney, { customerId })).rejects.toThrow('company-wide');
		await expect(cashier.query(api.pos.customers.listCustomers, args)).rejects.toThrow('Not authorized');
		await expect(cashier.query(api.pos.customers.customerMoney, { customerId })).rejects.toThrow('Not authorized');
		await expect(t.query(api.pos.customers.listCustomers, args)).rejects.toThrow('Not authenticated');
	});

	it('checks page size and search length, and treats a one-letter search as no search', async () => {
		const { create, list } = await setup();
		await create('Ann');
		await expect(list('', false, page(51))).rejects.toThrow('Page size');
		await expect(list('a'.repeat(201))).rejects.toThrow('at most 200');
		expect((await list('z')).page.map(row => row.name)).toEqual(['Ann']);
	});
});

describe('Customers directory search', () => {
	it('pages active and archived customers separately, newest first, with working cursors', async () => {
		const { create, archive, list } = await setup();
		const ids: Id<'customers'>[] = [];
		for (let i = 0; i < 5; i++) ids.push(await create(`Guest ${i}`));
		for (const customerId of ids.slice(0, 2)) await archive(customerId);
		const first = await list('', false, page(2));
		expect(first.page.map(row => row._id)).toEqual([ids[4], ids[3]]);
		expect(first.isDone).toBe(false);
		expect((await list('', false, page(2, first.continueCursor))).page.map(row => row._id)).toEqual([ids[2]]);
		expect((await list('', true)).page.map(row => row._id).sort()).toEqual(ids.slice(0, 2).sort());
	});

	it('finds an archived match behind more than 50 active matches, for phone, email and name', async () => {
		const { owner, create, archive, list } = await setup();
		const archived = await create('Ann Lee', { phone: '0812345678', email: 'ann@example.com' });
		await archive(archived);
		for (let i = 0; i < 51; i++) await create('Ann Lee', { phone: '0812345678', email: 'ann@example.com' });
		for (const query of ['0812345678', 'ANN@example.com']) {
			expect((await list(query, true, page(5))).page.map(row => row._id), query).toEqual([archived]);
			const active = await list(query, false, page(50));
			expect(active.page.every(row => !row.archived) && active.page.length === 50 && !active.isDone, query).toBe(true);
		}
		expect(await allPages(cursor => list('Ann', true, page(20, cursor)))).toEqual([archived]);
		// Checkout's browse shares the search.
		const browse = await owner.query(api.pos.customers.browseCustomers, { query: '0812345678', archived: true, paginationOpts: page(5) });
		expect(browse.page.map(row => row._id)).toEqual([archived]);
	});

	it('marks merged profiles and shows the latest order date for the rest', async () => {
		const { t, owner, create, list } = await setup();
		const source = await create('Dup');
		const kept = await create('Kept');
		await t.run(ctx => paidOrder(ctx, kept, { updatedAt: 1234 }));
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-01' });
		expect((await list('', true)).page).toEqual([expect.objectContaining({ _id: source, archived: true, mergedInto: kept, lastOrderAt: null })]);
		expect((await list('', false)).page).toEqual([expect.objectContaining({ _id: kept, lastOrderAt: 1234 })]);
	});
});

describe('customer money', () => {
	it('counts money paid net of every refund record once, without voucher tenders or the stay share', async () => {
		const { t, create, money } = await setup();
		const customerId = await create('Spender');
		const other = await create('Someone else');
		await t.run(async ctx => {
			// Cash 1,000 with a 250 POS refund.
			const a = await paidOrder(ctx, customerId, { paidAt: Date.UTC(2026, 9, 1) });
			await payment(ctx, a, 'cash', 100000);
			const lineId = await insertFixture(ctx, 'orderLines', { orderId: a, kind: 'service', name: 'Massage', unitPrice: 100000, currency: 'THB', qty: 1, createdAt: 1 });
			await ctx.db.insert('orderRefunds', { orderId: a, lineId, method: 'cash', amount: 25000, currency: 'THB', reason: 'Late start', idempotencyKey: 'refund-1', createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: 2, businessDate: '2026-10-01' });
			// Card 500 plus a 200 voucher tender, with 100 paid out by a completed return.
			const b = await paidOrder(ctx, customerId, { paidAt: Date.UTC(2026, 10, 2), returnedTotal: 10000 });
			await payment(ctx, b, 'card', 50000);
			await ctx.db.insert('orderPayments', { orderId: b, method: 'voucher', amount: 20000, voucherId: await voucher(ctx, other, {}), idempotencyKey: `${b}:voucher`, createdBy: 'owner@example.com', createdAt: 1 });
			// Cash 300 from before stay payments were itemised, with a 30 refund recorded on the stay.
			const propertyId = await ctx.db.insert('properties', {
				slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 100000, currency: 'THB', maxGuests: 4,
				bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
			});
			const bookingId = await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Guest', guestPhone: '123', checkIn: '2026-10-01', checkOut: '2026-10-03', guests: 1, nights: 2, subtotal: 30000, discountAmount: 0, total: 30000, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0 });
			const c = await paidOrder(ctx, customerId, { paidAt: 5, bookingId });
			await payment(ctx, c, 'cash', 30000);
			await ctx.db.insert('bookingRefunds', { bookingId, orderId: c, amount: 3000, currency: 'THB', method: 'cash', reason: 'Late check-in', context: 'credit', effectiveAt: 6, recordedAt: 6, recordedBy: 'owner@example.com', idempotencyKey: 'stay-refund', netBefore: 30000, netAfter: 27000 });
			// Not spend: a void order, an unpaid bill and someone else's order.
			await paidOrder(ctx, customerId, { status: 'void', total: 999999 });
			await paidOrder(ctx, customerId, { status: 'draft', total: 30000, due: 20000 });
			await paidOrder(ctx, customerId, { status: 'draft', hasItems: false, itemCount: 0, total: 0, due: 0 });
			await payment(ctx, await paidOrder(ctx, other), 'cash', 500000);
		});
		const result = await money(customerId);
		// (1,000 − 250) + (500 − 100) + (300 − 30)
		expect(result).toMatchObject({ posSpend: 142000, paidOrders: 3, lastPaidAt: Date.UTC(2026, 10, 2), unpaidTotal: 20000, openBillCount: 1, complete: true });
		expect(result.openBills).toEqual([expect.objectContaining({ due: 20000 })]);
	});

	it('sums only vouchers Checkout would accept, including those left on a merged-away profile', async () => {
		const { t, owner, create, money } = await setup();
		const customerId = await create('Holder');
		const duplicate = await create('Holder copy');
		await t.run(async ctx => {
			await voucher(ctx, customerId, {});
			await voucher(ctx, customerId, { status: 'expired' });
			await voucher(ctx, customerId, { pause: { startedAt: 1 } });
			await voucher(ctx, customerId, { effectiveExpiresAt: 1 });
			await voucher(ctx, duplicate, { paidBalance: 1000, goodwillBalance: 0 });
		});
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: duplicate, destinationId: customerId, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-02' });
		expect(await money(customerId)).toMatchObject({ voucherBalance: 6000 });
	});

	it('says when only the latest 100 paid orders were counted', async () => {
		const { t, create, money } = await setup();
		const customerId = await create('Regular');
		await t.run(async ctx => { for (let i = 0; i < 101; i++) await paidOrder(ctx, customerId, { paidAt: i }); });
		expect(await money(customerId)).toMatchObject({ paidOrders: 100, complete: false });
	});
});

async function voucher(ctx: MutationCtx, customerId: Id<'customers'>, fields: Partial<Doc<'vouchers'>>) {
	const branchId = await seedTestBranch(ctx);
	const orderId = await paidOrder(ctx, customerId, { status: 'void' });
	const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'service', name: 'Voucher', unitPrice: 5000, currency: 'THB', qty: 1, createdAt: 1 });
	return await ctx.db.insert('vouchers', {
		source: { kind: 'sale', lineId, orderId }, faceValue: 5000, paidBalance: 4000, goodwillBalance: 1000, issuedExpiresAt: null, effectiveExpiresAt: null,
		status: 'active', branchId, revision: 1, settingsRevision: 1, terms, customerId, ...fields,
	});
}
