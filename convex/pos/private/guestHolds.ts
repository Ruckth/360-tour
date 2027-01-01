import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { isCredit } from '../../shared/commerce';
import { DAY_MS, resortLocalParts, resortMidnight, resortTodayIso } from '../../shared/time';
import { grantUsable, voucherSpendable } from './benefitUse';
import { coversBranch } from './creditSpend';
import { staffCustomerLens } from './customerAccess';
import { customerIdSet } from './customerIds';
import { reachReader } from './customerScope';
import { openOrderCharging } from './orderLinks';
import { appointmentAttachable } from './orderModel';
import { coversVisit, packageName, sessionsLeft } from './sessionDesk';

/** Read per profile: one line under the guest, not the whole ledger. Ended ones are left out by the index. */
const READ = 20;

/**
 * What the bill's guest already holds that could pay here: packages with sessions left, each with the visits of today it
 * covers that no bill charges yet, and what is on their vouchers. Undefined for a guest this person may not open, and
 * when there is nothing. Nothing is applied by this.
 */
export async function guestHolds(ctx: QueryCtx, actor: StaffActor, order: Doc<'orders'>, now: number) {
  const { customerId } = order;
  if (!customerId || !staffCustomerLens(actor).quickBalances || !await reachReader(ctx, actor).customer(customerId)) return undefined;
  const ids = await customerIdSet(ctx, customerId), today = resortMidnight(resortTodayIso(now));
  const [grants, ending, noEnd, visits] = await Promise.all([
    Promise.all(ids.map(id => ctx.db.query('sessionGrants').withIndex('by_ownerId_and_expiresAt', q => q.eq('ownerId', id).gt('expiresAt', now)).take(READ))),
    Promise.all(ids.map(id => ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', id).eq('status', 'active').gt('effectiveExpiresAt', now)).take(READ))),
    Promise.all(ids.map(id => ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', id).eq('status', 'active').eq('effectiveExpiresAt', null)).take(READ))),
    Promise.all(ids.map(id => ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', id).gte('start', today).lt('start', today + DAY_MS)).take(READ))),
  ]);
  const open: Doc<'appointments'>[] = [];
  for (const visit of visits.flat()) {
    if (appointmentAttachable(visit) && !visit.coverage && !await openOrderCharging(ctx, { appointmentId: visit._id })) open.push(visit);
  }
  const packages = await Promise.all(grants.flat()
    .filter(grant => grantUsable(grant, now) && sessionsLeft(grant) > 0 && coversBranch(actor, grant.branchId))
    .sort((a, b) => a.expiresAt - b.expiresAt)
    .map(async grant => ({
      name: await packageName(ctx, grant), left: sessionsLeft(grant),
      visits: open.filter(visit => coversVisit(grant, visit)).map(visit => ({ appointmentId: visit._id as Id<'appointments'>, time: resortLocalParts(visit.start).time })),
    })));
  // One already entered on this bill is on screen below; an invite reward has its own offer.
  const entered = new Set(order.enteredVouchers?.map(entry => entry.voucherId));
  const amounts = [...ending, ...noEnd].flat()
    .filter(voucher => voucherSpendable(voucher, now) && !isCredit(voucher) && voucher.activeCodeId && coversBranch(actor, voucher.branchId) && !entered.has(voucher._id))
    .map(voucher => voucher.paidBalance + voucher.goodwillBalance).filter(amount => amount > 0);
  if (!packages.length && !amounts.length) return undefined;
  return { packages, vouchers: { count: amounts.length, amount: amounts.reduce((sum, amount) => sum + amount, 0) } };
}
