import { v } from 'convex/values';
import { staffMutation } from '../../auth/model';
import { swapOwnerArgs, editableOrder, refreshOrder } from '../private/orderModel';
import { requirePayerWithinReach } from '../private/customerScope';
import { memberPricesStale } from '../private/membershipModel';

export const unlinkCustomer = staffMutation({
  capability: 'checkout',
	args: { ...swapOwnerArgs, orderId: v.id('orders') },
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		const order = await editableOrder(ctx, args.orderId, admin, args.swapOwner);
		if (!order.customerId) return { orderId: order._id };
		await requirePayerWithinReach(ctx, admin, order);
		const now = Date.now();
		await ctx.db.patch(order._id, { customerId: undefined, revision: order.revision + 1, updatedAt: now });
		await ctx.db.insert('orderAudit', { orderId: order._id, at: now, actor: admin.email, kind: 'customer_unlinked', customerId: order.customerId });
		// Member prices leave with the member (Customers Phase 4d); a friend offer re-checks who may use it.
		if (order.promotion?.invite || await memberPricesStale(ctx, order._id)) await refreshOrder(ctx, order._id);
		return { orderId: order._id };
	}
});
