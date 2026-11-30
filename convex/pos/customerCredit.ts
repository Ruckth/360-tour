import { ConvexError, v } from 'convex/values';
import { staffMutation, staffQuery } from '../auth/model';
import { listBranchesForAccess } from '../branches/model';
import { adjust } from '../commerce/model';
import { editReasons } from '../shared/commerce/reasons';
import { requireCompanyScope } from './private/customerAccess';
import { creditAccounts, creditAccountsAt, creditWriter, openCreditAccount } from './private/customerCredit';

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
 * The adjustment dialog: each branch credit can be held at (every branch that isn't archived), with
 * the customer's balance there and how much of it came from adjustments (only that can be removed).
 * Reads: the branch list (at most 500) and one range of at most 51 credit accounts.
 */
export const creditOptions = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		requireAdjuster(ctx.staff);
		const [branches, accounts] = await Promise.all([listBranchesForAccess(ctx, ctx.staff), creditAccounts(ctx, customerId)]);
		return {
			branches: branches.map(branch => {
				const held = accounts.filter(account => account.branchId === branch._id);
				return {
					branchId: branch._id, name: branch.name,
					balance: held.reduce((sum, account) => sum + account.paidBalance + account.goodwillBalance, 0),
					removable: held.reduce((sum, account) => sum + account.goodwillBalance, 0),
				};
			}),
			partial: accounts.length > 50,
		};
	}
});

/**
 * Adds or removes adjusted credit for the customer at a branch, with a reason and a description, through Checkout's
 * adjustment engine (audited in `commerceAdjustments`, its ledger entry on the account). The first
 * addition opens the account. Removal takes only adjusted credit, from the oldest account that holds it.
 * `clientKey` makes a retry replay the first result.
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
		// A retry of an applied adjustment returns the balance now; the engine would see the account's newer revision.
		const applied = await ctx.db.query('commerceAdjustments').withIndex('by_requesterKey_and_clientKey', q =>
			q.eq('requesterKey', ctx.staff.tokenIdentifier).eq('clientKey', args.clientKey)).unique();
		if (applied) {
			const accountId = ctx.db.normalizeId('vouchers', applied.targetId);
			const account = accountId ? await ctx.db.get(accountId) : null;
			if (!account || account.customerId !== customer._id || account.branchId !== args.branchId) throw new ConvexError('This request key was used for a different edit.');
			return { balance: account.paidBalance + account.goodwillBalance };
		}
		const branch = await ctx.db.get(args.branchId);
		if (!branch || branch.state === 'archived') throw new ConvexError('Choose a branch.');
		const accounts = await creditAccountsAt(ctx, customer._id, branch._id);
		const account = args.change === 'remove'
			? accounts.find(row => row.goodwillBalance >= args.amount) ?? accounts[0]
			: accounts[0] ?? await openCreditAccount(ctx, customer._id, branch._id);
		if (!account) throw new ConvexError({ code: 'CREDIT_REMOVE_TOO_MUCH', message: 'There is no adjusted credit to remove at this branch.' });
		const result = await adjust(ctx, ctx.staff, {
			target: { targetType: 'voucher', targetId: account._id }, kind: args.change === 'add' ? 'addGoodwill' : 'removeGoodwill',
			input: { amount: args.amount }, expectedRevision: account.revision, clientKey: args.clientKey,
			reasonCode: args.reasonCode, reasonText,
		}, creditWriter);
		// Company-wide managers and owners apply directly; a request for approval is never made here.
		if (result.status !== 'applied') throw new Error('A credit adjustment must apply directly.');
		const after = await ctx.db.get(account._id);
		return { balance: after ? after.paidBalance + after.goodwillBalance : 0 };
	}
});
