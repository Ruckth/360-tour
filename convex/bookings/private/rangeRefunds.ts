import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { refuse } from '../../shared/refuse';

export async function requestStayStripeRefund(
  ctx: MutationCtx,
  payment: Doc<'bookingPayments'>,
  amount: number,
  reason: string,
) {
  if (payment.origin !== 'online' || !payment.providerPaymentIntentId) refuse('refused', 'The source is not a Stripe payment.');
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > payment.amount - payment.refunded) refuse('refused', 'Invalid Stripe refund amount.');
  if (payment.rangeRefund && payment.rangeRefund.status !== 'succeeded') refuse('refused', 'Review the existing Stripe refund first.');
  await ctx.db.patch(payment._id, { rangeRefund: { amount, reason, status: 'pending', refundedBefore: payment.refunded } });
  const noted = await ctx.db.query('stayRefundRequests').withIndex('by_paymentId', q => q.eq('paymentId', payment._id)).unique();
  if (noted) await ctx.db.patch(noted._id, { requestedAt: Date.now(), refundId: undefined });
  else await ctx.db.insert('stayRefundRequests', { paymentId: payment._id, requestedAt: Date.now() });
  await ctx.scheduler.runAfter(0, internal.bookings.payments.stripe.refundRangedPayment, { paymentId: payment._id, attempt: 0 });
}
