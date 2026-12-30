import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { assertMoney } from '../../shared/money';
import { voucherSpendable } from './benefitUse';
import { customerProfiles, samePerson } from './customerIds';
import { readOrderProjection } from './orderLifecycle';

/**
 * An inviter's reward is resort credit that expires, a goodwill-only voucher
 * with source `{ kind: 'referral', creditId }` at the default branch, under the current commerce terms.
 * It has no code: Checkout offers it on its own guest's bill (`rewardsToSpend`, never on a stay,
 * `canSpendVoucher`) and spends it on nobody else's (`assertOwnReward`). The Wallet, the staff profile and the timeline show it as REFERRAL_CREDIT_LABEL.
 * The referral ledger's issue sweep (marketing/referralLedger.ts) calls these for guest reward lines.
 */
export const REFERRAL_CREDIT_LABEL = 'Resort credit · from invites';

function refuse(code: string, message: string): never {
	throw new ConvexError({ code, message });
}

/** Rewards read for one guest at one branch, the newest first. */
const REWARDS_READ = 50;

/** An invite reward without a code: its guest's own, wherever it is paid with. One staff gave a code is an ordinary voucher. */
export const isOwnReward = (voucher: Doc<'vouchers'>) => voucher.source.kind === 'referral' && !voucher.activeCodeId;

/** What a guest can spend of their invite rewards at a branch now, the soonest end first (profiles merged into theirs too). */
export async function rewardsToSpend(ctx: QueryCtx, customerId: Id<'customers'>, branchId: Id<'branches'>, now: number) {
	const profiles = await readOrderProjection(ctx, () => customerProfiles(ctx, customerId));
	const rows = await Promise.all(profiles.map(profile => readOrderProjection(ctx, () => ctx.db.query('vouchers')
		.withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', profile._id).eq('source.kind', 'referral').eq('branchId', branchId))
		.order('desc').take(REWARDS_READ))));
	return rows.flat()
		.filter(voucher => isOwnReward(voucher) && voucherSpendable(voucher, now) && voucher.paidBalance + voucher.goodwillBalance > 0)
		.sort((a, b) => (a.effectiveExpiresAt ?? Infinity) - (b.effectiveExpiresAt ?? Infinity));
}

/** Its id alone never spends a reward (receipts show ids): only the bill of the guest who earned it does. */
export async function assertOwnReward(ctx: QueryCtx, voucher: Doc<'vouchers'>, payer: Doc<'customers'>) {
	if (!voucher.customerId || !await samePerson(ctx, voucher.customerId, payer._id)) {
		refuse('voucher_changed', 'This invite credit belongs to another guest. Take it off this bill.');
	}
}

/**
 * Voucher terms come from the caller (commerce `readDefaultBranch` + `readCommerceSettings`): importing
 * commerce/model here would close an import cycle through pos/model.
 */
type ReferralCreditCommerce = Pick<Doc<'vouchers'>, 'branchId' | 'settingsRevision' | 'terms'>;

export async function issueReferralCredit(ctx: MutationCtx, input: {
	customerId: Id<'customers'>; amount: number; expiresAt: number; creditId: Id<'affiliateCredits'>; actor: string;
	commerce: ReferralCreditCommerce;
	/** Names one of several vouchers on a credit (the reward and each milestone bonus); one per credit without it. */
	key?: string;
}): Promise<Id<'vouchers'>> {
	assertMoney(input.amount, 'Referral credit');
	const now = Date.now();
	if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now) refuse('REFERRAL_CREDIT_EXPIRY', 'Referral credit must expire in the future.');
	const sourceKey = input.key ? `referral:${input.creditId}:${input.key}` : `referral:${input.creditId}`;
	// One voucher per referral credit (and key): a retried issue returns the first one.
	const issued = await ctx.db.query('voucherEntries').withIndex('by_sourceKey', q => q.eq('sourceKey', sourceKey)).first();
	if (issued) return issued.voucherId;
	const customer = await ctx.db.get(input.customerId);
	if (!customer) refuse('CUSTOMER_NOT_FOUND', 'Customer not found.');
	const voucherId = await ctx.db.insert('vouchers', {
		faceValue: input.amount, paidBalance: 0, goodwillBalance: input.amount,
		issuedExpiresAt: input.expiresAt, effectiveExpiresAt: input.expiresAt,
		status: 'active', branchId: input.commerce.branchId, customerId: input.customerId, name: REFERRAL_CREDIT_LABEL,
		source: { kind: 'referral', creditId: input.creditId }, revision: 0,
		settingsRevision: input.commerce.settingsRevision, terms: input.commerce.terms,
	});
	await ctx.db.insert('voucherEntries', {
		voucherId, kind: 'issue', sourceKey, before: { paid: 0, goodwill: 0 }, after: { paid: 0, goodwill: input.amount },
		guestFact: { key: 'issued', args: { amount: input.amount } }, actor: input.actor, createdAt: now,
	});
	return voucherId;
}

/**
 * Takes back what is left of a referral credit (spent credit stays spent), or at most `amount` of it.
 * The voucher is revoked once nothing is left on it. Returns the amount taken back.
 */
export async function revokeReferralCredit(ctx: MutationCtx, input: { voucherId: Id<'vouchers'>; actor: string; reason: string; amount?: number }): Promise<number> {
	const voucher = await ctx.db.get(input.voucherId);
	if (!voucher || voucher.source.kind !== 'referral') refuse('VOUCHER_NOT_FOUND', 'Referral credit not found.');
	const reason = input.reason.trim();
	if (!reason || reason.length > 500) refuse('INVALID_REASON', 'Enter a reason of 1–500 characters.');
	if (input.amount !== undefined) assertMoney(input.amount, 'Referral credit taken back');
	if (voucher.status === 'revoked') return 0;
	const taken = Math.min(voucher.goodwillBalance, input.amount ?? voucher.goodwillBalance);
	if (taken <= 0 && input.amount !== undefined) return 0;
	const before = { paid: voucher.paidBalance, goodwill: voucher.goodwillBalance };
	const after = { paid: before.paid, goodwill: before.goodwill - taken };
	const revoked = after.goodwill === 0 && after.paid === 0;
	const revision = voucher.revision + 1;
	await ctx.db.patch(voucher._id, { goodwillBalance: after.goodwill, ...(revoked ? { status: 'revoked' as const } : {}), revision } satisfies Partial<Doc<'vouchers'>>);
	await ctx.db.insert('voucherEntries', {
		voucherId: voucher._id, kind: 'revoke', sourceKey: `referral-revoke:${voucher._id}:${revision}`,
		before, after, guestFact: { key: revoked ? 'cancelled' : 'goodwillRemoved' }, actor: input.actor,
		reasonText: reason, createdAt: Date.now(),
	});
	return taken;
}
