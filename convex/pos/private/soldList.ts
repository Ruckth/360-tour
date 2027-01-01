import { mergedStream } from 'convex-helpers/server/stream';
import type { PaginationOptions } from 'convex/server';
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { streams } from '../../lib/streams';
import { isCredit } from '../../shared/commerce';
import { DAY_MS, resortMidnight } from '../../shared/time';
import { coversBranch } from './creditSpend';
import { staffCustomerLens } from './customerAccess';
import { keptProfile } from './customerIds';
import { erasingProfiles, reachReader } from './customerScope';
import { grantEnded, sessionsLeft } from './sessionDesk';
import { voucherEnded } from './voucherEdits';
import { voucherReceiver } from './voucherDesk';

/** A page stops here even with nothing found yet; "Show older" goes on. */
const SCANNED = 100;
const PAGE = 20;

export type SoldSearch = { date?: string; amount?: number; name?: string };

/**
 * Sold gift vouchers and packages, newest first, found by the guest's or written name, the price or the day sold.
 * A name shows only for a guest this person may open. Never a code, not even a masked one.
 */
export async function soldPage(ctx: QueryCtx, actor: StaffActor, { date, amount, name }: SoldSearch, paginationOpts: PaginationOptions, now: number) {
  if (!staffCustomerLens(actor).quickBalances) throw new ConvexError("Your access doesn't include amounts. Ask the owner.");
  const reach = reachReader(ctx, actor);
  const start = date ? resortMidnight(date) : undefined, wanted = name?.trim().toLocaleLowerCase();
  const matches = (price: number, ...names: (string | null | undefined)[]) =>
    (amount === undefined || price === amount) && (!wanted || names.some(word => word?.toLocaleLowerCase().includes(wanted)));

  const voucherRow = async (voucher: Doc<'vouchers'>) => {
    if (isCredit(voucher) || !voucher.activeCodeId || !coversBranch(actor, voucher.branchId)) return null;
    const receiver = await voucherReceiver(ctx, voucher);
    const shown = await reach.customer(voucher.customerId);
    const written = shown ? receiver.name : null, guest = shown ? receiver.customer?.name ?? null : null;
    if (!matches(voucher.faceValue, written, guest)) return null;
    const left = voucher.paidBalance + voucher.goodwillBalance;
    const state = voucherEnded(voucher, now) ? 'ended' as const : voucher.status === 'disabled' || voucher.status === 'revoked' ? 'stopped' as const
      : voucher.pause ? 'paused' as const : left > 0 ? 'active' as const : 'used' as const;
    return { kind: 'voucher' as const, voucherId: voucher._id, soldAt: voucher._creationTime, who: written ?? guest, amount: voucher.faceValue, left, state };
  };
  const grantRow = async (grant: Doc<'sessionGrants'>) => {
    if (!coversBranch(actor, grant.branchId)) return null;
    const erasing = (await erasingProfiles(ctx, [grant.ownerId])).size > 0;
    const owner = !erasing && await reach.customer(grant.ownerId) ? (await keptProfile(ctx, grant.ownerId))?.name ?? null : null;
    const version = await ctx.db.get(grant.packageVersionId);
    // The package's price, as on its receipt: `paidShare` is only these sessions' part of it.
    const price = version?.price ?? grant.paidShare;
    // Two kinds of sessions in one package are two rows, each with its own sessions left.
    const own = version && version.contents.filter(content => content.kind === 'session').length > 1
      ? version.contents.find(content => content.kind === 'session' && content.contentKey === grant.contentKey) : undefined;
    const title = [version?.name ?? 'Package', own?.kind === 'session' ? own.label : undefined].filter(Boolean).join(': ');
    if (!matches(price, owner, title)) return null;
    const left = sessionsLeft(grant);
    const state = grantEnded(grant, now) ? 'ended' as const : grant.pause ? 'paused' as const : left > 0 ? 'active' as const : 'used' as const;
    return { kind: 'package' as const, grantId: grant._id, soldAt: grant._creationTime, name: title, who: owner, amount: price, left, state };
  };

  const db = streams(ctx.db);
  const vouchers = db.query('vouchers').withIndex('by_creation_time', q => start === undefined ? q : q.gte('_creationTime', start).lt('_creationTime', start + DAY_MS)).order('desc');
  const grants = db.query('sessionGrants').withIndex('by_creation_time', q => start === undefined ? q : q.gte('_creationTime', start).lt('_creationTime', start + DAY_MS)).order('desc');
  return await mergedStream<Doc<'vouchers'> | Doc<'sessionGrants'>>([vouchers, grants], ['_creationTime'])
    .map(async row => 'faceValue' in row ? voucherRow(row) : grantRow(row))
    .paginate({ ...paginationOpts, numItems: Math.min(Math.max(paginationOpts.numItems, 1), PAGE), maximumRowsRead: SCANNED });
}
