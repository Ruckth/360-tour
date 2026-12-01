import { type Infer, v } from 'convex/values';
import { Resend } from 'resend';
import { internalAction, internalMutation, type ActionCtx } from '../auth/model';
import { fromHeader, loadSettings, ownerNotificationEmail } from '../settings/model';
import { sendLifecycleEmail } from './private/emails';

import { confirmationDetails, deliveryAttempt } from './validators';
import { guestConfirmation, ownerConfirmation } from './private/confirmationMessage';
import { prepareDelivery, finishDelivery, recoverDelivery } from './private/confirmationDelivery';
import { internal } from '../_generated/api';

// Older in-flight scheduled sends carry a snapshot instead of a delivery reference.
export const sendBookingConfirmation = internalAction({
    args: { ...confirmationDetails, delivery: v.optional(v.object(deliveryAttempt)) },
    handler: async (ctx, args) => {
        if (args.delivery) return await dispatchConfirmation(ctx, args.delivery);
        const settings = await loadSettings(ctx);
        const apiKey = process.env.RESEND_API_KEY;
        const emailFrom = process.env.EMAIL_FROM;
        const to = args.guestEmail;
        if (!apiKey || !emailFrom || !to) return { sent: false, reason: 'no_api_key' };
        const { error } = await new Resend(apiKey).emails.send({ from: fromHeader(emailFrom, settings), to, ...guestConfirmation(args, settings) });
        return error ? { sent: false, reason: error.message } : { sent: true };
    }
});

export const sendOwnerNotification = internalAction({
    args: { ...confirmationDetails, guestPhone: v.string(), delivery: v.optional(v.object(deliveryAttempt)) },
    handler: async (ctx, args) => {
        if (args.delivery) return await dispatchConfirmation(ctx, args.delivery);
        const settings = await loadSettings(ctx);
        const apiKey = process.env.RESEND_API_KEY;
        const emailFrom = process.env.EMAIL_FROM;
        const to = ownerNotificationEmail(settings);
        if (!apiKey || !emailFrom || !to) return { sent: false, reason: 'missing_config' };
        const { error } = await new Resend(apiKey).emails.send({ from: fromHeader(emailFrom, settings), to, ...ownerConfirmation(args) });
        return error ? { sent: false, reason: error.message } : { sent: true };
    }
});

export const prepareConfirmation = internalMutation({ args: deliveryAttempt, handler: prepareDelivery });
export const finishConfirmation = internalMutation({
    args: { ...deliveryAttempt, providerId: v.optional(v.string()), issue: v.optional(v.string()) },
    handler: finishDelivery,
});
export const recoverConfirmation = internalMutation({ args: deliveryAttempt, handler: recoverDelivery });

async function dispatchConfirmation(ctx: ActionCtx, args: { [K in keyof typeof deliveryAttempt]: Infer<(typeof deliveryAttempt)[K]> }): Promise<void> {
    const message = await ctx.runMutation(internal.bookings.emails.prepareConfirmation, args);
    if (!message) return;
    let providerId: string | undefined;
    let issue: string | undefined;
    try {
        const { data, error } = await new Resend(process.env.RESEND_API_KEY).emails.send(message, {
            idempotencyKey: `booking-confirmation/${args.deliveryId}/${args.generation}`,
        });
        providerId = data?.id;
        if (!providerId) issue = error?.message ?? 'Provider returned no delivery ID.';
    } catch {
        issue = 'Email provider did not confirm the send.';
    }
    await ctx.runMutation(internal.bookings.emails.finishConfirmation, { ...args, providerId, issue });
}

export const sendCancellation = internalAction({
	args: { bookingId: v.id('bookings'), attempt: v.optional(v.number()) },
	handler: async (ctx, args) => await sendLifecycleEmail(ctx, args.bookingId, 'cancellation', args.attempt)
});

export const sendPreArrival = internalAction({
	args: { bookingId: v.id('bookings'), attempt: v.optional(v.number()) },
	handler: async (ctx, args) => await sendLifecycleEmail(ctx, args.bookingId, 'preArrival', args.attempt)
});

export const sendBookingUpdated = internalAction({
	args: { bookingId: v.id('bookings'), attempt: v.optional(v.number()) },
	handler: async (ctx, args) => await sendLifecycleEmail(ctx, args.bookingId, 'updated', args.attempt)
});

export const sendReviewRequest = internalAction({
	args: { bookingId: v.id('bookings'), attempt: v.optional(v.number()) },
	handler: async (ctx, args) => await sendLifecycleEmail(ctx, args.bookingId, 'review', args.attempt)
});
