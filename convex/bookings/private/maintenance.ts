import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import { type MutationCtx } from '../../_generated/server';
import { paymentLocked } from '../../pos/model';
import { holdLapsed } from '../../shared/stayHold';
import { releaseBookingDates } from './availabilityWrites';
import { writeBooking } from './money';

export async function expireHold(ctx: MutationCtx, booking: Doc<'bookings'>) {
  // A guest transfer check holds the dates; closing the check runs this again (bookings/transferChecks.ts).
  if (!holdLapsed(booking, Date.now())) return false;
  // Its bill is being paid: the money may be in the drawer already. The hourly sweep looks again once that payment ended.
  const bill = booking.deskCollectionOrderId && await ctx.db.get(booking.deskCollectionOrderId);
  if (bill && paymentLocked(bill)) return false;
  await releaseBookingDates(ctx, booking);
  // Keep the session identity/amount: a delayed signed payment webhook may still recover
  // this stay, after rechecking that no other booking has taken its nights.
  await writeBooking(
    ctx,
    booking,
    { status: 'cancelled', cancelledAt: Date.now(), cancelledBy: 'system:expiry', stripeCheckoutUrl: undefined },
    { actor: 'system:expiry', kind: 'pending_expired' }
  );
  await ctx.runMutation(internal.pos.stayExtraRows.drop, { bookingId: booking._id, actor: 'system:expiry', why: 'The hold ran out' });
  return true;
}
