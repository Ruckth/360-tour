// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');

type Status = 'active' | 'draft' | 'archived';

function villa(slug: string, status: Status) {
	return {
		slug, name: slug.toUpperCase(), tagline: 'Tagline', description: 'Description', pricePerNight: 500000,
		currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 50, images: [], amenities: ['WiFi'],
		tourRoomIds: [], directDiscountPercent: 1500, status, icalExportToken: `secret-${slug}`
	};
}

function review(propertyId: Id<'properties'>, rating: number, date: string) {
	return {
		propertyId, authorName: 'Guest', authorCity: 'Paris', authorCountry: 'France', authorAvatarUrl: '',
		rating, title: `${rating} stars`, body: 'Lovely', date, verified: true
	};
}

async function setup() {
	const t = convexTest(schema, modules);
	const ids = await t.run(async (ctx) => {
		const active = await ctx.db.insert('properties', villa('active-villa', 'active'));
		const draft = await ctx.db.insert('properties', villa('draft-villa', 'draft'));
		const archived = await ctx.db.insert('properties', villa('archived-villa', 'archived'));
		await ctx.db.insert('reviews', review(active, 5, '2026-01-01'));
		await ctx.db.insert('reviews', review(active, 4, '2026-03-01'));
		await ctx.db.insert('reviewStats', { propertyId: active, overallRating: 4.5, totalReviews: 2 });
		await ctx.db.insert('reviews', review(draft, 5, '2026-02-01'));
		return { active, draft, archived };
	});
	return { t, ...ids };
}

describe('public villa queries', () => {
	it('lists only active villas with no review summary and no internal fields', async () => {
		const { t } = await setup();
		const result = await t.query(api.catalog.publicProperties.list, {});
		expect(result.hasProperties).toBe(true);
		expect(result.villas.map((item) => item.slug)).toEqual(['active-villa']);
		// Staff-typed reviews are retired (W9): the stored summary is never shown.
		expect(result.villas[0]).toMatchObject({ reviewCount: 0, averageRating: null, translations: [], contentEditedAt: null });
		expect(result.villas[0]).not.toHaveProperty('icalExportToken');
		expect(result.villas[0]).not.toHaveProperty('status');
	});

	it('reports an empty database', async () => {
		const t = convexTest(schema, modules);
		expect(await t.query(api.catalog.publicProperties.list, {})).toEqual({ hasProperties: false, villas: [] });
	});

	it('returns null for draft, archived and unknown slugs', async () => {
		const { t } = await setup();
		for (const slug of ['draft-villa', 'archived-villa', 'missing']) {
			expect(await t.query(api.catalog.publicProperties.getBySlug, { slug })).toBeNull();
		}
		const detail = await t.query(api.catalog.publicProperties.getBySlug, { slug: 'active-villa' });
		expect(detail?.villa.slug).toBe('active-villa');
		expect(detail?.reviews).toEqual([]);
	});

	it('resolves active slugs beyond the featured catalog and enumerates them in disjoint pages', async () => {
		const { t } = await setup();
		await t.run(async ctx => {
			for (let i = 0; i < 100; i++) await ctx.db.insert('properties', villa(`extra-${i}`, 'active'));
		});

		const list = await t.query(api.catalog.publicProperties.list, {});
		expect(list.villas).toHaveLength(100);
		expect(list.villas.some(item => item.slug === 'extra-99')).toBe(false);
		expect(await t.query(api.catalog.publicProperties.getBySlug, { slug: 'extra-99' }))
			.toMatchObject({ villa: { slug: 'extra-99' }, reviews: [] });
		const first = await t.query(api.catalog.publicProperties.listSlugs, { paginationOpts: { numItems: 100, cursor: null } });
		expect(first).toMatchObject({ isDone: false, page: list.villas.map(item => item.slug) });
		const second = await t.query(api.catalog.publicProperties.listSlugs, { paginationOpts: { numItems: 100, cursor: first.continueCursor } });
		expect(second).toMatchObject({ isDone: true, page: ['extra-99'] });
		await expect(t.query(api.catalog.publicProperties.listSlugs, { paginationOpts: { numItems: 101, cursor: null } }))
			.rejects.toThrow('Villa page size');
		expect(await t.query(api.catalog.publicProperties.listSlugs, {
			paginationOpts: { numItems: 1, cursor: null, endCursor: first.continueCursor }
		})).toMatchObject({ page: ['active-villa'], isDone: false });

		const getPicker = (includeSlug: string) => t.query(api.catalog.properties.list, { includeSlug });
		const direct = await getPicker('extra-99');
		expect(direct).toHaveLength(101);
		expect(direct[100]).toMatchObject({ slug: 'extra-99' });
		for (const slug of ['active-villa', 'archived-villa', 'draft-villa', 'missing']) {
			expect(await getPicker(slug)).toHaveLength(100);
		}
	});

	it('never returns stored reviews, ratings or counts', async () => {
		const { t, active } = await setup();
		await t.run(async ctx => {
			for (let i = 0; i < 205; i++) await ctx.db.insert('reviews', review(active, 3, '2027-01-01'));
		});
		const detail = await t.query(api.catalog.publicProperties.getBySlug, { slug: 'active-villa' });
		expect(detail).toMatchObject({ villa: { reviewCount: 0, averageRating: null }, reviews: [] });
		expect(await t.query(api.catalog.publicProperties.featuredReviews, { limit: 6 })).toEqual([]);
		expect(await t.query(api.catalog.publicProperties.featuredReviews, {})).toEqual([]);
	});

	it('marks content as edited only when guest-facing copy changes', async () => {
		const { t, active } = await setup();
		const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
		const editedAt = async () => (await t.run((ctx) => ctx.db.get(active)))?.contentEditedAt;

		await admin.mutation(api.catalog.properties.update, { propertyId: active, pricePerNight: 600000, tagline: 'Tagline', amenities: ['WiFi'] });
		expect(await editedAt()).toBeUndefined();

		await admin.mutation(api.catalog.properties.update, { propertyId: active, description: 'New description' });
		expect(await editedAt()).toEqual(expect.any(Number));
	});
});
