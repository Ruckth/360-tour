import type { Doc, Id } from '../../_generated/dataModel';
import { UNDONE } from '../appointmentWindow';
import { monthOf, shiftMonth } from '../calendar';
import { isCalendarDate } from '../dates';
import { BASIS_POINTS, roundRatio } from '../money';
import { includedServiceVat, revenueRemaining } from '../serviceVat';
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
  /** Reserved for the commission ledger. */
  retailSales?: number;
  /** Reserved for the commission ledger. */
  packagesSold?: number;
};

export type MetricSettings = { rebookWindowDays: number; lateCancelHours: number };

/**
 * The day of the new month (resort time) whose snapshot run makes last month final. The desk marks
 * visits completed by hand, often the next morning, so last month is recomputed (not final) on the
 * days before. Monthly checks that need final numbers run after this day's run.
 */
export const METRICS_FINAL_DAY = 3;

/** The appointment fields the metrics read. */
export type MetricAppointment = Pick<Doc<'appointments'>,
  'staffId' | 'status' | 'start' | 'price' | 'rangeOffer' | 'rangeFinal' | 'paymentStatus' | 'attendeeId' | 'addOns' | 'amountPaid' | 'amountRefunded' | 'receiptVatShare' | 'addOnsBilled' | 'addOnsRefunded' | 'addOnsVat' | 'coverage' | 'cancelledAt' | 'cancelledBy' | 'cancellationReason'>;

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
 * share of the receipt's VAT (or the included service VAT when the receipt share is unknown). Its add-ons
 * count with it. Of a visit covered by a package session only those are money taken here.
 */
export function visitNet(visit: Pick<MetricAppointment, 'amountPaid' | 'amountRefunded' | 'receiptVatShare' | 'addOnsBilled' | 'addOnsRefunded' | 'addOnsVat' | 'coverage' | 'price' | 'rangeOffer' | 'rangeFinal' | 'paymentStatus'>): number {
  return massageNet(visit) + addOnsNet(visit);
}

/** What the add-ons' rows on its bill kept, excluding VAT. Add-ons taken on the appointment itself are in its own payment. */
export function addOnsNet(visit: Pick<Doc<'appointments'>, 'addOnsBilled' | 'addOnsRefunded' | 'addOnsVat'>): number {
  const billed = visit.addOnsBilled ?? 0;
  return revenueRemaining(Math.max(0, billed - (visit.addOnsRefunded ?? 0)), billed, visit.addOnsVat ?? includedServiceVat(billed));
}

function massageNet(visit: Parameters<typeof visitNet>[0]): number {
  if (visit.coverage || (visit.rangeOffer && (!visit.rangeFinal || visit.paymentStatus === 'unpaid'))) return 0;
  const collected = Math.max(0, visit.amountPaid - visit.amountRefunded);
  if (collected === 0) return 0;
  // A deposit above the agreed final price is refundable, never earned revenue.
  const gross = visit.rangeFinal ? visit.price : visit.amountPaid;
  const earned = Math.min(gross, collected);
  return visit.receiptVatShare === undefined
    ? earned - includedServiceVat(earned)
    : revenueRemaining(earned, gross, visit.receiptVatShare);
}

/** Completed visits with at least one add-on, out of all completed visits. */
export function addOnRate(visits: readonly Pick<MetricAppointment, 'addOns'>[]): number {
  return shareBps(visits.filter(visit => (visit.addOns?.length ?? 0) > 0).length, visits.length);
}

/** Cancelled by the team: not the guest (`guest`, `guest:chat`, account `guest-account:<email>`) and not the system (`system:expiry`, `system:stripe`). */
export function isStaffCancel(cancelledBy: string | undefined): boolean {
  return !!cancelledBy && cancelledBy !== 'guest' && !cancelledBy.startsWith('guest:') && !cancelledBy.startsWith('guest-account:') && !cancelledBy.startsWith('system:');
}

/** A cancellation by the team less than `lateCancelHours` before the appointment's start. A booking taken back with Undo never was one. */
export function isLateCancel(appointment: Pick<MetricAppointment, 'status' | 'start' | 'cancelledAt' | 'cancelledBy' | 'cancellationReason'>, lateCancelHours: number): boolean {
  return appointment.status === 'cancelled' && appointment.cancelledAt !== undefined && isStaffCancel(appointment.cancelledBy) && appointment.cancellationReason !== UNDONE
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
 * Whether a guest's earliest visit in the month was a rebook. `previous` holds the person's completed
 * visits before the month; when that read stopped early, `knownAfter` says every visit starting after
 * it is there. `null` when the guest's window reaches back past what was read and no rebook was found.
 * (The month's own visits can't decide it: none of the guest's visits there comes before the earliest.)
 */
export function rebookOf(
  guest: Pick<MetricAppointment, 'staffId' | 'attendeeId' | 'start'>,
  previous: readonly Pick<MetricAppointment, 'staffId' | 'attendeeId' | 'status' | 'start'>[],
  rebookWindowDays: number,
  knownAfter?: number,
): boolean | null {
  if (previous.some(row => isRebook(guest, row, rebookWindowDays))) return true;
  return knownAfter === undefined || guest.start - rebookWindowDays * DAY_MS > knownAfter ? false : null;
}

/**
 * Of the guests (by their earliest visit in the month), the share who had also seen the same person in
 * the `rebookWindowDays` before. It looks back, so it is final once the month's visits are. Guests that
 * can't be decided (`rebookOf` is null) count in neither part.
 */
export function rebookRate(
  guests: readonly Pick<MetricAppointment, 'staffId' | 'attendeeId' | 'start'>[],
  previous: readonly Pick<MetricAppointment, 'staffId' | 'attendeeId' | 'status' | 'start'>[],
  rebookWindowDays: number,
  knownAfter?: number,
): number {
  const decided = guests.map(guest => rebookOf(guest, previous, rebookWindowDays, knownAfter)).filter(result => result !== null);
  return shareBps(decided.filter(Boolean).length, decided.length);
}

/** The person's first day: a valid `hireDate`, else the resort date they were added. */
export function startedOn(staff: Pick<Doc<'staff'>, 'createdAt' | 'hireDate'>): string {
  return staff.hireDate && isCalendarDate(staff.hireDate) ? staff.hireDate : resortTodayIso(staff.createdAt);
}

/**
 * Whole months from the first day through the end of the month's last day: someone who started on the
 * 1st has 1 at the end of that month; someone who started on the 15th has 0. Never below 0.
 */
export function monthsAtShop(firstDay: string, month: string): number {
  const [year, monthNumber] = month.split('-').map(Number);
  const [startYear, startMonth, startDay] = firstDay.split('-').map(Number);
  const months = (year - startYear) * 12 + (monthNumber - startMonth) + (startDay === 1 ? 1 : 0);
  return Number.isFinite(months) ? Math.max(0, months) : 0;
}

/**
 * The month needs a snapshot for this person: they were on the team by its end (added, or hired,
 * before it ended) and not archived before it started. Older records fall back to the last update until their first edit.
 */
export function onTeam(staff: Pick<Doc<'staff'>, 'createdAt' | 'hireDate' | 'status' | 'archivedAt' | 'updatedAt'>, month: string): boolean {
  const joined = [startedOn(staff), resortTodayIso(staff.createdAt)].sort()[0];
  return monthOf(joined) <= month && (staff.status === 'active' || (staff.archivedAt ?? staff.updatedAt) >= monthWindow(month).from);
}

/**
 * The month's values from one person's appointments. `appointments` holds their rows that start in the
 * month (other people's, other months and other statuses are ignored); `previous` holds their completed
 * visits before the month for the rebook look-back, complete after `previousKnownAfter` when given.
 */
export function monthValues(input: {
  staffId: Id<'staff'>;
  month: string;
  firstDay: string;
  settings: MetricSettings;
  appointments: readonly MetricAppointment[];
  previous: readonly MetricAppointment[];
  previousKnownAfter?: number;
}): MonthMetricValues {
  const { from, to } = monthWindow(input.month);
  const mine = input.appointments.filter(row => row.staffId === input.staffId && row.start >= from && row.start < to);
  const visits = mine.filter(row => row.status === 'completed');
  return {
    serviceSales: visits.reduce((total, visit) => total + visitNet(visit), 0),
    servicesDone: visits.length,
    addOnRate: addOnRate(visits),
    rebookRate: rebookRate(firstVisits(visits), input.previous, input.settings.rebookWindowDays, input.previousKnownAfter),
    lateCancels: mine.filter(row => isLateCancel(row, input.settings.lateCancelHours)).length,
    monthsAtShop: monthsAtShop(input.firstDay, input.month),
  };
}
