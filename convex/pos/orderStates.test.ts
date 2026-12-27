// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import schema from '../schema';
import { asTestOwner } from '../testing/staff.test-support';
import { DISCARDED_ORDER } from './private/orderLifecycle';
import { ORDER_COMMANDS, ORDER_STATUSES, orderAllows, type OrderGuard, type OrderStatus } from './private/orderStates';
import { takePayment } from '../testing/takePayment.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const commandModules = import.meta.glob<Record<string, unknown>>('./commands/*.ts', { eager: true });

/** Every status × guard, written out: changing who may do what must change this matrix too. */
const EXPECTED: Record<OrderGuard, Record<OrderStatus, boolean>> = {
	edit: { draft: true, paid: false, void: false, discarded: false },
	pay: { draft: true, paid: false, void: false, discarded: false },
	discard: { draft: true, paid: false, void: false, discarded: false },
	restore: { draft: false, paid: false, void: false, discarded: true },
	receipt: { draft: false, paid: true, void: false, discarded: false },
};

describe('order state table', () => {
	it('places every pos/commands mutation', () => {
		const registered = Object.entries(commandModules).flatMap(([path, exports]) => {
			const file = path.slice('./commands/'.length, -'.ts'.length);
			return Object.entries(exports).filter(([, fn]) => (fn as { isMutation?: boolean }).isMutation).map(([name]) => `${file}.${name}`);
		});
		expect(registered.sort()).toEqual(Object.keys(ORDER_COMMANDS).sort());
	});

	it('places every order status from the schema', () => {
		const status = schema.tables.orders.validator.fields.status as unknown as { members: { value: string }[] };
		expect(status.members.map(member => member.value).sort()).toEqual([...ORDER_STATUSES].sort());
	});

	const pairs = (Object.keys(EXPECTED) as OrderGuard[]).flatMap(guard => ORDER_STATUSES.map(status => [guard, status] as const));
	it.each(pairs)('%s guard on a %s order', (guard, status) => {
		expect(orderAllows(guard, status)).toBe(EXPECTED[guard][status]);
	});
});

// Real mutations: one command per guard, on an order in each status. Other commands under the same
// guard call orderAllows at their own sites (some with their own refusal codes); these do not cover them.
const REFUSALS: Record<OrderGuard, Partial<Record<OrderStatus, string>>> = {
	edit: { paid: 'This order is already paid', void: 'This order was voided', discarded: DISCARDED_ORDER },
	pay: { paid: 'This order is already closed.', void: 'This order is already closed.', discarded: 'This order is already closed.' },
	discard: { paid: 'A paid order can’t be discarded. Void it instead.', void: 'This order was voided', discarded: 'This order is already discarded.' },
	restore: { draft: 'This order is not discarded.', paid: 'This order is already paid', void: 'This order was voided' },
	receipt: { draft: 'Only a paid order can be voided', void: 'Only a paid order can be voided', discarded: 'Only a paid order can be voided' },
};

async function orderIn(status: OrderStatus) {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const { orderId } = await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Water', price: 10000 } });
	if (status !== 'draft') await t.run(ctx => ctx.db.patch(orderId, { status }));
	const view = (await admin.query(api.pos.orders.getOrder, { orderId }))!;
	return { t, admin, orderId, revision: view.order.revision, due: view.totals.due };
}

type Setup = Awaited<ReturnType<typeof orderIn>>;
const run: Record<OrderGuard, (s: Setup) => Promise<unknown>> = {
	edit: ({ admin, orderId }) => admin.mutation(api.pos.commands.clearOrder.clearOrder, { orderId }),
	pay: ({ admin, orderId, revision, due }) => takePayment(admin, {
		orderId, idempotencyKey: `pay-${orderId}`, expectedRevision: revision, expectedDue: due, tenders: [{ method: 'cash', amount: due }],
	}),
	discard: ({ admin, orderId, revision }) => admin.mutation(api.pos.commands.discardOrder.discardOrder, { orderId, expectedRevision: revision, idempotencyKey: `discard-${orderId}` }),
	restore: ({ admin, orderId, revision }) => admin.mutation(api.pos.commands.restoreOrder.restoreOrder, { orderId, expectedRevision: revision, idempotencyKey: `restore-${orderId}` }),
	receipt: ({ admin, orderId }) => admin.mutation(api.pos.commands.voidOrder.voidOrder, { orderId, reason: 'Wrong sale' }),
};

describe('order guards on real orders', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-10-02T03:00:00.000Z'));
	});
	afterEach(() => { vi.useRealTimers(); });

	const cases = (Object.keys(run) as OrderGuard[]).flatMap(guard => ORDER_STATUSES.map(status => [guard, status] as const));
	it.each(cases)('%s on a %s order', async (guard, status) => {
		const setup = await orderIn(status);
		const refusal = REFUSALS[guard][status];
		expect(refusal === undefined).toBe(EXPECTED[guard][status]);
		if (refusal) await expect(run[guard](setup)).rejects.toThrow(refusal);
		else await expect(run[guard](setup)).resolves.toBeDefined();
	});

	it('refuses a draft edit while a till payment holds the order', async () => {
		const { t, admin, orderId } = await orderIn('draft');
		await t.run(async ctx => {
			const order = (await ctx.db.get(orderId))!;
			const attemptId = await ctx.db.insert('paymentAttempts', {
				orderId, key: 'attempt-1', fingerprint: 'f', status: 'collecting', owner: 'admin', tillId: 'till', ownerRevision: 0, createdAt: 1, updatedAt: 1,
				reviewedRequest: { revision: order.revision, due: 10000, customers: [], vouchers: [], businessDate: '2026-10-02', settingsRevision: 0 },
				legs: [{ key: 'cash-1', method: 'cash', amount: 10000, state: 'planned' }],
			});
			await ctx.db.patch(orderId, { activeAttemptId: attemptId });
		});
		await expect(admin.mutation(api.pos.commands.clearOrder.clearOrder, { orderId })).rejects.toThrow('Resolve the payment in progress');
	});
});
