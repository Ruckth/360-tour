import { describe, expect, it } from 'vitest';
import type { PastedBooking } from '../../src/lib/admin/pasted-booking';
import { listed, placePasted, type FormNow } from '../../src/components/admin/paste-booking/place-pasted';

const EMPTY: FormNow = { name: '', phone: '', email: '', guests: '2', guestsTouched: false, dates: { checkIn: '', checkOut: '' }, through: null, priced: false, mayPrice: true, currency: 'THB', maxGuests: 4 };
const found: PastedBooking = {
	name: { value: 'Nora Sample', sure: false }, phone: { value: '+66815550101', sure: true }, email: { value: 'nora@example.com', sure: true },
	dates: { dates: { checkIn: '2027-01-16', checkOut: '2027-01-19' }, sure: true }, guests: { value: 3, sure: true },
	total: { value: { amount: 2_100_000, currency: 'THB' }, sure: false }, through: { value: 'airbnb', sure: true }
};
const stay = { checkIn: '2027-01-16', checkOut: '2027-01-19' };

describe('what of a pasted booking goes into the form', () => {
	it('fills an empty form and marks only the guesses', () => {
		expect(placePasted(found, EMPTY)).toMatchObject({
			set: { name: 'Nora Sample', phone: '+66815550101', email: 'nora@example.com', guests: 3, dates: stay, through: 'airbnb', total: 2_100_000 },
			guesses: ['name', 'total'], left: [], ways: []
		});
	});

	it('never writes over what somebody typed or chose, and says what the text has instead', () => {
		const typed: FormNow = { ...EMPTY, name: 'Typed Name', phone: '+66815550999', email: 'typed@example.com', guests: '4', guestsTouched: true, dates: { checkIn: '2027-02-01', checkOut: '2027-02-03' }, through: 'phone', priced: true };
		const { set, filled, left } = placePasted(found, typed);
		expect(set).toEqual({});
		expect(filled).toEqual([]);
		expect(left).toHaveLength(7);
		expect(left[0]).toBe('name “Nora Sample”');
		// Nothing to say about what is the same already.
		expect(placePasted(found, { ...EMPTY, name: 'Nora Sample', dates: stay })).toMatchObject({ left: [], filled: expect.not.arrayContaining(['name', 'dates']) });
	});

	it('leaves a price out for somebody who may not set one, or in another currency, and more guests than the villa takes', () => {
		for (const now of [{ ...EMPTY, mayPrice: false }, { ...EMPTY, currency: 'EUR' }]) {
			const { set, left } = placePasted(found, now);
			expect(set.total).toBeUndefined();
			expect(left).toEqual([expect.stringMatching(/^total “฿21,000/)]);
		}
		const small = placePasted(found, { ...EMPTY, maxGuests: 2 });
		expect(small.set.guests).toBeUndefined();
		expect(small.left).toEqual(['guests “3”']);
	});

	it('asks for dates that can be read two ways, unless dates were chosen already', () => {
		const choices = [{ checkIn: '2027-04-03', checkOut: '2027-04-05' }, { checkIn: '2027-03-04', checkOut: '2027-05-04' }];
		const twoWays: PastedBooking = { dates: { choices } };
		expect(placePasted(twoWays, EMPTY)).toMatchObject({ set: {}, filled: [], ways: choices });
		expect(placePasted(twoWays, { ...EMPTY, dates: stay }).ways).toEqual([]);
	});

	it('lists parts as a sentence does', () => expect([listed([]), listed(['name']), listed(['name', 'dates', 'total'])]).toEqual(['', 'name', 'name, dates and total']));
});
