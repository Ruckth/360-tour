import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { refuse } from '../../shared/refuse';
import { stayMoney } from '../../shared/stayMoney';
import type { RefundInput } from './stayCorrections';

export async function requestStayStripeRefund(
  ctx: MutationCtx,
  payment: Doc<'bookingPayments'>,
  amount: number,
  reason: string,
  /** The staff's choice about telling the guest: kept, as Stripe confirms the return later. */
  tell?: boolean,
) {
  if (payment.origin !== 'online' || !payment.providerPaymentIntentId) refuse('refused', 'The source is not a Stripe payment.');
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > payment.amount - payment.refunded) refuse('refused', 'Invalid Stripe refund amount.');
  if (payment.rangeRefund && payment.rangeRefund.status !== 'succeeded') refuse('refused', 'Review the existing Stripe refund first.');
  await ctx.db.patch(payment._id, { rangeRefund: { amount, reason, status: 'pending', refundedBefore: payment.refunded, ...(tell === false ? { quiet: true } : {}) } });
  const noted = await ctx.db.query('stayRefundRequests').withIndex('by_paymentId', q => q.eq('paymentId', payment._id)).unique();
  if (noted) await ctx.db.patch(noted._id, { requestedAt: Date.now(), refundId: undefined });
  else await ctx.db.insert('stayRefundRequests', { paymentId: payment._id, requestedAt: Date.now() });
  await ctx.scheduler.runAfter(0, internal.bookings.payments.stripe.refundRangedPayment, { paymentId: payment._id, attempt: 0 });
}

/**
 * The refund rows of a price-range stay that were paid online go back through Stripe, which confirms them later. Returns the
 * rest, which staff gave back themselves: all of them for any other stay.
 */
export async function requestStripeRows(ctx: MutationCtx, booking: Doc<'bookings'>, refunds: readonly RefundInput[], tell?: boolean): Promise<RefundInput[]> {
  const recorded: RefundInput[] = [];
  for (const refund of refunds) {
    if (!booking.rangeOffer || refund.method !== 'stripe') { recorded.push(refund); continue; }
    const source = refund.paymentId ? await ctx.db.get(refund.paymentId) : null;
    if (!source || source.bookingId !== booking._id || source.currency !== refund.currency ||
      refund.amount > stayMoney(booking).net || !refund.reason.trim()) refuse('refused', 'Select the original Stripe payment and give the refund reason.');
    await requestStayStripeRefund(ctx, source, refund.amount, refund.reason.trim(), tell);
  }
  return recorded;
}
