import { v } from 'convex/values';
import { staffMutation } from '../../auth/model';
import { orderForWrite } from '../private/orderModel';

/** Allocate an empty order when the first item needs approval. No charge is created. */
export const createOrder = staffMutation({
  capability: 'checkout', args: { customerId: v.optional(v.id('customers')) }, handler: async (ctx, args) => {
 const order = await orderForWrite(ctx, { customerId: args.customerId }, ctx.staff);
 return { orderId: order._id };
} });
