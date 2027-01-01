// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { resortTodayIso } from '../shared/time';

afterEach(() => { vi.useRealTimers(); });

/** Mia's massage is on a bill at the till, and somebody else, Dao, could do it too. */
async function desk() {
	const s = await packageDesk(), other = await s.t.run(async ctx => {
		const workingHours = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '00:00', end: '23:59' }));
		await ctx.db.patch(s.therapist, { workingHours });
		const id = await ctx.db.insert('staff', { name: 'Dao', role: 'Therapist', color: '#abc', status: 'active', workingHours, breaks: [], createdAt: 1, updatedAt: 1 });
		for (const service of Object.values(s.services)) await ctx.db.patch(service, { staffIds: [s.therapist, id] });
		return id;
	});
	const visitId = await s.visit(await s.guest('Mia')), { orderId } = await s.visitBill(visitId), { start, end } = await s.visitRow(visitId), day = resortTodayIso(start);
	const begin = async () => {
		const started = await s.start(orderId);
		if (started.status !== 'ready') throw new Error(JSON.stringify(started));
		await s.arm(started);
		await s.record(started, 'taken');
		return () => s.settle(started);
	};
	const plan = async () => (await s.owner.query(api.services.cover.coverPlan, { from: day, to: day })).rows[0];
	const give = async (key: string) => s.owner.mutation(api.services.commands.giveToOthers.giveToOthers, { key, people: [{ appointmentId: visitId, expectedRevision: (await s.visitRow(visitId)).revision ?? 0, staffId: other }] });
	return { ...s, other, visitId, orderId, start, end, day, begin, plan, give };
}

it('a booking on a bill that is being paid is not given away until that is done, so the payment goes through', async () => {
	const s = await desk();
	await s.t.run(ctx => ctx.db.insert('staffTimeOff', { staffId: s.therapist, start: s.start - 3_600_000, end: s.end + 3_600_000, label: 'Sick' }));
	// On a bill nobody is paying yet, it is given away as any other.
	expect(await s.plan()).toMatchObject({ gives: s.other, paying: false });
	const settle = await s.begin();
	expect(await s.plan()).toMatchObject({ gives: null, could: [s.other], paying: true });
	await expect(s.give('give-while-paid-1')).rejects.toThrow('is being paid now');
	expect((await s.visitRow(s.visitId)).staffId).toBe(s.therapist);
	expect(await settle()).toMatchObject({ status: 'settled' });
	expect((await s.visitRow(s.visitId)).paymentStatus).toBe('paid');
	// Paid: now it goes.
	expect(await s.plan()).toMatchObject({ gives: s.other, paying: false });
	await s.give('give-while-paid-2');
	expect((await s.visitRow(s.visitId)).staffId).toBe(s.other);
});

it('nor does it make room for somebody else meanwhile', async () => {
	const s = await desk(), wants: { serviceId: Id<'services'>; durationMin: number; staffId: Id<'staff'> }[] = [{ serviceId: s.services.thai, durationMin: 60, staffId: s.therapist }];
	const room = async () => (await s.owner.query(api.services.places.waysOut, { people: wants, date: s.day, near: s.start, all: false, from: 0, to: 24 })).room;
	expect(await room()).toMatchObject({ appointmentId: s.visitId, to: s.other });
	const settle = await s.begin();
	expect(await room()).toBeNull();
	await settle();
	expect(await room()).toMatchObject({ appointmentId: s.visitId });
});
