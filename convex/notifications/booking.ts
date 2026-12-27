import { v } from 'convex/values';
import { publicQuery } from '../auth/model';
import { whatsappReady } from './model';

/** Whether the booking forms and staff sheets offer booking updates on WhatsApp. */
export const whatsappUpdatesReady = publicQuery({
	reason: 'Anonymous booking forms show the WhatsApp tick box only when it can be honoured; answers yes or no.',
	args: {},
	returns: v.boolean(),
	handler: async (ctx) => await whatsappReady(ctx),
});
