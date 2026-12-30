import type { Doc } from '../_generated/dataModel';

type Visit = Pick<Doc<'appointments'>, 'status' | 'paymentStatus' | 'coverage'> & { amountPaid?: number; amountRefunded?: number };

/** Why a spa visit stays when its stay is cancelled: over already, begun or done, or paid, so its own page decides about the money. Null: it can go too. */
export function visitStays(visit: Visit): 'over' | 'done' | 'session' | 'paid' | null {
  if (visit.status === 'cancelled' || visit.status === 'no_show') return 'over';
  if (visit.status === 'in_service' || visit.status === 'completed') return 'done';
  if (visit.coverage) return 'session';
  return visit.paymentStatus === 'paid' || (visit.amountPaid ?? 0) > (visit.amountRefunded ?? 0) ? 'paid' : null;
}

/** A guest who should have arrived on an earlier day and nobody checked in. `lateDay`: lateArrivalDay, so from 06:00. */
export const didNotArrive = (stay: { status: string; stayStatus?: string; checkIn: string }, lateDay: string) =>
  stay.status === 'confirmed' && !stay.stayStatus && stay.checkIn < lateDay;

/** How far back Today's Leaving looks for a departure nobody recorded that still owes; older debts are on the customer debt list. */
export const OVERDUE_DEPARTURE_DAYS = 30;
