import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { requireOwner } from '../../auth/model';
import { flags } from '../../lib/env';
import { CUSTOMER_ID_LIMIT, customerIdSet } from '../../pos/model';
import { refuse } from '../../shared/refuse';
import { stopLinks } from './health';

/** The care, health, files and papers of the customer visit page: the first row of one profile. */
const CARE = {
  visits: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('visits').withIndex('by_customerId_and_date', q => q.eq('customerId', id)).first(),
  visitFormAnswers: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('visitFormAnswers').withIndex('by_customerId_and_at', q => q.eq('customerId', id)).first(),
  customerWarnings: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('customerWarnings').withIndex('by_customerId_and_open', q => q.eq('customerId', id)).first(),
  bodyMaps: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('bodyMaps').withIndex('by_customerId_and_date', q => q.eq('customerId', id)).first(),
  careNotes: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('careNotes').withIndex('by_customerId_and_date', q => q.eq('customerId', id)).first(),
  customerFiles: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('customerFiles').withIndex('by_customerId_and_deletedAt_and_takenAt', q => q.eq('customerId', id)).first(),
  healthConsents: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('healthConsents').withIndex('by_customerId_and_at', q => q.eq('customerId', id)).first(),
  healthResults: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('healthResults').withIndex('by_customerId_and_date', q => q.eq('customerId', id)).first(),
  healthReviews: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('healthReviews').withIndex('by_customerId_and_at', q => q.eq('customerId', id)).first(),
  healthGoals: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('healthGoals').withIndex('by_customerId_and_metric_and_at', q => q.eq('customerId', id)).first(),
  resultLinks: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('resultLinks').withIndex('by_customerId_and_expiresAt', q => q.eq('customerId', id)).first(),
  taxDocuments: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('taxDocuments').withIndex('by_customerId_and_issuedAt', q => q.eq('customerId', id)).first(),
  customerCompanies: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('customerCompanies').withIndex('by_customerId_and_archivedAt', q => q.eq('customerId', id)).first(),
  setAsideIntakeAnswers: (ctx: MutationCtx, id: Id<'customers'>) => ctx.db.query('setAsideIntakeAnswers').withIndex('by_customerId_and_at', q => q.eq('customerId', id)).first(),
};
/** Profiles one customer may be put together from once the visit page is in use, well below what a read takes. */
const MERGED_AT_MOST = 100;

/** Whether the visit page holds anything about anybody. */
async function anyCare(ctx: MutationCtx) {
  for (const table of Object.keys(CARE) as (keyof typeof CARE)[]) if (await ctx.db.query(table).first()) return true;
  return false;
}

const holdsCare = async (ctx: MutationCtx, customerId: Id<'customers'>) =>
  (await Promise.all(Object.values(CARE).map(first => first(ctx, customerId)))).some(row => row !== null);

/**
 * The visit page's part of a merge, before any record moves. Nothing of it moves: it is read through
 * the profiles afterwards, so whoever merges joins two people's private records and only the owner may.
 * Results links of both sides stop. Without such records this refuses and changes nothing.
 */
export async function prepareCareMerge(ctx: MutationCtx, sourceId: Id<'customers'>, destinationId: Id<'customers'>) {
  // The same merge asked for again (a retry) changes nothing, so links made since stay open.
  const source = await ctx.db.get(sourceId);
  if (source?.mergedInto === destinationId) return;
  const destination = await ctx.db.get(destinationId);
  if ([source, destination].some(profile => profile?.erasingAt !== undefined || profile?.erasedAt !== undefined)) {
    refuse('customer_erased', 'An erased customer can’t be merged.');
  }
  const used = flags.customerVisit() || await anyCare(ctx);
  const customerIds = [...new Set([...await customerIdSet(ctx, sourceId), ...await customerIdSet(ctx, destinationId)])];
  // One past what a read takes could never be opened again, also once the page is switched on.
  if (customerIds.length > (used ? MERGED_AT_MOST : CUSTOMER_ID_LIMIT)) refuse('too_many_profiles', 'These profiles are too many to merge. Ask support.');
  // With the page off and nothing of it anywhere, a merge is as it was: nobody else to ask, and nothing to stop.
  if (!used) return;
  for (const customerId of customerIds) {
    if (!await holdsCare(ctx, customerId)) continue;
    await requireOwner(ctx);
    break;
  }
  await stopLinks(ctx, customerIds);
}
