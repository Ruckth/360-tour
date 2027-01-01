import type { Infer } from 'convex/values';
import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { serviceMinutes } from '../../shared/appointmentWindow';
import { isProtectedUnusedRefund } from '../../shared/commerce';
import { refundableSessions, sessionsRefund } from '../../shared/commerce/returns';
import { resortTodayIso } from '../../shared/time';
import { grantUsable } from './benefitUse';
import { customerIdSet } from './customerIds';
import { readOrderProjection } from './orderLifecycle';

/**
 * Which package session can pay for a visit at the desk (rules: docs/commerce/packages.md). Payment checks the
 * same things once more (paymentCommerce); here they are said in words staff can act on.
 */

type Grant = Doc<'sessionGrants'>;
type Visit = Doc<'appointments'>;

const named = { packageName: v.string() };
export const sessionRefusal = v.union(
  v.object({ code: v.union(v.literal('SESSION_UNAVAILABLE'), v.literal('RETURN_IN_PROGRESS')) }),
  v.object({ code: v.literal('SESSION_EXPIRED'), ...named, expiredAt: v.number() }),
  v.object({ code: v.union(v.literal('SESSION_PAUSED'), v.literal('NO_SESSIONS_LEFT')), ...named }),
  v.object({ code: v.literal('SESSION_WRONG_BRANCH'), ...named, branchName: v.string() }),
);
export type SessionRefusal = Infer<typeof sessionRefusal>;

/** Sessions of a package still unused, paid and goodwill. */
export const sessionsLeft = (grant: Pick<Grant, 'paidUnits' | 'goodwillUnits'>) => grant.paidUnits + grant.goodwillUnits;

/** Past its last day. A pause stops the clock. */
export const grantEnded = (grant: Grant, now: number) => !grant.pause && now >= grant.expiresAt;

/** Whether the days a package nobody used is refunded in full, also past its last day, still run (Checkout rules). */
export const unusedRefundRuns = (terms: Pick<Grant['terms'], 'unusedFullRefundDays'>, paidAt: number, now: number) =>
  isProtectedUnusedRefund({ soldOn: resortTodayIso(paidAt), cancelOn: resortTodayIso(now), unused: true }, { unusedRefundDays: terms.unusedFullRefundDays });

/** The paid sessions a return of the whole package gives money for now, and how much (returnPlan takes them by the same rule). */
export function grantRefund(grant: Grant, paidAt: number, now: number) {
  const sessions = refundableSessions({ paid: grant.paidUnits, ended: grantEnded(grant, now), keepsValue: grant.terms.preserveExpiredPackageValue,
    protectedUnused: grant.used === 0 && unusedRefundRuns(grant.terms, paidAt, now) });
  return { sessions, amount: sessionsRefund(grant, sessions) };
}

/** Whether the package's sessions are for this service at this length, by the terms it was sold with. */
export function coversVisit(grant: Grant, visit: Pick<Visit, 'serviceId' | 'start' | 'end' | 'serviceDurationMin'>) {
  const { serviceIds, durationMins } = grant.issuedTerms;
  return serviceIds.includes(visit.serviceId) && (!durationMins || durationMins.includes(serviceMinutes(visit)));
}

/** Why a session of this package can't be used at `branchId` now, or null. `left`: what other rows of the bill leave. */
export async function sessionProblem(
  ctx: QueryCtx, grant: Grant, packageName: string, branchId: Id<'branches'> | undefined, left: number, now: number,
): Promise<SessionRefusal | null> {
  if (grantEnded(grant, now)) return { code: 'SESSION_EXPIRED', packageName, expiredAt: grant.expiresAt };
  if (grant.pendingReturnId) return { code: 'RETURN_IN_PROGRESS' };
  if (grant.pause) return { code: 'SESSION_PAUSED', packageName };
  if (!grantUsable(grant, now)) return { code: 'SESSION_UNAVAILABLE' };
  if (left < 1) return { code: 'NO_SESSIONS_LEFT', packageName };
  if (grant.branchId === branchId) return null;
  return { code: 'SESSION_WRONG_BRANCH', packageName, branchName: (await readOrderProjection(ctx, () => ctx.db.get(grant.branchId)))?.name ?? 'another branch' };
}

/** The name a package was sold under. */
export async function packageName(ctx: QueryCtx, grant: Grant) {
  return (await readOrderProjection(ctx, () => ctx.db.get(grant.packageVersionId)))?.name ?? 'Package';
}

/** The package session that paid for a visit, and the receipt it is given back on. Null when none did. */
export async function visitSession(ctx: QueryCtx, visit: Pick<Visit, 'coverage'>) {
  if (!visit.coverage) return null;
  const [grant, use] = await Promise.all([ctx.db.get(visit.coverage.grantId), ctx.db.get(visit.coverage.useId)]);
  const line = use?.lineId ? await ctx.db.get(use.lineId) : null;
  return grant && { packageName: await packageName(ctx, grant), total: grant.total, left: sessionsLeft(grant), orderId: line?.orderId ?? null };
}

/** Packages of one guest looked at for a visit; the soonest to end first, as many as a customer page shows. */
const GRANTS = 50;
/** An ended package is still named for this long, so staff see why it isn't offered. A paused one hasn't ended, however long ago its old last day was. */
const RECENTLY = 60 * 86_400_000;

/** The packages of one person (all their merged profiles) with sessions left that cover this visit, soonest to end first. */
export async function packagesFor(ctx: QueryCtx, customerId: Id<'customers'>, visit: Visit, now: number) {
  const ids = await customerIdSet(ctx, customerId);
  const since = now - RECENTLY;
  const grants = (await Promise.all(ids.flatMap(id => [
    readOrderProjection(ctx, () => ctx.db.query('sessionGrants').withIndex('by_ownerId_and_expiresAt', q => q.eq('ownerId', id).gt('expiresAt', since)).take(GRANTS)),
    readOrderProjection(ctx, () => ctx.db.query('sessionGrants').withIndex('by_ownerId_and_expiresAt', q => q.eq('ownerId', id).lte('expiresAt', since)).order('desc').take(GRANTS)),
  ]))).flat();
  return grants.filter(grant => grant.pause || grant.expiresAt > since).filter(grant => sessionsLeft(grant) > 0 && coversVisit(grant, visit))
    .sort((a, b) => a.expiresAt - b.expiresAt);
}

/** Rows of this bill, other than `lineId`, that already use a session of the package. */
export const usedOnBill = (lines: readonly Doc<'orderLines'>[], grantId: Id<'sessionGrants'>, lineId: Id<'orderLines'>) =>
  lines.filter(line => line._id !== lineId && line.coverage?.grantId === grantId && !line.coverage.useId).length;
