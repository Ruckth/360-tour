// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { addDays, localDateTimeUtc } from './services/model';
import { MAX_TIME_OFF_DAYS } from './shared/timeOff';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
const weekdays = [0, 1, 2, 3, 4, 5, 6];
const MON = '2026-09-28';
const TUE = '2026-09-29';
const evening = { shifts: [{ start: '14:00', end: '22:00' }], breaks: [{ start: '18:00', end: '19:00', label: 'Break' }] };

async function setup(names = ['Mali', 'Nok']) {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const staffIds: Id<'staff'>[] = [];
	for (const name of names) {
		staffIds.push(await admin.mutation(api.services.commands.createStaff.createStaff, {
			name, role: 'Therapist', color: '#abc',
			workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '17:00' })),
			breaks: weekdays.map((weekday) => ({ weekday, start: '12:00', end: '13:00', label: 'Lunch' }))
		}));
	}
	const serviceId = await admin.mutation(api.services.commands.createService.createService, {
		slug: 'thai-massage', name: 'Thai massage', description: '', category: 'Wellness',
		durationMin: 60, bufferMin: 0, price: 200000, currency: 'THB', staffIds
	});
	const book = (staffId: Id<'staff'>, date: string, time: string) => admin.mutation(api.services.commands.createAppointment.createAppointment, {
		serviceId, staffId, start: localDateTimeUtc(date, time), guestName: 'Guest One', guestPhone: '+66000000000'
	});
	const rows = () => t.run(async (ctx) => await ctx.db.query('staffDays').take(5000));
	const cell = (staffId: Id<'staff'>, date: string) => ({ staffId, date });
	return { t, admin, staffIds, serviceId, book, rows, cell };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('staff roster', () => {
	it('requires an admin', async () => {
		const { t, staffIds } = await setup();
		await expect(t.query(api.services.roster.getWeek, { weekStart: MON })).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.services.roster.applyCells, { cells: [{ staffId: staffIds[0], date: MON }], ...evening })).rejects.toThrow('Not authenticated');
		const stranger = t.withIdentity({ emailVerified: true, email: 'other@example.com', tokenIdentifier: 'other' });
		await expect(stranger.mutation(api.services.roster.copyWeek, { sourceWeekStart: MON, weeks: 4, conflict: 'skip', dryRun: true })).rejects.toThrow('Not authorized');
		await expect(stranger.mutation(api.services.roster.makeDefault, { weekStart: MON })).rejects.toThrow('Not authorized');
		await expect(stranger.mutation(api.services.roster.resetCells, { cells: [{ staffId: staffIds[0], date: MON }] })).rejects.toThrow('Not authorized');
	});

	it('shows the pattern, applies shifts and off to many cells, and resets them', async () => {
		const { admin, staffIds, rows, cell } = await setup();
		let week = await admin.query(api.services.roster.getWeek, { weekStart: MON });
		expect(week.dates).toHaveLength(7);
		expect(week.cells).toHaveLength(14);
		expect(week.cells[0]).toMatchObject({ shifts: [{ start: '09:00', end: '17:00' }], override: false, appointments: 0 });

		const all = staffIds.flatMap((id) => week.dates.map((date) => cell(id, date)));
		const result = await admin.mutation(api.services.roster.applyCells, { cells: all, ...evening });
		expect(result).toMatchObject({ ok: true, changed: 14 });
		week = await admin.query(api.services.roster.getWeek, { weekStart: MON });
		expect(week.cells.every((c) => c.override && c.shifts[0].start === '14:00' && c.breaks[0].label === 'Break')).toBe(true);
		expect(week.lastBatch?.label).toContain('14:00–22:00');

		// Applying the pattern's own hours removes the override instead of storing a copy.
		await admin.mutation(api.services.roster.applyCells, {
			cells: [cell(staffIds[0], MON)], shifts: [{ start: '09:00', end: '17:00' }], breaks: [{ start: '12:00', end: '13:00', label: 'Lunch' }]
		});
		expect((await rows()).some((row) => row.staffId === staffIds[0] && row.date === MON)).toBe(false);

		await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[1], TUE)], shifts: [], breaks: [] });
		week = await admin.query(api.services.roster.getWeek, { weekStart: MON });
		expect(week.cells.find((c) => c.staffId === staffIds[1] && c.date === TUE)).toMatchObject({ shifts: [], breaks: [], override: true });

		await admin.mutation(api.services.roster.resetCells, { cells: all });
		expect(await rows()).toHaveLength(0);
		await expect(admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], MON)], shifts: [{ start: '10:00', end: '09:00' }], breaks: [] }))
			.rejects.toThrow('Start must be before end');
		await expect(admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], MON)], shifts: [{ start: '09:00', end: '12:00' }], breaks: [{ start: '13:00', end: '14:00', label: 'x' }] }))
			.rejects.toThrow('inside a shift');
	});

	it('D24: refuses a cell another operator saved differently since it was reviewed, and keeps their change', async () => {
		const { admin, staffIds } = await setup();
		const week = await admin.query(api.services.roster.getWeek, { weekStart: MON });
		const reviewed = week.cells.find((c) => c.staffId === staffIds[0] && c.date === MON)!;
		const expectedPlan = { shifts: reviewed.shifts, breaks: reviewed.breaks };
		// Another operator changes the same day first.
		await admin.mutation(api.services.roster.applyCells, { cells: [{ staffId: staffIds[0], date: MON }], ...evening });
		await expect(admin.mutation(api.services.roster.applyCells, {
			cells: [{ staffId: staffIds[0], date: MON, expectedPlan }], shifts: [{ start: '10:00', end: '18:00' }], breaks: []
		})).rejects.toThrow('changed since you opened it');
		await expect(admin.mutation(api.services.roster.resetCells, { cells: [{ staffId: staffIds[0], date: MON, expectedPlan }] })).rejects.toThrow('changed since you opened it');
		const after = await admin.query(api.services.roster.getWeek, { weekStart: MON });
		expect(after.cells.find((c) => c.staffId === staffIds[0] && c.date === MON)).toMatchObject({ override: true, shifts: evening.shifts });
		// The current plan as the expectation applies normally, including an unchanged default day.
		const current = after.cells.find((c) => c.staffId === staffIds[0] && c.date === MON)!;
		const untouched = after.cells.find((c) => c.staffId === staffIds[1] && c.date === MON)!;
		expect(await admin.mutation(api.services.roster.applyCells, {
			cells: [
				{ staffId: staffIds[0], date: MON, expectedPlan: { shifts: current.shifts, breaks: current.breaks } },
				{ staffId: staffIds[1], date: MON, expectedPlan: { shifts: untouched.shifts, breaks: untouched.breaks } },
			],
			shifts: [{ start: '10:00', end: '18:00' }], breaks: []
		})).toMatchObject({ ok: true, changed: 2 });
	});

	it('warns but allows scheduling on the last day of maximum-length time off', async () => {
		const { admin, staffIds, cell } = await setup();
		await admin.mutation(api.services.commands.addTimeOff.addTimeOff, {
			staffId: staffIds[0], start: localDateTimeUtc(addDays(TUE, -MAX_TIME_OFF_DAYS), '00:00'), end: localDateTimeUtc(TUE, '00:00'), label: 'Leave'
		});
		const result = await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], MON)], ...evening });
		expect(result).toMatchObject({ ok: true, changed: 1, warnings: [{ staffId: staffIds[0], date: MON, label: 'Leave' }] });
		const week = await admin.query(api.services.roster.getWeek, { weekStart: MON });
		expect(week.cells.find((c) => c.staffId === staffIds[0] && c.date === MON)?.timeOff).toEqual(['Leave']);
		expect(week.cells.find((c) => c.staffId === staffIds[0] && c.date === TUE)?.timeOff).toEqual([]);
	});

	it('refuses an incomplete roster when expired time off exhausts the scan limit', async () => {
		const { t, admin, staffIds: [staffId] } = await setup(['Mali']);
		const end = localDateTimeUtc(MON, '00:00');
		await t.run(async (ctx) => {
			for (let i = 1; i <= 2000; i++) {
				await ctx.db.insert('staffTimeOff', { staffId, start: end - i * 60_000, end, label: 'Past', createdByAdminEmail: 'admin@example.com' });
			}
		});
		await admin.mutation(api.services.commands.addTimeOff.addTimeOff, { staffId, start: end, end: localDateTimeUtc(TUE, '00:00'), label: 'Leave' });
		await expect(admin.query(api.services.roster.getWeek, { weekStart: MON })).rejects.toThrow('Too many records to check safely');
	});

	it('says how much of each shift is booked: not breaks, time off, or a visit that was called off', async () => {
		const { admin, staffIds: [mali, nok], book } = await setup();
		await book(mali, TUE, '10:00');
		const { appointmentId } = await book(mali, TUE, '14:00');
		await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId, expectedRevision: 0 });
		await admin.mutation(api.services.commands.addTimeOff.addTimeOff, { staffId: mali, start: localDateTimeUtc(addDays(MON, 2), '00:00'), end: localDateTimeUtc(addDays(MON, 3), '00:00'), label: 'Leave' });
		const { time } = await admin.query(api.services.roster.getWeek, { weekStart: MON });
		const hours = (ms: number) => ms / 3_600_000;
		const of = (id: string) => time.find((one) => one.staffId === id)!;
		// Seven hours a day, and none on the day off.
		expect([hours(of(mali).shiftMs), hours(of(mali).bookedMs), of(mali).outsideMs]).toEqual([42, 1, 0]);
		expect([hours(of(nok).shiftMs), of(nok).bookedMs]).toEqual([49, 0]);
		const at = (from: string, to: string) => [localDateTimeUtc(TUE, from), localDateTimeUtc(TUE, to)];
		expect(of(mali).free.filter(([start]) => start >= localDateTimeUtc(TUE, '00:00') && start < localDateTimeUtc(addDays(TUE, 1), '00:00')))
			.toEqual([at('09:00', '10:00'), at('11:00', '12:00'), at('13:00', '17:00')]);
	});

	it('refuses changes that would orphan appointments and lists them', async () => {
		const { admin, staffIds, book, rows, cell } = await setup();
		const { appointmentId } = await book(staffIds[0], TUE, '10:00');
		const cells = [cell(staffIds[0], TUE), cell(staffIds[1], TUE)];
		const refused = await admin.mutation(api.services.roster.applyCells, { cells, ...evening });
		expect(refused).toEqual({
			ok: false,
			conflicts: [expect.objectContaining({ staffId: staffIds[0], staffName: 'Mali', date: TUE, appointmentId, guestName: 'Guest One', serviceName: 'Thai massage' })]
		});
		expect(await rows()).toHaveLength(0);
		expect(await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], TUE)], shifts: [], breaks: [] })).toMatchObject({ ok: false });

		const partial = await admin.mutation(api.services.roster.applyCells, { cells, ...evening, skipConflicts: true });
		expect(partial).toMatchObject({ ok: true, changed: 1, skipped: [{ appointmentId }] });
		expect((await rows()).map((row) => row.staffId)).toEqual([staffIds[1]]);
		const week = await admin.query(api.services.roster.getWeek, { weekStart: MON });
		expect(week.cells.find((c) => c.staffId === staffIds[0] && c.date === TUE)?.appointments).toBe(1);

		// A shift that still covers the appointment is fine.
		expect(await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], TUE)], shifts: [{ start: '10:00', end: '11:00' }], breaks: [] }))
			.toMatchObject({ ok: true, changed: 1 });
		// Resetting to the pattern is checked too, but 09–17 covers it.
		expect(await admin.mutation(api.services.roster.resetCells, { cells: [cell(staffIds[0], TUE)] })).toMatchObject({ ok: true, changed: 1 });
	});

	it('identifies anonymous appointment conflicts by their booking reference', async () => {
		const { admin, staffIds, serviceId, cell, rows } = await setup();
		const { appointmentId, confirmationCode } = await admin.mutation(api.services.commands.createAppointment.createAppointment, {
			serviceId, staffId: staffIds[0], start: localDateTimeUtc(TUE, '10:00'), guestName: '', guestPhone: ''
		});
		const result = await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], TUE)], ...evening });
		expect(result).toMatchObject({ ok: false, conflicts: [{ appointmentId, guestName: '', confirmationCode }] });
		expect(await rows()).toHaveLength(0);
	});

	it('copies a week forward with a dry-run preview, skip vs overwrite, and appointment guard', async () => {
		const { admin, staffIds, book, rows, cell } = await setup();
		await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], MON)], ...evening });
		await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[1], TUE)], shifts: [], breaks: [] });
		// Week 2 already has a different override for Mali on Monday; week 3 has a booking on Nok's Tuesday.
		await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], addDays(MON, 7))], shifts: [{ start: '06:00', end: '10:00' }], breaks: [] });
		await book(staffIds[1], addDays(TUE, 14), '10:00');
		const before = (await rows()).length;

		const preview = await admin.mutation(api.services.roster.copyWeek, { sourceWeekStart: MON, weeks: 3, conflict: 'skip', dryRun: true });
		expect(preview).toMatchObject({ created: 4, updated: 0, skippedCount: 2, batchId: null });
		expect(preview.skipped).toEqual(expect.arrayContaining([
			expect.objectContaining({ staffId: staffIds[0], date: addDays(MON, 7), reason: 'override' }),
			expect.objectContaining({ staffId: staffIds[1], date: addDays(TUE, 14), reason: 'appointments', appointments: 1 })
		]));
		expect((await rows()).length).toBe(before);

		const overwrite = await admin.mutation(api.services.roster.copyWeek, { sourceWeekStart: MON, weeks: 3, conflict: 'overwrite', dryRun: true });
		expect(overwrite).toMatchObject({ created: 4, updated: 1, skippedCount: 1 });

		const done = await admin.mutation(api.services.roster.copyWeek, { sourceWeekStart: MON, weeks: 3, conflict: 'overwrite' });
		expect(done).toMatchObject({ created: 4, updated: 1, skippedCount: 1, running: false });
		for (const week of [1, 2, 3]) {
			const data = await admin.query(api.services.roster.getWeek, { weekStart: addDays(MON, 7 * week) });
			const mali = data.cells.find((c) => c.staffId === staffIds[0] && c.date === addDays(MON, 7 * week));
			expect(mali).toMatchObject({ override: true, shifts: evening.shifts });
			const nok = data.cells.find((c) => c.staffId === staffIds[1] && c.date === addDays(TUE, 7 * week));
			expect(nok?.shifts).toEqual(week === 2 ? [{ start: '09:00', end: '17:00' }] : []);
		}
		// Pattern days copy as pattern days: nothing is stored for them.
		expect((await rows()).length).toBe(2 + 3 + 2);
		await expect(admin.mutation(api.services.roster.copyWeek, { sourceWeekStart: MON, weeks: 53, conflict: 'skip' })).rejects.toThrow('Weeks must be');
	});

	it('undoes the latest bulk action only', async () => {
		const { admin, staffIds, rows, cell } = await setup();
		await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], MON)], ...evening });
		const first = await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], TUE)], ...evening });
		await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], addDays(MON, 7))], shifts: [], breaks: [] });
		const copy = await admin.mutation(api.services.roster.copyWeek, { sourceWeekStart: MON, weeks: 2, conflict: 'overwrite' });
		expect(copy.created + copy.updated).toBe(4);
		expect((await rows()).length).toBe(6);
		if (!first.ok || !first.batchId || !copy.batchId) throw new Error('expected batches');
		await expect(admin.mutation(api.services.roster.undo, { batchId: first.batchId })).rejects.toThrow('most recent');

		expect(await admin.mutation(api.services.roster.undo, { batchId: copy.batchId })).toMatchObject({ ok: true, restored: 4 });
		const after = await rows();
		expect(after.map((row) => row.date).sort()).toEqual([MON, TUE, addDays(MON, 7)]);
		expect(after.find((row) => row.date === addDays(MON, 7))?.shifts).toEqual([]);
		expect((await admin.query(api.services.roster.getWeek, { weekStart: MON })).lastBatch).toBeNull();
		await expect(admin.mutation(api.services.roster.undo, { batchId: copy.batchId })).rejects.toThrow('Already undone');
	});

	it('refuses an undo that would orphan an appointment booked since', async () => {
		const { admin, staffIds, book, cell } = await setup();
		const applied = await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], MON)], ...evening });
		await book(staffIds[0], MON, '20:00');
		if (!applied.ok || !applied.batchId) throw new Error('expected batch');
		expect(await admin.mutation(api.services.roster.undo, { batchId: applied.batchId })).toMatchObject({ ok: false, conflicts: [{ staffId: staffIds[0], date: MON }] });
	});

	it('makes a week the default pattern, guarded by appointments, and can undo it', async () => {
		const { admin, staffIds, book, rows, cell, t } = await setup();
		await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], MON)], ...evening });
		await admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[1], TUE)], shifts: [], breaks: [] });
		// Next week's Monday 10:00 booking for Mali falls outside a 14:00–22:00 Monday pattern.
		const { appointmentId } = await book(staffIds[0], addDays(MON, 7), '10:00');
		const refused = await admin.mutation(api.services.roster.makeDefault, { weekStart: MON });
		expect(refused).toMatchObject({ ok: false, conflicts: [{ appointmentId, date: addDays(MON, 7) }] });

		await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId, expectedRevision: 0 });
		const made = await admin.mutation(api.services.roster.makeDefault, { weekStart: MON });
		expect(made).toMatchObject({ ok: true, staffUpdated: 2 });
		expect(await rows()).toHaveLength(0); // the week's overrides are now the pattern
		const [mali, nok] = await t.run(async (ctx) => Promise.all(staffIds.map((id) => ctx.db.get(id))));
		expect(mali?.workingHours.filter((h) => h.weekday === 1)).toEqual([{ weekday: 1, start: '14:00', end: '22:00' }]);
		expect(mali?.breaks.filter((b) => b.weekday === 1)).toEqual([{ weekday: 1, start: '18:00', end: '19:00', label: 'Break' }]);
		expect(nok?.workingHours.some((h) => h.weekday === 2)).toBe(false);
		const nextWeek = await admin.query(api.services.roster.getWeek, { weekStart: addDays(MON, 7) });
		expect(nextWeek.cells.find((c) => c.staffId === staffIds[0] && c.date === addDays(MON, 7))).toMatchObject({ override: false, shifts: evening.shifts });

		if (!made.ok || !made.batchId) throw new Error('expected batch');
		expect(await admin.mutation(api.services.roster.undo, { batchId: made.batchId })).toMatchObject({ ok: true, restored: 2 });
		const restored = await t.run(async (ctx) => await ctx.db.get(staffIds[0]));
		expect(restored?.workingHours.filter((h) => h.weekday === 1)).toEqual([{ weekday: 1, start: '09:00', end: '17:00' }]);
		expect(await rows()).toHaveLength(2);
	});

	it('copies and undoes large rosters in chunks, blocking roster writes meanwhile', async () => {
		const { t, admin, staffIds, rows, cell, book } = await setup(['A', 'B', 'C', 'D', 'E', 'F']);
		const week = staffIds.flatMap((id) => weekdays.map((i) => cell(id, addDays(MON, i))));
		await admin.mutation(api.services.roster.applyCells, { cells: week, ...evening });
		const copy = await admin.mutation(api.services.roster.copyWeek, { sourceWeekStart: MON, weeks: 52, conflict: 'skip' });
		expect(copy).toMatchObject({ created: 52 * 42, running: true });
		if (!copy.batchId) throw new Error('expected batch');
		await expect(admin.mutation(api.services.roster.undo, { batchId: copy.batchId })).rejects.toThrow('A roster copy is still running');
		await expect(admin.mutation(api.services.roster.applyCells, { cells: [cell(staffIds[0], MON)], ...evening }))
			.rejects.toThrow('A roster copy is still running');
		await expect(admin.mutation(api.services.roster.copyWeek, { sourceWeekStart: MON, weeks: 1, conflict: 'skip' }))
			.rejects.toThrow('A roster copy is still running');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await rows()).toHaveLength(53 * 42);
		expect((await admin.query(api.services.roster.getWeek, { weekStart: MON })).lastBatch).toMatchObject({ batchId: copy.batchId, running: false });
		// Booked in the evening on a copied week the first undo chunk doesn't reach: that cell keeps its copy.
		const lateDate = addDays(MON, 7 * 50);
		await book(staffIds[0], lateDate, '20:00');
		expect(await admin.mutation(api.services.roster.undo, { batchId: copy.batchId })).toMatchObject({ ok: true, restored: 2000, running: true });
		expect((await admin.query(api.services.roster.getWeek, { weekStart: MON })).lastBatch).toMatchObject({ status: 'undoing', undoing: true });
		await expect(admin.mutation(api.services.roster.resetCells, { cells: [cell(staffIds[0], MON)] }))
			.rejects.toThrow('A roster copy is still running');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const left = await rows();
		expect(left).toHaveLength(43);
		expect(left.some((row) => row.staffId === staffIds[0] && row.date === lateDate)).toBe(true);
		expect((await admin.query(api.services.roster.getWeek, { weekStart: MON })).lastBatch).toBeNull();
	}, 60_000);
});
