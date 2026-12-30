import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';
import { configFrom } from '../shared/notifications/types';
import { BOOKING_RULE_DEFAULTS } from '../shared/siteSettings';

/** What a guest gets once Start is pressed, with the messages as the owner finds them, on fixed clocks. */
beforeEach(openResort);
afterEach(closeResort);

/** “Before your trip” is off until the owner switches it on. */
const usual = () => config({ trip: { ...configFrom(undefined, BOOKING_RULE_DEFAULTS).messages.trip, on: false } });
const started = () => resort({ config: usual(), since: at(-2, '12:00') }, { checksOut: true });

/** Books and confirms a paid two-night stay at this moment of the resort's day, then lets everything due go. */
async function booked(clock: string, ahead: number) {
	vi.setSystemTime(at(0, clock));
	const world = await started();
	const stay = await world.book({ checkIn: day(ahead), checkOut: day(ahead + 2), amountPaid: 3_000_000, paymentStatus: 'paid' });
	await world.confirm(stay);
	await world.until(at(ahead + 5, '12:00'), [0, 8, 9, 10, 18]);
	return world.sent();
}

const CONFIRMED = 'Your stay at Villa Sample is confirmed', SOON = 'Your stay at Villa Sample is coming up', ARRIVAL = 'Your arrival at Villa Sample',
	LEAVE = 'Your check-out from Villa Sample', THANKS = 'Thank you for staying at Villa Sample';

describe('booked today, for', () => {
	it.each([
		['today, after the arrival message’s hour', '11:00', 0, [`0 11:00 ${CONFIRMED}`, `1 18:00 ${LEAVE}`, `4 10:00 ${THANKS}`]],
		['in 2 days', '11:00', 2, [`0 11:00 ${CONFIRMED}`, `0 18:00 ${SOON}`, `2 09:00 ${ARRIVAL}`, `3 18:00 ${LEAVE}`, `6 10:00 ${THANKS}`]],
		['in 3 days', '11:00', 3, [`0 11:00 ${CONFIRMED}`, `0 18:00 ${SOON}`, `3 09:00 ${ARRIVAL}`, `4 18:00 ${LEAVE}`, `7 10:00 ${THANKS}`]],
		['in 8 days', '11:00', 8, [`0 11:00 ${CONFIRMED}`, `5 09:00 ${SOON}`, `8 09:00 ${ARRIVAL}`, `9 18:00 ${LEAVE}`, `12 10:00 ${THANKS}`]],
		['tomorrow, a minute before midnight', '23:59', 1, [`0 23:59 ${CONFIRMED}`, `1 09:00 ${ARRIVAL}`, `2 18:00 ${LEAVE}`, `5 10:00 ${THANKS}`]],
		['today, a minute after midnight', '00:01', 0, [`0 00:01 ${CONFIRMED}`, `0 09:00 ${ARRIVAL}`, `1 18:00 ${LEAVE}`, `4 10:00 ${THANKS}`]],
		['tomorrow, a minute after midnight', '00:01', 1, [`0 00:01 ${CONFIRMED}`, `0 08:00 ${SOON}`, `1 09:00 ${ARRIVAL}`, `2 18:00 ${LEAVE}`, `5 10:00 ${THANKS}`]],
	])('%s', async (_name, clock, ahead, expected) => {
		expect(await booked(clock, ahead)).toEqual(expected);
	}, 60_000);
});

describe('something happens after the first message', () => {
	const stayInEight = async () => {
		const world = await started();
		const stay = await world.book({ checkIn: day(8), checkOut: day(10), amountPaid: 3_000_000, paymentStatus: 'paid' });
		await world.confirm(stay);
		return { world, stay };
	};

	it('the email address is corrected: everything after goes to the new one only', async () => {
		const { world, stay } = await stayInEight();
		await world.edit(stay, { checkIn: day(8), checkOut: day(10), guestEmail: 'right@example.com' });
		await world.until(at(15, '12:00'));
		const to = world.mails().map((mail) => `${String(mail.to)} ${mail.subject}`);
		expect(to[0]).toBe(`guest@example.com ${CONFIRMED}`);
		expect(to.slice(1).filter((line) => line.startsWith('guest@'))).toEqual([]);
		expect(to).toContain(`right@example.com ${ARRIVAL}`);
	}, 60_000);

	it('the stay is cancelled while its reminder waits for the email provider: the reminder never arrives', async () => {
		const { world, stay } = await stayInEight();
		world.provider.does = 'busy';
		await world.until(at(5, '09:00'), [9]);
		expect((await world.states()).filter((line) => line.startsWith('before'))).toEqual([expect.stringMatching(/^before trying/)]);
		await world.cancel(stay);
		world.provider.does = 'accept';
		await world.until(at(15, '12:00'));
		expect(world.mails().map((mail) => mail.subject)).toEqual([CONFIRMED, expect.stringContaining('cancelled')]);
	}, 60_000);

	it('the provider takes the arrival message and its answer is lost: it is asked again, and the guest gets one', async () => {
		const { world } = await stayInEight();
		await world.until(at(7, '12:00'));
		world.provider.does = 'lose';
		await world.until(at(8, '09:00'), [9]);
		world.provider.does = 'accept';
		await world.until(at(8, '18:00'));
		expect(world.provider.takes.filter((take) => take.mail.subject === ARRIVAL).map((take) => take.again)).toContain(true);
		expect(world.mails().filter((mail) => mail.subject === ARRIVAL)).toHaveLength(1);
	}, 60_000);
});
