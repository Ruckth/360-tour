import { v } from 'convex/values';
import { staffMutation } from '../../auth/model';
import { assertCustomerCanLink } from '../private/customerAccess';
import { requirePayerWithinReach, requireReach } from '../private/customerScope';
import { linkOrderCustomer } from '../private/customerModel';
import { swapOwnerArgs, editableOrder, refreshOrder } from '../private/orderModel';
import { memberPricesStale } from '../private/membershipModel';

/**
 * Links a customer to the order (a new order if none is given). The booking's guest is left as
 * it is: the payer and the guest can be different people. Bumps the revision, so a payment
 * reviewed before the change must be reviewed again.
 */
export const linkCustomer = staffMutation({
  capability: 'checkout',
	args: { ...swapOwnerArgs, orderId: v.optional(v.id('orders')), customerId: v.id('customers') },
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		// Refuses missing, archived and merged-away profiles (customers.ts contract); never redirects a merged id.
		await requireReach(ctx, admin, args.customerId, { created: true });
		const customer = assertCustomerCanLink(await ctx.db.get(args.customerId));
		const order = await editableOrder(ctx, args.orderId, admin, args.swapOwner);
		if (order.customerId !== customer._id) await requirePayerWithinReach(ctx, admin, order);
		await linkOrderCustomer(ctx, order, customer, admin.email);
		// A member's prices apply as soon as they are the payer (Customers Phase 4d); a friend offer re-checks who may use it.
		if (order.promotion?.invite || await memberPricesStale(ctx, order._id)) await refreshOrder(ctx, order._id);
		return { orderId: order._id };
	}
});
