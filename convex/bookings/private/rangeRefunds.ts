import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';

export async function requestStayStripeRefund(
  ctx: MutationCtx,
  payment: Doc<'bookingPayments'>,
  amount: number,
  reason: string,
) {
  if (payment.origin !== 'online' || !payment.providerPaymentIntentId) throw new Error('The source is not a Stripe payment.');
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > payment.amount - payment.refunded) throw new Error('Invalid Stripe refund amount.');
  if (payment.rangeRefund && payment.rangeRefund.status !== 'succeeded') throw new Error('Review the existing Stripe refund first.');
  await ctx.db.patch(payment._id, { rangeRefund: { amount, reason, status: 'pending', refundedBefore: payment.refunded } });
  await ctx.scheduler.runAfter(0, internal.bookings.payments.stripe.refundRangedPayment, { paymentId: payment._id, attempt: 0 });
}
