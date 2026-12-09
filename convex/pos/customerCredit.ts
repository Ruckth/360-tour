// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import { ConvexError, v } from 'convex/values';
import { staffMutation, staffQuery } from '../auth/model';
import { listBranchesForAccess } from '../branches/model';
import { adjust } from '../commerce/model';
import { editReasons } from '../shared/commerce/reasons';
import { requireCompanyScope } from './private/customerAccess';
import { maskVoucherCodes } from '../shared/voucherCode';
import { CREDIT_ACCOUNTS_ALL, creditAccounts, creditAt, creditUsable, creditWriter, openCreditAccount } from './private/customerCredit';

/**
 * Prepaid guest credit on the customer profile (Customers Phase 4c-a): what each branch holds and a
 * manager's adjustment with a reason. Company-wide staff with the customers capability, as the rest of
 * Customers; adjusting also needs `approve` (a manager or owner, so the adjustment is manager-approved
 * as made). No credit account id reaches the browser: the account is found by customer and branch.
 */

function requireAdjuster(staff: { companyScope: boolean; capabilities: { approve: boolean } }) {
	requireCompanyScope(staff);
	if (!staff.capabilities.approve) throw new ConvexError('Adjusting credit needs a manager.');
}

/**
 * The adjustment dialog: each branch credit can be held at (every branch that isn't archived) with the
 * customer's credit there, from one range of at most 51 accounts (`partial` when there are more, so a
 * branch's figure may be low). `branchId`: the chosen branch, read on its own (`selected`): its exact
 * balance and the adjusted credit on its primary account, which is all a removal may take.
 * Reads: the branch list (at most 500), that range, and at most five accounts for the chosen branch.
 */
export const creditOptions = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), branchId: v.optional(v.id('branches')) },
	handler: async (ctx, { customerId, branchId }) => {
		requireAdjuster(ctx.staff);
		const [branches, accounts] = await Promise.all([listBranchesForAccess(ctx, ctx.staff), creditAccounts(ctx, customerId)]);
		const chosen = branchId && branches.some(branch => branch._id === branchId) ? branchId : branches.length === 1 ? branches[0]._id : null;
		const selected = chosen ? await creditAt(ctx, customerId, chosen) : null;
		return {
			branches: branches.map(branch => ({
				branchId: branch._id, name: branch.name,
				balance: accounts.slice(0, CREDIT_ACCOUNTS_ALL).filter(account => account.branchId === branch._id)
					.reduce((sum, account) => sum + account.paidBalance + account.goodwillBalance, 0),
			})),
			selected: chosen && selected ? { branchId: chosen, balance: selected.balance, removable: selected.removable, partial: selected.partial } : null,
			partial: accounts.length > CREDIT_ACCOUNTS_ALL,
			usable: await creditUsable(ctx, ctx.staff),
		};
	}
});

/**
 * Adds or removes adjusted credit for the customer at a branch, with a reason and a description,
 * through Checkout's adjustment engine (audited in `commerceAdjustments`, its ledger entry on the
 * account). Every adjustment is on the branch's primary account (the oldest; the first addition opens
 * it), and a removal takes only the adjusted credit on it. Returns the branch's balance.
 * `clientKey`: the same request again returns the balance now; the key with a different change,
 * amount, branch or reason is refused.
 */
export const adjustCredit = staffMutation({
	capability: 'customers',
	args: {
		customerId: v.id('customers'), branchId: v.id('branches'), change: v.union(v.literal('add'), v.literal('remove')),
		amount: v.number(), reasonCode: v.string(), reasonText: v.string(), clientKey: v.string(),
	},
	handler: async (ctx, args) => {
		requireAdjuster(ctx.staff);
		const reasonText = args.reasonText.trim();
		if (!editReasons.some(reason => reason === args.reasonCode) || !reasonText) throw new ConvexError('Choose a reason and describe it.');
		const customer = await ctx.db.get(args.customerId);
		if (!customer) throw new ConvexError('Customer not found.');
		if (customer.mergedInto) throw new ConvexError('This profile was merged. Adjust credit on the profile it was merged into.');
		if (customer.archivedAt) throw new ConvexError('Restore this profile before adjusting its credit.');
		const kind = args.change === 'add' ? 'addGoodwill' as const : 'removeGoodwill' as const;
		// A retry of an applied adjustment is checked against the recorded one here: the engine would see the account's newer revision.
		const applied = await ctx.db.query('commerceAdjustments').withIndex('by_requesterKey_and_clientKey', q =>
			q.eq('requesterKey', ctx.staff.tokenIdentifier).eq('clientKey', args.clientKey)).unique();
		if (applied) {
			const accountId = ctx.db.normalizeId('vouchers', applied.targetId);
			const account = accountId ? await ctx.db.get(accountId) : null;
			const same = account?.customerId === customer._id && account.branchId === args.branchId && applied.kind === kind &&
				applied.goodwillFaceValueDelta === (kind === 'addGoodwill' ? args.amount : -args.amount) &&
				applied.reasonCode === args.reasonCode && applied.reasonText === maskVoucherCodes(reasonText);
			if (!same) throw new ConvexError({ code: 'ADJUSTMENT_KEY_CONFLICT', message: 'This request key was used for a different edit.' });
			return { balance: (await creditAt(ctx, customer._id, args.branchId)).balance };
		}
		const branch = await ctx.db.get(args.branchId);
		if (!branch || branch.state === 'archived') throw new ConvexError('Choose a branch.');
		const { primary } = await creditAt(ctx, customer._id, branch._id);
		const account = primary ?? (kind === 'addGoodwill' ? await openCreditAccount(ctx, customer._id, branch._id) : null);
		if (!account) throw new ConvexError({ code: 'CREDIT_REMOVE_TOO_MUCH', message: 'There is no adjusted credit to remove at this branch.' });
		const result = await adjust(ctx, ctx.staff, {
			target: { targetType: 'voucher', targetId: account._id }, kind,
			input: { amount: args.amount }, expectedRevision: account.revision, clientKey: args.clientKey,
			reasonCode: args.reasonCode, reasonText,
		}, creditWriter);
		// Company-wide managers and owners apply directly; a request for approval is never made here.
		if (result.status !== 'applied') throw new Error('A credit adjustment must apply directly.');
		return { balance: (await creditAt(ctx, customer._id, branch._id)).balance };
	}
});
