// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { customerContactHint } from './shared/phone';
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
	const list = (query: string, archived = false, opts = page()) => manager.query(api.pos.customers.listCustomers, { query, archived, paginationOpts: opts });
	return { t, owner, manager, cashier, create, list };
}

describe('customer contact hint', () => {
	it('masks phone and email and says when nothing is on file', () => {
		expect(customerContactHint('+66 81 234 4821', 'dan@weber.com')).toBe('Phone ending 4821');
		expect(customerContactHint(undefined, 'Daniel@weber.com')).toBe('Email D***@weber.com');
		expect(customerContactHint('12', undefined)).toBe('Phone on file');
		expect(customerContactHint(undefined, undefined)).toBe('No contact details');
	});
});

describe('Customers directory', () => {
	it('is for owners and managers only and never returns full contact details', async () => {
		const { owner, cashier, create, list } = await setup();
		await create('Nicha Sutham', { phone: '081 234 4821', email: 'nicha@example.com' });
		const { page: rows } = await list('');
		expect(rows).toEqual([expect.objectContaining({ name: 'Nicha Sutham', contactHint: 'Phone ending 4821', archived: false, mergedInto: null })]);
		expect(JSON.stringify(rows)).not.toContain('nicha@example.com');
		expect(JSON.stringify(rows)).not.toContain('081');
		expect((await owner.query(api.pos.customers.listCustomers, { query: '', archived: false, paginationOpts: page() })).page).toHaveLength(1);
		await expect(cashier.query(api.pos.customers.listCustomers, { query: 'Nicha', archived: false, paginationOpts: page() })).rejects.toThrow();
	});

	it('pages active and archived customers separately with full pages and working cursors', async () => {
		const { owner, create, list } = await setup();
		const ids: Id<'customers'>[] = [];
		for (let i = 0; i < 5; i++) ids.push(await create(`Guest ${i}`));
		for (const customerId of ids.slice(0, 2)) await owner.mutation(api.pos.customers.setCustomerArchived, { customerId, archived: true, expectedRevision: 0 });
		const first = await list('', false, page(2));
		expect(first.page).toHaveLength(2);
		expect(first.isDone).toBe(false);
		const second = await list('', false, page(2, first.continueCursor));
		expect([...first.page, ...second.page].map(row => row._id).sort()).toEqual(ids.slice(2).sort());
		expect((await list('', true)).page.map(row => row._id).sort()).toEqual(ids.slice(0, 2).sort());
	});

	it('filters archived rows before paging name, phone and email searches', async () => {
		const { owner, create, list } = await setup();
		const archived = await create('Ann Lee', { phone: '0812345678', email: 'ann@example.com' });
		await owner.mutation(api.pos.customers.setCustomerArchived, { customerId: archived, archived: true, expectedRevision: 0 });
		const active = await create('Ann Lee', { phone: '0812345678', email: 'ann@example.com' });
		for (const query of ['Ann', '0812345678', 'ANN@example.com']) {
			const result = await list(query, false, page(1));
			expect(result.page.map(row => row._id), query).toEqual([active]);
			expect((await list(query, true)).page.map(row => row._id), query).toEqual([archived]);
		}
		// Checkout's browse shares the same search, so its pages aren't short either.
		const browse = await owner.query(api.pos.customers.browseCustomers, { query: 'ann@example.com', archived: false, paginationOpts: page(1) });
		expect(browse).toMatchObject({ isDone: true, page: [{ _id: active, email: 'ann@example.com' }] });
	});

	it('marks merged profiles so the directory can open the kept customer', async () => {
		const { owner, create, list } = await setup();
		const source = await create('Dup');
		const kept = await create('Kept');
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-01' });
		expect((await list('', true)).page).toEqual([expect.objectContaining({ _id: source, archived: true, mergedInto: kept })]);
	});
});

describe('customer money', () => {
	it('sums paid orders net of refunds, unpaid bills and active vouchers', async () => {
		const { t, manager, cashier, create } = await setup();
		const customerId = await create('Spender');
		const other = await create('Someone else');
		await t.run(async ctx => {
			const order = (fields: Partial<Doc<'orders'>>) => insertFixture(ctx, 'orders', { customerId, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, ...fields });
			const refunded = await order({ paidAt: Date.UTC(2026, 9, 1) });
			const lineId = await insertFixture(ctx, 'orderLines', { orderId: refunded, kind: 'service', name: 'Massage', unitPrice: 100000, currency: 'THB', qty: 1, createdAt: 1 });
			await ctx.db.insert('orderRefunds', { orderId: refunded, lineId, method: 'cash', amount: 25000, currency: 'THB', reason: 'Late start', idempotencyKey: 'refund-1', createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: 2, businessDate: '2026-10-01' });
			await order({ paidAt: Date.UTC(2026, 10, 2), returnedTotal: 10000 });
			await order({ status: 'void', total: 999999 });
			await order({ status: 'draft', total: 30000, due: 20000 });
			await order({ status: 'draft', hasItems: false, itemCount: 0, total: 0, due: 0 });
			await order({ customerId: other, total: 500000, paidAt: 3 });
			const branchId = await seedTestBranch(ctx);
			const voucher = { source: { kind: 'sale' as const, lineId, orderId: refunded }, faceValue: 5000, paidBalance: 4000, goodwillBalance: 1000, issuedExpiresAt: null, effectiveExpiresAt: null, branchId, revision: 1, settingsRevision: 1, terms };
			await ctx.db.insert('vouchers', { ...voucher, status: 'active', customerId });
			await ctx.db.insert('vouchers', { ...voucher, status: 'expired', customerId });
		});
		const money = await manager.query(api.pos.customers.customerMoney, { customerId });
		expect(money).toMatchObject({ posSpend: 165000, paidOrders: 2, lastPaidAt: Date.UTC(2026, 10, 2), unpaidTotal: 20000, unpaidOrders: 1, voucherBalance: 5000, complete: true });
		expect(money.openOrderId).not.toBeNull();
		expect(await manager.query(api.pos.customers.customerMoney, { customerId: await create('New') })).toMatchObject({ posSpend: 0, lastPaidAt: null, unpaidTotal: 0, openOrderId: null, voucherBalance: 0 });
		await expect(cashier.query(api.pos.customers.customerMoney, { customerId })).rejects.toThrow();
	});
});
