import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { normalizeStaffReplyHours } from '../shared/handoffCopy';

export { preparePropertyPriceEdit } from './private/propertyEdits';
export { scheduleContactPagesInvalidation, scheduleServicePagesInvalidation } from './private/villaInvalidation';

/**
 * The callback time promised by the conversation's own resort. Each property keeps its own value, so two
 * resorts in one deployment never share a promise; an unknown or unset property states no time (0).
 */
export async function propertyStaffReplyHours(ctx: QueryCtx, ref: { propertyId?: Id<'properties'>; propertySlug?: string }) {
	// The slug follows the conversation's current villa; propertyId is only the creation-time hint.
	const slug = ref.propertySlug;
	const property = slug ? await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', slug)).unique()
		: ref.propertyId ? await ctx.db.get(ref.propertyId) : null;
	return normalizeStaffReplyHours(property?.staffReplyHours);
}

/** Server-side lookup for binding a conversation to a configured resort: only an existing, active property. */
export async function activePropertyRef(ctx: QueryCtx, slug: string) {
	const property = await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', slug)).unique();
	return property?.status === 'active' ? { propertyId: property._id, propertySlug: property.slug } : null;
}

export type PublicProperty = NonNullable<ReturnType<typeof toPublicProperty>>;

/** Public queries never expose the private iCal export token or tenant link. */
export function toPublicProperty(property: Doc<'properties'> | null) {
	if (!property || property.status !== 'active') return null;
	return {
		_id: property._id,
		_creationTime: property._creationTime,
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
		translations: property.translations,
		contentEditedAt: property.contentEditedAt,
		englishEditedAt: property.englishEditedAt,
		status: property.status,
	};
}

