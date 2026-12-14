// @vitest-environment edge-runtime

import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { addOnLink, hasRangedPrice, maxAddOnMinutes, oneDayProblem } from './shared/serviceAddOns';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
const weekdays = [0, 1, 2, 3, 4, 5, 6];
const ranged = { minimum: 300000, maximum: 450000, deposit: 100000, conditions: 'Depends on the package' };
const tooLong = 'Too long for one day. Thai massage 120 min with every add-on, plus 15 min turnaround, would run past the day’s end (1,440 min).';

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	for (const [email, role, client] of [['manager@example.com', 'manager', manager], ['cashier@example.com', 'cashier', cashier]] as const) {
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
		await client.mutation(api.auth.staffAccess.claimInvite, {});
	}
	const staffId = await owner.mutation(api.services.commands.createStaff.createStaff, {
		name: 'Nok', role: 'Therapist', color: '#abc',
		workingHours: weekdays.map(weekday => ({ weekday, start: '09:00', end: '18:00' })), breaks: [],
	});
	const service = (slug: string, name: string, category: string, extra: Record<string, unknown> = {}) =>
		owner.mutation(api.services.commands.createService.createService, {
			slug, name, description: '', category, bufferMin: 15, currency: 'THB', staffIds: [staffId], durationMin: 60, price: 80000, ...extra,
		});
	const thai = await service('thai', 'Thai massage', 'Massage', {
		options: [{ durationMin: 60, price: 80000 }, { durationMin: 90, price: 120000 }, { durationMin: 120, price: 150000 }], defaultDurationMin: 90,
	});
	const foot = await service('foot', 'Foot reflexology', 'Feet');
	const couples = await service('couples', 'Couples spa', 'Massage', { options: [{ durationMin: 60, price: ranged.minimum, rangedPrice: ranged }], defaultDurationMin: 60 });
	const history = (entityId: string) => t.run(ctx => ctx.db.query('recordChanges')
		.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'serviceAddOn').eq('entityId', entityId)).collect());
	const addOn = { name: 'Hot stones', price: 40000, durationMin: 15, categories: ['Massage'], serviceIds: [] };
	const get = (id: Id<'serviceAddOns'>) => t.run(ctx => ctx.db.get(id));
	return { t, owner, manager, cashier, staffId, thai, foot, couples, history, addOn, get };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-12-14T03:00:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('spa add-ons', () => {
	it('lets owners and managers edit the list and refuses cashiers', async () => {
		const { owner, manager, cashier, addOn } = await setup();
		await expect(cashier.query(api.services.addOns.listAddOns, {})).rejects.toThrow('Not authorized');
		await expect(cashier.mutation(api.services.addOns.createAddOn, addOn)).rejects.toThrow('Not authorized');
		const id = await manager.mutation(api.services.addOns.createAddOn, addOn);
		await expect(cashier.mutation(api.services.addOns.archiveAddOn, { addOnId: id })).rejects.toThrow('Not authorized');
		expect(await owner.query(api.services.addOns.listAddOns, {})).toEqual([
			expect.objectContaining({ _id: id, name: 'Hot stones', price: 40000, currency: 'THB', durationMin: 15, categories: ['Massage'], status: 'active' }),
		]);
	});

	it('creates, edits, archives and restores with edit history', async () => {
		const { owner, manager, foot, history, addOn } = await setup();
		const addOnId = await owner.mutation(api.services.addOns.createAddOn, { ...addOn, name: '  Hot stones  ', categories: [' Massage', 'Massage'] });
		await manager.mutation(api.services.addOns.updateAddOn, { addOnId, price: 45000, serviceIds: [foot, foot] });
		await manager.mutation(api.services.addOns.archiveAddOn, { addOnId });
		expect(await owner.query(api.services.addOns.listAddOns, {})).toEqual([]);
		expect(await owner.query(api.services.addOns.listAddOns, { includeArchived: true })).toEqual([
			expect.objectContaining({ name: 'Hot stones', price: 45000, categories: ['Massage'], serviceIds: [foot], status: 'archived', revision: 2 }),
		]);
		await owner.mutation(api.services.addOns.restoreAddOn, { addOnId });
		const entries = await history(addOnId);
		expect(entries.map(entry => [entry.kind, entry.actor])).toEqual([
			['created', 'owner@example.com'], ['updated', 'manager@example.com'], ['archived', 'manager@example.com'], ['unarchived', 'owner@example.com'],
		]);
		expect(entries[1]).toMatchObject({
			before: { price: 40000, services: [] },
			after: { name: 'Hot stones', price: 45000, extraMin: 15, categories: ['Massage'], services: ['Foot reflexology'], status: 'active' },
		});
		// The list is readable through the shared history endpoint, which the editor's History uses.
		const page = await manager.query(api.settings.recordHistory.list, { entityType: 'serviceAddOn', entityId: addOnId, paginationOpts: { numItems: 10, cursor: null } });
		expect(page.page).toHaveLength(4);
	});

	it('refuses bad names, prices, 5-minute steps and range-priced services', async () => {
		const { owner, couples, addOn } = await setup();
		const create = (patch: Record<string, unknown>) => owner.mutation(api.services.addOns.createAddOn, { ...addOn, ...patch });
		await expect(create({ name: '  ' })).rejects.toThrow('Enter a name of 1–120 characters');
		await expect(create({ name: 'x'.repeat(121) })).rejects.toThrow('Enter a name of 1–120 characters');
		await expect(create({ price: 1.5 })).rejects.toThrow('Price must be 0 or more');
		await expect(create({ price: -1 })).rejects.toThrow('Price must be 0 or more');
		await expect(create({ durationMin: 7 })).rejects.toThrow('Extra time must be 0 or more, in 5-minute steps');
		await expect(create({ durationMin: -5 })).rejects.toThrow('Extra time must be 0 or more, in 5-minute steps');
		await expect(create({ serviceIds: [couples] })).rejects.toThrow('Couples spa can’t take add-ons: it has a price range, and Checkout can’t charge a range.');
		// No extra time is allowed: an oil upgrade.
		await expect(create({ name: 'Aroma oil upgrade', durationMin: 0 })).resolves.toBeDefined();
	});

	it('keeps every service with every add-on inside one day', async () => {
		const { owner, addOn } = await setup();
		// Thai massage 120 min + 15 min turnaround leaves 1,305 min for add-ons. Couples spa is in Massage too, but has a range.
		const first = await owner.mutation(api.services.addOns.createAddOn, { ...addOn, durationMin: 1000 });
		const second = await owner.mutation(api.services.addOns.createAddOn, { ...addOn, name: 'Herbal compress', durationMin: 305 });
		await expect(owner.mutation(api.services.addOns.updateAddOn, { addOnId: second, durationMin: 310 })).rejects.toThrow(tooLong);
		await expect(owner.mutation(api.services.addOns.createAddOn, { ...addOn, name: 'Scalp', durationMin: 5 })).rejects.toThrow(tooLong);
		// Archived add-ons don't count, and restoring one checks again.
		await owner.mutation(api.services.addOns.archiveAddOn, { addOnId: second });
		await owner.mutation(api.services.addOns.updateAddOn, { addOnId: first, durationMin: 1305 });
		await expect(owner.mutation(api.services.addOns.restoreAddOn, { addOnId: second })).rejects.toThrow(tooLong);
	});

	it('refuses service edits that would run past the day with every add-on', async () => {
		const { owner, thai, staffId, addOn } = await setup();
		await owner.mutation(api.services.addOns.createAddOn, { ...addOn, durationMin: 1305 });
		const update = (patch: Record<string, unknown>) => owner.mutation(api.services.commands.updateService.updateService, { serviceId: thai, ...patch });
		await expect(update({ bufferMin: 20 })).rejects.toThrow('Thai massage 120 min with every add-on, plus 20 min turnaround');
		await expect(update({ options: [{ durationMin: 60, price: 80000 }, { durationMin: 135, price: 160000 }], defaultDurationMin: 60 }))
			.rejects.toThrow('Too long for one day. Thai massage 135 min with every add-on');
		// Leaving the category drops its add-ons, so the longer turnaround then fits.
		await update({ category: 'Body', bufferMin: 20 });
		await expect(owner.mutation(api.services.commands.createService.createService, {
			slug: 'deep', name: 'Deep tissue', description: '', category: 'Massage', bufferMin: 15, currency: 'THB', staffIds: [staffId], durationMin: 135, price: 100000,
		})).rejects.toThrow('Too long for one day. Deep tissue 135 min');
		// A range-priced service takes no add-ons, so the rule doesn't apply to it.
		await expect(owner.mutation(api.services.commands.createService.createService, {
			slug: 'ritual', name: 'Ritual', description: '', category: 'Massage', bufferMin: 15, currency: 'THB', staffIds: [staffId],
			options: [{ durationMin: 120, price: ranged.minimum, rangedPrice: ranged }], defaultDurationMin: 120,
		})).resolves.toBeDefined();
	});
});

describe('spa add-ons: who, limits and range-priced services', () => {
	it('refuses signed-out callers on every endpoint, and cashiers on edits and restores', async () => {
		const { t, owner, cashier, addOn } = await setup();
		const addOnId = await owner.mutation(api.services.addOns.createAddOn, addOn);
		await expect(t.query(api.services.addOns.listAddOns, {})).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.services.addOns.createAddOn, addOn)).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.services.addOns.updateAddOn, { addOnId, price: 1 })).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.services.addOns.archiveAddOn, { addOnId })).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.services.addOns.restoreAddOn, { addOnId })).rejects.toThrow('Not authenticated');
		await expect(cashier.mutation(api.services.addOns.updateAddOn, { addOnId, price: 1 })).rejects.toThrow('Not authorized');
		await expect(cashier.mutation(api.services.addOns.restoreAddOn, { addOnId })).rejects.toThrow('Not authorized');
	});

	it('takes a service that gets a price range off every add-on, archived ones too, so their next edits still save', async () => {
		const { owner, thai, foot, history, addOn, get } = await setup();
		const active = await owner.mutation(api.services.addOns.createAddOn, { ...addOn, categories: [], serviceIds: [foot, thai] });
		const archived = await owner.mutation(api.services.addOns.createAddOn, { ...addOn, name: 'Scalp', categories: [], serviceIds: [foot] });
		await owner.mutation(api.services.addOns.archiveAddOn, { addOnId: archived });
		await owner.mutation(api.services.commands.updateService.updateService, { serviceId: foot, rangedPrice: ranged });
		expect(await get(active)).toMatchObject({ serviceIds: [thai], revision: 1 });
		expect(await get(archived)).toMatchObject({ serviceIds: [], status: 'archived', revision: 2 });
		expect((await history(active)).slice(-1)[0]).toMatchObject({
			kind: 'updated', actor: 'owner@example.com',
			before: { services: ['Foot reflexology', 'Thai massage'] }, after: { services: ['Thai massage'] },
		});
		expect((await history(archived)).slice(-1)[0]).toMatchObject({ before: { services: ['Foot reflexology'] }, after: { services: [] } });
		// Not wedged: the next link edit saves.
		await owner.mutation(api.services.addOns.updateAddOn, { addOnId: active, serviceIds: [] });
		await owner.mutation(api.services.addOns.restoreAddOn, { addOnId: archived });
		expect(await get(active)).toMatchObject({ serviceIds: [] });
	});

	it('checks the one-day rule when a range-priced service goes back to a fixed price', async () => {
		const { owner, couples, addOn } = await setup();
		// Thai massage 120 + 15 turnaround leaves Massage add-ons 1,305 min; Couples spa takes none while it has a range.
		await owner.mutation(api.services.addOns.createAddOn, { ...addOn, durationMin: 1305 });
		const fixed = (durationMin: number) => owner.mutation(api.services.commands.updateService.updateService, {
			serviceId: couples, options: [{ durationMin, price: 300000 }], defaultDurationMin: durationMin,
		});
		await expect(fixed(135)).rejects.toThrow('Too long for one day. Couples spa 135 min with every add-on, plus 15 min turnaround');
		await expect(fixed(120)).resolves.toBeNull();
	});

	it('checks the one-day rule when an archived service is restored', async () => {
		const { owner, foot, addOn } = await setup();
		await owner.mutation(api.services.commands.updateService.updateService, { serviceId: foot, status: 'archived' });
		// No active Feet service, so a long Feet add-on fits until Foot reflexology comes back.
		await owner.mutation(api.services.addOns.createAddOn, { ...addOn, categories: ['Feet'], durationMin: 1370 });
		await expect(owner.mutation(api.services.commands.updateService.updateService, { serviceId: foot, status: 'active' }))
			.rejects.toThrow('Too long for one day. Foot reflexology 60 min with every add-on');
	});

	it('counts an add-on that names a service and its category once', async () => {
		const { owner, thai, addOn } = await setup();
		// 120 + 1,305 + 15 = 1,440: fits only if counted once.
		const addOnId = await owner.mutation(api.services.addOns.createAddOn, { ...addOn, durationMin: 1305, serviceIds: [thai] });
		await expect(owner.mutation(api.services.addOns.updateAddOn, { addOnId, durationMin: 1310 })).rejects.toThrow(tooLong);
	});

	it('refuses out-of-range prices, minutes and categories, missing records and more than 200 add-ons', async () => {
		const { t, owner, staffId, addOn } = await setup();
		const create = (patch: Record<string, unknown>) => owner.mutation(api.services.addOns.createAddOn, { ...addOn, ...patch });
		await expect(create({ price: 100_000_001 })).rejects.toThrow('Price must be 0 or more and at most 1,000,000, in satang');
		await expect(create({ durationMin: 1445 })).rejects.toThrow('Extra time must be 0 or more, in 5-minute steps');
		await expect(create({ categories: ['  '] })).rejects.toThrow('Choose up to 50 categories by name');
		await expect(create({ categories: ['x'.repeat(121)] })).rejects.toThrow('Choose up to 50 categories by name');
		const gone = await owner.mutation(api.services.commands.createService.createService, {
			slug: 'gone', name: 'Gone', description: '', category: 'Body', bufferMin: 15, currency: 'THB', staffIds: [staffId], durationMin: 60, price: 1,
		});
		await t.run(ctx => ctx.db.delete(gone));
		await expect(create({ serviceIds: [gone] })).rejects.toThrow('Service not found');
		const deleted = await create({});
		await t.run(ctx => ctx.db.delete(deleted));
		await expect(owner.mutation(api.services.addOns.updateAddOn, { addOnId: deleted, price: 1 })).rejects.toThrow('Add-on not found');

		const fill = (count: number) => t.run(async ctx => {
			for (let i = 0; i < count; i++) {
				await ctx.db.insert('serviceAddOns', {
					name: `Extra ${i}`, price: 0, currency: 'THB', durationMin: 0, categories: [], serviceIds: [], status: 'archived', revision: 0, createdAt: 0, updatedAt: 0,
				});
			}
		});
		await fill(200);
		await expect(create({ name: 'One more' })).rejects.toThrow('You can keep up to 200 add-ons, archived ones included.');
		// Past the bound (only by direct writes), reading every add-on says to contact support.
		await fill(1);
		await expect(owner.query(api.services.addOns.listAddOns, { includeArchived: true }))
			.rejects.toThrow('There are more than 200 add-ons. Contact support.');
	});

	it('saves nothing for an edit that changes nothing', async () => {
		const { owner, history, addOn, get } = await setup();
		const addOnId = await owner.mutation(api.services.addOns.createAddOn, addOn);
		const before = await get(addOnId);
		vi.setSystemTime(new Date('2026-12-14T04:00:00.000Z'));
		await owner.mutation(api.services.addOns.updateAddOn, { addOnId, name: ' Hot stones ', price: 40000, durationMin: 15, categories: ['Massage'], serviceIds: [] });
		expect(await get(addOnId)).toEqual(before);
		expect(await history(addOnId)).toHaveLength(1);
		// Only the changed field is saved and recorded.
		await owner.mutation(api.services.addOns.updateAddOn, { addOnId, name: 'Hot stones', price: 45000 });
		expect(await get(addOnId)).toMatchObject({ price: 45000, revision: 1 });
		expect(await history(addOnId)).toHaveLength(2);
	});
});

describe('add-on rules', () => {
	const service = { _id: 'thai' as Id<'services'>, name: 'Thai massage', category: 'Massage', bufferMin: 15, durationMin: 90, price: 120000,
		options: [{ durationMin: 60, price: 80000 }, { durationMin: 120, price: 150000 }] };
	const rangedService = { ...service, _id: 'couples' as Id<'services'>, options: [{ durationMin: 60, price: 1, rangedPrice: ranged }] };
	const hot = { _id: 'hot' as Id<'serviceAddOns'>, durationMin: 15, status: 'active' as const, categories: ['Massage'], serviceIds: [] };

	it('links active add-ons by service or category, never to range-priced services', () => {
		expect(hasRangedPrice(rangedService)).toBe(true);
		expect(addOnLink(hot, service)).toBe('category');
		expect(addOnLink({ ...hot, serviceIds: [service._id] }, service)).toBe('service');
		expect(addOnLink({ ...hot, status: 'archived' }, service)).toBeNull();
		expect(addOnLink(hot, rangedService)).toBeNull();
	});

	it('stops the extra minutes at the last 5-minute step that fits in one day', () => {
		// 1,440 − 120 (longest) − 15 (turnaround) − 15 (Hot stones) = 1,290.
		expect(maxAddOnMinutes({ categories: ['Massage'], serviceIds: [] }, [hot], [service])).toBe(1290);
		// Editing Hot stones itself doesn't count its own minutes twice.
		expect(maxAddOnMinutes({ _id: hot._id, categories: ['Massage'], serviceIds: [] }, [hot], [service])).toBe(1305);
		expect(maxAddOnMinutes({ categories: [], serviceIds: [] }, [hot], [service])).toBe(1440);
		expect(maxAddOnMinutes({ categories: ['Massage'], serviceIds: [] }, [], [{ ...service, bufferMin: 18 }])).toBe(1300);
	});

	it('counts an add-on linked by both its category and the service once', () => {
		const both = { ...hot, serviceIds: [service._id] };
		expect(maxAddOnMinutes({ categories: ['Massage'], serviceIds: [service._id] }, [], [service])).toBe(1305);
		expect(maxAddOnMinutes({ categories: [], serviceIds: [] }, [{ ...both, durationMin: 1305 }], [service])).toBe(1440);
		expect(oneDayProblem([{ ...both, durationMin: 1305 }], [service])).toBeNull();
		expect(oneDayProblem([{ ...both, durationMin: 1310 }], [service])).toContain('Too long for one day');
	});
});
