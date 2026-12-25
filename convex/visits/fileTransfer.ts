/**
 * The database steps of the two file HTTP actions (private/fileHttp). The signed-in person is the caller of
 * the action, so each one checks them again. Nothing here is callable from a browser.
 */
import { v } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import { customerActor, internalMutation, requireCustomerPermission, type MutationCtx } from '../auth/model';
import { sha256 } from '../shared/displayTokens';
import { hasCareRead, recordCareRead } from './private/careReads';
import { requireCustomerSubject } from './private/customerSubject';
import { canAddFile, canSeeFile, dropUnownedBytes, isHealthFile, refuseFile } from './private/fileRules';
import { healthOpen } from './private/gate';
import { bookingOf, readVisit, readVisitSource } from './private/visits';
import { fileType } from './validators';

/** The check on every view of a file or its thumbnail, and the record of who opened photos or health files. */
export const openForViewing = internalMutation({
  args: { fileId: v.string(), size: v.union(v.literal('thumb'), v.literal('full')) },
  returns: v.object({ storageId: v.id('_storage'), contentType: fileType }),
  handler: async (ctx, args) => {
    await requireCustomerPermission(ctx, 'any');
    const id = ctx.db.normalizeId('customerFiles', args.fileId);
    const file = id && await ctx.db.get(id);
    if (!file || file.deletedAt !== undefined) refuseFile();
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'any', file.customerId);
    if (!canSeeFile(actor, file, !isHealthFile(file) || !!await healthOpen(ctx, customerIds))) refuseFile();
    for (const what of [...(file.kind === 'photo' ? ['photos' as const] : []), ...(isHealthFile(file) ? ['health' as const] : [])]) {
      // Opening counts every time; a grid of thumbnails only makes sure today's record exists.
      if (args.size === 'full' || !await hasCareRead(ctx, actor, customerIds, what)) await recordCareRead(ctx, actor, customer._id, what);
    }
    const thumb = args.size === 'thumb' ? file.thumbStorageId : undefined;
    // A PDF has no picture to show small.
    if (args.size === 'thumb' && !thumb && !file.contentType.startsWith('image/')) refuseFile();
    return { storageId: thumb ?? file.storageId, contentType: thumb ? 'image/jpeg' as const : file.contentType };
  },
});

async function ticketByToken(ctx: MutationCtx, ticket: string) {
  const tokenHash = await sha256(ticket);
  return ctx.db.query('customerFileTickets').withIndex('by_tokenHash', q => q.eq('tokenHash', tokenHash)).unique();
}

/** The ticket of this person, with every permission it needs checked again as things stand now. */
async function liveTicket(ctx: MutationCtx, ticket: string) {
  const actor = await customerActor(ctx);
  const row = ticket.length <= 128 ? await ticketByToken(ctx, ticket) : null;
  if (!actor || !row || row.actor !== actor.email) refuseFile();
  return row;
}

async function requireUpload(ctx: MutationCtx, row: Doc<'customerFileTickets'>) {
  const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'any', row.customerId);
  const consent = await healthOpen(ctx, customerIds);
  if (!canAddFile(actor, row.purpose, !!consent)) refuseFile();
  return { actor, customer, customerIds, consent };
}

export const checkTicket = internalMutation({
  args: { ticket: v.string() },
  returns: v.union(v.object({ fileId: v.id('customerFiles'), sha256: v.union(v.null(), v.string()) }), v.object({ kind: v.union(v.literal('photo'), v.literal('scan'), v.literal('lab'), v.literal('document'), v.literal('signature')) })),
  handler: async (ctx, args) => {
    const row = await liveTicket(ctx, args.ticket);
    await requireUpload(ctx, row);
    if (row.fileId) return { fileId: row.fileId, sha256: row.sha256 ?? null };
    if (row.usedAt !== undefined || row.expiresAt < Date.now()) refuseFile();
    return { kind: row.purpose.kind };
  },
});

/** A refused upload spends its ticket: another try needs a new one. */
export const burnTicket = internalMutation({
  args: { ticket: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await liveTicket(ctx, args.ticket);
    if (row.usedAt === undefined) await ctx.db.patch(row._id, { usedAt: Date.now() });
    return null;
  },
});

/** Written before the bytes are stored, so the clean-up knows them even when the action dies in between. */
export const startUpload = internalMutation({
  args: { ticket: v.string(), sha256: v.string(), hashes: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await liveTicket(ctx, args.ticket);
    await ctx.db.patch(row._id, { sha256: row.sha256 ?? args.sha256, hashes: [...new Set([...row.hashes ?? [], ...args.hashes])], unfinished: (row.unfinished ?? 0) + 1 });
    return null;
  },
});
const ended = (row: Doc<'customerFileTickets'>) => Math.max(0, (row.unfinished ?? 0) - 1);

export const holdUpload = internalMutation({
  args: { ticket: v.string(), storageIds: v.array(v.id('_storage')) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await liveTicket(ctx, args.ticket);
    await ctx.db.patch(row._id, { storageIds: [...row.storageIds ?? [], ...args.storageIds] });
    return null;
  },
});

/** Removes the bytes of an upload that did not become a file. */
export const discardUpload = internalMutation({
  args: { ticket: v.string(), storageIds: v.array(v.id('_storage')) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ticketByToken(ctx, args.ticket);
    for (const id of args.storageIds) await dropUnownedBytes(ctx, id);
    if (row) await ctx.db.patch(row._id, { storageIds: (row.storageIds ?? []).filter(id => !args.storageIds.includes(id)), usedAt: row.usedAt ?? Date.now(), unfinished: ended(row) });
    return null;
  },
});

/** Makes the file, once per ticket. `used` false: it was made already, so these bytes are spare. */
export const attachUpload = internalMutation({
  args: { ticket: v.string(), storageId: v.id('_storage'), thumbStorageId: v.optional(v.id('_storage')), contentType: fileType, size: v.number() },
  returns: v.object({ fileId: v.id('customerFiles'), used: v.boolean() }),
  handler: async (ctx, args) => {
    const row = await liveTicket(ctx, args.ticket);
    const { actor, customer, customerIds, consent } = await requireUpload(ctx, row);
    const mine = [args.storageId, ...(args.thumbStorageId ? [args.thumbStorageId] : [])];
    const storageIds = (row.storageIds ?? []).filter(id => !mine.includes(id));
    if (row.fileId) {
      await ctx.db.patch(row._id, { storageIds, unfinished: ended(row) });
      return { fileId: row.fileId, used: false };
    }
    if (row.usedAt !== undefined) refuseFile();
    const { purpose } = row;
    // The visit's record, when there is one; its address was checked when the ticket was made.
    const source = purpose.visit ? await readVisitSource(ctx, purpose.visit) : null;
    if (purpose.visit && (!source?.customerId || !customerIds.includes(source.customerId) || bookingOf(source) !== purpose.booking)) refuseFile();
    const visit = source ? await readVisit(ctx, source) : null;
    const now = Date.now();
    const fileId = await ctx.db.insert('customerFiles', {
      customerId: customer._id, ...(visit ? { visitId: visit._id } : {}), area: purpose.area, kind: purpose.kind, sensitivity: purpose.sensitivity,
      ...(purpose.name ? { name: purpose.name } : {}), ...(purpose.angle ? { angle: purpose.angle } : {}),
      storageId: args.storageId, ...(args.thumbStorageId ? { thumbStorageId: args.thumbStorageId } : {}), contentType: args.contentType, size: args.size,
      takenAt: row.takenAt ?? now, takenBy: actor.email, uploadedAt: now, ...(isHealthFile(purpose) && consent ? { consentId: consent._id } : {}), revision: 1,
    });
    await ctx.db.patch(row._id, { usedAt: now, fileId, storageIds, unfinished: ended(row) });
    return { fileId, used: true };
  },
});
