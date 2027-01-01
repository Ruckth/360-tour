import { v } from 'convex/values';
import { adminQuery, canAccessResortDesk, publicQuery, worksAtResort } from '../auth/model';
import { appointmentStay, whatsappAnswer, whatsappReady } from './model';

/** Whether the booking forms and staff sheets offer booking updates on WhatsApp. */
export const whatsappUpdatesReady = publicQuery({
	reason: 'Anonymous booking forms show the WhatsApp tick box only when it can be honoured; answers yes or no.',
	args: {},
	returns: v.boolean(),
	handler: async (ctx) => await whatsappReady(ctx),
});

/** What the guest of this stay or appointment said to WhatsApp updates, as the sender reads it. `byGuest`: they ticked it themselves. */
export const whatsappSaid = adminQuery({
	right: ['operations', 'bookings'],
	args: { record: v.union(v.object({ bookingId: v.id('bookings') }), v.object({ appointmentId: v.id('appointments') })) },
	returns: v.union(v.null(), v.object({ is: v.union(v.literal('yes'), v.literal('no'), v.literal('stopped'), v.literal('none')), at: v.union(v.null(), v.number()), byGuest: v.boolean(), ofStay: v.boolean() })),
	handler: async (ctx, { record }) => {
		if (!await ('bookingId' in record ? canAccessResortDesk(ctx, 'bookings') : worksAtResort(ctx, ctx.operationsAccess))) return null;
		const stay = 'bookingId' in record ? await ctx.db.get(record.bookingId) : null, appointment = 'bookingId' in record ? null : await ctx.db.get(record.appointmentId);
		const found = stay ?? appointment;
		if (!found) return null;
		const answer = await whatsappAnswer(ctx, found, appointment && await appointmentStay(ctx, appointment));
		return { is: answer.is, at: 'at' in answer ? answer.at : null, byGuest: answer.is === 'yes' && answer.by === 'guest', ofStay: answer.is === 'yes' && answer.ofStay };
	},
});
