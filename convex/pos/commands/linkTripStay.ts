import { staffMutation } from '../../auth/model';
import { executeLinkTripStay } from '../private/lineCommands';
import { linkTripStayArgs } from '../private/orderModel';

export const linkTripStay = staffMutation({
	capability: 'checkout',
	args: linkTripStayArgs.fields,
	handler: async (ctx, args) => executeLinkTripStay(ctx, args, ctx.staff),
});
