// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '../_generated/dataModel';
import { needsCover } from '../shared/cover';
import { DAY_MS } from '../shared/time';
import { insertFixture } from '../testing/completeFixture.test-support';
import { appointment, at, clock, emptySpa, NOW } from '../testing/spaDb.test-support';
import { needingCover } from './private/cover';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const MIN = 60_000;
const visit = (start: string, over: object = {}) => ({ status: 'booked', start: at(start), end: at(start) + 60 * MIN, blockedUntil: at(start) + 75 * MIN, createdAt: NOW, paymentStatus: 'unpaid', amountPaid: 0, ...over });

describe('a booking needs cover', () => {
	const away = [{ start: at('13:00'), end: at('18:00') }];
	it('while its therapist is away for any of its time, the turnaround too', () => {
		expect(['11:30', '11:45', '12:00', '14:00', '17:45', '18:00'].map(start => needsCover(visit(start), away, NOW))).toEqual([false, false, true, true, true, false]);
	});
	it('only as long as somebody has to come for it', () => {
		const is = (status: string) => needsCover(visit('14:00', { status }), away, NOW);
		expect(['booked', 'arrived', 'in_service', 'completed', 'cancelled', 'no_show'].map(is)).toEqual([true, true, false, false, false, false]);
		expect([at('14:59'), at('15:00')].map(now => needsCover(visit('14:00'), away, now))).toEqual([true, false]);
		// An online hold nobody paid holds nobody once it ran out.
		const hold = visit('14:00', { rangeOffer: {}, holdExpiresAt: at('09:30') });
		expect([at('09:29'), at('09:30')].map(now => needsCover(hold, away, now))).toEqual([true, false]);
	});
});

describe('everybody who needs cover', () => {
	async function year(date: string) {
		const spa = await emptySpa(), dao = await spa.therapist('Dao', '00:00', '24:00'), mali = await spa.therapist('Mali');
		const serviceId = await spa.service('Thai massage', [dao, mali]);
		const book = (staffId: Id<'staff'>, start: number, extra: object = {}) => appointment(spa.t, { staffId, serviceId, start, end: start + 60 * MIN, blockedUntil: start + 75 * MIN, ...extra });
		const off = (staffId: Id<'staff'>, start: number, end: number) => spa.t.run(ctx => ctx.db.insert('staffTimeOff', { staffId, start, end, label: 'Off' }));
		const find = (from: number, to: number, now = from) => spa.t.run(async ctx => (await needingCover(ctx as never, { from, to, now })).rows.map(row => `${row.visit.staffId === dao ? 'Dao' : 'Mali'} ${clock(row.visit.start)}`));
		return { ...spa, dao, mali, book, off, find, day: at('00:00', date) };
	}
	it('over midnight and the end of the year, on the day it is asked for', async () => {
		const { dao, mali, book, off, find, day } = await year('2026-12-31');
		await book(dao, day + 23.5 * 60 * MIN);
		await book(dao, day + DAY_MS + 9 * 60 * MIN);
		await book(mali, day + 15 * 60 * MIN);
		// From New Year's Eve 23:45 to the end of New Year's Day, and once more over the same hours.
		await off(dao, day + 23.75 * 60 * MIN, day + 2 * DAY_MS);
		await off(dao, day + DAY_MS, day + 2 * DAY_MS);
		expect(await find(day, day + DAY_MS)).toEqual(['Dao 23:30']);
		expect(await find(day + DAY_MS, day + 2 * DAY_MS)).toEqual(['Dao 23:30', 'Dao 09:00']);
		expect(await find(day, day + 366 * DAY_MS)).toEqual(['Dao 23:30', 'Dao 09:00']);
		expect(await find(day, day + 366 * DAY_MS, day + DAY_MS + 45 * MIN)).toEqual(['Dao 09:00']);
	});
	it('reads only time off, and what is booked inside it: 10 therapists, 60 days, 6 bookings each a day', async () => {
		const spa = await emptySpa(), day = at('00:00', '2026-09-24');
		const staff: Id<'staff'>[] = [];
		for (let i = 0; i < 10; i++) staff.push(await spa.therapist(`T${i}`));
		const serviceId = await spa.service('Thai massage', staff);
		for (const staffId of staff) await spa.t.run(async ctx => {
			for (let d = 0; d < 60; d++) for (let i = 0; i < 6; i++) {
				const start = day + d * DAY_MS + (9 + i * 2) * 60 * MIN;
				await insertFixture(ctx, 'appointments', { staffId, serviceId, start, end: start + 60 * MIN, blockedUntil: start + 75 * MIN, guestName: 'Sample Guest', guestPhone: '', source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 100, currency: 'THB', confirmationCode: 'SVC-M', accessToken: `m-${staffId}-${start}`, createdAt: NOW });
			}
		});
		const measure = () => spa.t.run(async ctx => {
			const meta = (ctx as unknown as { meta: { getTransactionMetrics: () => Promise<Record<string, { used: number }>> } }).meta, before = await meta.getTransactionMetrics();
			const { rows, more } = await needingCover(ctx as never, { from: day, to: day + 60 * DAY_MS, now: NOW }), after = await meta.getTransactionMetrics();
			return { rows: rows.length, more, documents: after.documentsRead.used - before.documentsRead.used, kb: Math.round((after.bytesRead.used - before.bytesRead.used) / 1000), queries: after.databaseQueries.used - before.databaseQueries.used };
		});
		const off = (staffId: Id<'staff'>, from: number, days: number) => spa.t.run(ctx => ctx.db.insert('staffTimeOff', { staffId, start: day + from * DAY_MS, end: day + (from + days) * DAY_MS, label: 'Off' }));
		const nobody = await measure();
		await off(staff[0], 0, 1);
		const sick = await measure();
		await off(staff[1], 7, 7);
		await off(staff[2], 20, 14);
		const plan = await measure();
		expect(nobody).toMatchObject({ rows: 0, documents: 10, queries: 11 });
		expect(sick).toMatchObject({ rows: 6, more: false });
		expect(sick.documents).toBeLessThan(30);
		expect(plan).toMatchObject({ rows: 6 + 7 * 6 + 14 * 6, more: false });
		expect(plan.documents).toBeLessThan(200);
	}, 60_000);
});
