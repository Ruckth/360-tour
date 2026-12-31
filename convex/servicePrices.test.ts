// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';
import { localDateTimeUtc } from './services/model';

const modules = import.meta.glob('./**/*.ts');
const { updateService } = api.services.commands.updateService;
const { setServicePrices } = api.services.commands.setServicePrices;
const weekdays = [0, 1, 2, 3, 4, 5, 6];

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); });

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const staffId = await owner.mutation(api.services.commands.createStaff.createStaff, {
		name: 'Mali', role: 'Therapist', color: '#abc', workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '18:00' })), breaks: [],
	});
	const create = (name: string) => owner.mutation(api.services.commands.createService.createService, {
		slug: name.toLowerCase(), name, description: '', category: 'Spa', durationMin: 60, price: 80_000, bufferMin: 15, currency: 'THB', staffIds: [staffId],
		options: [{ durationMin: 60, price: 80_000 }, { durationMin: 90, price: 110_000 }],
	});
	const thai = await create('Thai');
	const oil = await create('Oil');
	const service = async (id: Id<'services'>) => (await t.run((ctx) => ctx.db.get(id)))!;
	const prices = async (id: Id<'services'>) => (await service(id)).options!.map((option) => option.price);
	const history = (id: Id<'services'>) => t.run(async (ctx) => ({
		history: (await ctx.db.query('recordChanges').collect()).filter((row) => row.entityId === id).map(({ kind, before, after, actor }) => ({ kind, before, after, actor })),
		adjustments: (await ctx.db.query('commerceAdjustments').collect()).filter((row) => row.targetId === id).map(({ kind, before, after }) => ({ kind, before, after })),
	}));
	return { t, owner, staffId, thai, oil, service, prices, history };
}
const row = (serviceId: Id<'services'>, durationMin: number, price: number, expected: number) => ({ serviceId, durationMin, price, expected });

describe('setting several prices at once', () => {
	it('saves every price, keeping the default length as the price guests start from', async () => {
		const { owner, thai, oil, service, prices } = await setup();
		await expect(owner.mutation(setServicePrices, { prices: [row(thai, 60, 90_000, 80_000), row(oil, 90, 120_000, 110_000)] })).resolves.toEqual({ updated: 2 });
		expect([await prices(thai), await prices(oil)]).toEqual([[90_000, 110_000], [80_000, 120_000]]);
		expect([(await service(thai)).price, (await service(oil)).price]).toEqual([90_000, 80_000]);
	});

	it('saves nothing when a colleague changed one of them, and names their price', async () => {
		const { owner, thai, oil, prices } = await setup();
		await owner.mutation(updateService, { serviceId: oil, options: [{ durationMin: 60, price: 85_000 }, { durationMin: 90, price: 110_000 }], defaultDurationMin: 60, expectedRevision: 0 });
		await expect(owner.mutation(setServicePrices, { prices: [row(thai, 60, 90_000, 80_000), row(oil, 60, 95_000, 80_000)] }))
			.rejects.toThrow('Oil 60 min is now ฿850. Nothing was saved.');
		expect([await prices(thai), await prices(oil)]).toEqual([[80_000, 110_000], [85_000, 110_000]]);
	});

	it('is not refused because something else about the service changed', async () => {
		const { owner, thai, prices } = await setup();
		await owner.mutation(updateService, { serviceId: thai, name: 'Thai classic', expectedRevision: 0 });
		await owner.mutation(setServicePrices, { prices: [row(thai, 60, 90_000, 80_000)] });
		expect(await prices(thai)).toEqual([90_000, 110_000]);
	});

	it('saves once when the answer is lost and sent again', async () => {
		const { owner, thai, history } = await setup();
		const args = { prices: [row(thai, 60, 90_000, 80_000)] };
		await owner.mutation(setServicePrices, args);
		const after = await history(thai);
		await expect(owner.mutation(setServicePrices, args)).resolves.toEqual({ updated: 0 });
		expect(await history(thai)).toEqual(after);
	});

	it('leaves the history a single price edit leaves', async () => {
		const { owner, thai, oil, history } = await setup();
		await owner.mutation(updateService, { serviceId: thai, options: [{ durationMin: 60, price: 90_000 }, { durationMin: 90, price: 110_000 }], defaultDurationMin: 60, expectedRevision: 0 });
		await owner.mutation(setServicePrices, { prices: [row(oil, 60, 90_000, 80_000)] });
		const [one, many] = [await history(thai), await history(oil)];
		const named = (value: unknown) => JSON.stringify(value).replaceAll('Oil', 'Thai').replaceAll('oil', 'thai').replaceAll(oil, thai);
		expect(one.history).toHaveLength(2);
		expect(one.adjustments).toHaveLength(1);
		expect(named(many)).toBe(named(one));
	});

	it('leaves the price of a booking already made', async () => {
		const { t, owner, thai, staffId } = await setup();
		const { appointmentId } = await owner.mutation(api.services.commands.createAppointment.createAppointment, {
			serviceId: thai, staffId, guestName: 'Guest', guestPhone: '+66000000000', start: localDateTimeUtc('2026-09-25', '10:00'),
		});
		await owner.mutation(setServicePrices, { prices: [row(thai, 60, 90_000, 80_000)] });
		expect((await t.run((ctx) => ctx.db.get(appointmentId)))!.price).toBe(80_000);
	});

	it('refuses a length that is gone, one that now has a range and a price that is no price', async () => {
		const { owner, thai, oil, prices } = await setup();
		await expect(owner.mutation(setServicePrices, { prices: [row(thai, 45, 1, 1)] })).rejects.toThrow('no longer has a 45 min length');
		await expect(owner.mutation(setServicePrices, { prices: [row(thai, 60, -1, 80_000)] })).rejects.toThrow('nonnegative integer');
		await expect(owner.mutation(setServicePrices, { prices: [row(thai, 60, 1.5, 80_000)] })).rejects.toThrow('nonnegative integer');
		await owner.mutation(updateService, { serviceId: oil, options: [{ durationMin: 60, price: 90_000, rangedPrice: { minimum: 90_000, maximum: 120_000, deposit: 30_000, conditions: 'Oil' } }], defaultDurationMin: 60, expectedRevision: 0 });
		await expect(owner.mutation(setServicePrices, { prices: [row(thai, 60, 90_000, 80_000), row(oil, 60, 95_000, 90_000)] })).rejects.toThrow('now has a price range');
		expect(await prices(thai)).toEqual([80_000, 110_000]);
	});
});
