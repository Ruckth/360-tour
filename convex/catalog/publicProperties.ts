import { publicVillaSlugsPage, publicPropertiesListResult, publicPropertiesGetBySlugResult, publicPropertiesFeaturedReviewsResult } from './validators';
import { publicQuery } from '../auth/model';
import { v, type Infer } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import type { Doc } from '../_generated/dataModel';
import { refuse } from '../shared/refuse';

// Guest-facing villa content for the public site. Only active villas are returned, and
// internal fields (tenant, iCal export token, status) are never exposed.
//
// Staff-typed reviews are retired from the public site (W9): guests read our reviews on
// Google instead. The review fields stay in these responses, always empty, so a previous
// site build still renders (without reviews). Stored reviews remain for staff (Customers).

const MAX_VILLAS = 100;

function publicVilla(property: Doc<'properties'>) {
	return {
		_id: property._id,
		slug: property.slug,
		name: property.name,
		tagline: property.tagline,
		description: property.description,
		pricePerNight: property.pricePerNight,
			...(property.rangedPrice ? { rangedPrice: property.rangedPrice } : {}),
		currency: property.currency,
		maxGuests: property.maxGuests,
		bedrooms: property.bedrooms,
		bathrooms: property.bathrooms,
		area: property.area,
		images: property.images,
		amenities: property.amenities,
		tourRoomIds: property.tourRoomIds,
		directDiscountPercent: property.directDiscountPercent,
		translations: property.translations ?? [],
		contentEditedAt: property.contentEditedAt ?? null,
		/** Retired: always 0 and null. */
		reviewCount: 0,
		averageRating: null as number | null
	};
}

/**
 * Featured catalog of active villas. `hasProperties` is false only for an empty database.
 */
export const list = publicQuery({
  returns: publicPropertiesListResult,
  reason: "Anonymous catalogue/availability read; existing active-status checks and public projection remain.",
	args: {},
	handler: async (ctx) => {
		const hasProperties = (await ctx.db.query('properties').first()) !== null;
		const active = await ctx.db
			.query('properties')
			.withIndex('by_status', (q) => q.eq('status', 'active'))
			.take(MAX_VILLAS);
		return { hasProperties, villas: active.map(publicVilla) };
	}
});

/** All active villa paths, one page at a time. */
export const listSlugs = publicQuery({
	returns: publicVillaSlugsPage,
	reason: "Anonymous sitemap inventory; only active villa slugs are returned.",
	args: { paginationOpts: paginationOptsValidator },
	handler: async (ctx, { paginationOpts }) => {
		const { numItems } = paginationOpts;
		if (!Number.isInteger(numItems) || numItems < 1 || numItems > MAX_VILLAS) {
			refuse('refused', `Villa page size must be 1–${MAX_VILLAS}`);
		}
		const page = await ctx.db.query('properties')
			.withIndex('by_status', (q) => q.eq('status', 'active'))
			.paginate({ numItems, cursor: paginationOpts.cursor });
		return { page: page.page.map((property) => property.slug), continueCursor: page.continueCursor, isDone: page.isDone };
	}
});

/** One active villa (`reviews` is always empty), or null for unknown, draft and archived villas. */
export const getBySlug = publicQuery({
  returns: publicPropertiesGetBySlugResult,
  reason: "Anonymous catalogue/availability read; existing active-status checks and public projection remain.",
	args: { slug: v.string() },
	handler: async (ctx, args): Promise<Infer<typeof publicPropertiesGetBySlugResult>> => {
		const property = await ctx.db
			.query('properties')
			.withIndex('by_slug', (q) => q.eq('slug', args.slug))
			.unique();
		if (!property || property.status !== 'active') return null;
		return { villa: publicVilla(property), reviews: [] };
	}
});

/** Retired: always an empty list. Kept for previous site builds, whose root and home loaders still read it. */
export const featuredReviews = publicQuery({
  returns: publicPropertiesFeaturedReviewsResult,
  reason: "Retired anonymous read kept for previous site builds; always returns an empty list.",
	args: { limit: v.optional(v.number()) },
	handler: async (): Promise<Infer<typeof publicPropertiesFeaturedReviewsResult>> => []
});
