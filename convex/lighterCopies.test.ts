// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';

const sent = vi.hoisted(() => [] as { Bucket: string; Key: string }[]);
vi.mock('@aws-sdk/client-s3', async (original) => ({
	...await original<typeof import('@aws-sdk/client-s3')>(),
	S3Client: class { async send(command: { input: { Bucket: string; Key: string } }) { sent.push(command.input); } destroy() {} },
}));

const modules = import.meta.glob('./**/*.ts');
const MEDIA = 'https://media.helpgueststay.com';
let made = 0;

async function setup() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const picture = async () => t.run(async (ctx) => {
		// Its own bytes, so its own address.
		const storageId = await ctx.storage.store(new Blob([`picture ${++made}`]));
		// convex-test doesn't record these; patch them to stand in for a real upload.
		const patch = ctx.db.patch as unknown as (id: Id<'_storage'>, fields: object) => Promise<void>;
		await patch(storageId, { contentType: 'image/webp', size: 1000 });
		return { url: (await ctx.storage.getUrl(storageId))!, storageId };
	});
	const original = await picture();
	const { propertyId, roomId } = await t.run(async (ctx) => {
		const propertyId = await ctx.db.insert('properties', {
			slug: 'pool-villa', name: 'Pool Villa', tagline: 'Sea views', description: 'Villa', pricePerNight: 850000,
			currency: 'THB', maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 145, images: [], amenities: [],
			tourRoomIds: ['living'], directDiscountPercent: 1000, status: 'active',
		});
		const roomId = await ctx.db.insert('tourScenes', { propertyId, slug: 'living', name: 'Living', imagePath: original.url, hotspots: [] });
		return { propertyId, roomId };
	});
	const exists = (copy: { storageId: Id<'_storage'> }) => t.run(async (ctx) => (await ctx.db.system.get(copy.storageId)) !== null);
	const room = () => t.run((ctx) => ctx.db.get(roomId));
	const publicRoom = async () => (await t.query(api.catalog.properties.getTourRooms, { slug: 'pool-villa' }))![0];
	return { t, admin, propertyId, roomId, original, picture, exists, room, publicRoom };
}

afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); sent.length = 0; });

describe('lighter copies of a 360 picture', () => {
	it('saves copies beside the original and hands guests only their addresses', async () => {
		const { admin, roomId, original, picture, publicRoom, room } = await setup();
		const [big, small] = [await picture(), await picture()];
		expect(await admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of: original.url, width: 8192, at4096: big, at2048: small })).toBe(true);
		expect((await room())!.imagePath).toBe(original.url);
		expect(await publicRoom()).toEqual({ slug: 'living', name: 'Living', imagePath: original.url, hotspots: [], lighter: { width: 8192, at4096: big.url, at2048: small.url } });
	});

	it('records that a small picture needs no copies', async () => {
		const { admin, roomId, original, publicRoom } = await setup();
		expect(await admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of: original.url, width: 2048 })).toBe(true);
		expect((await publicRoom()).lighter).toEqual({ width: 2048 });
	});

	it('asks for exactly the copies the width needs', async () => {
		const { admin, roomId, original, picture } = await setup();
		const save = (args: object) => admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of: original.url, width: 8192, ...args });
		await expect(save({ at2048: await picture() })).rejects.toThrow('copies');
		await expect(save({ width: 4096, at4096: await picture(), at2048: await picture() })).rejects.toThrow('copies');
		await expect(save({ width: 1000.5 })).rejects.toThrow('width');
	});

	it('takes only pictures uploaded just now, never the original or an older file', async () => {
		vi.useFakeTimers({ now: Date.parse('2026-12-30T00:00:00Z'), toFake: ['Date'] });
		const { admin, roomId, original, picture, exists } = await setup();
		const old = await picture();
		vi.setSystemTime(Date.parse('2026-12-30T02:00:00Z'));
		const save = (at2048: object) => admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of: original.url, width: 4096, at2048: at2048 as never });
		await expect(save(old)).rejects.toThrow('upload');
		await expect(save(original)).rejects.toThrow('upload');
		await expect(save({ ...(await picture()), url: old.url })).rejects.toThrow('upload');
		await expect(save({ url: `${MEDIA}/properties/x/panorama/y.webp` })).rejects.toThrow('upload');
		expect(await exists(old)).toBe(true);
	});

	it('never takes, or deletes, a new picture that another room or villa shows as its own', async () => {
		const { t, admin, propertyId, roomId, original, picture, exists } = await setup();
		const [room, photo] = [await picture(), await picture()];
		await t.run(async (ctx) => {
			await ctx.db.insert('tourScenes', { propertyId, slug: 'pool', name: 'Pool', imagePath: room.url, hotspots: [] });
			await ctx.db.patch(propertyId, { images: [photo.url] });
		});
		for (const of of [original.url, '/an-older-picture.webp']) for (const at2048 of [room, photo]) {
			await expect(admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of, width: 4096, at2048 })).rejects.toThrow('upload');
		}
		expect([await exists(room), await exists(photo)]).toEqual([true, true]);
	});

	it('throws away copies made from a picture the room no longer shows', async () => {
		const { admin, roomId, original, picture, exists, room } = await setup();
		await admin.mutation(api.catalog.properties.updateRoom, { roomId, imagePath: '/pool-villa-pool.webp' });
		const late = await picture();
		expect(await admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of: original.url, width: 4096, at2048: late })).toBe(false);
		expect((await room())!.lighter).toBeUndefined();
		expect(await exists(late)).toBe(false);
		expect(await exists(original)).toBe(true);
	});

	it('keeps the first copies when the same picture is done twice', async () => {
		const { admin, roomId, original, picture, exists, publicRoom } = await setup();
		const [first, second] = [await picture(), await picture()];
		const save = (at2048: typeof first) => admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of: original.url, width: 4096, at2048 });
		expect(await save(first)).toBe(true);
		expect(await save(second)).toBe(false);
		expect(await save(first)).toBe(false);
		expect((await publicRoom()).lighter).toEqual({ width: 4096, at2048: first.url });
		expect([await exists(first), await exists(second)]).toEqual([true, false]);
	});

	it('deletes the copies, not the original, when the picture is replaced or the room or draft villa goes', async () => {
		for (const gone of ['replace', 'room', 'villa'] as const) {
			const { t, admin, propertyId, roomId, original, picture, exists, room } = await setup();
			const copy = await picture();
			await admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of: original.url, width: 4096, at2048: copy });
			if (gone === 'replace') {
				await admin.mutation(api.catalog.properties.updateRoom, { roomId, name: 'Lounge', imagePath: original.url });
				expect(await exists(copy)).toBe(true);
				await admin.mutation(api.catalog.properties.updateRoom, { roomId, imagePath: (await picture()).url });
				expect((await room())!.lighter).toBeUndefined();
			} else if (gone === 'room') await admin.mutation(api.catalog.adminProperties.deleteRoom, { roomId });
			else {
				await t.run((ctx) => ctx.db.patch(propertyId, { status: 'draft' }));
				await admin.mutation(api.catalog.adminProperties.deleteDraft, { propertyId });
			}
			expect([gone, await exists(copy), await exists(original)]).toEqual([gone, false, true]);
		}
	});

	it('does not give a copied villa the first villa’s copies', async () => {
		const { t, admin, propertyId, roomId, original, picture, exists } = await setup();
		const copy = await picture();
		await admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of: original.url, width: 4096, at2048: copy });
		const second = await admin.mutation(api.catalog.adminProperties.duplicate, { propertyId });
		await admin.mutation(api.catalog.adminProperties.deleteDraft, { propertyId: second });
		expect(await exists(copy)).toBe(true);
		expect(await t.run((ctx) => ctx.db.get(roomId))).toHaveProperty('lighter');
	});

	it('takes uploads from the media store by their receipt and removes only those copies from it', async () => {
		vi.useFakeTimers();
		const { t, admin, propertyId, roomId, original } = await setup();
		for (const [name, value] of Object.entries({
			R2_ENDPOINT: 'https://r2.example.test', R2_STAGING_BUCKET: 'in', R2_PUBLIC_BUCKET: 'out', R2_PUBLIC_BASE_URL: MEDIA,
			R2_ACCESS_KEY_ID: 'key', R2_SECRET_ACCESS_KEY: 'secret',
		})) vi.stubEnv(name, value);
		const upload = async (kind: 'panorama' | 'photo') => t.run(async (ctx) => {
			const receipt = await ctx.db.insert('propertyMediaUploads', { owner: 'admin', propertyId, kind, contentType: 'image/webp', size: 32, expiresAt: Date.now() + 300_000 });
			const url = `${MEDIA}/properties/${propertyId}/${kind}/${receipt}.webp`;
			await ctx.db.patch(receipt, { url, etag: 'one' });
			return { url, receipt };
		});
		const save = (at2048: { url: string }) => admin.mutation(api.catalog.adminProperties.setLighterCopies, { roomId, of: original.url, width: 4096, at2048: { url: at2048.url } });
		await expect(save(await upload('photo'))).rejects.toThrow('upload');
		const copy = await upload('panorama');
		expect(await save(copy)).toBe(true);
		await admin.mutation(api.catalog.adminProperties.deleteRoom, { roomId });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(sent).toEqual([{ Bucket: 'out', Key: `properties/${propertyId}/panorama/${copy.receipt}.webp` }]);
		sent.length = 0;
		// The remover itself never touches anything that is not an uploaded 360 picture.
		await t.action(internal.catalog.propertyMediaActions.removeCopies, { urls: [`${MEDIA}/properties/a/photo/b.webp`, 'https://elsewhere.test/properties/a/panorama/b.webp', `${MEDIA}/logo.png`] });
		expect(sent).toEqual([]);
	});
});
