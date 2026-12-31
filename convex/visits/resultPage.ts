import { v, type Infer } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { customerFeatureOn, publicMutation, publicQuery } from '../auth/model';
import { getEffectiveSettings } from '../settings/model';
import { SECRET_SHAPE, sha256 } from '../shared/displayTokens';
import { healthConsent } from './private/gate';
import { customerProfiles } from '../pos/model';
import { isCorrected, isReplaced, resultTokenInput } from './private/health';
import { language, resultKind, resultValue } from './validators';

/**
 * The customer's own results page, `/results/<secret>` (Part D). The only public endpoints of the
 * visit page's health records. A link shows exactly what was shared, under the agreement it was made
 * with, until it runs out or is stopped. It carries no name, phone or staff name: it may be forwarded.
 */

async function readLink(ctx: QueryCtx, token: string, now: number) {
  // A malformed secret is hashed too, so every refusal does the same work.
  const shaped = SECRET_SHAPE.test(token);
  const tokenHash = await sha256(resultTokenInput(shaped ? token : ''));
  if (!shaped || !customerFeatureOn('health')) return null;
  const link = await ctx.db.query('resultLinks').withIndex('by_tokenHash', q => q.eq('tokenHash', tokenHash)).unique();
  if (!link || link.revokedAt !== undefined || now >= link.expiresAt) return null;
  const profiles = await customerProfiles(ctx, link.customerId);
  if (!profiles.length || profiles.some(profile => profile.erasingAt !== undefined)) return null;
  const customerIds = profiles.map(profile => profile._id);
  // A withdrawal closes the link, and agreeing again makes a new row, so it never opens again.
  if ((await healthConsent(ctx, customerIds))?._id !== link.consentId) return null;
  return { link, customerIds };
}

const UNAVAILABLE = { state: 'unavailable' } as const;
const pageResult = v.union(
  v.object({ state: v.literal('unavailable') }),
  v.object({
    state: v.literal('results'), businessName: v.string(), language, expiresAt: v.number(),
    results: v.array(v.object({ kind: resultKind, date: v.string(), values: v.array(resultValue) })),
    review: v.union(v.null(), v.object({ date: v.string(), summary: v.string(), nextCheckMonths: v.union(v.null(), v.number()) })),
    goals: v.array(v.object({ metric: v.string(), target: v.number(), unit: v.string() })),
  }),
);

export const byToken = publicQuery({
  reason: 'Secret results link: a hashed, expiring, revocable link opens exactly the results that were shared; every link that does not work gets one answer.',
  args: { token: v.string() },
  returns: pageResult,
  handler: async (ctx, { token }): Promise<Infer<typeof pageResult>> => {
    // eslint-disable-next-line convex-queries/no-clock -- secret results link expiry
    const found = await readLink(ctx, token, Date.now());
    if (!found) return UNAVAILABLE;
    const { link, customerIds } = found;
    // Exactly what was listed when the link was made. A row corrected since is left out: its number is
    // wrong, and the correction was never listed to whoever shared it.
    const own = <T extends { customerId: Id<'customers'> }>(row: T | null) => row && customerIds.includes(row.customerId) ? row : null;
    const rows = (await Promise.all(link.what.resultIds.map(async id => {
      const row = own(await ctx.db.get(id));
      return row && !await isReplaced(ctx, row._id) ? row : null;
    }))).flatMap(row => row ? [row] : []);
    let review = link.what.reviewId ? own(await ctx.db.get(link.what.reviewId)) : null;
    if (review && await isCorrected(ctx, review)) review = null;
    if (!rows.length && !review) return UNAVAILABLE;
    const [goals, { businessName }] = await Promise.all([
      Promise.all((link.what.goalIds ?? []).map(async id => own(await ctx.db.get(id)))), getEffectiveSettings(ctx),
    ]);
    return {
      state: 'results', businessName, language: link.language, expiresAt: link.expiresAt,
      results: rows.sort((a, b) => b.date.localeCompare(a.date) || b._creationTime - a._creationTime).map(({ kind, date, values }) => ({ kind, date, values })),
      review: review && { date: review.date, summary: review.summary, nextCheckMonths: review.nextCheckMonths ?? null },
      goals: goals.flatMap(goal => goal && goal.target !== null ? [{ metric: goal.metric, target: goal.target, unit: goal.unit }] : []),
    };
  },
});

export const markOpened = publicMutation({
  reason: 'Secret results link: notes the first time a working link was opened, for staff; changes nothing else.',
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, { token }) => {
    const found = await readLink(ctx, token, Date.now());
    if (found && found.link.openedAt === undefined) await ctx.db.patch(found.link._id, { openedAt: Date.now() });
    return null;
  },
});
