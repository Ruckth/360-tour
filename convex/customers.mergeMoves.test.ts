// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { insertRow } from '../tests/support/schema-rows';
import { api } from './_generated/api';
import type { Id, TableNames } from './_generated/dataModel';
import schema from './schema';
import { MERGE_MOVES, type MergeMove } from './shared/customerMerge';
import { asTestOwner } from './testing/staff.test-support';

/*
 * The merge window draws MERGE_MOVES ("what moves") and both people's own contact and notes ("what stays").
 * This is the real merge against that list: a row of every kind a customer can have, before and after.
 */
const modules = import.meta.glob('./**/*.ts');

/** Where each kind on the list is kept. */
const KEPT_IN: Record<MergeMove, TableNames> = {
	orders: 'orders', stays: 'bookings', followUps: 'followUps', consent: 'customerConsents', credit: 'vouchers', memberships: 'customerMemberships', tags: 'customerTagLinks',
};

type Shape = { kind: string; tableName?: string; fields?: Record<string, Shape>; members?: Shape[] };
const namesCustomer = (shape: Shape | undefined): boolean => shape?.kind === 'id' ? shape.tableName === 'customers' : Boolean(shape?.members?.some(namesCustomer));
/** Every table whose rows belong to one customer. */
const CUSTOMER_TABLES = (Object.keys(schema.tables) as TableNames[]).filter(table =>
	namesCustomer((schema.tables[table] as unknown as { validator: Shape }).validator.fields?.customerId));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

it('a merge moves exactly what its window says, and leaves both people’s contact and notes', async () => {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner', name: 'Desk Owner' });
	const person = (name: string, last4: string) => owner.mutation(api.pos.customers.createCustomer, { name, phone: `+66 81 000 ${last4}`, email: `p${last4}@example.com`, notes: `Note ${last4}` });
	const source = await person('One Example', '1111'), kept = await person('Two Example', '2222');

	const rows: { table: TableNames; id: Id<TableNames>; label: string }[] = [];
	for (const table of CUSTOMER_TABLES) {
		const add = async (label: string, set: Record<string, unknown> = {}) =>
			rows.push({ table, label, id: await t.run(ctx => insertRow(ctx, table, { customerId: source, ...set })) as Id<TableNames> });
		// Counted figures (one row per customer) are there from the start; the merge works them out again.
		const counted = await t.run(async ctx => (await ctx.db.query(table).collect()).some(row => (row as { customerId?: string }).customerId === source));
		if (counted) continue;
		if (table !== 'vouchers') { await add(table); continue; }
		// Credit is one kind of voucher; gift vouchers and packages are others.
		await add('vouchers', { source: { kind: 'credit' } });
		await add('vouchers other than credit');
	}
	const receipts = () => t.run(ctx => ctx.db.query('receiptSnapshots').collect());
	await t.run(ctx => insertRow(ctx, 'receiptSnapshots', { orderId: rows.find(row => row.table === 'orders')!.id }));
	const people = () => t.run(async ctx => {
		const own = async (id: Id<'customers'>) => { const { name, phone, email, notes } = (await ctx.db.get(id))!; return { name, phone, email, notes }; };
		return { source: await own(source), kept: await own(kept) };
	});
	const before = { receipts: await receipts(), people: await people() };

	await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same person', idempotencyKey: 'merge-picture-1' });
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const moved = await t.run(async ctx => {
		const out: string[] = [];
		for (const row of rows) if ((await ctx.db.get(row.id) as { customerId?: string } | null)?.customerId === kept) out.push(row.label);
		return out;
	});
	expect(moved.sort()).toEqual(MERGE_MOVES.map(kind => KEPT_IN[kind] as string).sort());
	expect({ receipts: await receipts(), people: await people() }).toEqual(before);
	expect(await t.run(ctx => ctx.db.get(source))).toMatchObject({ mergedInto: kept, archivedAt: expect.any(Number) as number });
	expect(await t.run(ctx => ctx.db.get(kept))).not.toHaveProperty('mergedInto');
});
