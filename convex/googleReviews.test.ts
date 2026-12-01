// @vitest-environment edge-runtime

import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import { googleUrl } from './shared/googleReviews';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
const READ = 'https://maps.app.goo.gl/abc123';
const WRITE = 'https://g.page/r/CTEST/review';
const PLACE = 'ChIJN1t_tDeuEmsRUsoyG83frY4';

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
	await t.run(async ctx => {
		const branchId = await seedTestBranch(ctx);
		const now = Date.now();
		await ctx.db.insert('staffGrants', { email: 'manager@example.com', tokenIdentifier: 'manager', role: 'manager', branchIds: [branchId], createdAt: now, updatedAt: now, updatedByEmail: 'system:test' });
	});
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'manager' });
	return { t, owner, manager };
}

describe('Google review settings (W9)', () => {
	it('shows guests nothing until the owner saves a link and switches it on, and never the place ID', async () => {
		const { t, owner } = await setup();
		expect(await t.query(api.settings.googleReviews.publicLinks, {})).toBeNull();
		expect(await owner.query(api.settings.googleReviews.get, {})).toEqual({ placeId: '', readUrl: '', writeUrl: '', showLink: false, revision: 0 });

		await owner.mutation(api.settings.googleReviews.save, { expectedRevision: 0, placeId: PLACE, readUrl: READ, writeUrl: WRITE, showLink: false });
		expect(await t.query(api.settings.googleReviews.publicLinks, {})).toBeNull();

		await owner.mutation(api.settings.googleReviews.save, { expectedRevision: 1, placeId: PLACE, readUrl: READ, writeUrl: WRITE, showLink: true });
		const links = await t.query(api.settings.googleReviews.publicLinks, {});
		expect(links).toEqual({ readUrl: READ, writeUrl: WRITE });
		expect(JSON.stringify(links)).not.toContain(PLACE);
		expect(await owner.query(api.settings.googleReviews.get, {})).toMatchObject({ placeId: PLACE, showLink: true, revision: 2 });

		// Switching off hides the links again without losing them.
		await owner.mutation(api.settings.googleReviews.save, { expectedRevision: 2, placeId: PLACE, readUrl: READ, writeUrl: WRITE, showLink: false });
		expect(await t.query(api.settings.googleReviews.publicLinks, {})).toBeNull();
		const history = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'googleReviews').eq('entityId', 'default')).collect());
		expect(history).toHaveLength(3);
		expect(history[1]).toMatchObject({ actor: 'owner@example.com', kind: 'updated', before: { showLink: false }, after: { showLink: true, readUrl: READ } });
	});

	it('keeps the rest of Settings and refuses a stale revision', async () => {
		const { owner } = await setup();
		await owner.mutation(api.settings.settings.update, { expectedRevision: 0, business: { businessName: 'Auralis Cove Retreat' } });
		await expect(owner.mutation(api.settings.googleReviews.save, { expectedRevision: 0, placeId: '', readUrl: READ, writeUrl: '', showLink: true }))
			.rejects.toThrow('Settings changed');
		await owner.mutation(api.settings.googleReviews.save, { expectedRevision: 1, placeId: '', readUrl: READ, writeUrl: '', showLink: true });
		expect((await owner.query(api.settings.settings.get, {})).businessName).toBe('Auralis Cove Retreat');
		expect(await owner.query(api.settings.googleReviews.get, {})).toMatchObject({ readUrl: READ, writeUrl: '', revision: 2 });
	});

	it('accepts only https Google links and a plausible place ID, and needs a link to switch on', async () => {
		const { owner } = await setup();
		const save = (input: Partial<{ placeId: string; readUrl: string; writeUrl: string; showLink: boolean }>) =>
			owner.mutation(api.settings.googleReviews.save, { expectedRevision: 0, placeId: '', readUrl: '', writeUrl: '', showLink: false, ...input });
		await expect(save({ showLink: true })).rejects.toThrow('Add a Google review link');
		for (const readUrl of ['http://maps.app.goo.gl/abc', 'https://example.com/reviews', 'https://google.com.evil.example/x', 'https://user:pw@g.page/r/x', 'javascript:alert(1)']) {
			await expect(save({ readUrl }), readUrl).rejects.toThrow('https link on a Google address');
		}
		await expect(save({ writeUrl: 'https://notgoogle.com/x' })).rejects.toThrow('Write a review link');
		await expect(save({ placeId: 'not a place id' })).rejects.toThrow('place ID');
		await save({ readUrl: '  https://www.google.co.th/maps/place/?q=place_id:' + PLACE + '  ' });
		expect(await owner.query(api.settings.googleReviews.get, {})).toMatchObject({ readUrl: 'https://www.google.co.th/maps/place/?q=place_id:' + PLACE });
	});

	it('lets managers read the settings but only owners save them; guests cannot read the form', async () => {
		const { t, manager } = await setup();
		expect(await manager.query(api.settings.googleReviews.get, {})).toMatchObject({ showLink: false });
		await expect(manager.mutation(api.settings.googleReviews.save, { expectedRevision: 0, placeId: '', readUrl: READ, writeUrl: '', showLink: true }))
			.rejects.toThrow();
		await expect(t.query(api.settings.googleReviews.get, {})).rejects.toThrow();
	});

	it('normalizes Google hosts only', () => {
		expect(googleUrl('https://search.google.com/local/writereview?placeid=x')).toBe('https://search.google.com/local/writereview?placeid=x');
		expect(googleUrl('https://g.co/kgs/abc')).toBe('https://g.co/kgs/abc');
		expect(googleUrl('https://evilgoogle.com/x')).toBeNull();
		expect(googleUrl('https://g.page:8443/r/x')).toBeNull();
		expect(googleUrl('')).toBeNull();
	});
});
