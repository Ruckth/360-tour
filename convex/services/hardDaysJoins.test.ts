// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { appointment, at, emptySpa, NOW } from '../testing/spaDb.test-support';
import { seedTestBranch } from '../testing/staff.test-support';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });
const TODAY = '2026-09-24';

it('Undo of a shorter massage is refused while an open bill charges the new price', async () => {
	const { t, admin, therapist, service } = await emptySpa(), mali = await therapist('Mali');
	const oil = await service('Oil massage', [mali], { durationMin: 90, options: [{ durationMin: 60, price: 90_000 }, { durationMin: 90, price: 120_000 }] } as never);
	const appointmentId = await appointment(t, { staffId: mali, serviceId: oil, start: at('14:00'), end: at('15:30'), blockedUntil: at('15:45'), serviceDurationMin: 90, price: 120_000, amountPaid: 0 });
	const key = 'audit-shorter-1', commands = api.services.commands;
	await admin.mutation(commands.moveTogether.moveTogether, { key, start: at('16:00'), tellGuest: false, people: [{ appointmentId, expectedRevision: 0, staffId: mali, shorter: { durationMin: 60, price: 90_000 } }] });
	const { orderId } = await admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId });
	await expect(admin.mutation(commands.undoTogether.undoTogether, { key })).rejects.toThrow('still open');
	const visit = await t.run(ctx => ctx.db.get(appointmentId)), bill = await admin.query(api.pos.orders.getOrder, { orderId });
	expect(bill!.totals.due).toBe(visit!.price);
}, 30_000);

it('the waiting list gives no phone from a profile this person may not open', async () => {
	const { t, admin, therapist, service } = await emptySpa(), mali = await therapist('Mali'), serviceId = await service('Thai massage', [mali]);
	const customerId = await t.run(ctx => ctx.db.insert('customers', { name: 'Sample Guest', phone: '+66810009999', createdBy: 'admin@example.com', createdAt: NOW, updatedAt: NOW } as never)) as Id<'customers'>;
	await admin.mutation(api.services.waiting.keepOnList, { key: 'audit-wait-1', guestName: 'Sample Guest', customerId, serviceId, durationMin: 60, people: 1, date: TODAY });
	const email = 'today@example.com';
	await t.run(async ctx => { await ctx.db.insert('staffGrants', { email, tokenIdentifier: email, role: 'manager', branchIds: [await seedTestBranch(ctx)], customerAccess: ['book', 'money'], createdAt: NOW, updatedAt: NOW, updatedByEmail: 'admin@example.com' }); });
	const by = t.withIdentity({ email, emailVerified: true, tokenIdentifier: email });
	await expect(by.mutation(api.services.waiting.keepOnList, { key: 'audit-wait-2', guestName: 'Sample Guest', customerId, serviceId, durationMin: 60, people: 1, date: TODAY })).rejects.toThrow('open to you');
	expect((await by.query(api.services.waiting.waitingList, { today: TODAY }))[0].phone).toBeUndefined();
});
