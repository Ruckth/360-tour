import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { stayState } from '../../shared/customerValue';
import { resortMidnight, resortTodayIso } from '../../shared/time';

/** A stay is over at check-out, unless it was cancelled or refunded. Guest points use the same rule. */
export function stayCompletion(booking: Doc<'bookings'>, today: string) {
  return {
    finished: stayState(booking, today) === 'completed' && booking.status !== 'cancelled' && booking.paymentStatus !== 'refunded',
    completedAt: booking.stayStatus === 'checked_out' && booking.stayStatusTransition?.at !== undefined
      ? booking.stayStatusTransition.at : resortMidnight(booking.checkOut),
  };
}

/** A service is over once it was completed and its time has passed, unless it was refunded. */
export function serviceCompletion(appointment: Doc<'appointments'>, now: number) {
  return {
    finished: appointment.status === 'completed' && appointment.end <= now && appointment.paymentStatus !== 'refunded',
    completedAt: appointment.end,
  };
}

/**
 * Affiliates only (guest points keep `serviceCompletion`): whether a visit an order paid still holds up the
 * sale. A cancelled or no-show visit, or one refunded in full, is settled: its money is already out of the
 * referral. A visit still booked, arrived or in service holds the sale open, and so does a completed one
 * until its time has passed.
 */
function visitSettled(appointment: Doc<'appointments'>, now: number): { settled: boolean; completedAt: number | null } {
  if (appointment.status === 'cancelled' || appointment.status === 'no_show' || appointment.paymentStatus === 'refunded') {
    return { settled: true, completedAt: null };
  }
  const done = serviceCompletion(appointment, now);
  return { settled: done.finished, completedAt: done.finished ? done.completedAt : null };
}

/** The same for a stay an order paid: settled once checked out, or when it was cancelled or refunded. */
function staySettled(booking: Doc<'bookings'>, today: string): { settled: boolean; completedAt: number | null } {
  if (booking.status === 'cancelled' || booking.paymentStatus === 'refunded') return { settled: true, completedAt: null };
  const done = stayCompletion(booking, today);
  return { settled: done.finished, completedAt: done.finished ? done.completedAt : null };
}

/**
 * When a referred sale is complete, so its referral money can start its hold. A stay
 * completes at check-out like guest points (`stayCompletion`). An order completes once every visit and
 * stay it pays is settled (`visitSettled`, `staySettled`: over, or cancelled, no-show or refunded), at the
 * latest of its payment and their ends; an order of products and other items alone completes when it was
 * paid. Every line of the order is read, however many.
 */
export async function saleCompletion(
  ctx: QueryCtx,
  sale: { bookingId?: Id<'bookings'>; orderId?: Id<'orders'> },
  now = Date.now(),
): Promise<{ completed: boolean; completedAt: number | null }> {
  const today = resortTodayIso(now);
  const open = { completed: false, completedAt: null };
  if (sale.bookingId) {
    const booking = await ctx.db.get(sale.bookingId);
    if (!booking) return open;
    const target = stayCompletion(booking, today);
    return { completed: target.finished, completedAt: target.finished ? target.completedAt : null };
  }
  const order = sale.orderId ? await ctx.db.get(sale.orderId) : null;
  if (!order || order.paidAt === undefined) return open;
  const appointmentIds = new Set<Id<'appointments'>>();
  const bookingIds = new Set<Id<'bookings'>>();
  for await (const line of ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', order._id))) {
    if (line.appointmentId) appointmentIds.add(line.appointmentId);
    if (line.kind === 'booking' && line.bookingId) bookingIds.add(line.bookingId);
  }
  let completedAt = order.paymentEffectiveAt ?? order.paidAt;
  const settled = [
    ...await Promise.all([...appointmentIds].map(async id => {
      const appointment = await ctx.db.get(id);
      return appointment ? visitSettled(appointment, now) : null;
    })),
    ...await Promise.all([...bookingIds].map(async id => {
      const booking = await ctx.db.get(id);
      return booking ? staySettled(booking, today) : null;
    })),
  ];
  for (const target of settled) {
    if (!target) continue;
    if (!target.settled) return open;
    if (target.completedAt !== null) completedAt = Math.max(completedAt, target.completedAt);
  }
  return { completed: true, completedAt };
}
