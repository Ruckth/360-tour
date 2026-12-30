// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { notifyStay } from './model';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';

/** The receipt follows the staff's choice; a waiting message is never out of date; a cancelled stay keeps its links. */
beforeEach(openResort);
afterEach(closeResort);

type World = Awaited<ReturnType<typeof resort>>;
const receipts = { config: config({ receipt: { on: true } }) };
const subjects = (world: World) => world.mails().map((mail) => mail.subject);

const pay = async (world: World, bookingId: Id<'bookings'>, notifyGuest?: boolean) => {
	await world.admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
		bookingId, expectedRevision: await world.revision(bookingId), expectedAmount: 3_000_000, method: 'cash', idempotencyKey: `payment-${bookingId}`,
		...(notifyGuest === undefined ? {} : { notifyGuest }),
	});
	await world.settle();
};
const firstPayment = async (world: World) => (await world.t.run((ctx) => ctx.db.query('bookingPayments').first()))!._id;

describe('the receipt and the staff’s choice', () => {
	it('none for a payment recorded without telling the guest', async () => {
		const world = await resort(receipts);
		const stay = await world.book();
		await world.confirm(stay);
		await world.until(at(0, '15:00'));
		const before = world.mails().length;
		await pay(world, stay, false);
		await world.until(at(0, '18:00'));
		expect(subjects(world).slice(before)).toEqual([]);
	});

	it('none for a refund on a cancellation the guest is not told of', async () => {
		const world = await resort(receipts);
		const stay = await world.book();
		await world.confirm(stay);
		await pay(world, stay, false);
		await world.until(at(0, '15:00'));
		const before = world.mails().length, paymentId = await firstPayment(world);
		await world.admin.mutation(api.bookings.commands.cancelStay.cancelStay, {
			bookingId: stay, expectedRevision: await world.revision(stay), reason: 'Mistake', notifyGuest: false,
			refunds: [{ paymentId, amount: 3_000_000, currency: 'THB', method: 'cash', reason: 'Mistake', idempotencyKey: 'cancel-refund' }],
		});
		await world.until(at(1, '18:00'));
		expect(subjects(world).slice(before)).toEqual([]);
	});

	it('none for a past stay unless staff say so', async () => {
		const world = await resort(receipts);
		const past = { status: 'confirmed' as const, stayStatus: 'checked_out' as const, checkIn: day(-300), checkOut: day(-297) };
		const unsaid = await world.book(past);
		await pay(world, unsaid);
		await world.until(at(0, '18:00'));
		expect(subjects(world)).toEqual([]);
		const said = await world.book({ ...past, checkIn: day(-200), checkOut: day(-197) });
		await pay(world, said, true);
		await world.until(at(1, '12:00'));
		// The confirmation, as before this change, and the receipt staff asked for.
		expect((await world.jobs()).filter((job) => job.message === 'receipt').map((job) => job.subjectId)).toEqual([said]);
	});

	it('none for a payment that is undone', async () => {
		const world = await resort(receipts);
		const stay = await world.book();
		await world.confirm(stay);
		await world.until(at(0, '14:00'));
		await pay(world, stay);
		await world.until(at(0, '16:00'));
		const before = world.mails().length;
		await world.admin.mutation(api.bookings.commands.cancelPayment.cancelPayment, {
			bookingId: stay, expectedRevision: await world.revision(stay), paymentId: await firstPayment(world), reason: 'Wrong villa',
		});
		await world.until(at(0, '18:00'));
		expect(subjects(world).slice(before)).toEqual([]);
	});

	it.each([['staff said not to tell', true, 0], ['nobody said', false, 1]])('a return Stripe confirms later, when %s', async (_name, quiet, sent) => {
		const world = await resort(receipts);
		const stay = await world.book({ status: 'confirmed', paymentStatus: 'paid', amountPaid: 3_000_000, stripePaymentIntentId: 'pi_sample' });
		await world.t.run((ctx) => ctx.db.insert('bookingPayments', {
			bookingId: stay, origin: 'online', method: 'stripe', amount: 3_000_000, currency: 'THB', providerPaymentIntentId: 'pi_sample',
			effectiveAt: Date.now(), recordedAt: Date.now(), recordedBy: 'system:stripe', refunded: 0, status: 'recorded',
			rangeRefund: { amount: 1_000_000, reason: 'Rain', refundedBefore: 0, status: 'pending', ...(quiet ? { quiet } : {}) },
		}));
		await world.t.mutation(internal.bookings.payments.stripe.recordRefund, {
			paymentIntentId: 'pi_sample', chargeId: 'ch_sample', eventId: 'evt_sample', eventCreated: Math.floor(Date.now() / 1000),
			amountRefunded: 1_000_000, amount: 3_000_000, currency: 'thb', refunds: [],
		});
		await world.until(at(0, '18:00'));
		expect((await world.jobs()).filter((job) => job.message === 'receipt')).toHaveLength(sent);
	});

	it('a guest who cancels in chat is not told the money is kept', async () => {
		const world = await resort({});
		const stay = await world.book({ status: 'cancelled', cancelledBy: 'guest:chat', amountPaid: 900_000 });
		await world.t.run((ctx) => notifyStay(ctx, stay, 'cancelled'));
		await world.settle();
		expect(world.mails()).toHaveLength(1);
		expect(world.mails()[0].text).not.toContain('Kept');
	});
});

describe('a message still waiting when staff change the stay without telling', () => {
	it('is written again with the dates as they are', async () => {
		const world = await resort({});
		const stay = await world.book();
		await world.confirm(stay);
		await world.until(at(0, '15:00'));
		const before = world.mails().length;
		world.provider.does = 'busy';
		await world.edit(stay, { checkIn: day(11), checkOut: day(14) });
		await world.admin.mutation(api.bookings.commands.editBooking.editBooking, {
			bookingId: stay, ...world.guest, checkIn: day(12), checkOut: day(15), notifyGuest: false, expectedRevision: await world.revision(stay),
		});
		await world.settle();
		world.provider.does = 'accept';
		await world.until(at(1, '12:00'));
		const sent = world.mails().slice(before);
		expect(sent.length).toBeGreaterThan(0);
		// The provider took only the last one: the earlier tries were answered “later”.
		const took = world.provider.takes[world.provider.takes.length - 1].mail;
		expect(took.text).toContain('Check-in: Sun, Nov 15, 2026');
		expect(took.text).not.toContain('Check-in: Sat, Nov 14, 2026');
	});
});

describe('a cancelled stay', () => {
	it('keeps the link of its first confirmation open: cancelled, and nothing to pay', async () => {
		vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', 'true');
		const world = await resort({});
		const stay = await world.book();
		await world.confirm(stay);
		const token = /\/trip\/([\w-]{43})/.exec(world.mails()[0].text)![1];
		await world.cancel(stay);
		expect(await world.t.query(api.bookings.trip.view, { token })).toMatchObject({
			state: 'trip', stage: 'cancelled', awaitingPayment: false, money: { total: null, owed: 0 },
		});
	});
});
