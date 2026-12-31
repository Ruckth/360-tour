// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import { resortTodayIso } from './shared/time';
import { at, config, spa } from './testing/appointments.test-support';
import { closeResort, openResort } from './testing/notifications.test-support';

/** A spa a week in, with visits nobody closed. */
async function world(row?: Parameters<typeof spa>[0]) {
	const s = await spa(row);
	const paid = await s.desk(1, '10:00');
	const unpaid = await s.desk(2, '11:00');
	const arrived = await s.desk(3, '12:00');
	await s.t.run(async (ctx) => {
		await ctx.db.patch(paid, { paymentStatus: 'paid', amountPaid: 150_000 });
		await ctx.db.patch(arrived, { status: 'arrived' });
	});
	return { ...s, paid, unpaid, arrived };
}

beforeEach(openResort);
afterEach(closeResort);

const later = (days: number, time = '09:00') => vi.setSystemTime(at(days, time));

it('lists what was left booked or arrived before today, oldest first, picked as paid only when it is', async () => {
	const s = await world();
	later(5);
	const today = resortTodayIso(Date.now());
	const found = await s.admin.query(api.services.admin.unclosedVisits, { today, list: true });
	expect(found).toMatchObject({ count: 3, more: false, days: 60 });
	expect(found.rows!.map((row) => [row._id, row.status, row.paid])).toEqual([[s.paid, 'booked', true], [s.unpaid, 'booked', false], [s.arrived, 'arrived', false]]);
	expect(await s.admin.query(api.services.admin.unclosedVisits, { today })).not.toHaveProperty('rows');
	// On the day of a visit it is not yet one of them.
	later(1);
	expect((await s.admin.query(api.services.admin.unclosedVisits, { today: resortTodayIso(Date.now()) })).count).toBe(0);
	// Further back than it looks, nothing is read.
	later(70);
	expect((await s.admin.query(api.services.admin.unclosedVisits, { today: resortTodayIso(Date.now()) })).count).toBe(0);
});

it('also lists a visit the desk left for the spa when it checked the stay out today', async () => {
	const s = await world();
	const bookingId = await s.book({ checkIn: resortTodayIso(at(0, '12:00')), checkOut: resortTodayIso(at(4, '12:00')), status: 'confirmed', stayStatus: 'checked_in' });
	const morning = await s.desk(4, '08:00'), afternoon = await s.desk(4, '15:00');
	await s.t.run(async (ctx) => { for (const id of [morning, afternoon]) await ctx.db.patch(id, { bookingId }); });
	later(4, '11:00');
	const read = () => s.admin.query(api.services.admin.unclosedVisits, { today: resortTodayIso(Date.now()), list: true });
	expect((await read()).rows!.map((row) => row._id)).not.toContain(morning);
	await s.t.run(async (ctx) => { await ctx.db.patch(bookingId, { stayStatus: 'checked_out' }); });
	const ids = (await read()).rows!.map((row) => row._id);
	expect(ids).toContain(morning);
	expect(ids).not.toContain(afternoon);
	// The guest left the villa and is on the table now: nothing to close until it is over.
	later(4, '15:10');
	expect((await read()).rows!.map((row) => row._id)).not.toContain(afternoon);
	later(4, '18:00');
	expect((await read()).rows!.map((row) => row._id)).toContain(afternoon);
});

it('sends the guest nothing when an old visit is marked done or no-show, and one changed meanwhile is refused', async () => {
	const s = await world({ config: config({ thanks: { on: true, times: [{ n: 1, unit: 'day', at: '10:00' }] } as never }) });
	await s.gathered();
	later(10);
	await s.until(at(10, '09:30'));
	const before = s.sent().length;
	const jobs = async () => (await s.messages()).filter((job) => !job.startsWith('booked')).sort();
	const rows = (await s.admin.query(api.services.admin.unclosedVisits, { today: resortTodayIso(Date.now()), list: true })).rows!;
	const mark = (appointmentId: (typeof rows)[number]['_id'], status: 'completed' | 'no_show', expectedRevision: number) =>
		s.admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, status, expectedRevision });
	// Somebody marked the guest arrived after the list was opened.
	await mark(s.unpaid, 'completed', 0);
	await expect(mark(s.unpaid, 'no_show', rows[1]!.revision)).rejects.toThrow();
	await mark(s.paid, 'completed', rows[0]!.revision);
	await mark(s.arrived, 'no_show', rows[2]!.revision);
	await s.until(at(12, '12:00'));
	expect(s.sent().length).toBe(before);
	expect((await jobs()).filter((job) => job.includes(' sent'))).toEqual([]);
	expect((await s.admin.query(api.services.admin.unclosedVisits, { today: resortTodayIso(Date.now()) })).count).toBe(0);
});

it('lists the massages of one stay, soonest first, without the cancelled ones', async () => {
	const s = await world();
	const bookingId = await s.book({ checkIn: resortTodayIso(at(0, '12:00')), checkOut: resortTodayIso(at(6, '12:00')), status: 'confirmed' });
	await s.t.run(async (ctx) => {
		for (const id of [s.arrived, s.paid, s.unpaid]) await ctx.db.patch(id, { bookingId });
		await ctx.db.patch(s.unpaid, { status: 'cancelled' });
	});
	const found = await s.admin.query(api.services.admin.stayVisits, { bookingId });
	expect(found.visits.map((visit) => [visit._id, visit.status])).toEqual([[s.paid, 'booked'], [s.arrived, 'arrived']]);
	expect(found.more).toBe(false);
});
