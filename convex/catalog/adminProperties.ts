import { internal } from '../_generated/api';
import { internalQuery } from '../_generated/server';
import { activePropertyRef, propertyStaffReplyHours } from './model';
import { type QueryCtx, adminAction, adminQuery, adminMutation } from '../auth/model';
import { ConvexError, v } from 'convex/values';
import { isCalendarColorKey } from '../shared/calendarColors';
import { normalizeStaffReplyHours, STAFF_REPLY_HOURS_MAX } from '../shared/handoffCopy';
import type { Doc, Id } from '../_generated/dataModel';
import { lighterWidths, uploadProblem } from '../shared/imageUploads';
import { HIDDEN_DATA_PROBLEM, withoutHiddenData } from '../shared/pictureBytes';
import { MAX_SLUG_LENGTH, SLUG_PATTERN, slugify } from '../shared/slug';
import { amount, required } from '../shared/validation';
import { catalogueRevision, staleRecord } from '../commerce/model';
import { MESSAGE_LANGUAGES, messageLanguage } from '../shared/guestProfileOptions';
import { publishBlocker } from '../shared/villaPublish';
import { sameHotspots } from '../shared/hotspots';
import { lighterCopyValidator, tourScenesFields } from './validators';
import { deleteCopyFiles, dropLighterCopies, requireFreshCopy } from './private/lighterCopies';
import { propertyImageUrl, savePropertyEdit } from './private/propertyEdits';
import { MAX_TOUR_ROOMS, propertyRooms, sortTourRooms } from './private/tourRooms';
import { refuse } from '../shared/refuse';
import { configurationWriter, logOtaRate } from '../audit/model';
import { readEnv } from '../lib/env';

// Villa admin: create/delete drafts, slug, status, uploads, 360 rooms and hotspots.
// Plain field edits stay in `properties.update` / `properties.updateRoom`.

const MAX_HOTSPOTS = 20;
const MAX_DELETE_CHILDREN = 500;

function validSlug(value: string, label: string): string {
	const slug = value.trim().toLowerCase();
	if (!SLUG_PATTERN.test(slug) || slug.length > MAX_SLUG_LENGTH) {
		refuse('refused', `${label} can only use lowercase letters, numbers and single dashes (max ${MAX_SLUG_LENGTH})`);
	}
	return slug;
}

/** Manual slug: must be free. Auto slug: from `fallbackText`, suffixed -2, -3… until free. */
async function pickSlug(manual: string | undefined, fallbackText: string, fallback: string, label: string, isTaken: (slug: string) => Promise<boolean>) {
	if (manual?.trim()) {
		const slug = validSlug(manual, label);
		if (await isTaken(slug)) refuse('refused', `${label} "${slug}" is already used`);
		return slug;
	}
	const base = slugify(fallbackText) || fallback;
	for (let n = 1; n < 100; n++) {
		const slug = n === 1 ? base : `${base}-${n}`;
		if (!(await isTaken(slug))) return slug;
	}
	refuse('refused', `Could not pick a free ${label.toLowerCase()}; enter one manually`);
}

async function propertySlugTaken(ctx: QueryCtx, slug: string, except?: Id<'properties'>) {
	const found = await ctx.db.query('properties').withIndex('by_slug', (q) => q.eq('slug', slug)).first();
	return found !== null && found._id !== except;
}

async function hasBookings(ctx: QueryCtx, propertyId: Id<'properties'>) {
	return (await ctx.db.query('bookings').withIndex('by_property', (q) => q.eq('propertyId', propertyId)).first()) !== null;
}

/** Why this villa can't be deleted, or null. Only drafts nobody has booked, blocked or chatted about can go. */
async function deleteBlocker(ctx: QueryCtx, property: Doc<'properties'>): Promise<string | null> {
	if (property.status !== 'draft') return 'Only draft villas can be deleted. Archive it instead.';
	if (await hasBookings(ctx, property._id)) return 'This villa has bookings. Archive it instead.';
	if (await ctx.db.query('availability').withIndex('by_property', (q) => q.eq('propertyId', property._id)).first()) {
		return 'This villa has calendar entries. Archive it instead.';
	}
	if (await ctx.db.query('conversations').withIndex('by_property', (q) => q.eq('propertyId', property._id)).first()) {
		return 'Guests have chatted about this villa. Archive it instead.';
	}
	const propertyId = property._id;
	const slug = property.slug;
	const references = [
		['unknown chat questions', await ctx.db.query('chatUnknownQuestions').withIndex('by_propertyId_and_status_and_createdAt', q => q.eq('propertyId', propertyId)).first()],
		['unknown chat questions', await ctx.db.query('chatUnknownQuestions').withIndex('by_propertySlug', q => q.eq('propertySlug', slug)).first()],
		['leads', await ctx.db.query('leads').withIndex('by_property', q => q.eq('propertyId', propertyId)).first()],
	] as const;
	const found = [...new Set(references.filter(([, row]) => row !== null).map(([name]) => name))];
	if (found.length) return `This villa has ${found.join(', ')}. Remove those references before deleting it.`;
	return null;
}

async function getProperty(ctx: QueryCtx, propertyId: Id<'properties'>) {
	const property = await ctx.db.get(propertyId);
	if (!property) refuse('not_found', 'Property not found');
	return property;
}

async function getRoom(ctx: QueryCtx, roomId: Id<'tourScenes'>) {
	const room = await ctx.db.get(roomId);
	if (!room) refuse('not_found', 'Room not found');
	return room;
}

/**
 * Villa editor data: rooms in tour order, whether the slug is locked and whether it can be deleted.
 * Takes the raw id from the URL, so a mistyped link shows "not found" instead of a validation error.
 */
export const get = adminQuery({
	args: { propertyId: v.string() },
	handler: async (ctx, args) => {
		const propertyId = ctx.db.normalizeId('properties', args.propertyId);
		const property = propertyId ? await ctx.db.get(propertyId) : null;
		if (!property) return null;
		const rooms = await propertyRooms(ctx, property._id);
		return {
			r2Uploads: readEnv('R2_PROPERTY_UPLOADS') === '1',
			property,
			rooms: sortTourRooms(rooms, property.tourRoomIds),
			slugLocked: await hasBookings(ctx, property._id),
			deleteBlocker: await deleteBlocker(ctx, property)
		};
	}
});

export const create = adminMutation({
	args: { name: v.string(), slug: v.optional(v.string()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const history = configurationWriter(ctx, admin.email);
		const name = required(args.name, 'Name');
		const slug = await pickSlug(args.slug, name, 'villa', 'Slug', (s) => propertySlugTaken(ctx, s));
		const template = await ctx.db.query('properties').first();
		return await history.insertProperty({
			slug,
			name,
			tagline: '',
			description: '',
			pricePerNight: 0,
			currency: template?.currency ?? 'THB',
			maxGuests: 2,
			bedrooms: 1,
			bathrooms: 1,
			area: 0,
			images: [],
			amenities: [],
			tourRoomIds: [],
			directDiscountPercent: 0,
			status: 'draft'
		});
	}
});

/**
 * New draft with the villa's details, photos, 360 rooms and OTA rates. Room slugs are per villa, so the copies
 * keep theirs and every hotspot still points at the matching copied room. Bookings, calendars, reviews and the
 * iCal export token are not copied.
 */
export const duplicate = adminMutation({
	args: { propertyId: v.id('properties') },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const history = configurationWriter(ctx, admin.email);
		const source = await getProperty(ctx, args.propertyId);
		const rooms = await propertyRooms(ctx, source._id);
		const name = `${source.name} (copy)`;
		const slug = await pickSlug(undefined, name, 'villa', 'Slug', (s) => propertySlugTaken(ctx, s));
		const propertyId = await history.insertProperty({
			slug,
			name,
			tagline: source.tagline,
			description: source.description,
			pricePerNight: source.pricePerNight,
			rangedPrice: source.rangedPrice,
			currency: source.currency,
			maxGuests: source.maxGuests,
			...(source.deskExtraGuests ? { deskExtraGuests: source.deskExtraGuests } : {}),
			bedrooms: source.bedrooms,
			bathrooms: source.bathrooms,
			area: source.area,
			images: source.images,
			amenities: source.amenities,
			tourRoomIds: [],
			directDiscountPercent: source.directDiscountPercent,
			...(source.translations ? { translations: source.translations } : {}),
			status: 'draft'
		});

		const roomSlugs = new Set(rooms.map((room) => room.slug));
		for (const room of rooms) {
			await history.insertRoom({
				propertyId,
				slug: room.slug,
				name: room.name,
				imagePath: room.imagePath,
				hotspots: room.hotspots.filter((hotspot) => roomSlugs.has(hotspot.targetRoomSlug))
			});
		}
		await history.patchProperty(propertyId, { tourRoomIds: source.tourRoomIds.filter((roomSlug) => roomSlugs.has(roomSlug)) });

		const rates = await ctx.db
			.query('otaRates')
			.withIndex('by_property_platform', (q) => q.eq('propertyId', source._id))
			.take(20);
		for (const rate of rates) {
			const rateId = await ctx.db.insert('otaRates', {
				propertyId,
				platform: rate.platform,
				nightlyRate: rate.nightlyRate,
				url: rate.url,
				updatedAt: Date.now()
			});
			await logOtaRate(ctx, admin.email, null, await ctx.db.get(rateId));
		}
		return propertyId;
	}
});

export const setSlug = adminMutation({
	args: { propertyId: v.id('properties'), slug: v.string(), expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const property = await getProperty(ctx, args.propertyId);
		catalogueRevision({ targetType: 'property', targetId: property._id }, property, args.expectedRevision);
		const slug = validSlug(args.slug, 'Slug');
		if (slug === property.slug) return slug;
		if (await hasBookings(ctx, property._id)) {
			refuse('refused', 'The slug is locked because this villa has bookings: guest links and emails use it');
		}
		if (await propertySlugTaken(ctx, slug, property._id)) refuse('refused', `Slug "${slug}" is already used`);
		await savePropertyEdit(ctx, property, { slug }, admin.email);
		return slug;
	}
});

/** The villa's admin calendar colour: a preset key, or null for the automatic colour. */
export const setCalendarColor = adminMutation({
	args: { propertyId: v.id('properties'), color: v.union(v.string(), v.null()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		if (args.color !== null && !isCalendarColorKey(args.color)) {
			throw new ConvexError({ code: 'INVALID_COLOR', message: 'Choose one of the calendar colours.' });
		}
		const property = await getProperty(ctx, args.propertyId);
		// undefined removes the field: the calendar then picks a colour automatically.
		await savePropertyEdit(ctx, property, { calendarColor: args.color ?? undefined }, ctx.admin.email);
		return null;
	}
});

/** This resort's promised callback time in whole hours, or null to promise no time. */
export const setStaffReplyHours = adminMutation({
	args: { propertyId: v.id('properties'), hours: v.union(v.number(), v.null()), expectedRevision: v.optional(v.number()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		if (args.hours !== null && (args.hours < 1 || normalizeStaffReplyHours(args.hours) !== args.hours)) {
			throw new ConvexError({ code: 'INVALID_REPLY_TIME', message: `Enter whole hours from 1 to ${STAFF_REPLY_HOURS_MAX}, or leave it blank.` });
		}
		const property = await getProperty(ctx, args.propertyId);
		await savePropertyEdit(ctx, property, { staffReplyHours: args.hours ?? undefined }, ctx.admin.email, args.expectedRevision);
		return null;
	}
});

export const setStatus = adminMutation({
	args: {
		propertyId: v.id('properties'), status: v.union(v.literal('active'), v.literal('draft'), v.literal('archived')),
		expectedRevision: v.optional(v.number()),
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const property = await getProperty(ctx, args.propertyId);
		const blocker = args.status === 'active' && property.status !== 'active' ? publishBlocker(property) : null;
		if (blocker) refuse('refused', blocker);
		await savePropertyEdit(ctx, property, { status: args.status }, admin.email, args.expectedRevision);
	}
});

export const deleteDraft = adminMutation({
	args: { propertyId: v.id('properties') },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const history = configurationWriter(ctx, admin.email);
		const property = await getProperty(ctx, args.propertyId);
		const blocker = await deleteBlocker(ctx, property);
		if (blocker) refuse('refused', blocker);
		const propertyId = property._id;
		const children = [
			ctx.db.query('tourScenes').withIndex('by_property', (q) => q.eq('propertyId', propertyId)),
			ctx.db.query('otaRates').withIndex('by_property_platform', (q) => q.eq('propertyId', propertyId)),
			ctx.db.query('icalSources').withIndex('by_property', (q) => q.eq('propertyId', propertyId)),
			ctx.db.query('icalStays').withIndex('by_propertyId_and_end', (q) => q.eq('propertyId', propertyId)),
			ctx.db.query('icalLinkReads').withIndex('by_propertyId_and_key', (q) => q.eq('propertyId', propertyId))
		];
		const childRows = [];
		for (const rows of children) {
			const batch = await rows.take(MAX_DELETE_CHILDREN + 1);
			if (batch.length > MAX_DELETE_CHILDREN) {
				refuse('refused', `This villa has more than ${MAX_DELETE_CHILDREN} child records in a table. Remove some before deleting it.`);
			}
			childRows.push(batch);
		}
		for (const batch of childRows) for (const row of batch) {
			const roomId = ctx.db.normalizeId('tourScenes', row._id);
			if (roomId) {
				const room = await ctx.db.get(roomId);
				if (room) await dropLighterCopies(ctx, room);
				await history.deleteRoom(roomId);
			} else {
			 const rateId = ctx.db.normalizeId('otaRates', row._id);
			 if (rateId) await logOtaRate(ctx, admin.email, await ctx.db.get(rateId), null);
			 await ctx.db.delete(row._id);
			}
		}
		await history.deleteProperty(propertyId);
	}
});

// Uploads: the browser POSTs the file to `generateUploadUrl`, then `saveUploadedImage` checks it and returns
// a public URL that is stored like any other image URL (in `images` or `rooms.imagePath`).

export const generateUploadUrl = adminMutation({
	args: {},
	handler: async (ctx) => {
		return await ctx.storage.generateUploadUrl();
	}
});

/** A refused file is deleted only this long after its upload. */
const FRESH_UPLOAD_MS = 60 * 60_000;

/** What the store recorded about an upload, read before its bytes are: a file far too large is never opened. */
export const uploadedFile = internalQuery({
	args: { storageId: v.id('_storage') },
	returns: v.union(v.null(), v.object({ contentType: v.optional(v.string()), size: v.number(), at: v.number() })),
	handler: async (ctx, { storageId }) => {
		const file = await ctx.db.system.get(storageId);
		return file && { contentType: file.contentType, size: file.size, at: file._creationTime };
	}
});

/** Takes an upload only when its own bytes hold nothing but the picture: guests get this very file. */
export const saveUploadedImage = adminAction({
	args: { storageId: v.id('_storage'), kind: v.union(v.literal('photo'), v.literal('panorama')) },
	handler: async (ctx, args): Promise<{ url: string; storageId: Id<'_storage'> } | { error: string }> => {
		const file: { contentType?: string; size: number; at: number } | null = await ctx.runQuery(internal.catalog.adminProperties.uploadedFile, { storageId: args.storageId });
		if (!file) refuse('not_found', 'Upload not found');
		let problem = uploadProblem(args.kind, file.contentType, file.size);
		if (!problem) {
			const blob = await ctx.storage.get(args.storageId);
			if (!blob) refuse('not_found', 'Upload not found');
			const found = withoutHiddenData(new Uint8Array(await blob.arrayBuffer()));
			if (found?.type !== file.contentType) problem = 'Images must be JPEG, PNG or WebP';
			else if (found?.clean) problem = HIDDEN_DATA_PROBLEM;
		}
		if (problem) {
			// Only a new upload: an older file may be a picture guests see.
			if (file.at > Date.now() - FRESH_UPLOAD_MS) await ctx.storage.delete(args.storageId);
			return { error: problem };
		}
		const url = await ctx.storage.getUrl(args.storageId);
		if (!url) refuse('not_found', 'Upload not found');
		return { url, storageId: args.storageId };
	}
});

// 360 rooms. `properties.tourRoomIds` holds room slugs in tour order; hotspots point at room slugs.

export const createRoom = adminMutation({
	args: { propertyId: v.id('properties'), name: v.string(), slug: v.optional(v.string()), imagePath: v.string(), expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const history = configurationWriter(ctx, admin.email);
		const property = await getProperty(ctx, args.propertyId);
		const name = required(args.name, 'Room name');
		const imagePath = propertyImageUrl(required(args.imagePath, 'Panorama'));
		const rooms = await propertyRooms(ctx, property._id);
		if (rooms.length >= MAX_TOUR_ROOMS) refuse('refused', `A villa can have at most ${MAX_TOUR_ROOMS} rooms`);
		const taken = new Set(rooms.map((room) => room.slug));
		const slug = await pickSlug(args.slug, name, 'room', 'Room slug', async (s) => taken.has(s));
		const roomId = await history.insertRoom({ propertyId: property._id, slug, name, imagePath, hotspots: [] });
		await savePropertyEdit(ctx, property, { tourRoomIds: [...property.tourRoomIds.filter((id) => id !== slug), slug] }, admin.email, args.expectedRevision);
		return roomId;
	}
});

export const deleteRoom = adminMutation({
	args: { roomId: v.id('tourScenes'), expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const history = configurationWriter(ctx, admin.email);
		const room = await getRoom(ctx, args.roomId);
		const property = await getProperty(ctx, room.propertyId);
		const rooms = await propertyRooms(ctx, property._id);
		for (const other of rooms) {
			if (other._id === room._id) continue;
			const hotspots = other.hotspots.filter((hotspot) => hotspot.targetRoomSlug !== room.slug);
			if (hotspots.length !== other.hotspots.length) await history.patchRoom(other, { hotspots });
		}
		await savePropertyEdit(ctx, property, { tourRoomIds: property.tourRoomIds.filter((slug) => slug !== room.slug) }, admin.email, args.expectedRevision);
		await dropLighterCopies(ctx, room);
		await history.deleteRoom(room._id);
	}
});

/**
 * The lighter copies a staff browser made of the picture `of`. False when they are no longer wanted (the room
 * shows another picture, or has copies already): the new files are then removed. Never touches the original.
 */
export const setLighterCopies = adminMutation({
	args: {
		roomId: v.id('tourScenes'), of: v.string(), width: v.number(),
		at2048: v.optional(lighterCopyValidator), at4096: v.optional(lighterCopyValidator),
	},
	returns: v.boolean(),
	handler: async (ctx, { roomId, of, width, at2048, at4096 }) => {
		if (!Number.isSafeInteger(width) || width < 1) refuse('refused', 'The picture width is wrong.');
		const needed: number[] = lighterWidths(width);
		if (needed.includes(2048) !== !!at2048 || needed.includes(4096) !== !!at4096) refuse('refused', 'These copies do not fit the picture.');
		const room = await getRoom(ctx, roomId);
		const kept = [room.lighter?.at2048, room.lighter?.at4096].map((copy) => copy?.url);
		const copies = [at2048, at4096].filter((copy) => copy !== undefined && !kept.includes(copy.url));
		if (room.imagePath !== of || room.lighter?.of === of) {
			// Only files just uploaded are thrown away, never one that something else may use.
			for (const copy of copies) await requireFreshCopy(ctx, copy!, room.propertyId, room.imagePath);
			await deleteCopyFiles(ctx, copies);
			return false;
		}
		for (const copy of copies) await requireFreshCopy(ctx, copy!, room.propertyId, of);
		await ctx.db.patch(roomId, { lighter: { of, width, at2048, at4096 } });
		return true;
	},
});

/** `roomSlugs` must list every room of the villa once, in the new tour order. */
export const reorderRooms = adminMutation({
	args: { propertyId: v.id('properties'), roomSlugs: v.array(v.string()), expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const property = await getProperty(ctx, args.propertyId);
		const slugs = new Set((await propertyRooms(ctx, property._id)).map((room) => room.slug));
		const given = new Set(args.roomSlugs);
		if (given.size !== args.roomSlugs.length || given.size !== slugs.size || !args.roomSlugs.every((slug) => slugs.has(slug))) {
			refuse('refused', 'The room order is out of date. Reload and try again.');
		}
		await savePropertyEdit(ctx, property, { tourRoomIds: args.roomSlugs }, admin.email, args.expectedRevision);
	}
});

const translationText = v.object({ tagline: v.string(), description: v.string(), amenities: v.array(v.string()) });

/**
 * One language's villa copy. Empty fields are dropped, so guests see what they saw before. `expected` is what
 * the editor opened with: a colleague's newer text for this language is refused, not overwritten.
 */
export const setTranslation = adminMutation({
	args: {
		propertyId: v.id('properties'), locale: messageLanguage,
		tagline: v.string(), description: v.string(), amenities: v.array(v.string()), expected: translationText,
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		if (args.locale === MESSAGE_LANGUAGES[0]) refuse('refused', 'English is edited in the villa details.');
		const property = await getProperty(ctx, args.propertyId);
		const stored = property.translations ?? [];
		const isLocale = (entry: { locale: string }) => entry.locale.toLowerCase() === args.locale.toLowerCase();
		const current = stored.find(isLocale);
		const copy = (value: { tagline?: string; description?: string; amenities?: string[] } | undefined) => ({
			tagline: value?.tagline?.trim() ?? '',
			description: value?.description?.trim() ?? '',
			amenities: (value?.amenities ?? []).map((line) => line.trim()).filter(Boolean),
		});
		if (JSON.stringify(copy(current)) !== JSON.stringify(copy(args.expected))) staleRecord({ targetType: 'property', targetId: property._id });
		const next = copy(args);
		if (next.amenities.length > 100) refuse('refused', 'Amenities: at most 100 items');
		const entry = {
			locale: args.locale,
			...(next.tagline ? { tagline: next.tagline } : {}),
			...(next.description ? { description: next.description } : {}),
			...(next.amenities.length ? { amenities: next.amenities } : {}),
		};
		const written = Object.keys(entry).length > 1 ? [entry] : [];
		const translations = current
			? stored.flatMap((item) => (item === current ? written : [item]))
			: [...stored, ...written];
		await savePropertyEdit(ctx, property, { translations }, ctx.admin.email);
		return null;
	}
});

export const setHotspots = adminMutation({
	args: {
		roomId: v.id('tourScenes'),
		hotspots: v.array(
			v.object({ id: v.optional(v.string()), label: v.string(), targetRoomSlug: v.string(), position: v.array(v.number()) })
		),
		/** The arrows the editor opened with. When given, newer arrows are refused instead of replaced. */
		expected: v.optional(tourScenesFields.hotspots),
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const history = configurationWriter(ctx, admin.email);
		const room = await getRoom(ctx, args.roomId);
		if (args.expected && !sameHotspots(args.expected, room.hotspots)) staleRecord({ targetType: 'property', targetId: room.propertyId });
		if (args.hotspots.length > MAX_HOTSPOTS) refuse('refused', `A room can have at most ${MAX_HOTSPOTS} hotspots`);
		const rooms = await propertyRooms(ctx, room.propertyId);
		const targets = new Set(rooms.map((other) => other.slug));
		targets.delete(room.slug);
		const usedIds = new Set<string>();
		const hotspots = args.hotspots.map((hotspot) => {
			const label = required(hotspot.label, 'Hotspot label');
			if (!targets.has(hotspot.targetRoomSlug)) refuse('refused', `Hotspot "${label}" must point to another room of this villa`);
			if (hotspot.position.length !== 3) refuse('refused', `Hotspot "${label}" needs x, y and z`);
			const position = hotspot.position.map((value) => amount(value, `Hotspot "${label}" position`, { min: -1000, max: 1000 }));
			const base = hotspot.id?.trim() || `${room.slug}-to-${hotspot.targetRoomSlug}`;
			let id = base;
			for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
			usedIds.add(id);
			return { id, label, targetRoomSlug: hotspot.targetRoomSlug, position };
		});
		await history.patchRoom(room, { hotspots });
	}
});

/** Read the property's promise inside the mutation recording the guest's callback. */
export const callbackHours = internalQuery({
  args: { propertyId: v.optional(v.id('properties')), propertySlug: v.optional(v.string()) },
  handler: (ctx, args): Promise<number> => propertyStaffReplyHours(ctx, args),
});

/** Binds a channel account's configured resort only when that property exists and is active. */
export const activePropertyForAccount = internalQuery({
  args: { slug: v.string() },
  handler: (ctx, { slug }) => activePropertyRef(ctx, slug),
});
