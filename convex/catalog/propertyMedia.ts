import { ConvexError, v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { internalMutation, internalQuery, type QueryCtx } from '../auth/model';
import { uploadProblem } from '../shared/imageUploads';

const receiptArgs = { receiptId: v.id('propertyMediaUploads'), owner: v.string() };

async function ownedReceipt(ctx: QueryCtx, args: { receiptId: Id<'propertyMediaUploads'>; owner: string }) {
  const receipt = await ctx.db.get(args.receiptId);
  if (!receipt || receipt.owner !== args.owner || !await ctx.db.get(receipt.propertyId)) {
    throw new Error('Upload unavailable for this property');
  }
  return receipt;
}

export const issue = internalMutation({
  args: {
    propertyId: v.id('properties'), kind: v.union(v.literal('photo'), v.literal('panorama')),
    contentType: v.string(), size: v.number(), owner: v.string(),
  },
  handler: async (ctx, args) => {
    if (process.env.R2_PROPERTY_UPLOADS !== '1') throw new Error('R2 uploads are disabled');
    if (!Number.isSafeInteger(args.size) || args.size <= 0) throw new Error('Select a nonempty image');
    const problem = uploadProblem(args.kind, args.contentType, args.size);
    if (problem) throw new Error(problem);
    if (!await ctx.db.get(args.propertyId)) throw new Error('Property not found');
    const id = await ctx.db.insert('propertyMediaUploads', { ...args, expiresAt: Date.now() + 5 * 60_000 });
    return (await ctx.db.get(id))!;
  },
});

export const read = internalQuery({ args: receiptArgs, handler: ownedReceipt });

export const pin = internalMutation({
  args: { ...receiptArgs, etag: v.string() },
  handler: async (ctx, args) => {
    const receipt = await ownedReceipt(ctx, args);
    if (receipt.etag) {
      if (receipt.etag !== args.etag) throw new Error('Upload changed during verification');
      return;
    }
    if (receipt.expiresAt <= Date.now()) throw new ConvexError({ code: 'UPLOAD_EXPIRED', message: 'Upload expired. Select the image again.' });
    await ctx.db.patch(receipt._id, { etag: args.etag });
  },
});

export const complete = internalMutation({
  args: { ...receiptArgs, etag: v.string(), url: v.string() },
  handler: async (ctx, args) => {
    const receipt = await ownedReceipt(ctx, args);
    if (receipt.etag !== args.etag || (receipt.url && receipt.url !== args.url)) {
      throw new Error('Published image does not match this upload');
    }
    if (!receipt.url) await ctx.db.patch(receipt._id, { url: args.url });
    return args.url;
  },
});

// Keep receipts available for retries beyond the bucket's one-day staging retention.
export const purgeExpired = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - 7 * 86_400_000;
    const expired = await ctx.db.query('propertyMediaUploads')
      .withIndex('by_expiresAt', q => q.lt('expiresAt', cutoff)).take(200);
    for (const receipt of expired) await ctx.db.delete(receipt._id);
  },
});
