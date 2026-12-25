import { isIsoDate } from './dates';

/**
 * The address of one visit (`?visit=`, `/admin/customers/visit/<key>`): `a_<appointmentId>`, or
 * `b_<bookingId>_<date>` for one day of a stay. It works before a visit record or a linked customer
 * exists. The ids are unchecked text here; the server resolves them.
 */
export type VisitAddress = { kind: 'appointment'; appointmentId: string } | { kind: 'stay'; bookingId: string; date: string };

export function visitKey(visit: VisitAddress): string {
  return visit.kind === 'appointment' ? `a_${visit.appointmentId}` : `b_${visit.bookingId}_${visit.date}`;
}

export function parseVisitKey(value: unknown): VisitAddress | null {
  if (typeof value !== 'string' || value.length > 200) return null;
  const appointment = /^a_([A-Za-z0-9;]+)$/.exec(value);
  if (appointment) return { kind: 'appointment', appointmentId: appointment[1] };
  const stay = /^b_([A-Za-z0-9;]+)_(\d{4}-\d{2}-\d{2})$/.exec(value);
  return stay && isIsoDate(stay[2]) ? { kind: 'stay', bookingId: stay[1], date: stay[2] } : null;
}
