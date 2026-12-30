import { rangedPriceValidator } from '../shared/rangedPrice';
import { v } from 'convex/values';

export const propertiesFields = {
		icalExportToken: v.optional(v.string()),
		slug: v.string(),
		name: v.string(),
		tagline: v.string(),
		description: v.string(),
		pricePerNight: v.number(), rangedPrice: v.optional(rangedPriceValidator),
		currency: v.string(),
		maxGuests: v.number(),
		/** Guests only staff bookings may add above maxGuests (babies, an extra bed); unset is 0. Never public. */
		deskExtraGuests: v.optional(v.number()),
		bedrooms: v.number(),
		bathrooms: v.number(),
		area: v.number(),
		images: v.array(v.string()),
		amenities: v.array(v.string()),
		tourRoomIds: v.array(v.string()),
		directDiscountPercent: v.number(),
		status: v.union(v.literal('active'), v.literal('draft'), v.literal('archived')),
		// Optional per-locale copy; the public site falls back to English (see src/lib/i18n/public-content.ts).
		translations: v.optional(
			v.array(
				v.object({
					locale: v.string(),
					tagline: v.optional(v.string()),
					description: v.optional(v.string()),
					amenities: v.optional(v.array(v.string()))
				})
			)
		),
		// Older edits set this, which dropped the bundled copy of every language. No longer written.
		contentEditedAt: v.optional(v.number()),
		// Set when an admin edits name/tagline/description/amenities: edited English beats the bundled English
		// copy, and every other language keeps its own until a translation replaces it.
		englishEditedAt: v.optional(v.number()),
		// The last change guests could see, for the sitemap's last-changed date. Unset on villas not edited since.
		guestEditedAt: v.optional(v.number()),
		/** Preset key from shared/calendarColors for the admin calendar; unset uses an automatic colour. */
		calendarColor: v.optional(v.string()),
		/** Hours promised to guests after an accepted callback request; unset says "as soon as possible". */
		staffReplyHours: v.optional(v.number()),
		revision: v.optional(v.number())
	};

/** A lighter copy of a 360 picture. `storageId` is set for Convex storage; without it the file is in the media store. */
export const lighterCopyValidator = v.object({ url: v.string(), storageId: v.optional(v.id('_storage')) });

export const tourScenesFields = {
		propertyId: v.id('properties'),
		slug: v.string(),
		name: v.string(),
		imagePath: v.string(),
		// Copies of `of`, `width` pixels wide. They count only while the room still shows `of`.
		lighter: v.optional(v.object({
			of: v.string(), width: v.number(),
			at2048: v.optional(lighterCopyValidator), at4096: v.optional(lighterCopyValidator),
		})),
		hotspots: v.array(
			v.object({
				id: v.string(),
				position: v.array(v.number()),
				targetRoomSlug: v.string(),
				label: v.string()
			})
		)
	};

export const otaRatesFields = {
		propertyId: v.id('properties'),
		platform: v.union(v.literal('booking_com'), v.literal('agoda'), v.literal('airbnb'), v.literal('expedia')),
		nightlyRate: v.number(),
		url: v.optional(v.string()),
		updatedAt: v.number()
	};

// Published no-login response contracts. Fields are selected by each owning endpoint.
const publicPropertyFields = {
  slug: propertiesFields.slug,
  name: propertiesFields.name,
  tagline: propertiesFields.tagline,
  description: propertiesFields.description,
  pricePerNight: propertiesFields.pricePerNight,
  rangedPrice: propertiesFields.rangedPrice,
  currency: propertiesFields.currency,
  maxGuests: propertiesFields.maxGuests,
  bedrooms: propertiesFields.bedrooms,
  bathrooms: propertiesFields.bathrooms,
  area: propertiesFields.area,
  images: propertiesFields.images,
  amenities: propertiesFields.amenities,
  tourRoomIds: propertiesFields.tourRoomIds,
  directDiscountPercent: propertiesFields.directDiscountPercent,
  translations: propertiesFields.translations,
  contentEditedAt: propertiesFields.contentEditedAt,
  englishEditedAt: propertiesFields.englishEditedAt,
};
export const publicProperty = v.object({ ...publicPropertyFields, _id: v.id('properties'), _creationTime: v.number(), status: v.literal('active') });
export const propertiesListResult = v.array(publicProperty);
export const propertiesGetTourRoomsResult = v.union(v.null(), v.array(v.object({
	slug: tourScenesFields.slug, name: tourScenesFields.name, imagePath: tourScenesFields.imagePath, hotspots: tourScenesFields.hotspots,
	lighter: v.optional(v.object({ width: v.number(), at2048: v.optional(v.string()), at4096: v.optional(v.string()) })),
})));
export const propertiesGetOtaComparisonResult = v.union(v.null(), v.object({ currency: v.string(), pricePerNight: v.number(), rangedPrice: v.optional(rangedPriceValidator), directDiscountPercent: v.number(), rates: v.array(v.object({ platform: otaRatesFields.platform, nightlyRate: otaRatesFields.nightlyRate, url: otaRatesFields.url, updatedAt: otaRatesFields.updatedAt })) }));
const publicVilla = v.object({ ...publicPropertyFields, _id: v.id('properties'), translations: v.array(v.object({ locale: v.string(), tagline: v.optional(v.string()), description: v.optional(v.string()), amenities: v.optional(v.array(v.string())) })), contentEditedAt: v.union(v.number(), v.null()), englishEditedAt: v.union(v.number(), v.null()), changedAt: v.union(v.number(), v.null()) });
export const publicPropertiesListResult = v.object({ hasProperties: v.boolean(), villas: v.array(publicVilla) });
export const publicPropertiesGetBySlugResult = v.union(v.null(), v.object({ villa: publicVilla }));

export const publicVillaSlugsPage = v.object({ page: v.array(propertiesFields.slug), continueCursor: v.string(), isDone: v.boolean() });
