import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { HELD_LIMIT, type HeldCategory } from '../../shared/guestProfileOptions';

type Read = (ctx: QueryCtx, id: Id<'customers'>, take: number) => Promise<unknown[]>;
const READS: Record<HeldCategory, Read> = {
  visits: (ctx, id, take) => ctx.db.query('visits').withIndex('by_customerId_and_date', q => q.eq('customerId', id)).take(take),
  forms: (ctx, id, take) => ctx.db.query('visitFormAnswers').withIndex('by_customerId_and_at', q => q.eq('customerId', id)).take(take),
  bodyMaps: (ctx, id, take) => ctx.db.query('bodyMaps').withIndex('by_customerId_and_date', q => q.eq('customerId', id)).take(take),
  // Warnings and notes are one line without a number: it must not show that there is a warning nobody told them about.
  notes: async (ctx, id, take) => [
    ...await ctx.db.query('careNotes').withIndex('by_customerId_and_date', q => q.eq('customerId', id)).take(take),
    ...await ctx.db.query('customerWarnings').withIndex('by_customerId_and_open', q => q.eq('customerId', id)).take(take),
  ],
  files: (ctx, id, take) => ctx.db.query('customerFiles').withIndex('by_customerId_and_deletedAt_and_takenAt', q => q.eq('customerId', id)).take(take),
  consents: (ctx, id, take) => ctx.db.query('healthConsents').withIndex('by_customerId_and_at', q => q.eq('customerId', id)).take(take),
  results: (ctx, id, take) => ctx.db.query('healthResults').withIndex('by_customerId_and_date', q => q.eq('customerId', id)).take(take),
  reviews: (ctx, id, take) => ctx.db.query('healthReviews').withIndex('by_customerId_and_at', q => q.eq('customerId', id)).take(take),
  goals: (ctx, id, take) => ctx.db.query('healthGoals').withIndex('by_customerId_and_metric_and_at', q => q.eq('customerId', id)).take(take),
  links: (ctx, id, take) => ctx.db.query('resultLinks').withIndex('by_customerId_and_expiresAt', q => q.eq('customerId', id)).take(take),
  // One entry for each opening: a row holds how often one person opened one thing on one day.
  openings: async (ctx, id, take) => (await ctx.db.query('careReads').withIndex('by_customerId_and_lastAt', q => q.eq('customerId', id)).take(take))
    .flatMap(row => Array.from({ length: Math.min(row.times, take) }, () => row)),
  companies: (ctx, id, take) => ctx.db.query('customerCompanies').withIndex('by_customerId_and_archivedAt', q => q.eq('customerId', id)).take(take),
  taxPapers: (ctx, id, take) => ctx.db.query('taxDocuments').withIndex('by_customerId_and_issuedAt', q => q.eq('customerId', id)).take(take),
};

/**
 * What the visit page holds about one person, for their own download: how many records of each kind,
 * never what they say. Empty when there is nothing, as for everyone while the page was never on.
 */
export async function heldRecords(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
  const held: { category: HeldCategory; count?: number; more: boolean }[] = [];
  for (const [category, read] of Object.entries(READS) as [HeldCategory, Read][]) {
    let count = 0;
    for (const id of customerIds) {
      if (count > HELD_LIMIT) break;
      count += (await read(ctx, id, HELD_LIMIT + 1 - count)).length;
    }
    if (!count) continue;
    held.push(category === 'notes' ? { category, more: false } : { category, count: Math.min(count, HELD_LIMIT), more: count > HELD_LIMIT });
  }
  return held;
}
