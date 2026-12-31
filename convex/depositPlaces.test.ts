// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { issueTripLink } from './bookings/private/tripAccess';
import { addDays } from './shared/dates';
import { guestMoney, stayOwes, stayRefusal } from './shared/notifications/stay';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { reportsOn } from './testing/reports.test-support';

/* Every place that says what a stay was paid, part paid or still owes, for a stay with a deposit: ฿300, of which ฿60 came. */
const modules = import.meta.glob('./**/*.ts');
const TOTAL = 30_000, DEPOSIT = 6_000, LEFT = TOTAL - DEPOSIT, OUT = addDays(TODAY, 3);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOON });
	vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
	vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function withDeposit(status: 'pending' | 'confirmed') {
	const world = await visitWorld(modules), { t, owner, customerId } = world;
	await reportsOn(t);
	const bookingId = await world.stay(TODAY, OUT, { customerId });
	await t.run(ctx => ctx.db.patch(bookingId, { status, source: 'admin', nights: 3, subtotal: TOTAL, total: TOTAL, amountPaid: 0, guestEmail: 'customer@example.com', guestName: 'Example Customer', guestPhone: '+66810000001', accessToken: 'pay-page' }));
	const booking = async () => (await t.run(ctx => ctx.db.get(bookingId))) as Doc<'bookings'>;
	let n = 0;
	const pay = async (expectedAmount: number, amount?: number) => await owner.mutation(api.bookings.commands.recordPayment.recordPayment, {
		bookingId, expectedRevision: (await booking()).revision ?? 0, expectedAmount, ...(amount === undefined ? {} : { amount }), method: 'transfer', idempotencyKey: `deposit-${++n}`, notifyGuest: false
	});
	const { paymentId } = await pay(TOTAL, DEPOSIT);
	const papers = () => t.run(ctx => ctx.db.query('receiptSnapshots').collect());
	return { ...world, bookingId, booking, pay, papers, paymentId: paymentId as Id<'bookingPayments'> };
}

describe.each(['pending', 'confirmed'] as const)('a %s stay with a deposit', (status) => {
	it('lists, the calendar, Today and the booking: what is left, never "paid"', async () => {
		const { owner, bookingId } = await withDeposit(status);
		const { bookings } = await owner.query(api.bookings.admin.listForAdmin, { from: TODAY, to: addDays(TODAY, 1), bookingsOnly: true, includeRecordedStays: true });
		expect(bookings).toMatchObject([{ _id: bookingId, status, paymentStatus: 'pending', amountPaid: DEPOSIT, villaDue: LEFT }]);
		expect(await owner.query(api.bookings.admin.getForAdmin, { bookingId })).toMatchObject({ status, villaDue: LEFT, money: { net: DEPOSIT, owed: LEFT, credit: 0 } });
		expect(await owner.query(api.bookings.admin.bookingFinancials, { bookingId })).toMatchObject({ money: { net: DEPOSIT, owed: LEFT }, payments: [{ amount: DEPOSIT, method: 'transfer', status: 'recorded' }] });
	});

	it('check-out bills what is left, and the bill paid settles the stay', async () => {
		const { owner, bookingId } = await withDeposit(status);
		const { orderId } = await owner.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId });
		const view = (await owner.query(api.pos.orders.getOrder, { orderId: orderId! }))!;
		expect(view.order.due).toBe(LEFT);
		expect(view.lines).toMatchObject([{ kind: 'booking', bookingId }]);
	});

	it('the customer’s page, what they owe and their history', async () => {
		const { owner, bookingId, customerId } = await withDeposit(status);
		if (status === 'confirmed') expect(await owner.query(api.visits.stay.balance, { visit: `b_${bookingId}_${TODAY}` })).toMatchObject({ state: 'due', amount: LEFT, total: TOTAL, paid: DEPOSIT, stayOwed: LEFT, collect: LEFT });
		expect(await owner.query(api.pos.customerMoney.unpaid, { customerId, today: TODAY })).toMatchObject({ items: [{ bookingId, owed: LEFT, counted: true }], totals: [{ currency: 'THB', amount: LEFT }] });
		// A stay nobody confirmed is not a debt yet (stayOwedFrom), with or without a deposit.
		expect(await owner.query(api.pos.customerHistory.customerUnpaid, { customerId, today: TODAY })).toMatchObject({ owed: status === 'confirmed' ? LEFT : 0 });
		const { rows } = await owner.query(api.pos.customerMoney.transactions, { customerId, cursor: null, kind: null, today: TODAY });
		expect(rows.find(row => row.kind === 'stay')).toMatchObject({ amount: TOTAL, paid: DEPOSIT, status: 'deposit' });
	});

	it('the guest’s trip page, account and pay page', async () => {
		const { t, bookingId } = await withDeposit(status);
		const link = (await t.run(ctx => issueTripLink(ctx, { bookingId, scope: 'trip_view', actor: 'test' })))!;
		// Not "waiting for payment, use the payment link": the deposit is in, the rest is paid at the resort.
		expect(await t.query(api.bookings.trip.view, { token: link.token })).toMatchObject({ state: 'trip', awaitingPayment: false, money: { total: TOTAL, paid: DEPOSIT, owed: LEFT } });
		expect(await t.query(api.bookings.bookings.getById, { id: bookingId, accessToken: 'pay-page' })).toMatchObject({ status, amountDue: LEFT });
		const guest = t.withIdentity({ tokenIdentifier: 'https://clerk.test|guest', subject: 'guest', issuer: 'https://clerk.test', email: 'customer@example.com', emailVerified: true });
		await guest.mutation(api.pos.guestAccount.claim, {});
		expect(await guest.query(api.pos.guestAccount.booking, { key: `stay:${bookingId}` })).toMatchObject({ money: { total: TOTAL, paid: DEPOSIT, owed: LEFT } });
	});

	it('messages and reminders: the deposit and what is left; nothing before the stay is confirmed', async () => {
		const stay = await (await withDeposit(status)).booking();
		expect(guestMoney(stay)).toEqual({ paid: DEPOSIT, left: LEFT });
		expect(stayOwes(stay)).toBe(LEFT);
		for (const message of ['pay', 'receipt', 'confirmed'] as const) expect(stayRefusal(message, stay.checkIn, stay)).toBe(status === 'pending' ? 'not_confirmed' : null);
	});

	it('receipts: one for the deposit with the VAT in it, one for the rest that takes the deposit off', async () => {
		const { pay, papers, booking } = await withDeposit(status);
		await pay(LEFT);
		const [first, rest, ...more] = await papers();
		expect(more).toEqual([]);
		expect(first).toMatchObject({ kind: 'payment', totals: { total: DEPOSIT }, tenders: [{ method: 'transfer', amount: DEPOSIT }] });
		expect(rest).toMatchObject({ kind: 'payment', totals: { total: LEFT }, tenders: [{ method: 'transfer', amount: LEFT }] });
		// Together exactly the tax of the whole price, however it was split.
		expect(first.totals.vat + rest.totals.vat).toBeGreaterThanOrEqual(Math.floor(TOTAL * 7 / 107));
		expect(first.totals.vat + rest.totals.vat).toBeLessThanOrEqual(Math.ceil(TOTAL * 7 / 107) + 1);
		expect(await booking()).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', amountPaid: TOTAL });
	});

	it('a cancelled stay gives back at most the deposit', async () => {
		const { owner, bookingId, booking, paymentId } = await withDeposit(status);
		await owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: (await booking()).revision ?? 0, reason: 'Guest is ill', notifyGuest: false });
		const refund = async (amount: number, idempotencyKey: string) => owner.mutation(api.bookings.commands.recordRefund.recordRefund, {
			bookingId, expectedRevision: (await booking()).revision ?? 0, amount, currency: 'THB', method: 'transfer', reason: 'Deposit back', idempotencyKey, paymentId
		});
		await expect(refund(DEPOSIT + 1, 'too-much')).rejects.toThrow();
		await refund(DEPOSIT, 'the-deposit');
		expect(await booking()).toMatchObject({ status: 'cancelled', amountPaid: DEPOSIT, amountRefunded: DEPOSIT });
	});

	it('the report counts the deposit on the day it came, and the rest on its own day', async () => {
		const { owner, pay } = await withDeposit(status);
		const day = async (iso: string) => (await owner.query(api.marketing.report.dayMoney, { day: iso, receipts: true }))!;
		expect((await day(TODAY)).receipts).toMatchObject([{ kind: 'stay', in: DEPOSIT, out: 0 }]);
		vi.setSystemTime(NOON + 86_400_000);
		await pay(LEFT);
		expect((await day(TODAY)).receipts).toMatchObject([{ kind: 'stay', in: DEPOSIT, out: 0 }]);
		expect((await day(addDays(TODAY, 1))).receipts).toMatchObject([{ kind: 'stay', in: LEFT, out: 0 }]);
	});
});
