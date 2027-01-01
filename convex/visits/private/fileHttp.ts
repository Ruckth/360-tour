/**
 * The two HTTP actions behind /api/customer-file. Both need the person's own token; every check runs again
 * on every request (visits/fileTransfer). No answer holds a storage id or an address that works by itself.
 */
import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import type { ActionCtx } from '../../_generated/server';
import { allowedTypes, MAX_FILE_BYTES, MAX_THUMB_BYTES } from '../../shared/customerFiles';
import { inspectFile } from '../../shared/pictureBytes';

const PRIVATE_HEADERS = {
  'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': 'default-src \'none\'; sandbox',
};
const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: PRIVATE_HEADERS });
/** The one answer for no sign-in, no switch, no permission, no file, binned and withdrawn. */
const gone = () => json(404, { error: 'unavailable' });

/** A refusal of the mutations answers like a missing file; anything else is a real error. */
function refused(error: unknown): Response {
  if (error instanceof ConvexError) return gone();
  throw error;
}

export async function handleCustomerFileGet(ctx: ActionCtx, request: Request): Promise<Response> {
  if (!await ctx.auth.getUserIdentity()) return gone();
  const params = new URL(request.url).searchParams;
  try {
    const found = await ctx.runMutation(internal.visits.fileTransfer.openForViewing, {
      fileId: params.get('id') ?? '', size: params.get('size') === 'thumb' ? 'thumb' : 'full',
    });
    const blob = await ctx.storage.get(found.storageId);
    if (!blob) return gone();
    return new Response(blob, { headers: { ...PRIVATE_HEADERS, 'content-type': found.contentType, 'content-disposition': 'inline' } });
  } catch (error) {
    return refused(error);
  }
}

const digest = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))), byte => byte.toString(16).padStart(2, '0')).join('');

/** The whole body, or null when it is longer than `limit`. */
async function readBody(request: Request, limit: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get('content-length') ?? 0) > limit) return null;
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.length > limit ? null : bytes;
}

/**
 * The body is the file followed by its thumbnail; `x-file-size` says where the file ends and
 * `x-upload-ticket` is the single-use ticket of visits/files:beginUpload.
 */
export async function handleCustomerFileUpload(ctx: ActionCtx, request: Request): Promise<Response> {
  if (!await ctx.auth.getUserIdentity()) return gone();
  const ticket = request.headers.get('x-upload-ticket') ?? '';
  const size = Number(request.headers.get('x-file-size'));
  let allowed: { kind: Parameters<typeof allowedTypes>[0] } | { fileId: Id<'customerFiles'>; sha256: string | null };
  try {
    allowed = await ctx.runMutation(internal.visits.fileTransfer.checkTicket, { ticket });
  } catch (error) {
    return refused(error);
  }
  // Sent again after the answer was lost: the same bytes, or nothing.
  if ('fileId' in allowed) {
    const again = await readBody(request, MAX_FILE_BYTES + MAX_THUMB_BYTES);
    if (!again || !Number.isInteger(size) || size <= 0 || size > again.length || allowed.sha256 !== await digest(again.subarray(0, size))) return gone();
    return json(200, { fileId: allowed.fileId });
  }
  const reject = async (status: number, error: string) => {
    await ctx.runMutation(internal.visits.fileTransfer.burnTicket, { ticket });
    return json(status, { error });
  };
  const body = await readBody(request, MAX_FILE_BYTES + MAX_THUMB_BYTES);
  if (!body) return reject(413, 'size');
  if (!Number.isInteger(size) || size <= 0 || size > body.length) return reject(422, 'damaged');
  const file = body.subarray(0, size), thumb = body.subarray(size);
  if (file.length > MAX_FILE_BYTES || thumb.length > MAX_THUMB_BYTES) return reject(413, 'size');
  const found = inspectFile(file);
  if (!found.ok) return reject(422, found.problem);
  if (!allowedTypes(allowed.kind).includes(found.type)) return reject(422, 'type');
  const small = thumb.length ? inspectFile(thumb) : null;
  if (small && !small.ok) return reject(422, small.problem);
  // The page makes JPEG thumbnails, and they are served as that.
  if (small?.ok && small.type !== 'image/jpeg') return reject(422, 'type');

  // What is kept: the file without comments and chunks that could hold words nobody sees.
  const kept = found.clean ?? file, keptThumb = small?.ok ? small.clean ?? thumb : null;
  const stored: Id<'_storage'>[] = [];
  const keep = async (bytes: Uint8Array, type: string) => {
    const id = await ctx.storage.store(new Blob([new Uint8Array(bytes)], { type }));
    stored.push(id);
    // Noted at once, so the clean-up finds it if the next step never runs.
    await ctx.runMutation(internal.visits.fileTransfer.holdUpload, { ticket, storageIds: [id] });
    return id;
  };
  try {
    await ctx.runMutation(internal.visits.fileTransfer.startUpload, { ticket, sha256: await digest(file), hashes: await Promise.all([kept, ...(keptThumb ? [keptThumb] : [])].map(digest)) });
    const storageId = await keep(kept, found.type);
    const thumbStorageId = keptThumb ? await keep(keptThumb, 'image/jpeg') : undefined;
    const { fileId, used } = await ctx.runMutation(internal.visits.fileTransfer.attachUpload, {
      ticket, storageId, ...(thumbStorageId ? { thumbStorageId } : {}), contentType: found.type, size: kept.length,
    });
    // The same upload finished first elsewhere: these bytes are not needed.
    if (!used) await Promise.all(stored.map(id => ctx.storage.delete(id)));
    return json(200, { fileId });
  } catch (error) {
    await ctx.runMutation(internal.visits.fileTransfer.discardUpload, { ticket, storageIds: stored });
    return refused(error);
  }
}
