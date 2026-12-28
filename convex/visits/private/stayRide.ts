import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { MAX_STAY_APPOINTMENTS, readStayAppointments } from '../../services/model';

/** The app's own airport service (shared/intakeCatalog). A service made by hand is known by "airport" in its name. */
const AIRPORT_SERVICE = 'airport-transfer';

export async function isAirportRide(ctx: QueryCtx, row: Doc<'appointments'>): Promise<boolean> {
  const service = await ctx.db.get(row.serviceId);
  return service?.slug === AIRPORT_SERVICE || /airport/i.test(row.serviceNameSnapshot ?? service?.name ?? '');
}

/** The stay's airport rides, earliest first: its appointments, not cancelled or missed. */
export async function stayRideRows(ctx: QueryCtx, bookingId: Id<'bookings'>): Promise<Doc<'appointments'>[]> {
  const rows = (await readStayAppointments(ctx, bookingId)).slice(0, MAX_STAY_APPOINTMENTS)
    .filter(row => row.status !== 'cancelled' && row.status !== 'no_show');
  const rides = await Promise.all(rows.map(row => isAirportRide(ctx, row)));
  return rows.filter((_, index) => rides[index]).sort((a, b) => a.start - b.start);
}

export async function stayRides(ctx: QueryCtx, bookingId: Id<'bookings'>): Promise<Id<'appointments'>[]> {
  return (await stayRideRows(ctx, bookingId)).map(row => row._id);
}
