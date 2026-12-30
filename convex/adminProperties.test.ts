import { asTestOwner } from './testing/staff.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import { describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { slugify } from './shared/slug';

const modules = import.meta.glob('./**/*.ts');

async function setup() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const stranger = t.withIdentity({ emailVerified: true, email: 'guest@example.com', tokenIdentifier: 'guest' });
	return { t, admin, stranger };
}

async function insertBooking(t: Awaited<ReturnType<typeof setup>>['t'], propertyId: Id<'properties'>) {
	await t.run(async (ctx) => {
		await insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Guest', guestPhone: '123', checkIn: '2026-10-01', checkOut: '2026-10-03', guests: 1,
			nights: 2, subtotal: 20000, discountAmount: 0, total: 20000, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0
		});
	});
}

describe('slugify', () => {
	it('makes URL-safe slugs', () => {
		expect(slugify('  Tideglass Pool Résidence! ')).toBe('tideglass-pool-residence');
		expect(slugify('บ้านริมทะเล')).toBe('');
	});
});

describe('villa create, slug and delete', () => {
	it('requires an admin', async () => {
		const { t, stranger } = await setup();
		await expect(t.mutation(api.catalog.adminProperties.create, { name: 'Villa' })).rejects.toThrow('Not authenticated');
		await expect(stranger.mutation(api.catalog.adminProperties.create, { name: 'Villa' })).rejects.toThrow('Not authorized');
	});

	it('creates drafts with unique auto slugs and validates manual slugs', async () => {
		const { t, admin } = await setup();
		const first = await admin.mutation(api.catalog.adminProperties.create, { name: 'Sea Breeze Villa' });
		const second = await admin.mutation(api.catalog.adminProperties.create, { name: 'Sea breeze villa' });
		const thai = await admin.mutation(api.catalog.adminProperties.create, { name: 'บ้านริมทะเล' });
		const docs = await t.run(async (ctx) => Promise.all([first, second, thai].map((id) => ctx.db.get(id))));
		expect(docs.map((doc) => doc?.slug)).toEqual(['sea-breeze-villa', 'sea-breeze-villa-2', 'villa']);
		expect(docs[0]).toMatchObject({ status: 'draft', pricePerNight: 0, currency: 'THB', images: [], tourRoomIds: [] });
		expect(await t.query(api.catalog.properties.list, {})).toHaveLength(0);

		await expect(admin.mutation(api.catalog.adminProperties.create, { name: 'X', slug: 'sea-breeze-villa' })).rejects.toThrow('already used');
		await expect(admin.mutation(api.catalog.adminProperties.create, { name: 'X', slug: 'Bad Slug!' })).rejects.toThrow('lowercase');
		await expect(admin.mutation(api.catalog.adminProperties.create, { name: ' ' })).rejects.toThrow('Name is required');
		const manual = await admin.mutation(api.catalog.adminProperties.create, { name: 'X', slug: 'my-villa' });
		expect((await t.run((ctx) => ctx.db.get(manual)))?.slug).toBe('my-villa');
		expect(await admin.query(api.catalog.adminProperties.get, { propertyId: 'not-an-id' })).toBeNull();
	});

	it('changes the slug until the villa has bookings', async () => {
		const { t, admin } = await setup();
		const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Villa One' });
		const other = await admin.mutation(api.catalog.adminProperties.create, { name: 'Villa Two' });
		expect(await admin.mutation(api.catalog.adminProperties.setSlug, { propertyId, slug: 'first-villa' })).toBe('first-villa');
		await expect(admin.mutation(api.catalog.adminProperties.setSlug, { propertyId: other, slug: 'first-villa' })).rejects.toThrow('already used');
		expect((await admin.query(api.catalog.adminProperties.get, { propertyId }))?.slugLocked).toBe(false);

		await insertBooking(t, propertyId);
		expect((await admin.query(api.catalog.adminProperties.get, { propertyId }))?.slugLocked).toBe(true);
		await expect(admin.mutation(api.catalog.adminProperties.setSlug, { propertyId, slug: 'renamed' })).rejects.toThrow('locked');
		expect((await t.run((ctx) => ctx.db.get(propertyId)))?.slug).toBe('first-villa');
	});

	it('publishes only a villa with a price and a photo, whichever way it is published', async () => {
		const { t, admin } = await setup();
		const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Villa' });
		const publish = () => admin.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: 'active' });
		await admin.mutation(api.catalog.properties.update, { propertyId, pricePerNight: 500000 });
		await expect(publish()).rejects.toThrow('photo');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, status: 'active' })).rejects.toThrow('photo');
		expect((await t.run((ctx) => ctx.db.get(propertyId)))?.status).toBe('draft');
		await admin.mutation(api.catalog.properties.update, { propertyId, images: ['/villa.webp'] });
		await publish();
		expect((await t.run((ctx) => ctx.db.get(propertyId)))?.status).toBe('active');
	});

	it('leaves a villa that is already live alone when it has no photo', async () => {
		const { t, admin } = await setup();
		const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Villa' });
		await t.run((ctx) => ctx.db.patch(propertyId, { status: 'active', pricePerNight: 500000 }));
		await admin.mutation(api.catalog.properties.update, { propertyId, tagline: 'By the sea', status: 'active' });
		await admin.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: 'active' });
		expect((await t.run((ctx) => ctx.db.get(propertyId)))?.status).toBe('active');
	});

	it('saves one language at a time and refuses to overwrite a colleague', async () => {
		const { t, admin } = await setup();
		const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Villa' });
		const blank = { tagline: '', description: '', amenities: [] as string[] };
		const save = (locale: 'th' | 'ja', tagline: string, expected = blank) =>
			admin.mutation(api.catalog.adminProperties.setTranslation, { propertyId, locale, ...blank, tagline, expected });
		await save('th', 'ริมทะเล');
		await save('ja', '海辺');
		await expect(save('th', 'อื่น')).rejects.toThrow('STALE_ADJUSTMENT_REVISION');
		expect((await t.run((ctx) => ctx.db.get(propertyId)))?.translations).toEqual([
			{ locale: 'th', tagline: 'ริมทะเล' }, { locale: 'ja', tagline: '海辺' },
		]);
		await save('th', '', { ...blank, tagline: 'ริมทะเล' });
		expect((await t.run((ctx) => ctx.db.get(propertyId)))?.translations).toEqual([{ locale: 'ja', tagline: '海辺' }]);
	});

	it('refuses to replace hotspots that changed since the editor opened', async () => {
		const { t, admin } = await setup();
		const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Villa' });
		await admin.mutation(api.catalog.adminProperties.createRoom, { propertyId, name: 'Living', imagePath: '/living.webp' });
		await admin.mutation(api.catalog.adminProperties.createRoom, { propertyId, name: 'Pool', imagePath: '/pool.webp' });
		const living = () => t.run(async (ctx) => (await ctx.db.query('tourScenes').collect()).find((room) => room.slug === 'living')!);
		const roomId = (await living())._id;
		const arrow = (label: string) => ({ label, targetRoomSlug: 'pool', position: [0, 0, -4] });
		await admin.mutation(api.catalog.adminProperties.setHotspots, { roomId, hotspots: [arrow('Theirs')], expected: [] });
		await expect(admin.mutation(api.catalog.adminProperties.setHotspots, { roomId, hotspots: [arrow('Mine')], expected: [] }))
			.rejects.toThrow('STALE_ADJUSTMENT_REVISION');
		const stored = (await living()).hotspots;
		expect(stored.map((hotspot) => hotspot.label)).toEqual(['Theirs']);
		await admin.mutation(api.catalog.adminProperties.setHotspots, { roomId, hotspots: [arrow('Mine')], expected: stored });
		expect((await living()).hotspots.map((hotspot) => hotspot.label)).toEqual(['Mine']);
	});

	it('publishes only priced villas and archives or restores them', async () => {
		const { t, admin } = await setup();
		const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Villa' });
		await expect(admin.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: 'active' })).rejects.toThrow('price');
		await admin.mutation(api.catalog.properties.update, { propertyId, pricePerNight: 500000, images: ['/villa.webp'] });
		await admin.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: 'active' });
		expect(await t.query(api.catalog.properties.list, {})).toHaveLength(1);
		await admin.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: 'archived' });
		expect(await t.query(api.catalog.properties.list, {})).toHaveLength(0);
	});

	it('deletes only unused drafts and cascades their content', async () => {
		const { t, admin } = await setup();
		const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Villa' });
		await admin.mutation(api.catalog.adminProperties.createRoom, { propertyId, name: 'Living', imagePath: '/living.webp' });
		await admin.mutation(api.catalog.properties.upsertOtaRate, { propertyId, platform: 'agoda', nightlyRate: 900000 });

		await admin.mutation(api.catalog.properties.update, { propertyId, pricePerNight: 10000, images: ['/villa.webp'] });
		await admin.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: 'active' });
		await expect(admin.mutation(api.catalog.adminProperties.deleteDraft, { propertyId })).rejects.toThrow('Only draft');
		await admin.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: 'draft' });
		expect((await admin.query(api.catalog.adminProperties.get, { propertyId }))?.deleteBlocker).toBeNull();

		await admin.mutation(api.catalog.adminProperties.deleteDraft, { propertyId });
		const leftovers = await t.run(async (ctx) => ({
			property: await ctx.db.get(propertyId),
			rooms: await ctx.db.query('tourScenes').collect(),
			otaRates: await ctx.db.query('otaRates').collect()
		}));
		expect(leftovers).toEqual({ property: null, rooms: [], otaRates: [] });
	});

	it('refuses to delete drafts with bookings, calendar entries or chats', async () => {
		const { t, admin } = await setup();
		const booked = await admin.mutation(api.catalog.adminProperties.create, { name: 'Booked' });
		await insertBooking(t, booked);
		await expect(admin.mutation(api.catalog.adminProperties.deleteDraft, { propertyId: booked })).rejects.toThrow('bookings');

		const blocked = await admin.mutation(api.catalog.adminProperties.create, { name: 'Blocked' });
		await t.run(async (ctx) => {
			await ctx.db.insert('availability', { propertyId: blocked, date: '2026-10-01', status: 'blocked', source: 'manual' });
		});
		await expect(admin.mutation(api.catalog.adminProperties.deleteDraft, { propertyId: blocked })).rejects.toThrow('calendar');

		const chatted = await admin.mutation(api.catalog.adminProperties.create, { name: 'Chatted' });
		await t.run(async (ctx) => {
			await ctx.db.insert('conversations', { propertyId: chatted, channel: 'web', createdAt: 0 });
		});
		await expect(admin.mutation(api.catalog.adminProperties.deleteDraft, { propertyId: chatted })).rejects.toThrow('chatted');
		expect(await t.run((ctx) => ctx.db.get(chatted))).not.toBeNull();
	});

	it('refuses draft deletion when a child table exceeds its deletion batch', async () => {
		const { t, admin } = await setup();
		const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Many Rooms' });
		await t.run(async ctx => {
			for (let i = 0; i < 501; i++) await ctx.db.insert('tourScenes', { propertyId, slug: `room-${i}`, name: `Room ${i}`, imagePath: '/room.webp', hotspots: [] });
		});
		await expect(admin.mutation(api.catalog.adminProperties.deleteDraft, { propertyId })).rejects.toThrow('more than 500 child records');
		expect(await t.run(ctx => ctx.db.get(propertyId))).not.toBeNull();
		expect((await t.run(ctx => ctx.db.query('tourScenes').withIndex('by_property', q => q.eq('propertyId', propertyId)).collect())).length).toBe(501);
	});
});

describe('image uploads', () => {
	/** The smallest whole pictures: 16 × 8 pixels. A JPEG may carry an Exif block that points to a place. */
	const JPEG = [0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 8, 0, 16, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9];
	const PLACE = [0xff, 0xe1, 0, 34, ...[...'Exif\0\0'].map((c) => c.charCodeAt(0)), 0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x25, 0x88, 4, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0];
	const WEBP = [...'RIFF'].map((c) => c.charCodeAt(0)).concat([18, 0, 0, 0], [...'WEBPVP8L'].map((c) => c.charCodeAt(0)), [5, 0, 0, 0, 0x2f, 15, 0xc0, 1, 0, 0]);

	async function storeFile(t: Awaited<ReturnType<typeof setup>>['t'], contentType: string, size: number, bytes = contentType === 'image/webp' ? WEBP : JPEG) {
		return await t.run(async (ctx) => {
			const storageId = await ctx.storage.store(new Blob([new Uint8Array(bytes)]));
			// convex-test doesn't record these; patch them to stand in for a real upload.
			const patchStorage = ctx.db.patch as unknown as (id: typeof storageId, fields: { contentType: string; size: number }) => Promise<void>;
			await patchStorage(storageId, { contentType, size });
			return storageId;
		});
	}

	it('requires an admin for upload URLs and saving uploads', async () => {
		const { t, admin, stranger } = await setup();
		await expect(t.mutation(api.catalog.adminProperties.generateUploadUrl, {})).rejects.toThrow('Not authenticated');
		await expect(stranger.mutation(api.catalog.adminProperties.generateUploadUrl, {})).rejects.toThrow('Not authorized');
		expect(await admin.mutation(api.catalog.adminProperties.generateUploadUrl, {})).toMatch(/^https:\/\//);
		const storageId = await storeFile(t, 'image/webp', 1000);
		await expect(stranger.action(api.catalog.adminProperties.saveUploadedImage, { storageId, kind: 'photo' })).rejects.toThrow('Not authorized');
	});

	it('returns a URL for valid images and deletes rejected ones', async () => {
		const { t, admin } = await setup();
		const good = await storeFile(t, 'image/jpeg', 7 * 1024 * 1024);
		const result = await admin.action(api.catalog.adminProperties.saveUploadedImage, { storageId: good, kind: 'photo' });
		expect(result).toEqual({ url: expect.stringMatching(/^https:\/\/.+\.convex\.cloud\//), storageId: good });

		const pdf = await storeFile(t, 'application/pdf', 1000);
		expect(await admin.action(api.catalog.adminProperties.saveUploadedImage, { storageId: pdf, kind: 'photo' })).toEqual({
			error: 'Images must be JPEG, PNG or WebP'
		});
		const bigPhoto = await storeFile(t, 'image/png', 9 * 1024 * 1024);
		expect(await admin.action(api.catalog.adminProperties.saveUploadedImage, { storageId: bigPhoto, kind: 'photo' })).toEqual({
			error: 'Photos must be 8 MB or smaller'
		});
		const panorama = await storeFile(t, 'image/webp', 11 * 1024 * 1024);
		expect(await admin.action(api.catalog.adminProperties.saveUploadedImage, { storageId: panorama, kind: 'panorama' })).toHaveProperty('url');
		const bigPanorama = await storeFile(t, 'image/webp', 13 * 1024 * 1024);
		expect(await admin.action(api.catalog.adminProperties.saveUploadedImage, { storageId: bigPanorama, kind: 'panorama' })).toEqual({
			error: 'Panoramas must be 12 MB or smaller'
		});
		const remaining = await t.run(async (ctx) =>
			Promise.all([pdf, bigPhoto, bigPanorama, good].map(async (id) => (await ctx.db.system.get(id)) !== null))
		);
		expect(remaining).toEqual([false, false, false, true]);
	});

	it.each(['photo', 'panorama'] as const)('takes no %s that still says where it was taken, or is not what it says', async (kind) => {
		const { t, admin } = await setup();
		const placed = await storeFile(t, 'image/jpeg', 1000, [...JPEG.slice(0, 2), ...PLACE, ...JPEG.slice(2)]);
		const disguised = await storeFile(t, 'image/png', 1000);
		const save = (storageId: typeof placed) => admin.action(api.catalog.adminProperties.saveUploadedImage, { storageId, kind });
		expect(await save(placed)).toEqual({ error: expect.stringContaining('where or when it was taken') });
		expect(await save(disguised)).toEqual({ error: 'Images must be JPEG, PNG or WebP' });
		expect(await t.run((ctx) => Promise.all([placed, disguised].map((id) => ctx.db.system.get(id))))).toEqual([null, null]);
	});

	it('refuses an older file without deleting it: guests may be looking at it', async () => {
		const { t, admin } = await setup();
		const older = await storeFile(t, 'image/jpeg', 1000, [...JPEG.slice(0, 2), ...PLACE, ...JPEG.slice(2)]);
		vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60 * 60_000 });
		try {
			expect(await admin.action(api.catalog.adminProperties.saveUploadedImage, { storageId: older, kind: 'photo' })).toHaveProperty('error');
			expect(await t.run((ctx) => ctx.db.system.get(older))).not.toBeNull();
		} finally { vi.useRealTimers(); }
	});
});

describe('360 rooms', () => {
	async function villaWithRooms() {
		const env = await setup();
		const propertyId = await env.admin.mutation(api.catalog.adminProperties.create, { name: 'Villa' });
		const add = (name: string, slug?: string) =>
			env.admin.mutation(api.catalog.adminProperties.createRoom, { propertyId, name, slug, imagePath: 'https://images.unsplash.com/pano.webp' });
		const living = await add('Living Room');
		const pool = await add('Pool');
		const bedroom = await add('Bedroom');
		return { ...env, propertyId, living, pool, bedroom };
	}

	it('adds rooms with unique slugs and appends them to the tour', async () => {
		const { t, admin, propertyId } = await villaWithRooms();
		await expect(
			admin.mutation(api.catalog.adminProperties.createRoom, { propertyId, name: 'X', slug: 'pool', imagePath: '/x.webp' })
		).rejects.toThrow('already used');
		await admin.mutation(api.catalog.adminProperties.createRoom, { propertyId, name: 'Pool', imagePath: '/x.webp' });
		await expect(
			admin.mutation(api.catalog.adminProperties.createRoom, { propertyId, name: 'X', imagePath: 'javascript:alert(1)' })
		).rejects.toThrow('Images must be');
		await expect(
			admin.mutation(api.catalog.adminProperties.createRoom, { propertyId, name: 'X', imagePath: 'https://example.com/pano.webp' })
		).rejects.toThrow('uploaded photo');
		expect(await t.run((ctx) => ctx.db.get(propertyId))).toMatchObject({
			tourRoomIds: ['living-room', 'pool', 'bedroom', 'pool-2']
		});

		// Room slugs only need to be unique within a villa.
		const other = await admin.mutation(api.catalog.adminProperties.create, { name: 'Other' });
		await admin.mutation(api.catalog.adminProperties.createRoom, { propertyId: other, name: 'Pool', imagePath: '/x.webp' });
		expect((await admin.query(api.catalog.adminProperties.get, { propertyId: other }))?.rooms).toMatchObject([{ slug: 'pool' }]);
	});

	it('reorders rooms and rejects stale orders', async () => {
		const { admin, propertyId } = await villaWithRooms();
		await admin.mutation(api.catalog.adminProperties.reorderRooms, { propertyId, roomSlugs: ['pool', 'bedroom', 'living-room'] });
		const data = await admin.query(api.catalog.adminProperties.get, { propertyId });
		expect(data?.rooms.map((room) => room.slug)).toEqual(['pool', 'bedroom', 'living-room']);
		await expect(admin.mutation(api.catalog.adminProperties.reorderRooms, { propertyId, roomSlugs: ['pool', 'bedroom'] })).rejects.toThrow('out of date');
		await expect(
			admin.mutation(api.catalog.adminProperties.reorderRooms, { propertyId, roomSlugs: ['pool', 'pool', 'bedroom'] })
		).rejects.toThrow('out of date');
	});

	it('saves validated hotspots', async () => {
		const { t, admin, living } = await villaWithRooms();
		await admin.mutation(api.catalog.adminProperties.setHotspots, {
			roomId: living,
			hotspots: [
				{ label: ' Pool ', targetRoomSlug: 'pool', position: [300, -30, -200] },
				{ label: 'Pool again', targetRoomSlug: 'pool', position: [1, 2, 3] }
			]
		});
		expect((await t.run((ctx) => ctx.db.get(living)))?.hotspots).toEqual([
			{ id: 'living-room-to-pool', label: 'Pool', targetRoomSlug: 'pool', position: [300, -30, -200] },
			{ id: 'living-room-to-pool-2', label: 'Pool again', targetRoomSlug: 'pool', position: [1, 2, 3] }
		]);
		const save = (hotspot: { label: string; targetRoomSlug: string; position: number[] }) =>
			admin.mutation(api.catalog.adminProperties.setHotspots, { roomId: living, hotspots: [hotspot] });
		await expect(save({ label: 'Self', targetRoomSlug: 'living-room', position: [0, 0, 0] })).rejects.toThrow('another room');
		await expect(save({ label: 'Gone', targetRoomSlug: 'garage', position: [0, 0, 0] })).rejects.toThrow('another room');
		await expect(save({ label: 'Flat', targetRoomSlug: 'pool', position: [0, 0] })).rejects.toThrow('x, y and z');
		await expect(save({ label: 'Far', targetRoomSlug: 'pool', position: [0, 0, 5000] })).rejects.toThrow('position');
		await expect(save({ label: ' ', targetRoomSlug: 'pool', position: [0, 0, 0] })).rejects.toThrow('label is required');
	});

	it('deletes a room and cleans hotspots and the tour order', async () => {
		const { t, admin, propertyId, living, pool, bedroom } = await villaWithRooms();
		await admin.mutation(api.catalog.adminProperties.setHotspots, {
			roomId: living,
			hotspots: [
				{ label: 'Pool', targetRoomSlug: 'pool', position: [1, 0, 0] },
				{ label: 'Bedroom', targetRoomSlug: 'bedroom', position: [0, 0, 1] }
			]
		});
		await admin.mutation(api.catalog.adminProperties.setHotspots, {
			roomId: bedroom,
			hotspots: [{ label: 'Pool', targetRoomSlug: 'pool', position: [1, 0, 0] }]
		});
		await admin.mutation(api.catalog.adminProperties.deleteRoom, { roomId: pool });

		const state = await t.run(async (ctx) => ({
			pool: await ctx.db.get(pool),
			living: await ctx.db.get(living),
			bedroom: await ctx.db.get(bedroom),
			property: await ctx.db.get(propertyId)
		}));
		expect(state.pool).toBeNull();
		expect(state.living?.hotspots.map((hotspot) => hotspot.targetRoomSlug)).toEqual(['bedroom']);
		expect(state.bedroom?.hotspots).toEqual([]);
		expect(state.property).toMatchObject({ tourRoomIds: ['living-room', 'bedroom'] });
	});

	it('duplicates a villa as a draft with photos, rooms, hotspots and OTA rates', async () => {
		const { t, admin, stranger, propertyId, living } = await villaWithRooms();
		await admin.mutation(api.catalog.adminProperties.setHotspots, {
			roomId: living,
			hotspots: [{ label: 'Pool', targetRoomSlug: 'pool', position: [1, 2, 3] }]
		});
		await t.run(async (ctx) => {
			await ctx.db.patch(propertyId, {
				pricePerNight: 900000,
				images: ['https://images.unsplash.com/a.webp'],
				status: 'active',
				icalExportToken: 'secret'
			});
			await ctx.db.insert('otaRates', { propertyId, platform: 'agoda', nightlyRate: 990000, updatedAt: 0 });
		});
		await insertBooking(t, propertyId);

		const copyId = await admin.mutation(api.catalog.adminProperties.duplicate, { propertyId });
		const copy = await admin.query(api.catalog.adminProperties.get, { propertyId: copyId });
		expect(copy?.property).toMatchObject({
			name: 'Villa (copy)',
			slug: 'villa-copy',
			status: 'draft',
			pricePerNight: 900000,
			images: ['https://images.unsplash.com/a.webp'],
			tourRoomIds: ['living-room', 'pool', 'bedroom']
		});
		expect(copy?.property.icalExportToken).toBeUndefined();
		expect(copy?.slugLocked).toBe(false);
		expect(copy?.rooms.map((room) => room.slug)).toEqual(['living-room', 'pool', 'bedroom']);
		const copiedLiving = copy?.rooms.find((room) => room.slug === 'living-room');
		expect(copiedLiving?._id).not.toBe(living);
		expect(copiedLiving?.hotspots).toEqual([{ id: 'living-room-to-pool', label: 'Pool', targetRoomSlug: 'pool', position: [1, 2, 3] }]);
		const rates = await t.run(ctx => ctx.db.query('otaRates').withIndex('by_property_platform', (q) => q.eq('propertyId', copyId)).collect());
		expect(rates).toEqual([expect.objectContaining({ platform: 'agoda', nightlyRate: 990000 })]);

		expect((await admin.query(api.catalog.adminProperties.get, { propertyId: await admin.mutation(api.catalog.adminProperties.duplicate, { propertyId }) }))?.property.slug).toBe('villa-copy-2');
		await expect(stranger.mutation(api.catalog.adminProperties.duplicate, { propertyId })).rejects.toThrow('Not authorized');
	});

	it('requires an admin for room changes', async () => {
		const { stranger, propertyId, living } = await villaWithRooms();
		await expect(stranger.mutation(api.catalog.adminProperties.deleteRoom, { roomId: living })).rejects.toThrow('Not authorized');
		await expect(
			stranger.mutation(api.catalog.adminProperties.createRoom, { propertyId, name: 'X', imagePath: '/x.webp' })
		).rejects.toThrow('Not authorized');
		await expect(stranger.mutation(api.catalog.adminProperties.reorderRooms, { propertyId, roomSlugs: [] })).rejects.toThrow('Not authorized');
		await expect(stranger.mutation(api.catalog.adminProperties.setHotspots, { roomId: living, hotspots: [] })).rejects.toThrow('Not authorized');
	});
});

it('keeps the saved nightly range after an invalid edit and clears it when Fixed is saved', async () => {
	const { admin } = await setup();
	const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Range villa' });
	const rangedPrice = { minimum: 90000, maximum: 120000, deposit: 30000, conditions: 'Extra guests' };
	const read = () => admin.query(api.catalog.adminProperties.get, { propertyId });
	await admin.mutation(api.catalog.properties.update, { propertyId, rangedPrice });
	expect((await read())?.property).toMatchObject({ pricePerNight: 90000, rangedPrice });
	await expect(admin.mutation(api.catalog.properties.update, {
		propertyId, rangedPrice: { ...rangedPrice, maximum: 90000 },
	})).rejects.toThrow('maximum above the minimum');
	expect((await read())?.property).toMatchObject({ pricePerNight: 90000, rangedPrice });
	await admin.mutation(api.catalog.properties.update, { propertyId, rangedPrice: null, pricePerNight: 0 });
	const fixed = (await read())?.property;
	expect(fixed?.pricePerNight).toBe(0);
	expect(fixed?.rangedPrice).toBeUndefined();
});
