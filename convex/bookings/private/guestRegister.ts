import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { resolvePropertyIntake } from '../../settings/model';

/** Guest rows of one booking and villa looked at (the register's own limit). */
const ROSTER_ROWS = 200;

/**
 * What the guest register says about a stay, in counts only: no name, no document. `needed` false: the
 * villa keeps no register. A record removed after its retention time still counts as registered.
 */
export async function stayRegisterState(ctx: QueryCtx, booking: Pick<Doc<'bookings'>, '_id' | 'propertyId' | 'guests'>) {
  const [profile, rows] = await Promise.all([
    resolvePropertyIntake(ctx, booking.propertyId),
    ctx.db.query('stayingGuests').withIndex('by_bookingId_and_propertyId', q => q.eq('bookingId', booking._id).eq('propertyId', booking.propertyId)).take(ROSTER_ROWS),
  ]);
  const registered = rows.filter(row => row.status === 'registered' || row.status === 'expired').length;
  return { needed: profile.enabled, registered, expected: booking.guests, complete: !profile.enabled || registered >= booking.guests };
}
