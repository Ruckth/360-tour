// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { payPlanToShow } from '../shared/payPlan';
import { insertFixture } from '../testing/completeFixture.test-support';
import { at, DATE, emptySpa, NOW } from '../testing/spaDb.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const commands = api.services.commands;
const guest = { guestName: 'Sample Guest', guestPhone: '+66810000002' };

async function spaWithStay() {
	const spa = await emptySpa();
	const staff = [await spa.therapist('Dao'), await spa.therapist('Mali')];
	const serviceId = await spa.service('Thai massage', staff);
	const bookingId = await spa.t.run(async ctx => {
		const propertyId = await ctx.db.insert('properties', {
			slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 1_000_000, currency: 'THB', maxGuests: 4,
			bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		});
		return await insertFixture(ctx, 'bookings', {
			propertyId, ...guest, checkIn: DATE, checkOut: '2026-09-28', guests: 2, nights: 3, subtotal: 3_000_000, discountAmount: 0, total: 3_000_000, currency: 'THB',
			amountPaid: 0, paymentStatus: 'pending', status: 'confirmed', confirmationCode: 'STAY-1', guestEmailsOff: true, createdAt: NOW,
		});
	});
	const row = (id: Id<'appointments'>) => spa.t.run(async ctx => (await ctx.db.get(id))!);
	const history = async (id: Id<'appointments'>) => (await spa.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', id)).collect()))
		.flatMap(entry => (entry.appointmentAudit?.changes ?? []).filter(change => change.field === 'payPlan' || change.field === 'notes').map(({ field, from, to }) => [field, from, to]));
	return { ...spa, staff, serviceId, bookingId, row, history };
}

describe('how a massage will be paid', () => {
	it('is kept from the booking, one person at a time, with the note, and is in the history', async () => {
		const spa = await spaWithStay(), { serviceId, bookingId } = spa;
		const [villa, session] = await spa.admin.mutation(commands.bookTogether.bookTogether, { key: 'pay-plan-1', start: at('14:00'), people: [
			{ serviceId, ...guest, bookingId, payPlan: 'villa_bill', notes: '  Quiet room, please ' },
			{ serviceId, ...guest, guestName: 'Friend', payPlan: 'package' },
		] });
		expect(await spa.row(villa.appointmentId)).toMatchObject({ payPlan: 'villa_bill', notes: 'Quiet room, please', bookingId, paymentStatus: 'unpaid', amountPaid: 0 });
		expect(await spa.row(session.appointmentId)).toMatchObject({ payPlan: 'package', paymentStatus: 'unpaid' });
		expect((await spa.row(session.appointmentId)).notes).toBeUndefined();
		expect(await spa.history(villa.appointmentId)).toEqual([['notes', null, 'Quiet room, please'], ['payPlan', null, 'villa_bill']]);
		// Only a plan: no session used, nothing on a bill that was not there without it.
		expect(await spa.t.run(ctx => ctx.db.query('sessionUses').collect())).toEqual([]);
		const orders = await spa.t.run(ctx => ctx.db.query('orders').collect());
		expect(orders.map(order => order.status)).toEqual(['draft', 'draft']);
	});
	it('is unsaid when nobody said it, as on every booking from before', async () => {
		const spa = await spaWithStay();
		const { appointmentId } = await spa.admin.mutation(commands.createAppointment.createAppointment, { serviceId: spa.serviceId, start: at('14:00'), ...guest });
		expect(await spa.row(appointmentId)).not.toHaveProperty('payPlan');
		expect(await spa.history(appointmentId)).toEqual([]);
	});
	it('can be changed later, with the old and the new in the history; left out it stays', async () => {
		const spa = await spaWithStay();
		const { appointmentId } = await spa.admin.mutation(commands.createAppointment.createAppointment, { serviceId: spa.serviceId, start: at('14:00'), ...guest, bookingId: spa.bookingId, payPlan: 'at_spa' });
		const change = async (more: object) => spa.admin.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: (await spa.row(appointmentId)).revision ?? 0, ...guest, ...more });
		await change({ payPlan: 'villa_bill' });
		await change({ notes: 'Sore shoulder' });
		expect(await spa.row(appointmentId)).toMatchObject({ payPlan: 'villa_bill', notes: 'Sore shoulder', revision: 2 });
		expect(await spa.history(appointmentId)).toEqual([['payPlan', null, 'at_spa'], ['payPlan', 'at_spa', 'villa_bill'], ['notes', null, 'Sore shoulder']]);
	});
	it('goes on a villa bill only with a villa stay, and nothing is booked without one', async () => {
		const spa = await spaWithStay(), { serviceId } = spa;
		const people = [{ serviceId, ...guest, bookingId: spa.bookingId, payPlan: 'villa_bill' as const }, { serviceId, ...guest, payPlan: 'villa_bill' as const }];
		await expect(spa.admin.mutation(commands.bookTogether.bookTogether, { key: 'pay-plan-2', start: at('14:00'), people })).rejects.toThrow('Link the guest’s villa stay first');
		expect(await spa.t.run(ctx => ctx.db.query('appointments').collect())).toEqual([]);
		const { appointmentId } = await spa.admin.mutation(commands.createAppointment.createAppointment, { serviceId, start: at('14:00'), ...guest });
		await expect(spa.admin.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: 0, ...guest, payPlan: 'villa_bill' })).rejects.toThrow('Link the guest’s villa stay first');
	});
	it('is on screen until it is paid or a session covers it', () => {
		const plan = { payPlan: 'package' as const, paymentStatus: 'unpaid' };
		expect(payPlanToShow(plan)).toBe('Uses 1 session');
		expect([payPlanToShow({ ...plan, paymentStatus: 'paid' }), payPlanToShow({ ...plan, coverage: {} }), payPlanToShow({ paymentStatus: 'unpaid' })]).toEqual([null, null, null]);
	});
});
