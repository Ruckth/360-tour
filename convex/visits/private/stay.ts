import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { canAccessGuestRegistration, canAccessResortDesk, type CustomerActor } from '../../auth/model';
import { stayRegisterState } from '../../bookings/model';
import { readPreferences } from '../../pos/model';
import { MAX_STAY_APPOINTMENTS, readStayAppointments } from '../../services/model';
import { checkoutExpiresAt } from '../../shared/siteSettings';
import { checkoutBalance, stayMoney, unpaidStaySpa } from '../../shared/stayMoney';
import { refuse } from '../../shared/refuse';
import { resortDayRange, resortTodayIso } from '../../shared/time';
import { stayRideRows } from './stayRide';
import { sourceKey, appointmentSource } from './visits';
import type { VisitSubject } from './visits';

export function stayOf(subject: VisitSubject): Doc<'bookings'> {
  if (subject.source.kind !== 'stay') refuse('invalid_input', 'This visit isn\'t a stay.');
  return subject.source.booking;
}

/** The ride to show: the first from today on, else the last one. It stays an appointment. */
async function airportCar(ctx: QueryCtx, bookingId: Id<'bookings'>, customerIds: readonly Id<'customers'>[]) {
  const rides = await stayRideRows(ctx, bookingId);
  const today = resortDayRange().start;
  const ride = rides.find(row => row.start >= today) ?? rides[rides.length - 1];
  if (!ride) return null;
  return {
    visit: sourceKey(appointmentSource(ride)), what: ride.serviceNameSnapshot ?? (await ctx.db.get(ride.serviceId))?.name ?? '', start: ride.start,
    withName: ride.staffNameSnapshot ?? (await ctx.db.get(ride.staffId))?.name ?? null, status: ride.status,
    /** Booked for this visit's customer, so it is one of their own visits. */
    own: ride.attendeeId !== undefined && customerIds.includes(ride.attendeeId),
  };
}

/** What the guest set in their account. Dietary needs can be a health matter, so they need `care`. */
async function preferences(ctx: QueryCtx, actor: CustomerActor, customerId: Id<'customers'> | undefined) {
  const care = actor.permissions.includes('care');
  if (!customerId || !care && !actor.permissions.includes('book')) return null;
  const { preferences: saved } = await readPreferences(ctx, customerId);
  const found = { pillow: saved.pillow, occasion: saved.occasion, dietary: care ? saved.dietary : null };
  return found.pillow || found.occasion || found.dietary ? found : null;
}

export async function stayDetails(ctx: QueryCtx, subject: VisitSubject) {
  const booking = stayOf(subject);
  const { actor } = subject;
  const [property, car, saved] = await Promise.all([
    ctx.db.get(booking.propertyId), airportCar(ctx, booking._id, subject.customerIds), preferences(ctx, actor, subject.customer?._id),
  ]);
  return {
    bookingId: booking._id, propertyId: booking.propertyId, place: property?.name ?? 'Villa', reference: booking.confirmationCode || booking._id,
    checkIn: booking.checkIn, checkOut: booking.checkOut, nights: booking.nights, guests: booking.guests,
    status: booking.status === 'cancelled' ? 'cancelled' as const : booking.stayStatus ?? 'booked' as const,
    bookingRevision: booking.revision ?? 0,
    /** Check-in on another day than the booked one needs a reason (recordStayStatusChange). */
    needsReason: resortTodayIso() !== booking.checkIn,
    canEdit: await canAccessResortDesk({ ...ctx, operationsAccess: actor }, 'bookings'),
    car, preferences: saved,
  };
}

/** The register's counts, and whether this person may open it: `ids`, and the existing villa grant. */
export async function stayRegistration(ctx: QueryCtx, subject: VisitSubject) {
  if (subject.source.kind !== 'stay') return null;
  const { booking } = subject.source;
  const { actor } = subject;
  const state = await stayRegisterState(ctx, booking);
  return {
    bookingId: booking._id, propertyId: booking.propertyId, ...state,
    canOpen: actor.permissions.includes('ids') && await canAccessGuestRegistration(ctx, actor, booking.propertyId),
  };
}

/** What the stay has to pay now: the booking page's "Balance due" (stay owed and unpaid spa) and a price-range deposit. */
async function amountsNow(ctx: QueryCtx, booking: Doc<'bookings'>) {
  const rows = await readStayAppointments(ctx, booking._id);
  const money = stayMoney(booking);
  const cancelled = booking.status === 'cancelled';
  const failed = !cancelled && booking.paymentStatus === 'failed';
  const chargeable = !cancelled && !failed;
  const spa = chargeable ? unpaidStaySpa(rows.slice(0, MAX_STAY_APPOINTMENTS), booking.currency).total : 0;
  const pending = chargeable && Boolean(booking.rangeOffer) && !booking.rangeFinal;
  return {
    money, cancelled, failed, chargeable, spa, pending, due: chargeable ? money.owed + spa : 0,
    deposit: pending ? checkoutBalance(booking) : 0, complete: rows.length <= MAX_STAY_APPOINTMENTS,
  };
}

/** Whether the Balance step is still open. A failed payment counts: that money never arrived. */
export async function stayHasToCollect(ctx: QueryCtx, booking: Doc<'bookings'>): Promise<boolean> {
  const { failed, due, deposit, complete, cancelled } = await amountsNow(ctx, booking);
  return !cancelled && (failed || due > 0 || deposit > 0 || !complete);
}

/** The booking page's figures for a stay, for the Balance card. */
export async function stayBalance(ctx: QueryCtx, subject: VisitSubject) {
  const booking = stayOf(subject);
  const { money, cancelled, failed, chargeable, spa, pending, due, deposit, complete } = await amountsNow(ctx, booking);
  const state = cancelled ? 'cancelled' as const : failed ? 'failed' as const
    : pending ? money.net > 0 ? 'deposit_paid' as const : 'deposit' as const
      : due > 0 ? 'due' as const : money.credit > 0 ? 'credit' as const : 'paid' as const;
  const amounts = { cancelled: money.net, failed: money.owed, deposit, deposit_paid: money.net, due, credit: money.credit, paid: money.net };
  return {
    bookingId: booking._id, currency: money.currency, state, amount: amounts[state],
    total: money.total, paid: money.net, stayOwed: chargeable ? money.owed : 0, spa,
    /** Checkout opens the stay with its unpaid spa; it refuses a stay with more appointments than it can read. */
    collect: due > 0 && complete ? due : null,
    /** Money on its way: a bank transfer waiting to be checked, or an online payment running. */
    locked: booking.activeTransferCheckId ? 'transfer' as const : checkoutExpiresAt(booking) > Date.now() ? 'online' as const : null,
  };
}
