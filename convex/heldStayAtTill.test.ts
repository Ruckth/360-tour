// @vitest-environment edge-runtime
// A stay held until it is paid, whose time runs out while somebody counts its money at the till.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { day, hotel, NOW, TODAY } from './testing/stayHand.test-support';
import { testTill } from './testing/takePayment.test-support';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const commands = api.pos.commands;

/** A held stay with its payment begun, and its time then run out. */
async function atTill() {
	const world = await hotel(), { t, admin, get } = world, { id } = await world.book(0, day(3), day(5), { confirmed: false, holdUntilPaid: true });
	const { orderId } = await admin.mutation(commands.openStayCheckout.openStayCheckout, { bookingId: id });
	const { order, totals: { due } } = (await admin.query(api.pos.orders.getOrder, { orderId }))!, till = await testTill(admin);
	const started = await admin.mutation(commands.startPaymentAttempt.startPaymentAttempt, { ...till.at, load: till.load, orderId, clientKey: 'held-stay-1', expectedRevision: order.revision!, expectedDue: due, businessDate: TODAY, vouchers: [], legs: [{ key: 'part-1', method: 'cash', amount: due }], customers: [] });
	if (started.status !== 'ready') throw new Error(started.status);
	const attempt = { ...till.at, attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision };
	// From here the cashier may hold the money.
	await admin.mutation(commands.armPaymentLeg.armPaymentLeg, { ...attempt, load: till.load, legKey: 'part-1', tendered: due });
	const runOut = async () => {
		vi.setSystemTime((await get(id))!.unpaidHoldExpiresAt! + 60_000);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: id, expectedRevision: 0 });
	};
	const sweep = () => t.mutation(internal.bookings.maintenance.expirePending, {});
	return { ...world, id, due, attempt, runOut, sweep };
}

it('keeps its nights until the payment is saved', async () => {
	const { admin, get, book, id, due, attempt, runOut, sweep } = await atTill();
	await admin.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'part-1', outcome: 'taken', received: due });
	await runOut();
	await sweep();
	expect((await get(id))!.status).toBe('pending');
	await expect(book(0, day(3), day(5))).rejects.toThrow();
	expect(await admin.mutation(commands.settleOrder.settlePaymentAttempt, { ...attempt, notifyGuest: false })).toMatchObject({ status: 'settled' });
	expect(await get(id)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', amountPaid: due });
});

it('is let go at the next look once the payment was given up', async () => {
	const { admin, get, book, id, attempt, runOut, sweep } = await atTill();
	await runOut();
	expect((await get(id))!.status).toBe('pending');
	await admin.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'part-1', outcome: 'declined' });
	await admin.mutation(commands.cancelPaymentAttempt.cancelPaymentAttempt, attempt);
	await sweep();
	expect(await get(id)).toMatchObject({ status: 'cancelled', cancelledBy: 'system:expiry' });
	await book(0, day(3), day(5));
});
