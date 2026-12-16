import type { Doc, Id } from '../../_generated/dataModel';
import { shiftMonth } from '../calendar';
import { BASIS_POINTS, roundRatio } from '../money';
import { includedServiceVat } from '../serviceVat';
import { DAY_MS, resortMidnight, resortTodayIso } from '../time';

/**
 * A person's monthly performance, counted from their appointments by start month (resort time).
 * Level-up rules, progress bars, challenges and the leaderboard read these numbers. Money is integer
 * satang excluding VAT; rates are basis points. The keys match `METRIC_IDS` in the pay programme.
 */
export type MonthMetricValues = {
  serviceSales: number;
  servicesDone: number;
  addOnRate: number;
  rebookRate: number;
  lateCancels: number;
  monthsAtShop: number;
  /** Filled by staff pay PR5 from the commission ledger. */
  retailSales?: number;
  /** Filled by staff pay PR5 from the commission ledger. */
  packagesSold?: number;
};

export type MetricSettings = { rebookWindowDays: number; lateCancelHours: number };

/** The appointment fields the metrics read. */
export type MetricAppointment = Pick<Doc<'appointments'>,
  'staffId' | 'status' | 'start' | 'attendeeId' | 'addOns' | 'amountPaid' | 'amountRefunded' | 'receiptVatShare' | 'coverage' | 'cancelledAt' | 'cancelledBy'>;

/** `[from, to)`: resort midnight on the month's 1st up to resort midnight on the next month's 1st. */
export function monthWindow(month: string): { from: number; to: number } {
  return { from: resortMidnight(`${month}-01`), to: resortMidnight(`${shiftMonth(month, 1)}-01`) };
}

/** A basis-point share, 0 when there is nothing to divide by. */
export function shareBps(part: number, whole: number): number {
  return whole > 0 ? roundRatio(part * BASIS_POINTS, whole) : 0;
}

/**
 * What a completed visit earned the shop, excluding VAT: the money still kept after refunds, less its
 * share of the receipt's VAT (or the included service VAT when the receipt share is unknown). A visit
 * covered by a package session adds nothing here.
 */
export function visitNet(visit: Pick<MetricAppointment, 'amountPaid' | 'amountRefunded' | 'receiptVatShare' | 'coverage'>): number {
  if (visit.coverage) return 0;
  const collected = Math.max(0, visit.amountPaid - visit.amountRefunded);
  if (collected === 0) return 0;
  const vat = visit.receiptVatShare !== undefined
    ? roundRatio(BigInt(visit.receiptVatShare) * BigInt(collected), visit.amountPaid)
    : includedServiceVat(collected);
  return collected - vat;
}

/** Completed visits with at least one add-on, out of all completed visits. */
export function addOnRate(visits: readonly Pick<MetricAppointment, 'addOns'>[]): number {
  return shareBps(visits.filter(visit => (visit.addOns?.length ?? 0) > 0).length, visits.length);
}

/** Cancelled by the team: not the guest (chat `guest`, account `guest-account:<email>`) and not the system (`system:expiry`, `system:stripe`). */
export function isStaffCancel(cancelledBy: string | undefined): boolean {
  return !!cancelledBy && cancelledBy !== 'guest' && !cancelledBy.startsWith('guest-account:') && !cancelledBy.startsWith('system:');
}

/** A cancellation by the team less than `lateCancelHours` before the appointment's start. */
export function isLateCancel(appointment: Pick<MetricAppointment, 'status' | 'start' | 'cancelledAt' | 'cancelledBy'>, lateCancelHours: number): boolean {
  return appointment.status === 'cancelled' && appointment.cancelledAt !== undefined && isStaffCancel(appointment.cancelledBy)
    && appointment.start - appointment.cancelledAt < lateCancelHours * 3_600_000;
}

/** Each guest's earliest visit, in start order. Visits without a guest are left out. */
export function firstVisits<T extends Pick<MetricAppointment, 'attendeeId' | 'start'>>(visits: readonly T[]): (T & { attendeeId: Id<'customers'> })[] {
  const first = new Map<Id<'customers'>, T & { attendeeId: Id<'customers'> }>();
  for (const visit of visits) {
    if (!visit.attendeeId) continue;
    const seen = first.get(visit.attendeeId);
    if (!seen || visit.start < seen.start) first.set(visit.attendeeId, visit as T & { attendeeId: Id<'customers'> });
  }
  return [...first.values()].sort((a, b) => a.start - b.start);
}

/** `previous` makes `visit` a rebook: the same guest and person, completed, starting in the window before it. */
export function isRebook(
  visit: Pick<MetricAppointment, 'staffId' | 'attendeeId' | 'start'>,
  previous: Pick<MetricAppointment, 'staffId' | 'attendeeId' | 'status' | 'start'>,
  rebookWindowDays: number,
): boolean {
  return !!visit.attendeeId && previous.attendeeId === visit.attendeeId && previous.staffId === visit.staffId && previous.status === 'completed'
    && previous.start >= visit.start - rebookWindowDays * DAY_MS && previous.start < visit.start;
}

/**
 * Of the guests (by their earliest visit in the month), the share who had also seen the same person in
 * the `rebookWindowDays` before. It looks back, so it is final on the 1st.
 */
export function rebookRate(
  guests: readonly Pick<MetricAppointment, 'staffId' | 'attendeeId' | 'start'>[],
  previous: readonly Pick<MetricAppointment, 'staffId' | 'attendeeId' | 'status' | 'start'>[],
  rebookWindowDays: number,
): number {
  const rebooked = guests.filter(guest => previous.some(row => isRebook(guest, row, rebookWindowDays))).length;
  return shareBps(rebooked, guests.length);
}

/** The person's first day: `hireDate`, else the resort date they were added. */
export function startedOn(staff: Pick<Doc<'staff'>, 'createdAt' | 'hireDate'>): string {
  return staff.hireDate ?? resortTodayIso(staff.createdAt);
}

/**
 * Whole months from the first day through the end of the month's last day: someone who started on the
 * 1st has 1 at the end of that month; someone who started on the 15th has 0. Never below 0.
 */
export function monthsAtShop(firstDay: string, month: string): number {
  const [year, monthNumber] = month.split('-').map(Number);
  const [startYear, startMonth, startDay] = firstDay.split('-').map(Number);
  return Math.max(0, (year - startYear) * 12 + (monthNumber - startMonth) + (startDay === 1 ? 1 : 0));
}

/**
 * The month's values from one person's appointments. `appointments` holds their rows that start in the
 * month (other people's, other months and other statuses are ignored); `previous` holds earlier visits
 * for the rebook look-back. `rebookGuests` checks only the first N guests when reads were bounded.
 */
export function monthValues(input: {
  staffId: Id<'staff'>;
  month: string;
  firstDay: string;
  settings: MetricSettings;
  appointments: readonly MetricAppointment[];
  previous: readonly MetricAppointment[];
  rebookGuests?: number;
}): MonthMetricValues {
  const { from, to } = monthWindow(input.month);
  const mine = input.appointments.filter(row => row.staffId === input.staffId && row.start >= from && row.start < to);
  const visits = mine.filter(row => row.status === 'completed');
  const guests = firstVisits(visits).slice(0, input.rebookGuests);
  return {
    serviceSales: visits.reduce((total, visit) => total + visitNet(visit), 0),
    servicesDone: visits.length,
    addOnRate: addOnRate(visits),
    rebookRate: rebookRate(guests, input.previous, input.settings.rebookWindowDays),
    lateCancels: mine.filter(row => isLateCancel(row, input.settings.lateCancelHours)).length,
    monthsAtShop: monthsAtShop(input.firstDay, input.month),
  };
}
