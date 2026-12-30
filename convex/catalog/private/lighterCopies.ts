import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { uploadProblem } from '../../shared/imageUploads';
import { refuse } from '../../shared/refuse';

export type LighterCopy = { url: string; storageId?: Id<'_storage'> };

/** How long after its upload a file can still be taken as a copy. An older file belongs to something else. */
const FRESH_MS = 60 * 60_000;
const MAX_VILLAS_READ = 100;

/** Whether a room or villa already shows this picture as its own. More villas than are read count as yes. */
async function shownSomewhere(ctx: MutationCtx, url: string) {
	if (await ctx.db.query('tourScenes').withIndex('by_imagePath', (q) => q.eq('imagePath', url)).first()) return true;
	const villas = await ctx.db.query('properties').take(MAX_VILLAS_READ + 1);
	return villas.length > MAX_VILLAS_READ || villas.some((villa) => villa.images.includes(url));
}

/**
 * A copy is deleted with its room, so only a 360 picture uploaded just now that nothing shows yet may become one:
 * a fresh Convex file, or a media-store upload of this villa whose receipt names the address.
 */
export async function requireFreshCopy(ctx: MutationCtx, copy: LighterCopy, propertyId: Id<'properties'>, original: string) {
	const since = Date.now() - FRESH_MS;
	let uploaded = false;
	if (copy.url !== original && copy.storageId) {
		const file = await ctx.db.system.get(copy.storageId);
		uploaded = !!file && file._creationTime > since && !uploadProblem('panorama', file.contentType, file.size) &&
			await ctx.storage.getUrl(copy.storageId) === copy.url;
	} else if (copy.url !== original) {
		const id = ctx.db.normalizeId('propertyMediaUploads', copy.url.split('/').pop()?.split('.')[0] ?? '');
		const receipt = id && await ctx.db.get(id);
		uploaded = !!receipt && receipt.url === copy.url && receipt.kind === 'panorama' && receipt.propertyId === propertyId && receipt.expiresAt > since;
	}
	if (!uploaded || await shownSomewhere(ctx, copy.url)) refuse('refused', 'Make the copies again: this is not a new upload.');
}

/** Removes copy files. The original is never among them. */
export async function deleteCopyFiles(ctx: MutationCtx, copies: (LighterCopy | undefined)[]) {
	const stored: string[] = [];
	for (const copy of copies) {
		if (!copy) continue;
		if (!copy.storageId) stored.push(copy.url);
		else if (await ctx.db.system.get(copy.storageId)) await ctx.storage.delete(copy.storageId);
	}
	if (stored.length) await ctx.scheduler.runAfter(0, internal.catalog.propertyMediaActions.removeCopies, { urls: stored });
}

/** When a room's picture is replaced or the room goes, its copies go too. */
export async function dropLighterCopies(ctx: MutationCtx, room: Doc<'tourScenes'>) {
	if (!room.lighter) return;
	await deleteCopyFiles(ctx, [room.lighter.at2048, room.lighter.at4096]);
	if (await ctx.db.get(room._id)) await ctx.db.patch(room._id, { lighter: undefined });
}
