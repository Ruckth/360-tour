import { v } from 'convex/values';
import { staffMutation } from '../../auth/model';
import { assertCustomerCanLink } from '../private/customerAccess';
import { linkOrderCustomer } from '../private/customerModel';
import { swapOwnerArgs, editableOrder } from '../private/orderModel';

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
		const customer = assertCustomerCanLink(await ctx.db.get(args.customerId));
		const order = await editableOrder(ctx, args.orderId, admin, args.swapOwner);
		await linkOrderCustomer(ctx, order, customer, admin.email);
		return { orderId: order._id };
	}
});
