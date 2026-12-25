import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { gapKind, paperJob } from '../paperTables';

/** What is missing or needs someone's hand on papers (`paperGaps`), one row per event. Shown to the owner in Settings, Receipts. */

export type PaperJob = Infer<typeof paperJob>;
type Gap = { key: string; kind: Infer<typeof gapKind>; job?: PaperJob; snapshotId?: Id<'receiptSnapshots'>; documentId?: Id<'taxDocuments'>; branchId?: Id<'branches'>; number?: string; /** It waits for someone; the night doesn't try it. */ person?: boolean; error?: unknown };

export const gapOf = (ctx: QueryCtx | MutationCtx, key: string) => ctx.db.query('paperGaps').withIndex('by_key', q => q.eq('key', key)).unique();
export const payerGap = (documentId: Id<'taxDocuments'>) => `payer:${documentId}`;
export const creditGap = (snapshotId: Id<'receiptSnapshots'>) => `credit:${snapshotId}`;

export async function noteGap(ctx: MutationCtx, { error, person, ...gap }: Gap): Promise<void> {
  const now = Date.now(), row = await gapOf(ctx, gap.key), state = person || gap.kind === 'payer' ? 'person' as const : 'retry' as const;
  const fresh = { ...gap, state, ...(error === undefined ? {} : { error: error instanceof Error ? error.name : 'error' }), triedAt: now };
  if (row) await ctx.db.patch(row._id, { ...fresh, tries: row.tries + 1, left: undefined, ...(row.state === 'done' ? { at: now } : {}) });
  else await ctx.db.insert('paperGaps', { ...fresh, tries: 1, at: now });
}
export async function closeGap(ctx: MutationCtx, key: string): Promise<void> {
  const row = await gapOf(ctx, key);
  if (row && row.state !== 'done') await ctx.db.patch(row._id, { state: 'done', triedAt: Date.now() });
}

/** This refund stays without a credit note, because someone said so. */
export async function leaveCredit(ctx: MutationCtx, snapshotId: Id<'receiptSnapshots'>, left: { reason: string; by: string }): Promise<void> {
  const row = await gapOf(ctx, creditGap(snapshotId)), now = Date.now();
  if (row) await ctx.db.patch(row._id, { state: 'done', triedAt: now, left: { ...left, at: now } });
}

/** Left for the caller's own last steps, and for noting what is missing when the nested work fails. */
const RESERVE = { bytesRead: 1 << 20, bytesWritten: 1 << 19, documentsRead: 200, documentsWritten: 50, databaseQueries: 100 } as const;
/** What a nested mutation may use, so that its failure never takes the caller down with it. `rows`: how many things the caller would have to note. */
export async function roomLeft(ctx: MutationCtx, rows = 0) {
  const room = await ctx.meta.getTransactionMetrics();
  const left = (what: keyof typeof RESERVE) => Math.max(0, room[what].remaining - RESERVE[what] - (what.startsWith('bytes') ? 0 : 8 * rows));
  return { bytesRead: left('bytesRead'), bytesWritten: left('bytesWritten'), documentsRead: left('documentsRead'), documentsWritten: left('documentsWritten'), databaseQueries: left('databaseQueries') };
}

const SHOWN = 50;
/** Open ones, newest first. */
export async function openGaps(ctx: QueryCtx): Promise<Doc<'paperGaps'>[]> {
  const rows = await Promise.all((['person', 'retry'] as const).map(state => ctx.db.query('paperGaps').withIndex('by_state_and_triedAt', q => q.eq('state', state)).order('desc').take(SHOWN)));
  return rows.flat().sort((a, b) => b.at - a.at);
}
