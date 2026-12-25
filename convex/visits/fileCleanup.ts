/**
 * Removes what is past keeping: files 30 days in the bin, and upload tickets with any bytes that never
 * became a file. Part K registers both in convex/crons.ts (daily is enough).
 */
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../auth/model';
import { appendRecordHistory } from '../audit/model';
import { BIN_DAYS } from '../shared/customerFiles';
import { DAY_MS } from '../shared/time';
import { dropUnownedBytes, fileUse } from './private/fileRules';

const BATCH = 50;
/** Storage metadata gives the hash as base16 or base64, depending on the runtime. */
const base64 = (hex: string) => btoa(String.fromCharCode(...hex.match(/../g)!.map(pair => parseInt(pair, 16))));

export const purgeBin = internalMutation({
  args: {},
  returns: v.number(),
  handler: async ctx => {
    const before = Date.now() - BIN_DAYS * DAY_MS;
    const rows = await ctx.db.query('customerFiles').withIndex('by_deletedAt', q => q.gt('deletedAt', 0).lte('deletedAt', before)).take(BATCH);
    for (const row of rows) {
      // A record still uses it: it comes back out of the bin and stays.
      if (await fileUse(ctx, row._id)) {
        await ctx.db.patch(row._id, { deletedAt: undefined, deletedBy: undefined, revision: row.revision + 1 });
        await appendRecordHistory(ctx, { entityType: 'customerFile', entityId: row._id, actor: 'system', kind: 'kept' });
        continue;
      }
      await ctx.db.delete(row._id);
      await dropUnownedBytes(ctx, row.storageId);
      if (row.thumbStorageId) await dropUnownedBytes(ctx, row.thumbStorageId);
      await appendRecordHistory(ctx, { entityType: 'customerFile', entityId: row._id, actor: 'system', kind: 'purged' });
    }
    if (rows.length === BATCH) await ctx.scheduler.runAfter(0, internal.visits.fileCleanup.purgeBin, {});
    return rows.length;
  },
});

export const purgeUploads = internalMutation({
  args: {},
  returns: v.number(),
  handler: async ctx => {
    // An hour after the ticket ran out, no upload of it is still running.
    const rows = await ctx.db.query('customerFileTickets').withIndex('by_expiresAt', q => q.lt('expiresAt', Date.now() - 3_600_000)).take(BATCH);
    for (const row of rows) {
      for (const id of row.storageIds ?? []) await dropUnownedBytes(ctx, id);
      // An upload that died between storing and noting: its bytes are those hashes, stored while the ticket lived.
      if (row.unfinished && row.hashes?.length) {
        const wanted = new Set(row.hashes.flatMap(hex => [hex, base64(hex)]));
        const around = await ctx.db.system.query('_storage').withIndex('by_creation_time', q => q.gte('_creationTime', row.createdAt).lte('_creationTime', row.expiresAt + 3_600_000)).take(500);
        for (const stored of around) if (wanted.has(stored.sha256)) await dropUnownedBytes(ctx, stored._id);
      }
      await ctx.db.delete(row._id);
    }
    if (rows.length === BATCH) await ctx.scheduler.runAfter(0, internal.visits.fileCleanup.purgeUploads, {});
    return rows.length;
  },
});
