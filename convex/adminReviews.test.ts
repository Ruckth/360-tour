// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { makeFunctionReference } from 'convex/server';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');

// W9: staff-typed reviews are retired. Guests read our reviews on Google; the rows already
// stored stay (no reset) and remain readable for Customers' review links.
describe('retired staff-typed reviews', () => {
	async function setup() {
		const t = convexTest(schema, modules);
		const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
		const propertyId = await owner.mutation(api.catalog.adminProperties.create, { name: 'Villa', slug: 'villa' });
		await owner.mutation(api.catalog.properties.update, { propertyId, pricePerNight: 500000 });
		await owner.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: 'active' });
		const reviewId = await t.run(async ctx => {
			await ctx.db.insert('reviewStats', { propertyId, overallRating: 5, totalReviews: 1, ratingTotal: 5 });
			return await ctx.db.insert('reviews', {
				propertyId, authorName: 'Ann', authorCity: 'Paris', authorCountry: 'France', authorAvatarUrl: '', rating: 5,
				title: 'Great stay', body: 'Lovely villa on Koh Samui', date: '2026-09-01', verified: true,
			});
		});
		return { t, owner, propertyId, reviewId };
	}

	it('has no endpoint that writes or lists reviews for staff any more', async () => {
		const { owner, propertyId, reviewId } = await setup();
		for (const [kind, name, args] of [
			['query', 'catalog/adminReviews:list', { propertyId }],
			['mutation', 'catalog/adminReviews:create', { propertyId }],
			['mutation', 'catalog/adminReviews:update', { reviewId }],
			['mutation', 'catalog/adminReviews:remove', { reviewId }],
		] as const) {
			const call = kind === 'query'
				? owner.query(makeFunctionReference<'query'>(name), args)
				: owner.mutation(makeFunctionReference<'mutation'>(name), args);
			await expect(call, name).rejects.toThrow();
		}
	});

	it('shows no review, rating or count on any public villa read, while the stored rows stay', async () => {
		const { t, propertyId, reviewId } = await setup();
		const list = await t.query(api.catalog.publicProperties.list, {});
		expect(list.villas).toMatchObject([{ _id: propertyId, reviewCount: 0, averageRating: null }]);
		const detail = await t.query(api.catalog.publicProperties.getBySlug, { slug: 'villa' });
		expect(detail).toMatchObject({ villa: { reviewCount: 0, averageRating: null }, reviews: [] });
		expect(await t.query(api.catalog.publicProperties.featuredReviews, { limit: 6 })).toEqual([]);
		for (const response of [list, detail]) expect(JSON.stringify(response)).not.toContain('Great stay');
		// No reset: the row and its frozen totals remain.
		expect(await t.run(ctx => ctx.db.get(reviewId))).toMatchObject({ title: 'Great stay' });
		expect(await t.run(ctx => ctx.db.query('reviewStats').collect())).toHaveLength(1);
	});

	it('keeps stored reviews readable for Customers review links', async () => {
		const { owner, reviewId } = await setup();
		const choices = await owner.query(api.pos.customerLinks.reviewChoices, { cursor: null });
		expect(choices.page).toMatchObject([{ _id: reviewId, title: 'Great stay', rating: 5 }]);
	});
});
