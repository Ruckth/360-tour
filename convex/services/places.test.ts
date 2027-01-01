// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { FIRST_PLACES } from '../shared/siteSettings';
import type { BookingRules } from '../shared/siteSettings';
import { appointment, at, clock, DATE, emptySpa, insertDay, NOW } from '../testing/spaDb.test-support';
import { bedless, dice, plainFirst, randomDay, teams } from '../testing/spaDay.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const commands = api.services.commands;
const guest = { guestName: 'Sample Guest', guestPhone: '+66810000002' };

/** Two therapists, two beds, both used from 14:00 to 15:15 by bookings of others. */
async function fullSpa(rules: Partial<BookingRules>) {
	const spa = await emptySpa({ beds: 2, ...rules });
	const staff: Id<'staff'>[] = [];
	for (const name of ['Dao', 'Mali', 'Nok', 'Ploy']) staff.push(await spa.therapist(name));
	const serviceId = await spa.service('Thai massage', staff);
	const chairId = await spa.service('Foot massage', staff, { usesBed: false });
	const others = [];
	for (const staffId of staff.slice(0, 2)) others.push(await appointment(spa.t, { staffId, serviceId, start: at('14:00'), end: at('15:00'), blockedUntil: at('15:15') }));
	const book = (time: string, extra: Record<string, unknown> = {}) => spa.admin.mutation(commands.createAppointment.createAppointment, { ...guest, serviceId, start: at(time), ...extra });
	const times = async (service = serviceId) => (await spa.admin.query(api.services.admin.findOpenSlots, { serviceId: service, date: DATE })).map(slot => clock(slot.start));
	const online = async (slug = 'thai-massage') => {
		const answer = await spa.t.query(internal.services.serviceBookings.checkServiceAvailability, { serviceSlug: slug, date: DATE });
		return 'openTimes' in answer ? answer.openTimes : [];
	};
	return { ...spa, staff, serviceId, chairId, others, book, times, online };
}
const SHORT = '3 beds needed, you have 2 (14:00 to 14:45).';

describe('the beds beside the hours', () => {
	const day = async (spa: Awaited<ReturnType<typeof emptySpa>>, more: { staffIds?: Id<'staff'>[]; appointmentsOnly?: boolean } = {}) => {
		const { beds } = await spa.admin.query(api.services.admin.listSchedule, { from: at('00:00'), to: at('00:00') + 86_400_000, ...more });
		return beds && { have: beds.have, inUse: beds.inUse.map(step => `${clock(step.from)}-${clock(step.to)} ${step.count}`) };
	};
	it('are counted for everybody by the one rule, and only once their number is set', async () => {
		const spa = await emptySpa();
		const [dao, mali] = [await spa.therapist('Dao'), await spa.therapist('Mali')];
		const serviceId = await spa.service('Thai massage', [dao, mali]), chairId = await spa.service('Foot massage', [dao, mali], { usesBed: false });
		await appointment(spa.t, { staffId: dao, serviceId, start: at('12:00'), end: at('13:00'), blockedUntil: at('13:15') });
		await appointment(spa.t, { staffId: mali, serviceId, start: at('12:30'), end: at('13:30'), blockedUntil: at('13:45') });
		await appointment(spa.t, { staffId: dao, serviceId: chairId, start: at('13:15'), blockedUntil: at('14:15') });
		await appointment(spa.t, { staffId: mali, serviceId, start: at('15:00'), blockedUntil: at('16:00'), status: 'cancelled' });
		expect(await day(spa)).toBeUndefined();
		await spa.setRules({ beds: 1 });
		expect(await day(spa)).toEqual({ have: 1, inUse: ['12:00-12:30 1', '12:30-13:15 2', '13:15-13:45 1'] });
		// A part of the people would give a wrong number.
		expect(await day(spa, { staffIds: [dao] })).toBeUndefined();
		expect(await day(spa, { appointmentsOnly: true })).toBeUndefined();
	});
});

describe('when beds are full', () => {
	it('warn, and no number: everybody is offered the time and can book it', async () => {
		for (const rules of [{ beds: 0, whenBedsFull: 'never' as const }, { whenBedsFull: 'warn' as const }]) {
			const spa = await fullSpa(rules);
			expect(await spa.times()).toContain('14:00');
			expect(await spa.online()).toEqual(await spa.times());
			await spa.book('14:00');
		}
	});
	it('warn, hide online: staff book it, a guest online or in chat does not get it', async () => {
		const spa = await fullSpa({ whenBedsFull: 'warn_hide_online' });
		const hidden = ['13:00', '13:15', '13:30', '13:45', '14:00', '14:15', '14:30', '14:45', '15:00'];
		const [staff, online] = [await spa.times(), await spa.online()];
		expect(staff).toContain('14:00');
		expect(staff.filter(time => !online.includes(time))).toEqual(hidden);
		const sessionId = await spa.t.run(ctx => ctx.db.insert('conversations', { channel: 'web', visitorId: 'guest', createdAt: NOW }));
		const prepared = await spa.t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, { sessionId, serviceSlug: 'thai-massage', date: DATE, time: '14:00', ...guest });
		expect(prepared).toMatchObject({ error: 'That time was just taken. Please choose another time.', alternatives: ['12:45', '15:15', '12:30'] });
		await spa.book('14:00');
	});
	it('never: nobody is offered it, and the save says why', async () => {
		const spa = await fullSpa({ whenBedsFull: 'never' });
		expect(await spa.times()).toEqual(await spa.online());
		expect(await spa.times()).not.toContain('14:00');
		expect(await spa.times()).toEqual(expect.arrayContaining(['12:45', '15:15']));
		await expect(spa.book('13:30')).rejects.toThrow(SHORT);
		expect(await spa.admin.query(api.services.admin.previewAppointmentTime, { serviceId: spa.serviceId, staffId: spa.staff[2], start: at('13:30') }))
			.toMatchObject({ problem: SHORT, fix: { extraMin: null, nearestStart: at('12:45'), otherStaff: null } });
		// Without a bed it is no matter, and the bed is free from the minute the turnaround ends.
		expect(await spa.times(spa.chairId)).toContain('14:00');
		await spa.book('14:00', { serviceId: spa.chairId });
		await spa.book('15:15');
	});
	it('never: a guest who was shown the time before it filled hears the sentence their pages know', async () => {
		const spa = await fullSpa({ whenBedsFull: 'never' });
		const sessionId = await spa.t.run(async ctx => { await ctx.db.patch(spa.others[1], { status: 'cancelled' }); return await ctx.db.insert('conversations', { channel: 'web', visitorId: 'guest', createdAt: NOW }); });
		await spa.t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, { sessionId, serviceSlug: 'thai-massage', date: DATE, time: '14:00', ...guest });
		await spa.book('14:00', { staffId: spa.staff[1] });
		await expect(spa.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId })).resolves.toMatchObject({ error: 'That time was just taken. Please choose another time.' });
	});
	it('never: two people who save at the same moment do not both get the last bed', async () => {
		const spa = await fullSpa({ whenBedsFull: 'never' });
		await spa.t.run(ctx => ctx.db.patch(spa.others[0], { status: 'no_show' }));
		const saves = await Promise.allSettled([spa.staff[2], spa.staff[3]].map(staffId => spa.book('14:00', { staffId })));
		expect(saves.map(save => save.status).sort()).toEqual(['fulfilled', 'rejected']);
	});
	it('never: longer, moved, added to or put back, a booking still needs its bed', async () => {
		const spa = await fullSpa({ whenBedsFull: 'never' });
		const { admin, staff } = spa;
		const longId = await spa.t.run(ctx => ctx.db.insert('serviceAddOns', { name: 'Hot stones', price: 100, currency: 'THB', durationMin: 30, categories: ['Spa'], serviceIds: [], status: 'active', createdAt: NOW, updatedAt: NOW }));
		await spa.t.run(ctx => ctx.db.patch(spa.serviceId, { options: [{ durationMin: 60, price: 150_000 }, { durationMin: 90, price: 200_000 }] }));
		const { appointmentId } = await spa.book('12:45', { staffId: staff[2] });
		const row = () => spa.t.run(async ctx => (await ctx.db.get(appointmentId))!);
		const revision = async () => (await row()).revision ?? 0;
		const details = async (extra: Record<string, unknown>) => admin.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: await revision(), ...guest, ...extra });
		const turnaround = async (turnaroundMin: number) => admin.mutation(commands.updateAppointmentTurnaround.updateAppointmentTurnaround, { appointmentId, expectedRevision: await revision(), turnaroundMin });
		const move = async (time: string, staffId = staff[2]) => admin.mutation(commands.rescheduleAppointment.rescheduleAppointment, { appointmentId, expectedRevision: await revision(), start: at(time), staffId });
		await expect(details({ durationMin: 90 })).rejects.toThrow('3 beds needed, you have 2 (14:00 to 14:30).');
		await expect(details({ addOnIds: [longId] })).rejects.toThrow('3 beds needed, you have 2 (14:00 to 14:30).');
		await expect(turnaround(30)).rejects.toThrow('3 beds needed, you have 2 (14:00 to 14:15).');
		expect(await admin.query(api.services.admin.previewAppointmentTurnaround, { appointmentId, turnaroundMin: 30 })).toMatchObject({ problem: '3 beds needed, you have 2 (14:00 to 14:15).' });
		await expect(move('13:30')).rejects.toThrow(SHORT);
		const offered = await admin.query(api.services.admin.rescheduleOptions, { appointmentId, date: DATE });
		expect(offered.slots.map(slot => clock(slot.start))).not.toContain('13:30');
		await move('12:30');
		await move('15:30', staff[3]);
		// Cancelled, its bed goes to somebody else, and it can't come back.
		await admin.mutation(commands.cancelAppointment.cancelAppointment, { appointmentId, expectedRevision: await revision() });
		await spa.book('15:30', { staffId: staff[0] });
		await spa.book('15:30', { staffId: staff[1] });
		await expect(admin.mutation(commands.correctAppointmentStatus.correctAppointmentStatus, { appointmentId, expectedRevision: await revision(), status: 'booked', effectiveAt: NOW, reason: 'Cancelled by mistake' })).rejects.toThrow('3 beds needed, you have 2 (15:30 to 16:45).');
	});
	it('never: a booking already in a full time keeps its bed, for another therapist and in what it already had', async () => {
		const spa = await fullSpa({ whenBedsFull: 'warn' });
		const { appointmentId } = await spa.book('14:00', { staffId: spa.staff[2] });
		await spa.setRules({ whenBedsFull: 'never' });
		const move = (expectedRevision: number, time: string, staffId: Id<'staff'>) => spa.admin.mutation(commands.rescheduleAppointment.rescheduleAppointment, { appointmentId, expectedRevision, start: at(time), staffId });
		await move(0, '14:00', spa.staff[3]);
		await expect(move(1, '13:45', spa.staff[3])).resolves.toBeNull();
		await spa.setRules({ beds: 1 });
		await move(2, '14:00', spa.staff[2]).then(() => { throw new Error('expected a refusal'); }, (error: Error) => expect(error.message).toContain('3 beds needed, you have 1 (15:00 to 15:15).'));
	});
	it('a service is marked as needing no bed, in its history too', async () => {
		const spa = await fullSpa({ whenBedsFull: 'never' });
		await spa.admin.mutation(commands.updateService.updateService, { serviceId: spa.serviceId, usesBed: false, expectedRevision: 0 });
		expect(await spa.times()).toContain('14:00');
		const [entry] = await spa.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'service').eq('entityId', spa.serviceId)).collect());
		expect([entry.before, entry.after]).toMatchObject([{ usesBed: true }, { usesBed: false }]);
	});
	it('counts a bed past midnight, and one of an old booking without a turnaround until its end', async () => {
		const spa = await emptySpa({ beds: 1, whenBedsFull: 'never' });
		const night = await spa.therapist('Dao', '00:00', '24:00'), other = await spa.therapist('Mali', '00:00', '24:00');
		const serviceId = await spa.service('Thai massage', [night, other]);
		await appointment(spa.t, { staffId: night, serviceId, start: at('23:30', '2026-09-24'), blockedUntil: at('00:45') });
		await appointment(spa.t, { staffId: night, serviceId, start: at('10:00'), end: at('11:00'), blockedUntil: at('11:00') });
		const times = (await spa.admin.query(api.services.admin.findOpenSlots, { serviceId, date: DATE, staffId: other })).map(slot => clock(slot.start));
		expect(times.slice(0, 2)).toEqual(['00:45', '01:00']);
		expect(times).not.toContain('10:45');
		expect(times).toContain('11:00');
	});
});

describe('days made up at random, in the database', () => {
	const DAY: [number, number] = [at('00:00'), at('00:00') + 86_400_000];
	const quarters = Array.from({ length: 96 }, (_, i) => DAY[0] + i * 15 * 60_000);
	it('offers the plain rule’s times to staff and guests, marks its therapist, and saves with the same one', async () => {
		let offered = 0, hidden = 0, saved = 0, refused = 0;
		for (let seed = 1; seed <= 60; seed++) {
			const roll = dice(seed * 77);
			const spa = await emptySpa();
			const { day } = await insertDay(spa.t, roll, randomDay(roll, DAY[0], roll.pick([0, 1, 1, 2, 2, 3])));
			const can = day.people.filter(() => roll.chance(0.8)).map(person => person.id);
			const durationMin = roll.pick([45, 60, 90]), bufferMin = roll.pick([0, 15, 30]), usesBed = roll.chance(0.85);
			const rules = { beds: day.beds, whenBedsFull: roll.pick(['warn', 'warn_hide_online', 'never'] as const), firstPlace: roll.pick(FIRST_PLACES) };
			await spa.setRules(rules);
			const serviceId = await spa.service('Thai massage', can as Id<'staff'>[], { durationMin, bufferMin, usesBed });
			await spa.service('Short massage', can as Id<'staff'>[], { durationMin: 45, bufferMin: 5 });
			const shortest = 60_000 * Math.min(durationMin + bufferMin, 50);
			const guests = [{ ms: 60_000 * (durationMin + bufferMin), can, bed: usesBed }];
			const free = quarters.filter(start => teams(day, guests, start).length);
			const beds = free.filter(start => !bedless(day, guests, start).length);
			const forStaff = rules.whenBedsFull === 'never' ? beds : free, forGuests = rules.whenBedsFull === 'warn' ? free : beds;

			const slots = await spa.admin.query(api.services.admin.findOpenSlots, { serviceId, date: DATE });
			expect(slots.map(slot => clock(slot.start)), `staff on day ${seed}`).toEqual(forStaff.map(clock));
			const online = await spa.t.query(internal.services.serviceBookings.checkServiceAvailability, { serviceSlug: 'thai-massage', date: DATE });
			expect('openTimes' in online && online.openTimes, `guests on day ${seed}`).toEqual(forGuests.map(clock));
			for (const slot of slots) {
				expect([...slot.staffIds].sort()).toEqual(teams(day, guests, slot.start).flat().sort());
				expect(slot.autoStaffId, `day ${seed} ${clock(slot.start)} ${rules.firstPlace}`).toBe(plainFirst(day, guests, [slot.start], rules.firstPlace, shortest, DAY)!.team[0]);
			}
			offered += slots.length;
			hidden += free.length - beds.length;
			// What is offered is saved, with the therapist that was marked; what is not offered is refused.
			for (const start of [roll.pick(quarters), roll.pick(free), roll.pick(free.filter(start => !beds.includes(start)))]) {
				if (start === undefined) continue;
				const marked = slots.find(slot => slot.start === start)?.autoStaffId;
				const save = spa.admin.mutation(commands.createAppointment.createAppointment, { ...guest, serviceId, start });
				if (!marked) { refused++; await expect(save, `day ${seed} ${clock(start)}`).rejects.toThrow(); continue; }
				saved++;
				const { appointmentId, staffId } = await save;
				expect(staffId, `saved on day ${seed} ${clock(start)}`).toBe(marked);
				await spa.t.run(ctx => ctx.db.patch(appointmentId, { status: 'cancelled' }));
			}
		}
		expect([offered > 2_500, hidden > 300, saved > 80, refused > 25]).toEqual([true, true, true, true]);
	}, 120_000);
});
