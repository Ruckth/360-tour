import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { canAccessGuestRegistration, type StaffActor } from '../../auth/model';
import { resolvePropertyIntake } from '../../settings/model';
import { refuse } from '../../shared/refuse';

/** Guest rows of one booking and villa looked at (the register's own limit). */
const ROSTER_ROWS = 200;

const rowsOf = (ctx: QueryCtx, booking: Pick<Doc<'bookings'>, '_id' | 'propertyId'>) => ctx.db.query('stayingGuests')
  .withIndex('by_bookingId_and_propertyId', q => q.eq('bookingId', booking._id).eq('propertyId', booking.propertyId)).take(ROSTER_ROWS);

/**
 * What the guest register says about a stay, in counts only: no name, no document. `needed` false: the
 * villa keeps no register. A record removed after its retention time still counts as registered.
 */
export async function stayRegisterState(ctx: QueryCtx, booking: Pick<Doc<'bookings'>, '_id' | 'propertyId' | 'guests'>) {
  const [profile, rows] = await Promise.all([
    resolvePropertyIntake(ctx, booking.propertyId),
    rowsOf(ctx, booking),
  ]);
  const registered = rows.filter(row => row.status === 'registered' || row.status === 'expired').length;
  return { needed: profile.enabled, registered, expected: booking.guests, complete: !profile.enabled || registered >= booking.guests };
}

/** The guests on the register of a stay, who go along when it moves to another villa. A guest who was removed stays where that happened. */
async function guestsToMove(ctx: QueryCtx, booking: Pick<Doc<'bookings'>, '_id' | 'propertyId'>) {
  return (await rowsOf(ctx, booking)).filter(row => row.status !== 'removed');
}

/**
 * Whether this person may take a stay's registered guests to another villa. Not into a register they may open out of one
 * they may not: they would read there what was closed to them.
 */
const mayTakeAlong = async (ctx: QueryCtx, actor: StaffActor, from: Id<'properties'>, to: Id<'properties'>) =>
  !await canAccessGuestRegistration(ctx, actor, to) || await canAccessGuestRegistration(ctx, actor, from);

/** For the question before a stay moves: how many guests would go along, in counts only, whether this person may move them, and whether the other villa keeps a register to open them in. */
export async function movingGuests(ctx: QueryCtx, actor: StaffActor, booking: Pick<Doc<'bookings'>, '_id' | 'propertyId'>, to: Id<'properties'>) {
  const guests = await guestsToMove(ctx, booking);
  if (!guests.length) return null;
  return { count: guests.length, registered: guests.filter(guest => guest.status !== 'pending').length, allowed: await mayTakeAlong(ctx, actor, booking.propertyId, to), registerThere: (await resolvePropertyIntake(ctx, to)).enabled };
}

/**
 * Moves the registered guests with their stay. Their private records are not read, copied or touched: a record hangs on
 * the guest, and keeps its answers, document number and the day it is deleted. The register's history says who moved
 * whom, from which villa to which. `back`: whoever just moved them takes that back, and nothing on them changed since.
 */
export async function moveStayingGuests(ctx: MutationCtx, booking: Pick<Doc<'bookings'>, '_id' | 'propertyId'>, to: Id<'properties'>, actor: StaffActor, back = false) {
  const guests = await guestsToMove(ctx, booking);
  if (guests.length && !back && !await mayTakeAlong(ctx, actor, booking.propertyId, to)) refuse('refused', 'This stay’s guests are on the guest register of a villa you can’t open. Ask somebody who can to move it.');
  for (const guest of guests) {
    const revision = guest.revision + 1;
    await ctx.db.patch(guest._id, { propertyId: to, revision });
    await ctx.db.insert('occupantRegistrationEvents', {
      bookingId: booking._id, propertyId: to, fromPropertyId: booking.propertyId, occupantId: guest._id, revision, kind: 'moved', actor: actor.email, at: Date.now(),
    });
  }
  return guests.length;
}
