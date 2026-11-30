// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { resolveCommerceSettings } from './commerce/model';
import { checkFundingVouchers } from './pos/private/paymentAttempt';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { resortTodayIso } from './shared/time';

const modules = import.meta.glob('./**/*.ts');
const { saleSwitches, paymentsMode, revision: settingsRevision, ...terms } = resolveCommerceSettings(null);
void saleSwitches;
void paymentsMode;

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
	const t = convexTest({ schema, modules });
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [branchId] });
	await manager.mutation(api.auth.staffAccess.claimInvite, {});
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier@example.com', role: 'cashier', branchIds: [branchId] });
	await cashier.mutation(api.auth.staffAccess.claimInvite, {});
	const create = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
	let keys = 0;
	const adjust = (customerId: Id<'customers'>, change: 'add' | 'remove', amount: number, extra: { clientKey?: string; reasonText?: string; who?: typeof owner } = {}) =>
		(extra.who ?? owner).mutation(api.pos.customerCredit.adjustCredit, {
			customerId, branchId, change, amount, reasonCode: 'serviceRecovery', reasonText: extra.reasonText ?? 'Spa was late', clientKey: extra.clientKey ?? `key-${++keys}`,
		});
	const balances = (customerId: Id<'customers'>) => owner.query(api.pos.customerHistory.customerBalances, { customerId, today: resortTodayIso(Date.now()) });
	const accounts = (customerId: Id<'customers'>) => t.run(ctx => ctx.db.query('vouchers')
		.withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', customerId).eq('source.kind', 'credit')).collect());
	const merge = (sourceId: Id<'customers'>, destinationId: Id<'customers'>, sourceRevision = 0, destinationRevision = 0) =>
		owner.mutation(api.pos.customers.mergeCustomers, { sourceId, destinationId, sourceRevision, destinationRevision, reason: 'Same guest', idempotencyKey: `merge-${sourceId}-${destinationId}` });
	return { t, owner, manager, cashier, branchId, create, adjust, balances, accounts, merge };
}

describe('credit adjustments', () => {
	it('adds credit with a reason: one account at the branch, audited, on the ledger, Balances and timeline, and a retry replays', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		expect(await s.adjust(customerId, 'add', 50000, { clientKey: 'first' })).toEqual({ balance: 50000 });
		// The same request again: the same answer, nothing written twice.
		expect(await s.adjust(customerId, 'add', 50000, { clientKey: 'first' })).toEqual({ balance: 50000 });
		expect(await s.adjust(customerId, 'add', 20000)).toEqual({ balance: 70000 });

		const [account, ...others] = await s.accounts(customerId);
		expect(others).toHaveLength(0);
		expect(account).toMatchObject({
			source: { kind: 'credit' }, branchId: s.branchId, customerId, paidBalance: 0, goodwillBalance: 70000,
			status: 'active', effectiveExpiresAt: null, issuedExpiresAt: null, revision: 2,
		});
		expect(account.activeCodeId).toBeUndefined();
		const stored = await s.t.run(async ctx => ({
			audit: await ctx.db.query('commerceAdjustments').collect(),
			entries: await ctx.db.query('voucherEntries').collect(),
		}));
		expect(stored.audit).toHaveLength(2);
		expect(stored.audit[0]).toMatchObject({ targetType: 'voucher', targetId: account._id, kind: 'addGoodwill', goodwillFaceValueDelta: 50000, reasonCode: 'serviceRecovery', reasonText: 'Spa was late', actorLabel: 'owner@example.com' });
		expect(stored.entries.map(entry => [entry.kind, entry.before.goodwill, entry.after.goodwill])).toEqual([['edit', 0, 50000], ['edit', 50000, 70000]]);

		const ledger = await s.balances(customerId);
		expect(ledger.items).toEqual([expect.objectContaining({ kind: 'credit', id: 'credit:0', label: 'Credit', branch: 'Koh Samui', balance: 70000, state: 'active', validThrough: null, expiringSoon: false })]);
		expect(ledger.summary).toMatchObject({ creditBalance: 70000, voucherBalance: 0, instruments: 1 });
		// No account id reaches the browser.
		expect(JSON.stringify(ledger)).not.toContain(account._id);

		const timeline = await s.owner.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null });
		const credit = timeline.events.filter(event => event.kind === 'credit');
		expect(credit).toEqual([
			expect.objectContaining({ label: 'Credit · Koh Samui', change: 'edit', before: 50000, after: 70000, reason: 'Spa was late' }),
			expect.objectContaining({ label: 'Credit · Koh Samui', change: 'edit', before: 0, after: 50000 }),
		]);
		expect(JSON.stringify(timeline)).not.toContain(account._id);
	});

	it('removes only adjusted credit, never more than is there', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		await expect(s.adjust(customerId, 'remove', 100)).rejects.toThrow(/no adjusted credit/);
		await s.adjust(customerId, 'add', 30000);
		// Credit bought at Checkout (4c-b) sits in the paid balance; it is refunded there, not removed.
		await s.t.run(async ctx => {
			const [account] = await ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', customerId).eq('source.kind', 'credit')).collect();
			await ctx.db.patch(account._id, { paidBalance: 100000, faceValue: 100000 });
		});
		await expect(s.adjust(customerId, 'remove', 30001)).rejects.toThrow(/Only credit added by an adjustment/);
		expect(await s.adjust(customerId, 'remove', 30000)).toEqual({ balance: 100000 });
		const options = await s.owner.query(api.pos.customerCredit.creditOptions, { customerId });
		expect(options).toEqual({ branches: [{ branchId: s.branchId, name: 'Koh Samui', balance: 100000, removable: 0 }], partial: false });
		await expect(s.adjust(customerId, 'add', 0)).rejects.toThrow();
		await expect(s.adjust(customerId, 'add', 100, { reasonText: '  ' })).rejects.toThrow(/describe/);
	});

	it('is for company-wide managers and owners only, on a live profile', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		await expect(s.adjust(customerId, 'add', 100, { who: s.manager })).rejects.toThrow(/company-wide/);
		await expect(s.adjust(customerId, 'add', 100, { who: s.cashier })).rejects.toThrow();
		await expect(s.cashier.query(api.pos.customerCredit.creditOptions, { customerId })).rejects.toThrow();
		await s.owner.mutation(api.pos.customers.setCustomerArchived, { customerId, expectedRevision: 0, archived: true });
		await expect(s.adjust(customerId, 'add', 100)).rejects.toThrow(/Restore this profile/);
		expect(await s.accounts(customerId)).toHaveLength(0);
	});
});

describe('credit and merges', () => {
	it("folds the merged profile's credit into the kept customer's account at that branch", async () => {
		const s = await setup();
		const kept = await s.create('Mia');
		const source = await s.create('Mia old');
		await s.adjust(kept, 'add', 20000);
		await s.adjust(source, 'add', 30000);
		const [sourceAccount] = await s.accounts(source);
		await s.merge(source, kept);

		expect(await s.accounts(source)).toHaveLength(0);
		const after = await s.accounts(kept);
		expect(after.map(account => [account._id === sourceAccount._id, account.goodwillBalance])).toEqual([[false, 50000], [true, 0]]);
		const ledger = await s.balances(kept);
		expect(ledger.items).toEqual([expect.objectContaining({ kind: 'credit', balance: 50000, from: null })]);
		expect(ledger.summary.creditBalance).toBe(50000);
		const entries = await s.t.run(ctx => ctx.db.query('voucherEntries').withIndex('by_voucherId_and_createdAt', q => q.eq('voucherId', sourceAccount._id)).collect());
		expect(entries[entries.length - 1]).toMatchObject({ kind: 'transfer', before: { paid: 0, goodwill: 30000 }, after: { paid: 0, goodwill: 0 } });
		const timeline = await s.owner.query(api.pos.customerHistory.customerTimeline, { customerId: kept, cursor: null });
		expect(timeline.events.filter(event => event.kind === 'credit' && event.change === 'transfer').map(event => 'after' in event && event.after)).toEqual(expect.arrayContaining([0, 50000]));
	});

	it('moves the account whole when the kept customer has none at that branch', async () => {
		const s = await setup();
		const kept = await s.create('Mia');
		const source = await s.create('Mia old');
		await s.adjust(source, 'add', 30000);
		await s.merge(source, kept);
		const [account] = await s.accounts(kept);
		expect(account).toMatchObject({ customerId: kept, goodwillBalance: 30000 });
		expect((await s.balances(kept)).summary.creditBalance).toBe(30000);
	});
});

describe('credit spend safety', () => {
	it("refuses a credit account given by id as a funding voucher, while an ordinary voucher still funds", async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		await s.adjust(customerId, 'add', 50000);
		const [credit] = await s.accounts(customerId);
		await s.t.run(async ctx => {
			const branch = (await ctx.db.get(s.branchId))!;
			const orderId = await insertFixture(ctx, 'orders', { customerId, status: 'draft', hasItems: true, itemCount: 1, total: 10000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
			const order = (await ctx.db.get(orderId))!;
			const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Water', qty: 1, unitPrice: 10000, currency: 'THB', createdAt: 1 });
			const lines = [(await ctx.db.get(lineId))!];
			const voucherId = await ctx.db.insert('vouchers', {
				faceValue: 50000, paidBalance: 50000, goodwillBalance: 0, status: 'active', branchId: s.branchId,
				source: { kind: 'sale', orderId, lineId }, issuedExpiresAt: null, effectiveExpiresAt: null, revision: 0, settingsRevision, terms,
			});
			const now = Date.now();
			await expect(checkFundingVouchers(ctx, order, lines, [{ voucherId, paid: 10000, goodwill: 0 }], false, now, branch)).resolves.toHaveLength(1);
			await expect(checkFundingVouchers(ctx, order, lines, [{ voucherId: credit._id, paid: 0, goodwill: 10000 }], false, now, branch))
				.rejects.toMatchObject({ data: { code: 'voucher_changed' } });
		});
	});
});
