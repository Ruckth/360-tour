import type { Infer } from 'convex/values';
import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { isCredit, WRONG_CODES } from '../../shared/commerce';
import { normalizeVoucherCode } from '../../shared/voucherCode';
import { enforceRateLimit, rateLimitReached } from '../../messaging/model';
import { coversBranch } from './creditSpend';
import { keptProfile } from './customerIds';
import { erasingProfiles } from './customerScope';
import { readOrderProjection } from './orderLifecycle';
import { voucherEnded } from './voucherEdits';

/**
 * Gift voucher codes at the desk (rules: docs/commerce/vouchers.md). A code is money: it is read here and
 * nowhere else, it never leaves in a refusal, a log or a history row (those carry the mask), and wrong ones
 * are counted per staff member. Refusals are answers, not errors, so the count is kept.
 */

type Voucher = Doc<'vouchers'>;

const masked = { maskedCode: v.string() };
export const voucherRefusal = v.union(
  v.object({ code: v.union(v.literal('VOUCHER_NOT_FOUND'), v.literal('VOUCHER_TRIES'), v.literal('RETURN_IN_PROGRESS')) }),
  v.object({ code: v.literal('VOUCHER_EXPIRED'), ...masked, expiredAt: v.number() }),
  v.object({ code: v.union(v.literal('VOUCHER_PAUSED'), v.literal('VOUCHER_DISABLED'), v.literal('VOUCHER_REPLACED'), v.literal('VOUCHER_USED_UP')), ...masked }),
  v.object({ code: v.literal('VOUCHER_WRONG_BRANCH'), ...masked, branchName: v.string() }),
  v.object({ code: v.literal('VOUCHER_NOT_ALLOWED'), reason: v.union(v.literal('roomStay'), v.literal('sellsVoucherValue')) }),
  v.object({ code: v.literal('VOUCHER_LIMIT'), max: v.number() }),
);
export type VoucherRefusal = Infer<typeof voucherRefusal>;

/** Why the voucher can't pay now, or null: the same rule as payment (benefitUse voucherSpendable), said in words staff can act on. */
export function voucherProblem(voucher: Voucher, maskedCode: string, now: number): VoucherRefusal | null {
  if (voucherEnded(voucher, now)) return { code: 'VOUCHER_EXPIRED', maskedCode, expiredAt: voucher.effectiveExpiresAt ?? now };
  if (voucher.status !== 'active') return { code: 'VOUCHER_DISABLED', maskedCode };
  if (voucher.pendingReturnId) return { code: 'RETURN_IN_PROGRESS' };
  if (voucher.pause) return { code: 'VOUCHER_PAUSED', maskedCode };
  return voucher.paidBalance + voucher.goodwillBalance > 0 ? null : { code: 'VOUCHER_USED_UP', maskedCode };
}

/**
 * The voucher a typed or scanned code belongs to, at the branch the bill sells at (`branchId`), or why not. Every
 * failed look-up counts towards this person's ten a minute, whatever the reason; past it nothing is looked up.
 */
export async function voucherForCode(
  ctx: MutationCtx, actor: StaffActor, typed: string, branchId: Id<'branches'> | undefined, now: number, usable: boolean,
): Promise<{ voucher: Voucher; codeId: Id<'voucherCodes'> } | { refused: VoucherRefusal }> {
  const key = `voucher-code:${actor.tokenIdentifier}`;
  if (await rateLimitReached(ctx, key, WRONG_CODES.limit)) return { refused: { code: 'VOUCHER_TRIES' } };
  const refused = async (refusal: VoucherRefusal) => {
    await enforceRateLimit(ctx, key, WRONG_CODES.limit, WRONG_CODES.windowMs);
    return { refused: refusal };
  };
  const code = normalizeVoucherCode(typed);
  const row = code ? await ctx.db.query('voucherCodes').withIndex('by_code', q => q.eq('code', code)).first() : null;
  const voucher = row && await ctx.db.get(row.voucherId);
  if (!row || !voucher || isCredit(voucher)) return await refused({ code: 'VOUCHER_NOT_FOUND' });
  if (voucher.branchId !== branchId || !coversBranch(actor, voucher.branchId)) {
    return await refused({ code: 'VOUCHER_WRONG_BRANCH', maskedCode: row.mask, branchName: (await ctx.db.get(voucher.branchId))?.name ?? 'another branch' });
  }
  if (row._id !== voucher.activeCodeId) return await refused({ code: 'VOUCHER_REPLACED', maskedCode: row.mask });
  const problem = usable ? voucherProblem(voucher, row.mask, now) : null;
  return problem ? await refused(problem) : { voucher, codeId: row._id };
}

/** Its code's mask, for screens and history. A voucher without a code (an invite reward) has none. */
export async function voucherMask(ctx: QueryCtx, voucher: Voucher) {
  const row = voucher.activeCodeId ? await readOrderProjection(ctx, () => ctx.db.get(voucher.activeCodeId!)) : null;
  return row?.voucherId === voucher._id ? row.mask : '••••';
}

/** Who a voucher is for: its guest's own profile, and the name staff wrote. Nobody once that guest is being erased. */
export async function voucherReceiver(ctx: QueryCtx, voucher: Voucher) {
  if ((await erasingProfiles(ctx, [voucher.customerId])).size) return { customer: null, name: null };
  return { customer: voucher.customerId ? await readOrderProjection(ctx, () => keptProfile(ctx, voucher.customerId!)) : null, name: voucher.name ?? null };
}
