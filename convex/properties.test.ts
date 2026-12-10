// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');

async function setup() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const { propertyId, roomId } = await t.run(async (ctx) => {
		const propertyId = await ctx.db.insert('properties', {
			slug: 'pool-villa', name: 'Pool Villa', tagline: 'Sea views', description: 'Villa', pricePerNight: 850000,
			currency: 'THB', maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 145, images: [], amenities: [],
			tourRoomIds: [], directDiscountPercent: 1000, status: 'active'
		});
		const roomId = await ctx.db.insert('tourScenes', { propertyId, slug: 'living', name: 'Living', imagePath: '/living.webp', hotspots: [] });
		return { propertyId, roomId };
	});
	return { t, admin, propertyId, roomId };
}

describe('admin property editing', () => {
	it('requires an admin for reads and writes', async () => {
		const { t, propertyId, roomId } = await setup();
		await expect(t.query(api.catalog.properties.adminList, {})).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.catalog.properties.update, { propertyId, name: 'X' })).rejects.toThrow('Not authenticated');
		const stranger = t.withIdentity({ emailVerified: true, email: 'other@example.com', tokenIdentifier: 'other' });
		await expect(stranger.mutation(api.catalog.properties.updateRoom, { roomId, name: 'X' })).rejects.toThrow('Not authorized');
	});

	it('updates property fields and excludes inactive villas from the public list', async () => {
		const { t, admin, propertyId } = await setup();
		await admin.mutation(api.catalog.properties.update, {
			propertyId, name: '  Tideglass Residence ', currency: 'usd', pricePerNight: 30000, directDiscountPercent: 1500,
			amenities: ['Pool', ' ', 'Wi-Fi'], images: ['https://images.unsplash.com/a.jpg', '/b.webp'], status: 'draft'
		});
		expect(await t.run((ctx) => ctx.db.get(propertyId))).toMatchObject({
			name: 'Tideglass Residence', currency: 'USD', pricePerNight: 30000, directDiscountPercent: 1500,
			amenities: ['Pool', 'Wi-Fi'], images: ['https://images.unsplash.com/a.jpg', '/b.webp'], status: 'draft', tagline: 'Sea views'
		});
		expect(await t.query(api.catalog.properties.list, {})).toHaveLength(0);
		expect(await admin.query(api.catalog.properties.adminList, {})).toHaveLength(1);
	});

	it('validates property input', async () => {
		const { admin, propertyId } = await setup();
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, name: ' ' })).rejects.toThrow('Name is required');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, pricePerNight: -100 })).rejects.toThrow('Price per night');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, directDiscountPercent: 10100 })).rejects.toThrow('between 0 and 100');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, maxGuests: 0 })).rejects.toThrow('Max guests');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, bedrooms: 1.5 })).rejects.toThrow('whole number');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, currency: 'baht' })).rejects.toThrow('3-letter');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, images: ['javascript:alert(1)'] })).rejects.toThrow('Images must be');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, images: ['//evil.com/x.jpg'] })).rejects.toThrow('Images must be');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, images: ['https://example.com/x.jpg'] })).rejects.toThrow('uploaded photo');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, images: ['https://evil.convex.cloud.example.com/x.jpg'] })).rejects.toThrow('uploaded photo');
		await expect(admin.mutation(api.catalog.properties.update, { propertyId, images: ['https://nested.demo.convex.cloud/x.jpg'] })).rejects.toThrow('uploaded photo');
		await admin.mutation(api.catalog.properties.update, { propertyId, images: ['https://demo.convex.cloud/x.jpg', 'https://qr-official.line.me/x.jpg'] });
	});

	it('updates rooms', async () => {
		const { t, admin, propertyId, roomId } = await setup();
		await admin.mutation(api.catalog.properties.updateRoom, { roomId, name: 'Living room', imagePath: '/new-living.webp' });
		expect(await t.query(api.catalog.properties.getTourRooms, { slug: 'pool-villa' })).toEqual([
			{ slug: 'living', name: 'Living room', imagePath: '/new-living.webp', hotspots: [] }
		]);
		await admin.mutation(api.catalog.properties.update, { propertyId, status: 'draft' });
		expect(await t.query(api.catalog.properties.getTourRooms, { slug: 'pool-villa' })).toBeNull();
		await expect(admin.mutation(api.catalog.properties.updateRoom, { roomId, name: '' })).rejects.toThrow('Room name is required');
	});

	it('returns tour rooms in tour order, then unlisted rooms by creation, with hotspots', async () => {
		const { t, propertyId } = await setup();
		const hotspot = { id: 'pool-to-living', position: [1, 2, 3], targetRoomSlug: 'living', label: 'Living' };
		await t.run(async (ctx) => {
			await ctx.db.insert('tourScenes', { propertyId, slug: 'pool', name: 'Pool', imagePath: '/pool.webp', hotspots: [hotspot] });
			await ctx.db.insert('tourScenes', { propertyId, slug: 'bedroom', name: 'Bedroom', imagePath: '/bed.webp', hotspots: [] });
			await ctx.db.insert('tourScenes', { propertyId, slug: 'terrace', name: 'Terrace', imagePath: '/terrace.webp', hotspots: [] });
			await ctx.db.patch(propertyId, { tourRoomIds: ['pool', 'living'] });
		});
		const rooms = await t.query(api.catalog.properties.getTourRooms, { slug: 'pool-villa' });
		expect(rooms?.map((room) => room.slug)).toEqual(['pool', 'living', 'bedroom', 'terrace']);
		expect(rooms?.[0].hotspots).toEqual([hotspot]);
	});



	it('edits a full 50-room tour of large scenes cheaply and refuses a 51st room', async () => {
		const { t, admin, propertyId } = await setup();
		await t.run(async ctx => {
			const largeName = 'Scene '.repeat(125_000);
			for (let i = 1; i < 50; i++) {
				await ctx.db.insert('tourScenes', {
					propertyId, slug: `room-${i}`, name: i <= 3 ? largeName : `Room ${i}`,
					imagePath: '/room.webp', hotspots: []
				});
			}
		});
		const getTour = () => t.query(api.catalog.properties.getTourRooms, { slug: 'pool-villa' });
		const getEditor = () => admin.query(api.catalog.adminProperties.get, { propertyId });
		expect(await getTour()).toHaveLength(50);
		expect((await getEditor())?.rooms).toHaveLength(50);
		const reads = await admin.run(async ctx => {
			const before = await ctx.meta.getTransactionMetrics();
			const living = await ctx.db.query('tourScenes').withIndex('by_property', q => q.eq('propertyId', propertyId)).first();
			await ctx.runMutation(api.catalog.properties.updateRoom, { roomId: living!._id, name: 'Living room' });
			const after = await ctx.meta.getTransactionMetrics();
			return after.documentsRead.used - before.documentsRead.used;
		});
		expect(reads).toBeLessThan(10);
		await expect(admin.mutation(api.catalog.adminProperties.createRoom, { propertyId, name: 'New room', imagePath: '/new.webp' })).rejects.toThrow('at most 50 rooms');
	});




});

describe('property media publication', () => {
  it('appends concurrent gallery batches once, preserving the live cover and revision', async () => {
    const { t, admin, propertyId } = await setup();
    await admin.mutation(api.catalog.properties.update, { propertyId, images: ['/cover.jpg'] });
    const append = (url: string) => admin.mutation(api.catalog.properties.appendUploadedPhotos, { propertyId, urls: [url] });
    const first = '/a.webp';
    const second = '/b.webp';
    await Promise.all([append(first), append(second)]);
    await append(first);
    const property = await t.run(ctx => ctx.db.get(propertyId));
    expect(property?.images[0]).toBe('/cover.jpg');
    expect(property?.images.slice(1).sort()).toEqual([first, second]);
    expect(property?.revision).toBe(3);
    await expect(append('https://pub-faeea5112d2449d39cd91d93aa4c0603.r2.dev/a.webp')).rejects.toThrow('Images must be');
  });

  it('does not resurrect a removed R2 photo when an append acknowledgement is lost', async () => {
    const { t, admin, propertyId } = await setup();
    const url = await t.run(async ctx => {
      const receipt = await ctx.db.insert('propertyMediaUploads', {
        owner: 'admin', propertyId, kind: 'photo', contentType: 'image/png', size: 32, expiresAt: Date.now() + 300000,
      });
      const value = `https://media.helpgueststay.com/properties/${propertyId}/photo/${receipt}.png`;
      await ctx.db.patch(receipt, { url: value, etag: 'one' });
      return value;
    });
    const append = () => admin.mutation(api.catalog.properties.appendUploadedPhotos, { propertyId, urls: [url] });
    await append();
    await admin.mutation(api.catalog.properties.update, { propertyId, images: [] });
    await append();
    expect((await t.run(ctx => ctx.db.get(propertyId)))?.images).toEqual([]);
  });

  it('binds a receipt to its owner, allows one validated version, and finishes across rollback', async () => {
    const { t, propertyId } = await setup();
    const receipts = internal.catalog.propertyMedia;
    vi.stubEnv('R2_PROPERTY_UPLOADS', '1');
    try {
      const args = { propertyId, kind: 'photo' as const, contentType: 'image/png', size: 8 * 1024 * 1024, owner: 'first' };
      await expect(t.mutation(receipts.issue, { ...args, size: args.size + 1 })).rejects.toThrow('8 MB');
      const { _id: receiptId } = await t.mutation(receipts.issue, args);
      const owned = { receiptId, owner: args.owner };
      await expect(t.query(receipts.read, { receiptId, owner: 'second' })).rejects.toThrow('unavailable');
      await t.mutation(receipts.pin, { ...owned, etag: 'one' });
      await expect(t.mutation(receipts.pin, { ...owned, etag: 'two' })).rejects.toThrow('changed');
      vi.stubEnv('R2_PROPERTY_UPLOADS', '0');
      await expect(t.mutation(receipts.issue, args)).rejects.toThrow('disabled');
      const url = 'https://media.helpgueststay.com/a.png';
      for (let i = 0; i < 2; i++) expect(await t.mutation(receipts.complete, { ...owned, etag: 'one', url })).toBe(url);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
