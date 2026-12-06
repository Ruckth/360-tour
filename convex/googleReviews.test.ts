// @vitest-environment edge-runtime

import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import { googleReviewUrl } from './shared/googleReviews';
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

	it('accepts only Google listing and review-form links of the right kind, and needs a read link to switch on', async () => {
		const { owner } = await setup();
		const save = (input: Partial<{ placeId: string; readUrl: string; writeUrl: string; showLink: boolean }>) =>
			owner.mutation(api.settings.googleReviews.save, { expectedRevision: 0, placeId: '', readUrl: '', writeUrl: '', showLink: false, ...input });
		await expect(save({ showLink: true })).rejects.toThrow('Add the read reviews link');
		// A write link alone cannot switch on "Read our reviews on Google".
		await expect(save({ writeUrl: WRITE, showLink: true })).rejects.toThrow('Add the read reviews link');
		for (const readUrl of [
			'http://maps.app.goo.gl/abc', 'https://example.com/reviews', 'https://google.com.evil.example/x', 'https://user:pw@g.page/r/x', 'javascript:alert(1)',
			'https://mail.google.com/', 'https://www.google.com/', 'https://www.google.com/url?q=https://evil.example', 'https://g.co/kgs/abc', 'https://goo.gl/abc',
			'https://www.google.com/maps/place/', 'https://maps.app.goo.gl/a/b', 'https://g.page/auralis', WRITE
		]) {
			await expect(save({ readUrl }), readUrl).rejects.toThrow('Read reviews link must be your Google Maps listing');
		}
		for (const writeUrl of ['https://www.google.com/', 'https://notgoogle.com/x', 'https://mail.google.com/mail/', READ, 'https://g.page/r/CTEST', 'https://search.google.com/local/writereview?placeid=x']) {
			await expect(save({ writeUrl }), writeUrl).rejects.toThrow('Write a review link must be');
		}
		await expect(save({ placeId: 'not a place id' })).rejects.toThrow('place ID');
		let revision = 0;
		for (const readUrl of ['https://g.page/r/CTEST', 'https://maps.google.com/?cid=1234567890123', 'https://www.google.co.th/maps/place/Auralis+Cove+Retreat/@9.9,99.8,17z?entry=ttu']) {
			await owner.mutation(api.settings.googleReviews.save, { expectedRevision: revision++, placeId: '', readUrl: `  ${readUrl}  `, writeUrl: WRITE, showLink: true });
			expect(await owner.query(api.settings.googleReviews.get, {})).toMatchObject({ readUrl, writeUrl: WRITE });
		}
	});

	it('refuses any link that carries a place ID, raw or encoded, so guests never receive it', async () => {
		const { owner } = await setup();
		const other = 'GhIJQWDl0CIeQUARxks3icF8U8A';
		const save = (input: Partial<{ placeId: string; readUrl: string; writeUrl: string }>) =>
			owner.mutation(api.settings.googleReviews.save, { expectedRevision: 0, placeId: '', readUrl: READ, writeUrl: '', showLink: true, ...input });
		const cases: [string, Partial<{ placeId: string; readUrl: string; writeUrl: string }>][] = [
			['place_id query', { readUrl: `https://www.google.com/maps/place/Auralis+Cove?q=place_id:${PLACE}` }],
			['Maps !19s segment', { readUrl: `https://www.google.com/maps/place/Auralis+Cove/data=!4m2!3m1!19s${PLACE}` }],
			['ChIJ id without a saved one', { readUrl: `https://maps.app.goo.gl/${PLACE}` }],
			['saved id in a share token', { placeId: other, readUrl: `https://maps.app.goo.gl/${other}` }],
			['saved id percent-encoded', { placeId: other, readUrl: `https://www.google.com/maps/place/Auralis+Cove?ved=%47${other.slice(1)}` }],
			['saved id double-encoded', { placeId: other, readUrl: `https://www.google.com/maps/place/Auralis+Cove?ved=%2547${other.slice(1)}` }],
			['write link placeid query', { writeUrl: 'https://g.page/r/CTEST/review?placeid=x' }],
			['saved id in the write link', { placeId: other, writeUrl: `https://g.page/r/${other}/review` }]
		];
		for (const [name, input] of cases) await expect(save(input), name).rejects.toThrow('contains a place ID');
	});

	it('never projects a stored link that carries the place ID (rows saved before this check)', async () => {
		const { t } = await setup();
		const store = (googleReviews: { placeId: string; readUrl: string; writeUrl: string; showLink: boolean }) => t.run(async ctx => {
			const row = await ctx.db.query('siteSettings').withIndex('by_key', q => q.eq('key', 'default')).unique();
			if (row) await ctx.db.patch(row._id, { googleReviews });
			else await ctx.db.insert('siteSettings', { key: 'default', googleReviews, revision: 1, updatedAt: Date.now(), updatedByEmail: 'owner@example.com' });
		});
		const encoded = `%43${PLACE.slice(1)}`;
		await store({ placeId: PLACE, readUrl: `https://www.google.com/maps/place/Auralis+Cove?ved=${encoded}`, writeUrl: WRITE, showLink: true });
		expect(await t.query(api.settings.googleReviews.publicLinks, {})).toBeNull();
		await store({ placeId: PLACE, readUrl: READ, writeUrl: `https://g.page/r/CTEST/review?ved=${encoded}`, showLink: true });
		const links = await t.query(api.settings.googleReviews.publicLinks, {});
		expect(links).toEqual({ readUrl: READ, writeUrl: null });
		for (const hidden of [PLACE, encoded, 'place_id', 'placeid']) expect(JSON.stringify(links)).not.toContain(hidden);
	});

	it('lets managers read the settings but only owners save them; guests cannot read the form', async () => {
		const { t, manager } = await setup();
		expect(await manager.query(api.settings.googleReviews.get, {})).toMatchObject({ showLink: false });
		await expect(manager.mutation(api.settings.googleReviews.save, { expectedRevision: 0, placeId: '', readUrl: READ, writeUrl: '', showLink: true }))
			.rejects.toThrow();
		await expect(t.query(api.settings.googleReviews.get, {})).rejects.toThrow();
	});

	it('tells the two kinds of link apart', () => {
		expect(googleReviewUrl(READ, 'readUrl')).toBe(READ);
		expect(googleReviewUrl(READ, 'writeUrl')).toBeNull();
		expect(googleReviewUrl(WRITE, 'writeUrl')).toBe(WRITE);
		expect(googleReviewUrl(WRITE, 'readUrl')).toBeNull();
		expect(googleReviewUrl('https://g.page:8443/r/x', 'readUrl')).toBeNull();
		expect(googleReviewUrl('https://evilgoogle.com/maps/place/x', 'readUrl')).toBeNull();
		expect(googleReviewUrl('', 'readUrl')).toBeNull();
	});
});
