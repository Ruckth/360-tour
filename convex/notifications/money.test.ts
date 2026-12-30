import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../_generated/api';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';
import { spa } from '../testing/appointments.test-support';
import { configFrom } from '../shared/notifications/types';
import { BOOKING_RULE_DEFAULTS } from '../shared/siteSettings';
import { notifyStay } from './model';

beforeEach(openResort);
afterEach(closeResort);

type World = Awaited<ReturnType<typeof resort>>;
const last = (world: Pick<World, 'mails'>) => world.mails()[world.mails().length - 1];
const pay = async (world: World, bookingId: Parameters<World['read']>[0]) => {
	const stay = await world.read(bookingId as never) as { revision?: number; total: number; amountPaid: number };
	await world.admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
		bookingId: bookingId as never, expectedRevision: stay.revision ?? 0, expectedAmount: stay.total - stay.amountPaid, method: 'cash', idempotencyKey: `payment-${bookingId}`,
	});
	await world.settle();
};
const refund = async (world: World, bookingId: Parameters<World['read']>[0], amount: number, key = 'refund-1') => {
	const stay = await world.read(bookingId as never) as { revision?: number };
	const args = { bookingId: bookingId as never, expectedRevision: stay.revision ?? 0, amount, currency: 'THB', method: 'cash' as const, reason: 'Asked to', idempotencyKey: key };
	await world.admin.mutation(api.bookings.commands.recordRefund.recordRefund, args);
	await world.settle();
	return args;
};
const cancelRefunding = async (world: World, bookingId: Parameters<World['read']>[0], amount: number) => {
	const stay = await world.read(bookingId as never) as { revision?: number };
	const paymentId = (await world.t.run((ctx) => ctx.db.query('bookingPayments').collect())).find((payment) => payment.bookingId === bookingId)!._id;
	await world.admin.mutation(api.bookings.commands.cancelStay.cancelStay, {
		bookingId: bookingId as never, expectedRevision: stay.revision ?? 0, reason: 'Asked to', refunds: [{ paymentId, amount, currency: 'THB', method: 'cash', reason: 'Asked to', idempotencyKey: `cancel-${amount}` }],
	});
	await world.settle();
};
const paid = { status: 'confirmed', paymentStatus: 'paid', amountPaid: 3_000_000 } as const;

describe('what the messages say about money', () => {
	it('a confirmation and the arrival message say what is paid and what is left', async () => {
		const world = await resort({});
		const stay = await world.book({ amountPaid: 900_000, checkIn: day(2), checkOut: day(5) });
		await world.confirm(stay);
		expect(last(world).text).toContain('Paid: ฿9,000');
		expect(last(world).text).toContain('Left to pay: ฿21,000');
		await world.until(at(2, '09:01'), [9]);
		expect(last(world).subject).toBe('Your arrival at Villa Sample');
		expect(last(world).text).toContain('Left to pay: ฿21,000');
	});

	it('one paid in full says so', async () => {
		const world = await resort({});
		const stay = await world.book({ ...paid, status: 'pending' });
		await world.confirm(stay);
		expect(last(world).text).toContain('Paid: ฿30,000\nLeft to pay: ฿0');
	});

	it('a cancellation says what was kept, or what went back', async () => {
		const world = await resort({});
		const kept = await world.book(paid);
		await world.cancel(kept);
		expect(last(world).text).toContain('Kept: ฿30,000');
		expect(last(world).text).not.toContain('Refunded');

		const other = await world.book({ guestEmail: 'other@example.com', checkIn: day(20), checkOut: day(23) });
		await pay(world, other);
		await cancelRefunding(world, other, 1_000_000);
		await world.until(at(0, '18:00'));
		expect(last(world).text).toContain('Refunded: ฿10,000\nKept: ฿20,000');
	});

	it('a guest’s own cancellation leaves open what is kept', async () => {
		const world = await resort({});
		const stay = await world.book({ ...paid, status: 'cancelled', cancelledBy: 'guest-account:guest@example.com' });
		await world.t.run((ctx) => notifyStay(ctx, stay, 'cancelled'));
		await world.settle();
		expect(last(world).text).not.toContain('Kept');
	});
});

describe('a receipt on payment and refund', () => {
	it('is off until the owner switches it on: a payment sends nothing new and keeps no record', async () => {
		const world = await resort({});
		const stay = await world.book();
		await world.confirm(stay);
		await pay(world, stay);
		await refund(world, stay, 100_000).catch(() => {}); // nothing to give back on a live stay
		expect((await world.jobs()).filter((job) => job.message === 'receipt')).toEqual([]);
	});

	it('when on: one for the payment, one for the refund, none twice', async () => {
		const world = await resort({ config: config({ receipt: { on: true } }) });
		const stay = await world.book();
		await world.confirm(stay);
		await world.until(at(0, '15:00'));
		await pay(world, stay);
		expect([world.mails().length, last(world).subject]).toEqual([2, 'Your payment for Villa Sample']);
		expect(last(world).text).toContain('Paid: ฿30,000\nLeft to pay: ฿0');
		await world.until(at(0, '18:00'));
		await world.cancel(stay);
		await world.until(at(1, '12:00'));
		const args = await refund(world, stay, 1_000_000);
		await world.admin.mutation(api.bookings.commands.recordRefund.recordRefund, args);
		await world.until(at(1, '18:00'));
		expect(world.mails().map((mail) => mail.subject).filter((subject) => subject === 'Your payment for Villa Sample')).toHaveLength(2);
		expect(last(world).text).toContain('Refunded: ฿10,000\nKept: ฿20,000');
	});

	it('a refund made while cancelling is in the cancellation, not in a second message', async () => {
		const world = await resort({ config: config({ receipt: { on: true } }) });
		const stay = await world.book();
		await pay(world, stay);
		const before = world.mails().length;
		await cancelRefunding(world, stay, 1_000_000);
		await world.until(at(0, '18:00'));
		expect(world.mails()).toHaveLength(before + 1);
		expect(last(world).text).toContain('Refunded: ฿10,000\nKept: ฿20,000');
	});
});

describe('the guest is not told the same thing twice', () => {
	it('“Before your trip” is off until the owner switches it on; a saved choice stays', () => {
		const usual = configFrom(undefined, BOOKING_RULE_DEFAULTS);
		expect(usual.messages.trip.on).toBe(false);
		expect(usual.messages.before.on).toBe(true);
		const saved = { ...usual, messages: { ...usual.messages, trip: { ...usual.messages.trip, on: true } } };
		expect(configFrom(saved, BOOKING_RULE_DEFAULTS).messages.trip.on).toBe(true);
	});

	it('the second reminder of the day says how soon it is', async () => {
		const world = await spa({});
		await world.desk(1, '17:00');
		await world.until(at(1, '15:30'), [12, 13, 14, 15]);
		const reminders = world.mails().filter((mail) => mail.subject !== 'Your appointment on Wed, Nov 4, 2026 is booked').map((mail) => mail.subject);
		expect(reminders).toEqual(['Today 17:00, in 2 hours']);
	});

	it('in Thai the clock ends with น.', async () => {
		const world = await spa({});
		await world.desk(1, '17:00', { guestLocale: 'th' });
		await world.gathered();
		expect(last(world).text).toContain('17:00 น.');
	});
});

describe('a change message opens with what changed', () => {
	it('new dates and a new total, against what the guest last heard', async () => {
		const world = await resort({});
		const stay = await world.book();
		await world.confirm(stay);
		await world.until(at(0, '15:00'));
		await world.edit(stay, { checkIn: day(11), checkOut: day(15) });
		await world.until(at(0, '18:00'));
		expect(last(world).text).toContain('New dates: Sat, Nov 14, 2026 – Wed, Nov 18, 2026 (was Fri, Nov 13, 2026 – Mon, Nov 16, 2026).\n\nTotal ฿40,000, was ฿30,000.');
		expect(last(world).text.indexOf('New dates:')).toBeLessThan(last(world).text.indexOf('Here are the current details'));
	});

	it('two changes before the first message goes: what they heard last is what it was', async () => {
		const world = await resort({});
		const stay = await world.book();
		await world.confirm(stay);
		await world.until(at(0, '15:00'));
		world.provider.does = 'busy';
		await world.edit(stay, { checkIn: day(11), checkOut: day(14) });
		await world.edit(stay, { checkIn: day(12), checkOut: day(15) });
		world.provider.does = 'accept';
		await world.until(at(0, '18:00'), []);
		expect(world.mails()).toHaveLength(2);
		expect(last(world).text).toContain('New dates: Sun, Nov 15, 2026 – Wed, Nov 18, 2026 (was Fri, Nov 13, 2026 – Mon, Nov 16, 2026).');
		expect(last(world).text).not.toContain('Total ฿');
	});

	it('a moved appointment says the time it had', async () => {
		const world = await spa({});
		const id = await world.desk(2, '14:00');
		await world.gathered();
		await world.move(id, 3, '16:00');
		await world.gathered();
		expect(last(world).text).toContain('New time: Fri, Nov 6, 2026 16:00 (was Thu, Nov 5, 2026 14:00).');
	});
});

describe('the line an inbox shows under the subject', () => {
	const preview = (mail: { html: string }) => /<div[^>]*display: none[^>]*>([^<]*?)(?:&#847;|<\/div>)/.exec(mail.html)?.[1];

	it('gives the dates and the time, the amount, or what changed', async () => {
		const world = await resort({ config: config({ pay: { on: true, times: [{ n: 7, unit: 'day', at: '10:00' }] } }) });
		const stay = await world.book({ amountPaid: 900_000 });
		await world.confirm(stay);
		expect(preview(last(world))).toBe('Fri, Nov 13, 2026 – Mon, Nov 16, 2026 · Check-in is from 14:00 on Fri, Nov 13, 2026.');
		await world.until(at(3, '13:00'), [9, 10, 11, 12]);
		expect(world.mails().map(preview)).toContain('You still have ฿21,000 to pay for your stay at Villa Sample.');
		await world.edit(stay, { checkIn: day(11), checkOut: day(14) });
		await world.settle();
		expect(preview(last(world))).toBe('New dates: Sat, Nov 14, 2026 – Tue, Nov 17, 2026 (was Fri, Nov 13, 2026 – Mon, Nov 16, 2026).');
	});

	it('for an appointment: the day, the time and what it is', async () => {
		const world = await spa({});
		await world.desk(2, '14:00');
		await world.gathered();
		expect(preview(last(world))).toBe('Thu, Nov 5, 2026 14:00 · Thai massage');
	});
});

describe('one button stands out in an email', () => {
	/** The buttons as they appear: what each says, and whether it is the filled one. */
	const buttons = (mail: { html: string }) => [...mail.html.matchAll(/<a href="[^"]*" style="([^"]*)">([^<]*)<\/a>/g)].map(([, style, label]) => `${label}${style.includes('background: #1f2a44') ? '' : ' (quiet)'}`);

	it('My trip comes first, the government’s arrival card after it', async () => {
		const world = await resort({});
		await world.book({ status: 'confirmed', guestLocale: 'en' });
		await world.until(at(7, '09:01'), [9]);
		expect(buttons(last(world))).toEqual(['Open My trip', 'Open the arrival card (quiet)']);
	});

	it('where money is asked for, paying stands out', async () => {
		const world = await resort({});
		const stay = await world.book({ amountPaid: 900_000, accessToken: 'pay-token' });
		await world.confirm(stay);
		expect(buttons(last(world))).toEqual(['Pay the rest', 'Open My trip (quiet)']);
	});
});

describe('buttons of the appointment and arrival messages', () => {
	const MAPS = 'https://maps.example/sample-resort';
	const withMap = (world: Pick<World, 't'>) => world.t.run(async (ctx) => { const row = (await ctx.db.query('siteSettings').first())!; await ctx.db.patch(row._id, { mapsUrl: MAPS }); });

	it('a guest staying here gets their My trip page, and directions once the map link is filled in', async () => {
		const world = await spa({});
		await withMap(world);
		const bookingId = await world.book({ status: 'confirmed', checkIn: day(1), checkOut: day(5) });
		await world.desk(2, '14:00', { bookingId });
		await world.gathered();
		expect(last(world).text).toContain(`Get directions: ${MAPS}`);
		expect(last(world).text).toMatch(/Open My trip: https:\/\/resort\.example\/trip\/[\w-]{43}/);
	});

	it('nothing in their place without a map link, and no trip page for somebody else’s contact', async () => {
		const world = await spa({});
		const bookingId = await world.book({ status: 'confirmed', checkIn: day(1), checkOut: day(5) });
		await world.desk(2, '14:00', { bookingId, guestEmail: 'friend@example.com', guestPhone: '+66810000009' });
		await world.gathered();
		expect(last(world).text).not.toMatch(/directions|\/trip\//i);
	});

	it('the arrival message has directions', async () => {
		const world = await resort({});
		await withMap(world);
		await world.book({ status: 'confirmed', checkIn: day(2), checkOut: day(5) });
		await world.until(at(2, '09:01'), [9]);
		expect(last(world).text).toContain(`Get directions: ${MAPS}`);
	});
});

describe('a booking reference to quote on the phone', () => {
	it('stands in the confirmation of a stay', async () => {
		const world = await resort({});
		await world.confirm(await world.book({ confirmationCode: 'CONF-SAMPLE' }));
		expect(last(world).text).toContain('Booking reference: CONF-SAMPLE');
	});

	it('and in an appointment’s', async () => {
		const world = await spa({});
		const id = await world.desk(2, '14:00');
		await world.gathered();
		const { confirmationCode } = (await world.t.run((ctx) => ctx.db.get(id)))!;
		expect(last(world).text).toContain(`Booking reference: ${confirmationCode}`);
	});
});
