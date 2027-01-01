import { propertiesListResult, propertiesGetTourRoomsResult, propertiesGetOtaComparisonResult } from './validators';
import { publicQuery, adminQuery, adminMutation, internalAction } from '../auth/model';
import { assertRangedPrice, rangedPriceValidator } from '../shared/rangedPrice';
import { v } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import { amount, required } from '../shared/validation';
import { MAX_DESK_EXTRA_GUESTS } from '../shared/guestCapacity';
import { toPublicProperty, type PublicProperty } from './model';
import { PRODUCTION_MEDIA_HOST, STAGING_MEDIA_HOST } from '../shared/imageUrls';
import { propertyImageUrl, propertyNightlyPrice, savePropertyEdit } from './private/propertyEdits';
import { dropLighterCopies } from './private/lighterCopies';
import { propertyRooms, sortTourRooms } from './private/tourRooms';
import { deliverVillaCacheInvalidation } from './private/villaInvalidation';
import { refuse } from '../shared/refuse';
import { publishBlocker } from '../shared/villaPublish';
import { configurationWriter, appendRecordHistory } from '../audit/model';

const otaPlatform = v.union(v.literal('booking_com'), v.literal('agoda'), v.literal('airbnb'), v.literal('expedia'));
const MAX_NIGHTLY_RATE = 1_000_000_000;

export const deliverVillaInvalidation = internalAction({
	args: { slugs: v.array(v.string()), services: v.optional(v.boolean()), contacts: v.optional(v.boolean()), attempt: v.number() },
	handler: deliverVillaCacheInvalidation
});

export const list = publicQuery({
  returns: propertiesListResult,
  reason: "Anonymous catalogue/availability read; existing active-status checks and public projection remain.",
	args: { includeSlug: v.optional(v.string()) },
	handler: async (ctx, { includeSlug }): Promise<PublicProperty[]> => {
		const properties = await ctx.db
			.query('properties')
			.withIndex('by_status', (q) => q.eq('status', 'active'))
			.take(100);
		// A direct booking link can name an active villa outside the default picker.
		if (includeSlug && !properties.some(property => property.slug === includeSlug)) {
			const requested = await ctx.db.query('properties')
				.withIndex('by_slug', q => q.eq('slug', includeSlug)).unique();
			if (requested?.status === 'active') properties.push(requested);
		}
		return properties.flatMap((property) => toPublicProperty(property) ?? []);
	}
});

/** Public 360 rooms of an active villa, in tour order (`tourRoomIds`, then any others by creation). */
export const getTourRooms = publicQuery({
  returns: propertiesGetTourRoomsResult,
  reason: "Anonymous catalogue/availability read; existing active-status checks and public projection remain.",
	args: { slug: v.string() },
	handler: async (ctx, args) => {
		const property = await ctx.db.query('properties')
			.withIndex('by_slug', (q) => q.eq('slug', args.slug)).unique();
		if (!property || property.status !== 'active') return null;
		const rooms = await propertyRooms(ctx, property._id);
		return sortTourRooms(rooms, property.tourRoomIds)
			.map(({ slug, name, imagePath, hotspots, lighter }) => ({
				slug, name, imagePath, hotspots,
				...(lighter?.of === imagePath
					? { lighter: { width: lighter.width, ...(lighter.at2048 && { at2048: lighter.at2048.url }), ...(lighter.at4096 && { at4096: lighter.at4096.url }) } }
					: {}),
			}));
	}
});

/** Public: live direct pricing plus owner-entered OTA rates for an active villa. */
export const getOtaComparison = publicQuery({
  returns: propertiesGetOtaComparisonResult,
  reason: "Anonymous catalogue/availability read; existing active-status checks and public projection remain.",
	args: { slug: v.string() },
	handler: async (ctx, args) => {
		const property = await ctx.db
			.query('properties')
			.withIndex('by_slug', (q) => q.eq('slug', args.slug))
			.unique();
		if (!property || property.status !== 'active') return null;
		const rates = await ctx.db
			.query('otaRates')
			.withIndex('by_property_platform', (q) => q.eq('propertyId', property._id))
			.take(10);
		return {
			currency: property.currency,
			pricePerNight: property.pricePerNight,
			...(property.rangedPrice ? { rangedPrice: property.rangedPrice } : {}),
			directDiscountPercent: property.directDiscountPercent,
			rates: rates.map(({ platform, nightlyRate, url, updatedAt }) => ({ platform, nightlyRate, url, updatedAt }))
		};
	}
});

export const listOtaRates = adminQuery({
	args: { propertyId: v.id('properties') },
	handler: async (ctx, args) => {
		return await ctx.db
			.query('otaRates')
			.withIndex('by_property_platform', (q) => q.eq('propertyId', args.propertyId))
			.take(10);
	}
});

export const upsertOtaRate = adminMutation({
	args: {
		propertyId: v.id('properties'), platform: otaPlatform, nightlyRate: v.number(), url: v.optional(v.string()),
		urlChange: v.optional(v.union(
			v.object({ kind: v.literal('preserve') }),
			v.object({ kind: v.literal('set'), url: v.string() }),
			v.object({ kind: v.literal('clear') })
		))
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		if (!(await ctx.db.get(args.propertyId))) refuse('not_found', 'Property not found');
		if (!Number.isSafeInteger(args.nightlyRate) || args.nightlyRate <= 0 || args.nightlyRate > MAX_NIGHTLY_RATE) {
			refuse('refused', 'Nightly rate must be a positive amount');
		}
		if (args.urlChange && args.url !== undefined) refuse('refused', 'Provide either urlChange or url, but not both.');
		const nextUrl = args.urlChange?.kind === 'set' ? args.urlChange.url : args.url?.trim();
		const existing = await ctx.db
			.query('otaRates')
			.withIndex('by_property_platform', (q) => q.eq('propertyId', args.propertyId).eq('platform', args.platform))
			.unique();
		const fields = {
			nightlyRate: args.nightlyRate,
			updatedAt: Date.now()
		};
		const preserve = args.urlChange?.kind === 'preserve';
		const url = preserve ? existing?.url : nextUrl || args.urlChange?.kind === 'set' ? publicHttpsUrl(nextUrl ?? '') : undefined;
		await appendRecordHistory(ctx, { entityType: 'property', entityId: args.propertyId, actor: admin.email, kind: 'ota_rate_updated',
		 before: existing ? { platform: existing.platform, nightlyRate: existing.nightlyRate, url: existing.url ?? null } : null,
		 after: { platform: args.platform, nightlyRate: fields.nightlyRate, url: url ?? null } });
		if (existing) {
			await ctx.db.patch(existing._id, preserve ? fields : { ...fields, url });
			return existing._id;
		}
		return await ctx.db.insert('otaRates', { propertyId: args.propertyId, platform: args.platform, ...fields, url });
	}
});

export const removeOtaRate = adminMutation({
	args: { rateId: v.id('otaRates') },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const rate = await ctx.db.get(args.rateId);
		if (rate) {
		 await appendRecordHistory(ctx, { entityType: 'property', entityId: rate.propertyId, actor: admin.email, kind: 'ota_rate_removed', before: { platform: rate.platform, nightlyRate: rate.nightlyRate, url: rate.url ?? null }, after: null });
		 await ctx.db.delete(args.rateId);
		}
	}
});

function publicHttpsUrl(value: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		refuse('refused', 'Listing URL must be a valid HTTPS link');
	}
	if (url.protocol !== 'https:' || url.username || url.password || value.length > 500) {
		refuse('refused', 'Listing URL must be a valid HTTPS link');
	}
	return url.toString();
}

// Admin editing. Properties and rooms are never deleted because bookings reference
// them. Draft and archived villas are excluded from live booking and chat queries.

const propertyStatus = v.union(v.literal('active'), v.literal('draft'), v.literal('archived'));
function textList(values: string[], label: string, maxItems: number): string[] {
	const trimmed = values.map((value) => value.trim()).filter(Boolean);
	if (trimmed.length > maxItems) refuse('refused', `${label}: at most ${maxItems} items`);
	return trimmed;
}

export const adminList = adminQuery({
	right: ['operations', 'bookings'],
	args: {},
	handler: async (ctx) => {
		return await ctx.db.query('properties').take(100);
	}
});

export const update = adminMutation({
	args: {
		propertyId: v.id('properties'),
		name: v.optional(v.string()),
		tagline: v.optional(v.string()),
		description: v.optional(v.string()),
		pricePerNight: v.optional(v.number()),
		rangedPrice: v.optional(v.union(rangedPriceValidator, v.null())),
		currency: v.optional(v.string()),
		maxGuests: v.optional(v.number()),
		deskExtraGuests: v.optional(v.number()),
		bedrooms: v.optional(v.number()),
		bathrooms: v.optional(v.number()),
		area: v.optional(v.number()),
		amenities: v.optional(v.array(v.string())),
		images: v.optional(v.array(v.string())),
		directDiscountPercent: v.optional(v.number()),
		status: v.optional(propertyStatus),
		expectedRevision: v.optional(v.number()),
	},
	handler: async (ctx, { propertyId, expectedRevision, ...args }) => {
		const admin = ctx.admin;
		const existing = await ctx.db.get(propertyId);
		if (!existing) refuse('not_found', 'Property not found');
		const changes: Partial<Doc<'properties'>> = {};
		if (args.name !== undefined) changes.name = required(args.name, 'Name');
		if (args.tagline !== undefined) changes.tagline = args.tagline.trim();
		if (args.description !== undefined) changes.description = args.description.trim();
		if (args.rangedPrice) {
			assertRangedPrice(args.rangedPrice);
			if (args.rangedPrice.maximum > MAX_NIGHTLY_RATE) refuse('refused', 'Nightly rate exceeds the limit.');
			const { minimum, maximum, deposit, conditions } = args.rangedPrice;
			changes.rangedPrice = { minimum, maximum, deposit, conditions: conditions.trim() };
			changes.pricePerNight = minimum;
		} else if (args.pricePerNight !== undefined || args.rangedPrice === null) {
			changes.pricePerNight = propertyNightlyPrice(args.pricePerNight ?? existing.pricePerNight);
			changes.rangedPrice = undefined;
		}
		if (args.currency !== undefined) {
			changes.currency = args.currency.trim().toUpperCase();
			if (!/^[A-Z]{3}$/.test(changes.currency)) refuse('refused', 'Currency must be a 3-letter code');
		}
		if (args.maxGuests !== undefined) changes.maxGuests = amount(args.maxGuests, 'Max guests', { integer: true, min: 1 });
		if (args.deskExtraGuests !== undefined) {
			// 0 is stored as unset, so saving the form unchanged records no edit.
			changes.deskExtraGuests = amount(args.deskExtraGuests, 'Extra guests staff can add', { integer: true, max: MAX_DESK_EXTRA_GUESTS }) || undefined;
		}
		if (args.bedrooms !== undefined) changes.bedrooms = amount(args.bedrooms, 'Bedrooms', { integer: true });
		if (args.bathrooms !== undefined) changes.bathrooms = amount(args.bathrooms, 'Bathrooms');
		if (args.area !== undefined) changes.area = amount(args.area, 'Area');
		if (args.amenities !== undefined) changes.amenities = textList(args.amenities, 'Amenities', 100);
		if (args.images !== undefined) changes.images = textList(args.images, 'Images', 30).map(propertyImageUrl);
		if (args.directDiscountPercent !== undefined) {
			changes.directDiscountPercent = amount(args.directDiscountPercent, 'Direct discount', { integer: true, max: 10000 });
		}
		if (args.status !== undefined) {
			changes.status = args.status;
			const blocker = args.status === 'active' && existing.status !== 'active' ? publishBlocker({ ...existing, ...changes }) : null;
			if (blocker) refuse('refused', blocker);
		}
		await savePropertyEdit(ctx, existing, changes, admin.email, expectedRevision);
	}
});

export const appendUploadedPhotos = adminMutation({
	args: { propertyId: v.id('properties'), urls: v.array(v.string()) },
	handler: async (ctx, { propertyId, urls }) => {
		const property = await ctx.db.get(propertyId);
		if (!property) refuse('not_found', 'Property not found');
		const additions: string[] = [];
		for (const url of new Set(textList(urls, 'Images', 30).map(propertyImageUrl))) {
			if ([PRODUCTION_MEDIA_HOST, STAGING_MEDIA_HOST].some(host => url.startsWith(`https://${host}/`))) {
				const filename = new URL(url).pathname.split('/').pop() ?? '';
				const receiptId = ctx.db.normalizeId('propertyMediaUploads', filename.split('.')[0]);
				const receipt = receiptId && await ctx.db.get(receiptId);
				if (!receipt || receipt.url !== url || receipt.kind !== 'photo' || receipt.propertyId !== propertyId ||
					receipt.owner !== ctx.operationsAccess.tokenIdentifier) refuse('refused', 'Gallery upload unavailable');
				if (receipt.galleryAppended) continue;
				// Commit receipt consumption and the gallery revision in the same transaction.
				await ctx.db.patch(receipt._id, { galleryAppended: true });
			}
			if (!property.images.includes(url)) additions.push(url);
		}
		if (!additions.length) return;
		const images = textList([...property.images, ...additions], 'Images', 30);
		await savePropertyEdit(ctx, property, { images }, ctx.admin.email);
	},
});

export const updateRoom = adminMutation({
	args: { roomId: v.id('tourScenes'), name: v.optional(v.string()), imagePath: v.optional(v.string()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const history = configurationWriter(ctx, admin.email);
		const room = await ctx.db.get(args.roomId);
		if (!room) refuse('not_found', 'Room not found');
		const patch = {
			...(args.name !== undefined ? { name: required(args.name, 'Room name') } : {}),
			...(args.imagePath !== undefined ? { imagePath: propertyImageUrl(required(args.imagePath, 'Room image')) } : {})
		};
		await history.patchRoom(room, patch);
		if (patch.imagePath !== undefined && patch.imagePath !== room.imagePath) await dropLighterCopies(ctx, room);
	}
});
