// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { QueryCtx } from './_generated/server';
import { findOpenSlots } from './services/admin';
import { localDateTimeUtc } from './services/model';
import { resortLocalParts } from './shared/time';
import schema from './schema';
import { insertFixture } from './testing/completeFixture.test-support';

const modules = import.meta.glob('./**/*.ts');
const date = '2026-09-25';
const at = (time: string) => localDateTimeUtc(date, time);
const weekdays = [0, 1, 2, 3, 4, 5, 6];

async function setup() {
	const t = convexTest({ schema, modules, transactionLimits: {} });
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const staffIds = [];
	for (const name of ['Mali', 'Nok']) {
		staffIds.push(await admin.mutation(api.services.commands.createStaff.createStaff, {
			name, role: 'Therapist', color: '#abc',
			workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '17:00' })),
			breaks: weekdays.map((weekday) => ({ weekday, start: '12:00', end: '13:00', label: 'Lunch' }))
		}));
	}
	const serviceId = await admin.mutation(api.services.commands.createService.createService, {
		slug: 'thai-massage', name: 'Thai massage', description: 'Massage', category: 'Wellness',
		durationMin: 60, bufferMin: 30, price: 200000, currency: 'THB', staffIds
	});
	const booking = { serviceId, guestName: 'Guest', guestPhone: '+66000000000' };
	return { t, admin, staffIds, serviceId, booking };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('service slots', () => {
	it('converts Bangkok local time and respects hours and lunch', async () => {
		expect(at('09:00')).toBe(Date.parse('2026-09-25T02:00:00.000Z'));
		expect(resortLocalParts(at('09:00'))).toMatchObject({ date, time: '09:00', weekday: 5 });
		expect(resortLocalParts(Date.parse('2026-09-25T06:00:00.000Z'))).toMatchObject({ date, time: '13:00' });
		expect(resortLocalParts(Date.parse('2026-09-24T20:30:00.000Z'))).toMatchObject({ date, time: '03:30', weekday: 5 });
		expect(at('24:00')).toBe(localDateTimeUtc('2026-09-26', '00:00'));
		expect(localDateTimeUtc('2026-12-31', '24:00')).toBe(localDateTimeUtc('2027-01-01', '00:00'));
		expect(resortLocalParts(Date.parse('2026-12-31T17:30:00.000Z'))).toEqual({ date: '2027-01-01', time: '00:30', weekday: 5 });
		expect(() => at('25:00')).toThrow('HH:mm');
		const { admin, serviceId, staffIds } = await setup();
		const slots = await admin.query(api.services.admin.findOpenSlots, { serviceId, date, staffId: staffIds[0] });
		expect(slots.find((slot) => slot.start === at('09:00'))?.staffIds).toEqual([staffIds[0]]);
		expect(slots.some((slot) => slot.start === at('08:45'))).toBe(false);
		expect(slots.some((slot) => slot.start === at('11:00'))).toBe(false);
		expect(slots.some((slot) => slot.start === at('13:00'))).toBe(true);
		expect(slots.some((slot) => slot.start === at('15:45'))).toBe(false);
	});

	it('applies time off, appointment buffers, and cancellation immediately', async () => {
		const { admin, serviceId, staffIds, booking } = await setup();
		await admin.mutation(api.services.commands.addTimeOff.addTimeOff, { staffId: staffIds[0], start: at('13:00'), end: at('14:00'), label: 'Training' });
		let slots = await admin.query(api.services.admin.findOpenSlots, { serviceId, date, staffId: staffIds[0] });
		expect(slots.some((slot) => slot.start === at('13:00'))).toBe(false);
		const created = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: staffIds[0], start: at('09:00') });
		expect(created).toMatchObject({ staffId: staffIds[0] });
		expect(created.confirmationCode).toMatch(/^SVC-/);
		slots = await admin.query(api.services.admin.findOpenSlots, { serviceId, date, staffId: staffIds[0] });
		expect(slots.some((slot) => slot.start === at('09:00'))).toBe(false);
		expect(slots.some((slot) => slot.start === at('10:15'))).toBe(false);
		await expect(admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: staffIds[0], start: at('09:15') }))
			.rejects.toThrow('That time was just taken');
		await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: created.appointmentId, expectedRevision: 0 });
		slots = await admin.query(api.services.admin.findOpenSlots, { serviceId, date, staffId: staffIds[0] });
		expect(slots.some((slot) => slot.start === at('09:00'))).toBe(true);
	});

	it('auto assigns a free qualified person with the fewest appointments', async () => {
		const { admin, staffIds, booking } = await setup();
		const first = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		expect(first.staffId).toBe(staffIds[0]); // stable name order
		const second = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		expect(second.staffId).toBe(staffIds[1]); // Mali is busy
		const third = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('14:00') });
		expect(third.staffId).toBe(staffIds[0]); // tied counts, stable name order
		await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: second.appointmentId, expectedRevision: 0 });
		const fourth = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('15:00') });
		expect(fourth.staffId).toBe(staffIds[1]); // fewer non-cancelled appointments
	});

	it('saves the service length on new appointments and reads older rows by their times', async () => {
		const { t, admin, serviceId, staffIds, booking } = await setup();
		const created = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: staffIds[0], start: at('09:00') });
		expect(await t.run(ctx => ctx.db.get(created.appointmentId))).toMatchObject({ serviceDurationMin: 60, end: at('10:00'), blockedUntil: at('10:30') });
		await t.run(async ctx => {
			const fixture = { staffId: staffIds[1], serviceId, guestName: 'Guest', guestPhone: '', source: 'admin' as const, status: 'booked' as const, paymentStatus: 'unpaid' as const, price: 200000, currency: 'THB', accessToken: 'fixture', createdAt: Date.now() };
			// Saved before serviceDurationMin: the length comes from end − start.
			await insertFixture(ctx, 'appointments', { ...fixture, start: at('09:00'), end: at('09:45'), blockedUntil: at('10:15'), confirmationCode: 'SVC-OLD' });
			// The saved length wins over the times.
			await insertFixture(ctx, 'appointments', { ...fixture, start: at('13:00'), end: at('14:15'), blockedUntil: at('14:45'), serviceDurationMin: 60, confirmationCode: 'SVC-NEW' });
		});
		expect(await admin.query(api.services.admin.upcomingOptionUsage, { serviceId })).toEqual([{ durationMin: 45, count: 1 }, { durationMin: 60, count: 2 }]);
	});

	it('ranks staff from the same appointment scan and skips unrelated next-day work', async () => {
		const { t, admin, staffIds, serviceId } = await setup();
		await t.run(async ctx => {
			const bookedStart = at('09:00');
			const nextMorning = localDateTimeUtc('2026-09-26', '09:00');
			const starts = [bookedStart, ...Array.from({ length: 12 }, (_, i) => nextMorning + 30 * i * 60_000)];
			for (const start of starts) {
				for (const staffId of start === bookedStart ? staffIds.slice(0, 1) : staffIds) {
					await insertFixture(ctx, 'appointments', {
						staffId, serviceId, start, end: start + 15 * 60_000, blockedUntil: start + 30 * 60_000,
						guestName: 'Guest', guestPhone: '', source: 'admin', status: 'booked', paymentStatus: 'unpaid',
						price: 200000, currency: 'THB', confirmationCode: `SVC-${staffId}-${start}`, accessToken: 'fixture', createdAt: Date.now()
					});
				}
			}
		});
		const endpoint = api.services.admin.findOpenSlots;
		const readSlots: (ctx: QueryCtx, args: FunctionArgs<typeof endpoint>) => Promise<FunctionReturnType<typeof endpoint>> = Reflect.get(findOpenSlots, '_handler');
		const { slots, documents, bytes, queries } = await admin.run(async ctx => {
			const before = await ctx.meta.getTransactionMetrics();
			const slots = await readSlots(ctx, { serviceId, date });
			const after = await ctx.meta.getTransactionMetrics();
			return {
				slots,
				documents: after.documentsRead.used - before.documentsRead.used,
				bytes: after.bytesRead.used - before.bytesRead.used,
				queries: after.databaseQueries.used - before.databaseQueries.used
			};
		});
		expect(slots.find(slot => slot.start === at('14:00'))).toEqual({ start: at('14:00'), staffIds, autoStaffId: staffIds[1] });
		// Settings' booking rules, and the services on sale: the shortest decides which hole is too small to sell.
		expect(documents).toBeLessThanOrEqual(8);
		expect(bytes).toBeLessThan(5000);
		expect(queries).toBeLessThanOrEqual(17);
	});

	it('does not offer archived staff or services', async () => {
		const { admin, staffIds, serviceId, booking } = await setup();
		await admin.mutation(api.services.commands.archiveStaff.archiveStaff, { staffId: staffIds[0] });
		await admin.mutation(api.services.commands.archiveStaff.archiveStaff, { staffId: staffIds[1] });
		expect(await admin.query(api.services.admin.findOpenSlots, { serviceId, date })).toEqual([]);
		await expect(admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') })).rejects.toThrow('That time was just taken');
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId: staffIds[0], status: 'active' });
		await admin.mutation(api.services.commands.archiveService.archiveService, { serviceId });
		expect(await admin.query(api.services.admin.findOpenSlots, { serviceId, date })).toEqual([]);
		await expect(admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') })).rejects.toThrow('Service unavailable');
	});

	it('frees no-show time and rejects an unqualified requested staff member', async () => {
		const { admin, staffIds, serviceId, booking } = await setup();
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: staffIds[0], start: at('09:00') });
		vi.setSystemTime(at('09:05'));
		await admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, status: 'no_show' });
		const slots = await admin.query(api.services.admin.findOpenSlots, { serviceId, date, staffId: staffIds[0] });
		expect(slots.some((slot) => slot.start === at('09:15'))).toBe(true);
		const other = await admin.mutation(api.services.commands.createStaff.createStaff, { name: 'Chef', role: 'Chef', color: '#abc', workingHours: [], breaks: [] });
		await expect(admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: other, start: at('10:00') }))
			.rejects.toThrow('not available for this service');
	});

	it('uses a roster override instead of the weekly pattern, with its own breaks', async () => {
		const { t, admin, serviceId, staffIds } = await setup();
		await t.run(async (ctx) => {
			await ctx.db.insert('staffDays', {
				staffId: staffIds[0], date, shifts: [{ start: '14:00', end: '22:00' }],
				breaks: [{ start: '18:00', end: '19:00', label: 'Dinner' }], updatedAt: Date.now()
			});
		});
		const slots = await admin.query(api.services.admin.findOpenSlots, { serviceId, date, staffId: staffIds[0] });
		const has = (time: string) => slots.some((slot) => slot.start === at(time));
		expect(has('09:00')).toBe(false); // pattern hours no longer apply
		expect(has('13:00')).toBe(false); // pattern lunch is gone but it's before the shift
		expect(has('14:00')).toBe(true);
		expect(has('16:30')).toBe(true); // ends 17:30 + 30 min buffer = 18:00
		expect(has('16:45')).toBe(false); // runs into the override's dinner break
		expect(has('19:00')).toBe(true);
		expect(has('20:45')).toBe(false); // would end after the shift
		// Other dates keep the pattern.
		const nextDay = await admin.query(api.services.admin.findOpenSlots, { serviceId, date: '2026-09-26', staffId: staffIds[0] });
		expect(nextDay.some((slot) => slot.start === localDateTimeUtc('2026-09-26', '09:00'))).toBe(true);
		const schedule = await admin.query(api.services.admin.listSchedule, { from: at('00:00'), to: at('00:00') + 86_400_000, staffIds: [staffIds[0]] });
		expect(schedule.shifts).toEqual([{ staffId: staffIds[0], start: at('14:00'), end: at('22:00') }]);
		expect(schedule.blocks).toEqual([expect.objectContaining({ staffId: staffIds[0], start: at('18:00'), end: at('19:00'), label: 'Dinner', kind: 'break', date, override: true })]);
	});

	it('treats an override with no shifts as a day off', async () => {
		const { t, admin, serviceId, staffIds, booking } = await setup();
		await t.run(async (ctx) => {
			await ctx.db.insert('staffDays', { staffId: staffIds[0], date, shifts: [], breaks: [], updatedAt: Date.now() });
		});
		const slots = await admin.query(api.services.admin.findOpenSlots, { serviceId, date });
		expect(slots.length).toBeGreaterThan(0);
		expect(slots.every((slot) => !slot.staffIds.includes(staffIds[0]))).toBe(true);
		await expect(admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: staffIds[0], start: at('10:00') }))
			.rejects.toThrow('That time was just taken');
		// The pattern guard in updateStaff ignores dates that have an override.
		const created = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: staffIds[1], start: at('10:00') });
		await t.run(async (ctx) => {
			await ctx.db.insert('staffDays', { staffId: staffIds[1], date, shifts: [{ start: '09:00', end: '17:00' }], breaks: [], updatedAt: Date.now() });
		});
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId: staffIds[1], workingHours: [], breaks: [] });
		await t.run(async (ctx) => {
			const row = await ctx.db.query('staffDays').withIndex('by_staff_date', (q) => q.eq('staffId', staffIds[1]).eq('date', date)).unique();
			await ctx.db.delete(row!._id);
		});
		await expect(admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId: staffIds[1], workingHours: weekdays.map((weekday) => ({ weekday, start: '12:00', end: '17:00' })) }))
			.rejects.toThrow('outside the new hours');
		expect(created.staffId).toBe(staffIds[1]);
	});

	it('blocks next-day slots with an appointment that runs past midnight', async () => {
		const { admin } = await setup();
		const staffId = await admin.mutation(api.services.commands.createStaff.createStaff, {
			name: 'Kai', role: 'Driver', color: '#abc',
			workingHours: weekdays.map((weekday) => ({ weekday, start: '00:00', end: '24:00' })), breaks: []
		});
		const serviceId = await admin.mutation(api.services.commands.createService.createService, {
			slug: 'transfer', name: 'Transfer', description: '', category: 'Arrival',
			durationMin: 60, bufferMin: 30, price: 150000, currency: 'THB', staffIds: [staffId]
		});
		const nextDay = await admin.mutation(api.services.commands.createAppointment.createAppointment, { serviceId, guestName: 'Guest', guestPhone: '+66000000000', start: localDateTimeUtc('2026-09-26', '00:45') });
		const beforeMidnight = await admin.query(api.services.admin.findOpenSlots, { serviceId, date });
		expect(beforeMidnight[beforeMidnight.length - 1]?.start).toBe(at('23:15')); // back-to-back is allowed
		await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: nextDay.appointmentId, expectedRevision: 0 });
		await admin.mutation(api.services.commands.createAppointment.createAppointment, { serviceId, guestName: 'Guest', guestPhone: '+66000000000', start: at('23:00') });
		const slots = await admin.query(api.services.admin.findOpenSlots, { serviceId, date: '2026-09-26' });
		expect(slots[0].start).toBe(localDateTimeUtc('2026-09-26', '00:30'));
	});
});

describe('spa add-ons in open times and new appointments', () => {
	const hotStones = { name: 'Hot stones', price: 40000, durationMin: 15, categories: ['Wellness'], serviceIds: [] };

	it('fits the service, its add-on minutes and the turnaround, and names the extra minutes when only they clash', async () => {
		const { admin, staffIds: [mali, nok], serviceId, booking } = await setup();
		const addOnId = await admin.mutation(api.services.addOns.createAddOn, hotStones);
		const addOnIds = [addOnId];
		const create = api.services.commands.createAppointment.createAppointment;
		// Mali is booked 14:30–16:00, so 13:00 fits the 60 min massage and its 30 min turnaround, not 15 more minutes.
		await admin.mutation(create, { ...booking, staffId: mali, start: at('14:30') });
		const starts = async (ids?: typeof addOnIds) => (await admin.query(api.services.admin.findOpenSlots, { serviceId, date, staffId: mali, addOnIds: ids })).map(slot => slot.start);
		expect(await starts()).toEqual(expect.arrayContaining([at('10:30'), at('13:00')]));
		expect(await starts(addOnIds)).not.toContain(at('10:30'));
		expect(await starts(addOnIds)).not.toContain(at('13:00'));
		expect(await starts(addOnIds)).toContain(at('10:15'));

		const rail = await admin.query(api.services.admin.openTimesRail, { serviceId, date, staffId: mali, addOnIds });
		expect(rail).toMatchObject({ working: true, workStartMin: 540, workEndMin: 1020, serviceDurationMin: 60, addOnsDurationMin: 15, turnaroundMin: 30 });
		if (!rail.working) throw new Error('Mali works on this date');
		expect(rail.busyBlocks).toEqual([{ startMin: 720, endMin: 780, label: 'Lunch' }, { startMin: 870, endMin: 960, label: 'Booked' }]);
		expect(rail.startTimes.find(time => time.startMin === 13 * 60)).toEqual({ startMin: 780, available: false });
		expect(rail.startTimes.find(time => time.startMin === 10 * 60 + 15)).toEqual({ startMin: 615, available: true });
		expect(await admin.query(api.services.admin.openTimesRail, { serviceId, date: '2026-09-26', staffId: mali, addOnIds: [] })).toMatchObject({ working: true });

		const preview = await admin.query(api.services.admin.previewAppointmentTime, { serviceId, staffId: mali, start: at('13:00'), addOnIds });
		expect(preview).toMatchObject({ problem: 'Mali isn’t free for the extra 15 minutes.', fix: { extraMin: 15, nearestStart: at('10:15'), otherStaff: { _id: nok, name: 'Nok' } } });
		// Without add-ons nothing changes: 13:00 is open and the preview has no problem.
		expect(await admin.query(api.services.admin.previewAppointmentTime, { serviceId, staffId: mali, start: at('13:00') })).toEqual({ warnings: [], needsReason: false, problem: null });
		await expect(admin.mutation(create, { ...booking, staffId: mali, start: at('13:00'), addOnIds })).rejects.toThrow('Mali isn’t free for the extra 15 minutes');
	});

	it('stores the add-ons as sold, with the service length, the longer block and the service price', async () => {
		const { t, admin, staffIds: [mali], serviceId, booking } = await setup();
		const addOnId = await admin.mutation(api.services.addOns.createAddOn, hotStones);
		const create = api.services.commands.createAppointment.createAppointment;
		await expect(admin.mutation(create, { ...booking, staffId: mali, start: at('09:00'), addOnIds: [addOnId], expectedAddOns: { minutes: 15, price: 30000 } }))
			.rejects.toThrow('The add-ons changed since you reviewed them');
		const { appointmentId } = await admin.mutation(create, { ...booking, staffId: mali, start: at('09:00'), addOnIds: [addOnId, addOnId], expectedAddOns: { minutes: 15, price: 40000 } });
		const row = (await t.run(ctx => ctx.db.get(appointmentId)))!;
		expect(row).toMatchObject({ start: at('09:00'), end: at('10:15'), blockedUntil: at('10:45'), serviceDurationMin: 60, price: 200000, addOns: [{ addOnId, name: 'Hot stones', minutes: 15, price: 40000 }] });
		const history = (await admin.query(api.services.admin.listAppointmentHistoryPage, { appointmentId, paginationOpts: { numItems: 10, cursor: null } })).page;
		expect(history[0].changes).toEqual(expect.arrayContaining([{ field: 'addOns', from: null, to: 'Hot stones' }, { field: 'addOnsPrice', from: 0, to: 40000 }]));
		// Without add-ons the row has no add-on field at all.
		const plain = await admin.mutation(create, { ...booking, staffId: mali, start: at('13:00') });
		expect((await t.run(ctx => ctx.db.get(plain.appointmentId)))!.addOns).toBeUndefined();
		await admin.mutation(api.services.addOns.archiveAddOn, { addOnId });
		await expect(admin.mutation(create, { ...booking, staffId: mali, start: at('15:00'), addOnIds: [addOnId] })).rejects.toThrow('Hot stones is archived');
		expect(await admin.query(api.services.admin.findOpenSlots, { serviceId, date, staffId: mali, addOnIds: [addOnId] })).toEqual([]);
	});
});

describe('the Day rail and the ways out of a clash', () => {
	const add = (name: string, durationMin: number, categories = ['Wellness']) => ({ name, durationMin, price: 20000, categories, serviceIds: [] });
	const nextDay = '2026-09-26';

	it('draws split shifts, several days off, a late turnaround from the day before and a day that ends at 24:00', async () => {
		const { t, admin, staffIds: [mali], serviceId, booking } = await setup();
		const before = '2026-09-24';
		await t.run(async (ctx) => {
			await ctx.db.insert('staffDays', { staffId: mali, date: before, shifts: [{ start: '18:00', end: '24:00' }], breaks: [], updatedAt: Date.now() });
			await ctx.db.insert('staffDays', { staffId: mali, date, shifts: [{ start: '00:00', end: '02:00' }, { start: '10:00', end: '14:00' }], breaks: [], updatedAt: Date.now() });
		});
		// 23:00 the day before: 60 min massage and 30 min turnaround run to 00:30.
		await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: mali, start: localDateTimeUtc(before, '23:00') });
		await admin.mutation(api.services.commands.addTimeOff.addTimeOff, { staffId: mali, start: at('13:00'), end: localDateTimeUtc(nextDay, '10:00'), label: 'Leave' });
		expect(await admin.query(api.services.admin.openTimesRail, { serviceId, date: before, staffId: mali })).toMatchObject({ working: true, workStartMin: 1080, workEndMin: 1440 });
		const rail = await admin.query(api.services.admin.openTimesRail, { serviceId, date, staffId: mali });
		if (!rail.working) throw new Error('Mali works on this date');
		expect(rail).toMatchObject({ workStartMin: 0, workEndMin: 840 });
		// Clamped to the working day: the late booking's turnaround from 00:00, the leave until 14:00.
		expect(rail.busyBlocks).toEqual([{ startMin: 0, endMin: 30, label: 'Booked' }, { startMin: 120, endMin: 600, label: 'Off' }, { startMin: 780, endMin: 840, label: 'Leave' }]);
		// Only starts the massage fits are drawn: 00:30 just fits before the gap, 11:30 before the leave.
		expect(rail.startTimes.map((time) => time.startMin)).toEqual([30, 600, 615, 630, 645, 660, 675, 690]);
		expect(rail.startTimes.every((time) => time.available)).toBe(true);
		// A 0-min add-on changes nothing on the rail.
		const aroma = await admin.mutation(api.services.addOns.createAddOn, add('Aroma oil upgrade', 0));
		expect(await admin.query(api.services.admin.openTimesRail, { serviceId, date, staffId: mali, addOnIds: [aroma] })).toMatchObject({ working: true, addOnsDurationMin: 0, startTimes: rail.startTimes });
		// A 15-min add-on strikes 00:30 and 11:30, which the massage still fits.
		const hot = await admin.mutation(api.services.addOns.createAddOn, add('Hot stones', 15));
		const struck = await admin.query(api.services.admin.openTimesRail, { serviceId, date, staffId: mali, addOnIds: [hot] });
		if (!struck.working) throw new Error('Mali works on this date');
		expect(struck.startTimes.filter((time) => !time.available).map((time) => time.startMin)).toEqual([30, 690]);
	});

	it('has no rail on a day off, once the day is over, or when the therapist no longer does the service', async () => {
		const { t, admin, staffIds: [mali, nok], serviceId } = await setup();
		await t.run((ctx) => ctx.db.insert('staffDays', { staffId: mali, date: nextDay, shifts: [], breaks: [], updatedAt: Date.now() }));
		expect(await admin.query(api.services.admin.openTimesRail, { serviceId, date: nextDay, staffId: mali })).toEqual({ working: false });
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, staffIds: [nok] });
		expect(await admin.query(api.services.admin.openTimesRail, { serviceId, date, staffId: mali })).toEqual({ working: false });
		vi.setSystemTime(at('16:30'));
		expect(await admin.query(api.services.admin.openTimesRail, { serviceId, date, staffId: nok })).toEqual({ working: false });
	});

	it('offers the least busy other therapist, and no ways out for a time that started, an odd minute or someone not on the service', async () => {
		const { admin, staffIds: [mali, nok], serviceId, booking } = await setup();
		const anan = await admin.mutation(api.services.commands.createStaff.createStaff, {
			name: 'Anan', role: 'Therapist', color: '#abc', workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '17:00' })), breaks: [],
		});
		const ploy = await admin.mutation(api.services.commands.createStaff.createStaff, {
			name: 'Ploy', role: 'Therapist', color: '#abc', workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '17:00' })), breaks: [],
		});
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, staffIds: [mali, nok, anan] });
		const create = api.services.commands.createAppointment.createAppointment;
		await admin.mutation(create, { ...booking, staffId: mali, start: at('13:00') });
		// Anan comes first by name but already has a booking today: Nok is offered, as Auto would pick.
		await admin.mutation(create, { ...booking, staffId: anan, start: at('09:00') });
		const preview = (staffId: typeof mali, start: number) => admin.query(api.services.admin.previewAppointmentTime, { serviceId, staffId, start });
		expect(await preview(mali, at('13:00'))).toMatchObject({ fix: { extraMin: null, otherStaff: { _id: nok, name: 'Nok' } } });
		// Not on the quarter hour: refused before any ways out.
		expect(await preview(mali, at('13:05'))).toEqual({ warnings: [], needsReason: false, problem: 'Start must be a future 15-minute time' });
		// Ploy doesn't do Thai massage: her own problem stays, with no ways out.
		await admin.mutation(create, { ...booking, staffId: nok, start: at('15:00') });
		const unassigned = await preview(ploy, at('15:00'));
		expect(unassigned.problem).toContain('currently assigned staff member');
		expect(unassigned).not.toHaveProperty('fix');
		// Started ten minutes ago: no ways out.
		vi.setSystemTime(at('13:10'));
		const started = await preview(mali, at('13:00'));
		expect(started.problem).toContain('not available');
		expect(started).not.toHaveProperty('fix');
	});

	it('finds the next open time with the add-ons, and refuses add-ons a booking can’t take', async () => {
		const { t, admin, staffIds: [mali], serviceId, booking } = await setup();
		const hot = await admin.mutation(api.services.addOns.createAddOn, add('Hot stones', 15));
		const mask = await admin.mutation(api.services.addOns.createAddOn, add('Eye mask', 0, ['Face']));
		// The next day Mali works only 09:00–10:30: the massage and its turnaround fit, Hot stones doesn't.
		await t.run((ctx) => ctx.db.insert('staffDays', { staffId: mali, date: nextDay, shifts: [{ start: '09:00', end: '10:30' }], breaks: [], updatedAt: Date.now() }));
		const next = (addOnIds?: (typeof hot)[]) => admin.query(api.services.admin.findNextOpenSlot, { serviceId, afterDate: date, staffId: mali, addOnIds });
		expect((await next()).slot).toEqual({ date: nextDay, start: localDateTimeUtc(nextDay, '09:00') });
		expect((await next([hot])).slot).toEqual({ date: '2026-09-27', start: localDateTimeUtc('2026-09-27', '09:00') });
		expect((await next([mask])).slot).toBeNull();
		const create = (addOnIds: (typeof hot)[]) => admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: mali, start: at('09:00'), addOnIds });
		await expect(create([mask])).rejects.toThrow('Eye mask doesn’t go with Thai massage');
		const many = [];
		for (let i = 0; i < 11; i++) many.push(await admin.mutation(api.services.addOns.createAddOn, add(`Extra ${i}`, 0)));
		await expect(create(many)).rejects.toThrow('Choose at most 10 add-ons');
		await admin.mutation(api.services.commands.updateService.updateService, {
			serviceId, options: [{ durationMin: 60, price: 90000, rangedPrice: { minimum: 90000, maximum: 120000, deposit: 30000, conditions: 'Oil selection' } }], defaultDurationMin: 60,
		});
		await expect(create([hot])).rejects.toThrow('Thai massage can’t take add-ons: it has a price range.');
	});
});

describe('a time that runs past the therapist’s shift', () => {
	it('says when the shift ends, before saving and on saving, and names the day whose hours are missing', async () => {
		const { t, admin, staffIds: [mali], serviceId, booking } = await setup();
		await t.run((ctx) => ctx.db.insert('staffDays', { staffId: mali, date, shifts: [{ start: '15:00', end: '24:00' }], breaks: [], updatedAt: Date.now() }));
		const preview = (start: number, appointmentId?: Id<'appointments'>) => admin.query(api.services.admin.previewAppointmentTime, { serviceId, staffId: mali, start, ...(appointmentId ? { appointmentId } : {}) });
		const create = (start: number) => admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: mali, start });
		// The service itself runs past midnight: the next day has no 00:00 shift.
		expect(await preview(at('23:30'))).toMatchObject({ problem: 'Mali’s shift ends at 00:00.', shiftDay: '2026-09-26' });
		await expect(create(at('23:30'))).rejects.toThrow('Mali’s shift ends at 00:00.');
		// The massage fits and its turnaround doesn't.
		expect(await preview(at('23:00'))).toMatchObject({ problem: 'Mali’s shift ends at 00:00, before the 30 min turnaround is over.', shiftDay: '2026-09-26' });
		// Moving a booking there says the same, in the preview and on saving.
		const made = await create(at('20:00'));
		expect(await preview(at('23:30'), made.appointmentId)).toMatchObject({ problem: 'Mali’s shift ends at 00:00.', shiftDay: '2026-09-26' });
		await expect(admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, {
			appointmentId: made.appointmentId, expectedRevision: 0, staffId: mali, start: at('23:30'),
		})).rejects.toThrow('Mali’s shift ends at 00:00.');
		// A booking in the way is not a shift that ended.
		expect((await preview(at('19:30'))).problem).not.toContain('shift ends');
		// With a shift from 00:00 the next day, the night goes on as before.
		await t.run((ctx) => ctx.db.insert('staffDays', { staffId: mali, date: '2026-09-26', shifts: [{ start: '00:00', end: '02:00' }], breaks: [], updatedAt: Date.now() }));
		expect(await preview(at('23:30'))).toMatchObject({ problem: null });
		await expect(create(at('23:30'))).resolves.toMatchObject({ staffId: mali });
		// A shift that ends before midnight is missing hours on its own day.
		await t.run(async (ctx) => ctx.db.insert('staffDays', { staffId: mali, date: '2026-09-28', shifts: [{ start: '15:00', end: '22:00' }], breaks: [], updatedAt: Date.now() }));
		expect(await preview(localDateTimeUtc('2026-09-28', '21:30'))).toMatchObject({ problem: 'Mali’s shift ends at 22:00.', shiftDay: '2026-09-28' });
	});
});
