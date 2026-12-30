// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { formatMoney } from '../bookings/model';
import { spa } from '../testing/appointments.test-support';
import { closeResort, day, openResort } from '../testing/notifications.test-support';

/** What a message says something costs is what the bill asks for it and what the guest's own page shows. */
beforeEach(openResort);
afterEach(closeResort);
const commands = api.pos.commands;

it('a visit with an add-on: the same price in the message and on the bill', async () => {
	const s = await spa({});
	const addOnId = await s.t.run((ctx) => ctx.db.insert('serviceAddOns', { name: 'Hot stones', price: 30_025, currency: 'THB', durationMin: 15, categories: ['Spa'], serviceIds: [], status: 'active', createdAt: 1, updatedAt: 1 }));
	const appointmentId = await s.desk(2, '14:00', { addOnIds: [addOnId] });
	await s.gathered();
	const { orderId } = await s.admin.mutation(commands.attach.attach, { appointmentId });
	const { totals } = (await s.admin.query(api.pos.orders.getOrder, { orderId }))!;
	expect(totals.due).toBe(180_025);
	expect(s.mails()[0].text).toContain(`Price: ${formatMoney(totals.due, 'THB')}`);
});

it('a stay with breakfast: the message and My trip say what is left of the stay, as its row on the bill does; breakfast is a row of its own there', async () => {
	const s = await spa({}), BREAKFAST = 25_050;
	const bookingId = await s.book({ status: 'pending', amountPaid: 900_000, checkIn: day(2), checkOut: day(5) });
	const stayAddOnId = await s.t.run((ctx) => ctx.db.insert('stayAddOns', {
		name: 'Breakfast', description: '', price: BREAKFAST, currency: 'THB', chargeUnit: 'per_guest_per_morning', vatProfile: 'standard', noticeHours: 1, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [],
		requiresConfirmation: false, questionPreferences: {}, status: 'active', revision: 1, createdAt: 1, updatedAt: 1,
	}));
	await s.confirm(bookingId);
	const { orderId } = await s.admin.mutation(commands.openStayCheckout.openStayCheckout, { bookingId });
	await s.admin.mutation(commands.addItem.addItem, { orderId, item: { kind: 'stay_addon', stayAddOnId, qty: 2 } });
	const text = s.mails()[s.mails().length - 1].text, token = /\/trip\/([\w-]{43})/.exec(text)![1];
	const trip = await s.t.query(api.bookings.trip.view, { token }), bill = (await s.admin.query(api.pos.orders.getOrder, { orderId }))!;
	if (trip.state !== 'trip') throw new Error('expected a trip');
	const left = trip.money.owed, row = bill.lines.find((line) => line.bookingId === (bookingId as Id<'bookings'>))!;
	expect([left, row.net - (row.deposit ?? 0), bill.totals.due]).toEqual([2_100_000, 2_100_000, 2_100_000 + 2 * BREAKFAST]);
	expect(text).toContain(`Left to pay: ${formatMoney(left, 'THB')}`);
});
