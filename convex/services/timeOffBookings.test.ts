// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { appointment, at, clock, DATE, emptySpa, NOW } from '../testing/spaDb.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const commands = api.services.commands;
type AppointmentId = Id<'appointments'>;
const guest = { guestName: 'Sample Guest', guestPhone: '+66810000002' };
let keys = 0;
const newKey = () => `off-save-${++keys}`;

/** Dao has a massage 14:00 to 15:15 and is away 13:00 to 18:00; Mali and Nok are there. */
async function away() {
	const spa = await emptySpa();
	const [dao, mali, nok] = [await spa.therapist('Dao'), await spa.therapist('Mali'), await spa.therapist('Nok')];
	const serviceId = await spa.service('Thai massage', [dao, mali, nok], { options: [{ durationMin: 45, price: 100 }, { durationMin: 60, price: 150 }, { durationMin: 90, price: 200 }] });
	const id = await appointment(spa.t, { staffId: dao, serviceId, start: at('14:00'), end: at('15:00'), blockedUntil: at('15:15'), serviceDurationMin: 60, staffNameSnapshot: 'Dao' });
	await spa.t.run(ctx => ctx.db.insert('staffTimeOff', { staffId: dao, start: at('13:00'), end: at('18:00'), label: 'Sick' }));
	const row = (one: AppointmentId = id) => spa.t.run(async ctx => (await ctx.db.get(one))!);
	return { ...spa, dao, mali, nok, serviceId, id, row };
}

describe('a booking inside its therapist’s time off', () => {
	it('nobody new is booked into it: alone, with others or beside whoever is there', async () => {
		const spa = await away(), { dao, serviceId, admin } = spa;
		const start = at('16:00'), one = { serviceId, start, staffId: dao, ...guest };
		await expect(admin.mutation(commands.createAppointment.createAppointment, one)).rejects.toThrow('just taken');
		await expect(admin.mutation(commands.bookTogether.bookTogether, { key: newKey(), start, people: [{ serviceId, staffId: dao, ...guest }] })).rejects.toThrow('just taken');
		await expect(admin.mutation(commands.bookTogether.bookTogether, { key: newKey(), start: at('14:00'), joins: [spa.id], people: [{ serviceId, staffId: dao, ...guest }] })).rejects.toThrow('just taken');
	});
	it('nobody is moved into it, nor to another time inside it by whoever is there already', async () => {
		const spa = await away(), { dao, serviceId, admin } = spa, start = at('16:00');
		const other = await appointment(spa.t, { staffId: spa.mali, serviceId, start: at('10:00'), blockedUntil: at('11:15') });
		await expect(admin.mutation(commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: other, expectedRevision: 0, start, staffId: dao })).rejects.toThrow('just taken');
		await expect(admin.mutation(commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: spa.id, expectedRevision: 0, start: at('14:15'), staffId: dao })).rejects.toThrow('just taken');
	});
	it('it is never offered as free, by the form or by the calendar', async () => {
		const spa = await away(), { dao, serviceId, admin } = spa;
		const slots = await admin.query(api.services.admin.findOpenSlots, { serviceId, date: DATE });
		expect(slots.filter(slot => slot.staffIds.includes(dao) && slot.start >= at('12:00') && slot.start < at('18:00'))).toEqual([]);
		const places = await admin.query(api.services.places.openPlaces, { people: [{ appointmentId: spa.id }], dates: [DATE] });
		expect(places.days[0].therapists.find(one => one.id === dao)!.open.some(({ first, last }) => first < at('18:00') && last > at('11:45'))).toBe(false);
	});
	it('keeps its time and therapist while price, length, status, note or the weekly hours are put right', async () => {
		const spa = await away(), { admin, id, dao, serviceId } = spa;
		const change = async (what: { durationMin?: number; notes?: string }) => admin.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId: id, expectedRevision: (await spa.row()).revision ?? 0, ...guest, ...what, ...(what.durationMin ? { serviceId } : {}) });
		// Longer would take more of the time off.
		await expect(change({ durationMin: 90 })).rejects.toThrow('isn\'t free');
		await change({ durationMin: 45 });
		await change({ notes: 'Knows' });
		await admin.mutation(commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: id, status: 'arrived' });
		await admin.mutation(commands.correctAppointmentStatus.correctAppointmentStatus, { appointmentId: id, expectedRevision: (await spa.row()).revision ?? 0, status: 'booked', effectiveAt: NOW });
		const hours = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '10:00', end: '21:00' }));
		await admin.mutation(commands.updateStaff.updateStaff, { staffId: dao, workingHours: hours });
		await expect(admin.mutation(commands.updateStaff.updateStaff, { staffId: dao, workingHours: hours.map(hour => ({ ...hour, start: '15:00' })) })).rejects.toThrow('outside the new hours');
		expect(await spa.row()).toMatchObject({ staffId: dao, start: at('14:00'), status: 'booked', notes: 'Knows' });
		expect(await admin.query(api.services.admin.previewAppointmentTime, { appointmentId: id, serviceId, staffId: dao, start: at('14:00') })).toMatchObject({ problem: null });
		expect(await admin.query(api.services.admin.previewAppointmentTime, { appointmentId: id, serviceId, staffId: dao, start: at('14:15') })).toMatchObject({ problem: expect.stringContaining('not available') });
	});
	it('cancelled inside it, it does not come back by a correction: that would be somebody new', async () => {
		const spa = await away(), { admin, id } = spa;
		await admin.mutation(commands.cancelAppointment.cancelAppointment, { appointmentId: id, expectedRevision: 0, reason: 'Guest unwell' });
		await expect(admin.mutation(commands.correctAppointmentStatus.correctAppointmentStatus, { appointmentId: id, expectedRevision: 1, status: 'booked', effectiveAt: NOW, reason: 'Wrong one' })).rejects.toThrow('just taken');
	});
	it('one of two people is given to somebody else while the other stays with a therapist who is away', async () => {
		const spa = await away(), { admin, id, dao, mali, nok, serviceId } = spa;
		const friend = await appointment(spa.t, { staffId: mali, serviceId, start: at('14:00'), blockedUntil: at('15:15'), togetherId: 'pair', staffNameSnapshot: 'Mali' });
		await spa.t.run(ctx => ctx.db.patch(id, { togetherId: 'pair' }));
		await admin.mutation(commands.moveTogether.moveTogether, { key: newKey(), start: at('14:00'), tellGuest: false, people: [{ appointmentId: id, expectedRevision: 0, staffId: dao }, { appointmentId: friend, expectedRevision: 0, staffId: nok }] });
		expect([(await spa.row(friend)).staffId, clock((await spa.row()).start)]).toEqual([nok, '14:00']);
	});
	it('under way, somebody else can take over at its own start', async () => {
		const spa = await away(), { admin, id, mali } = spa;
		vi.setSystemTime(at('14:10'));
		const { slots } = await admin.query(api.services.admin.rescheduleOptions, { appointmentId: id, date: DATE });
		expect(slots.find(slot => slot.start === at('14:00'))?.staffIds).toEqual(expect.arrayContaining([mali]));
	});
});

describe('time off over bookings', () => {
	it('is saved at once, for everybody, and says who now needs cover', async () => {
		const spa = await emptySpa(), dao = await spa.therapist('Dao'), mali = await spa.therapist('Mali');
		const serviceId = await spa.service('Thai massage', [dao, mali]);
		const id = await appointment(spa.t, { staffId: dao, serviceId, start: at('14:00'), blockedUntil: at('15:15') });
		const saved = await spa.admin.mutation(commands.addTimeOff.addTimeOff, { key: 'over-bookings-1', staffIds: [dao, mali], start: at('00:00'), end: at('00:00') + 86_400_000, label: 'Sick' });
		expect(saved).toMatchObject([{ staffId: dao, timeOffId: expect.any(String), conflicts: [{ appointmentId: id, start: at('14:00') }] }, { staffId: mali, timeOffId: expect.any(String), conflicts: [] }]);
		await spa.admin.mutation(commands.updateTimeOff.updateTimeOff, { key: 'over-bookings-2', timeOffId: saved[0].timeOffId!, start: at('14:30'), end: at('18:00'), label: 'Dentist' });
		expect(await spa.t.run(async ctx => (await ctx.db.get(saved[0].timeOffId!))?.start)).toBe(at('14:30'));
	});

	it('from a page opened before it said who needs cover (no key): whoever is booked is left out and named, and a change over a booking is refused', async () => {
		const spa = await emptySpa(), dao = await spa.therapist('Dao'), mali = await spa.therapist('Mali');
		const serviceId = await spa.service('Thai massage', [dao, mali]);
		const id = await appointment(spa.t, { staffId: dao, serviceId, start: at('14:00'), blockedUntil: at('15:15') });
		const saved = await spa.admin.mutation(commands.addTimeOff.addTimeOff, { staffIds: [dao, mali], start: at('00:00'), end: at('00:00') + 86_400_000, label: 'Sick' });
		expect(saved.find(one => one.staffId === dao)).toEqual({ staffId: dao, name: 'Dao', timeOffId: undefined, conflicts: [{ appointmentId: id, start: at('14:00') }] });
		expect(saved.find(one => one.staffId === mali)).toMatchObject({ timeOffId: expect.any(String), conflicts: [] });
		const rows = () => spa.t.run(ctx => ctx.db.query('staffTimeOff').collect());
		expect((await rows()).map(row => row.staffId)).toEqual([mali]);
		const [{ timeOffId }] = await spa.admin.mutation(commands.addTimeOff.addTimeOff, { staffIds: [dao], start: at('10:00'), end: at('12:00'), label: 'Dentist' });
		const before = await rows();
		await expect(spa.admin.mutation(commands.updateTimeOff.updateTimeOff, { timeOffId: timeOffId!, start: at('10:00'), end: at('14:30'), label: 'Dentist' })).rejects.toThrow('Reassign or cancel');
		expect(await rows()).toEqual(before);
	});
});
