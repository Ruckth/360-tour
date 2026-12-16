import { describe, expect, it } from 'vitest';
import type { Id } from '../../_generated/dataModel';
import { DAY_MS, resortDateTime } from '../time';
import {
  addOnRate, firstVisits, isLateCancel, isRebook, monthValues, monthWindow, monthsAtShop, onTeam, rebookOf, rebookRate, shareBps, startedOn, visitNet,
  type MetricAppointment,
} from './metrics';

const mali = 'k_mali' as Id<'staff'>;
const nok = 'k_nok' as Id<'staff'>;
const guest = (n: number) => `k_guest${n}` as Id<'customers'>;
const at = (date: string, time = '12:00') => resortDateTime(date, time);
const settings = { rebookWindowDays: 60, lateCancelHours: 24 };
const covered = { grantId: 'k_grant' as Id<'sessionGrants'>, useId: 'k_use' as Id<'sessionUses'> };
const addOn = { addOnId: 'k_addon' as Id<'serviceAddOns'>, name: 'Hot stones', minutes: 15, price: 30000 };
const row = (over: Partial<MetricAppointment> = {}): MetricAppointment => ({
  staffId: mali, status: 'completed', price: 107000, paymentStatus: 'paid', start: at('2026-11-10'), amountPaid: 107000, amountRefunded: 0, ...over,
});
const cancel = (hoursBefore: number, cancelledBy: string | undefined) =>
  row({ status: 'cancelled', amountPaid: 0, start: at('2026-11-10', '15:00'), cancelledAt: at('2026-11-10', '15:00') - hoursBefore * 3_600_000, cancelledBy });
const values = (appointments: MetricAppointment[], previous: MetricAppointment[] = [], month = '2026-11') =>
  monthValues({ staffId: mali, month, firstDay: '2026-01-01', settings, appointments, previous });

describe('service sales', () => {
  it('excludes the included VAT when the receipt share is unknown', () => {
    expect(visitNet(row())).toBe(100000);
  });
  it('uses the receipt VAT share when the visit has one', () => {
    expect(visitNet(row({ receiptVatShare: 5000 }))).toBe(102000);
    expect(visitNet(row({ receiptVatShare: 0 }))).toBe(107000);
  });
  it('counts only the money kept after a partial refund, with VAT in proportion', () => {
    expect(visitNet(row({ amountRefunded: 53500 }))).toBe(50000);
    expect(visitNet(row({ amountRefunded: 53500, receiptVatShare: 7000 }))).toBe(50000);
    expect(visitNet(row({ amountRefunded: 107000 }))).toBe(0);
    expect(visitNet(row({ amountRefunded: 200000 }))).toBe(0);
  });
  it('excludes an unsettled deposit and caps revenue at the final price before and after surplus refunds', () => {
    const rangeOffer = {
      version: '1', serviceId: 'svc' as Id<'services'>, serviceSlug: 'spa', serviceName: 'Spa', durationMin: 60,
      start: at('2026-11-10'), currency: 'THB', minimum: 100000, maximum: 200000, deposit: 120000, dueNow: 120000,
      conditions: 'Agreed', cancellationPolicy: 'Refundable',
    };
    const rangeFinal = { price: 107000, condition: 'Agreed', by: 'desk', at: at('2026-11-10') };
    const deposit = row({ rangeOffer, amountPaid: 120000, receiptVatShare: 7000 });
    expect(visitNet(deposit)).toBe(0);
    expect(visitNet({ ...deposit, rangeFinal, paymentStatus: 'unpaid' })).toBe(0);
    expect(visitNet({ ...deposit, rangeFinal })).toBe(100000);
    expect(visitNet({ ...deposit, rangeFinal, amountRefunded: 13000 })).toBe(100000);
    expect(visitNet({ ...deposit, rangeFinal, amountRefunded: 66500 })).toBe(50000);
  });
  it('adds nothing for a visit covered by a package session', () => {
    expect(visitNet(row({ coverage: covered, amountPaid: 0 }))).toBe(0);
    expect(visitNet(row({ coverage: covered }))).toBe(0);
  });
  it('sums completed visits only', () => {
    expect(values([row(), row({ receiptVatShare: 5000 }), row({ status: 'no_show' }), row({ status: 'booked' })]).serviceSales).toBe(202000);
  });
});

describe('add-on rate', () => {
  it('is the share of completed visits with at least one add-on', () => {
    expect(addOnRate([row({ addOns: [addOn] }), row({ addOns: [] }), row(), row()])).toBe(2500);
    expect(addOnRate([row({ addOns: [addOn] }), row(), row()])).toBe(3333);
  });
  it('is 0 with no visits', () => {
    expect(addOnRate([])).toBe(0);
    expect(shareBps(0, 0)).toBe(0);
  });
});

describe('rebook rate', () => {
  const visit = row({ attendeeId: guest(1), start: at('2026-11-10') });
  it('counts a previous completed visit with the same person inside the window', () => {
    expect(rebookRate([visit], [row({ attendeeId: guest(1), start: at('2026-10-11') })], 60)).toBe(10000);
    expect(isRebook(visit, row({ attendeeId: guest(1), start: visit.start - 60 * DAY_MS }), 60)).toBe(true);
  });
  it('does not count a visit outside the window, with another therapist, not completed, or for another guest', () => {
    expect(isRebook(visit, row({ attendeeId: guest(1), start: visit.start - 60 * DAY_MS - 1 }), 60)).toBe(false);
    expect(isRebook(visit, row({ attendeeId: guest(1), start: at('2026-10-20'), staffId: nok }), 60)).toBe(false);
    expect(isRebook(visit, row({ attendeeId: guest(1), start: at('2026-10-20'), status: 'cancelled' }), 60)).toBe(false);
    expect(isRebook(visit, row({ attendeeId: guest(2), start: at('2026-10-20') }), 60)).toBe(false);
    expect(isRebook(visit, row({ attendeeId: guest(1), start: visit.start }), 60)).toBe(false);
    expect(rebookRate([visit], [row({ attendeeId: guest(1), start: at('2026-08-01') })], 60)).toBe(0);
  });
  it('counts a guest with two visits in the month once, looking back from the earlier one', () => {
    const early = row({ attendeeId: guest(1), start: at('2026-11-03') });
    const late = row({ attendeeId: guest(1), start: at('2026-11-20') });
    expect(firstVisits([late, early])).toEqual([early]);
    expect(values([late, early]).rebookRate).toBe(0);
    expect(values([late, early], [row({ attendeeId: guest(1), start: at('2026-10-20') })]).rebookRate).toBe(10000);
    expect(values([late, early, row({ attendeeId: guest(2) })], [row({ attendeeId: guest(1), start: at('2026-10-20') })]).rebookRate).toBe(5000);
  });
  it('leaves out guests whose window reaches past a cut look-back, instead of counting them as not rebooked', () => {
    const seen = row({ attendeeId: guest(1), start: at('2026-11-10') });
    const unseen = row({ attendeeId: guest(2), start: at('2026-11-12') });
    const late = row({ attendeeId: guest(3), start: at('2026-11-30') });
    const previous = [row({ attendeeId: guest(1), start: at('2026-10-20') }), row({ attendeeId: guest(9), start: at('2026-10-01') })];
    const knownAfter = at('2026-10-01');
    expect(rebookOf(seen, previous, 60, knownAfter)).toBe(true);
    expect(rebookOf(unseen, previous, 60, knownAfter)).toBe(null);
    expect(rebookOf(late, previous, 60, knownAfter)).toBe(null);
    expect(rebookOf(row({ attendeeId: guest(4), start: at('2026-11-30', '12:01') }), previous, 60, knownAfter)).toBe(false);
    expect(rebookOf(unseen, previous, 60)).toBe(false);
    expect(rebookRate([seen, unseen, late], previous, 60, knownAfter)).toBe(10000);
    expect(rebookRate([seen, unseen, late], previous, 60)).toBe(3333);
    expect(monthValues({ staffId: mali, month: '2026-11', firstDay: '2026-01-01', settings, appointments: [seen, unseen], previous, previousKnownAfter: knownAfter }).rebookRate).toBe(10000);
    expect(rebookRate([unseen], [], 60, knownAfter)).toBe(0);
  });
  it('ignores visits without a guest', () => {
    expect(values([row(), row()]).rebookRate).toBe(0);
    expect(firstVisits([row()])).toEqual([]);
  });
});

describe('late cancels', () => {
  it('counts a cancel by the team less than the window before start', () => {
    expect(isLateCancel(cancel(3, 'desk@example.com'), 24)).toBe(true);
    expect(isLateCancel(cancel(-1, 'desk@example.com'), 24)).toBe(true);
  });
  it('does not count guest or system cancels, or cancels made early enough', () => {
    expect(isLateCancel(cancel(3, 'guest'), 24)).toBe(false);
    expect(isLateCancel(cancel(3, 'guest-account:x'), 24)).toBe(false);
    expect(isLateCancel(cancel(3, 'system:expiry'), 24)).toBe(false);
    expect(isLateCancel(cancel(3, undefined), 24)).toBe(false);
    expect(isLateCancel(cancel(30, 'desk@example.com'), 24)).toBe(false);
    expect(isLateCancel(cancel(24, 'desk@example.com'), 24)).toBe(false);
    expect(isLateCancel({ ...cancel(3, 'desk@example.com'), status: 'no_show' }, 24)).toBe(false);
  });
  it('counts them in the month', () => {
    expect(values([cancel(3, 'desk@example.com'), cancel(3, 'guest'), cancel(30, 'desk@example.com'), row({ status: 'no_show' })]).lateCancels).toBe(1);
  });
});

describe('months at the shop', () => {
  it('counts whole months through the end of the month', () => {
    expect(monthsAtShop('2026-09-01', '2026-11')).toBe(3);
    expect(monthsAtShop('2026-09-15', '2026-11')).toBe(2);
    expect(monthsAtShop('2026-11-01', '2026-11')).toBe(1);
    expect(monthsAtShop('2026-11-15', '2026-11')).toBe(0);
    expect(monthsAtShop('2025-11-15', '2026-11')).toBe(12);
  });
  it('is never below 0 for months before the first day', () => {
    expect(monthsAtShop('2026-12-01', '2026-11')).toBe(0);
    expect(monthsAtShop('2027-03-15', '2026-11')).toBe(0);
  });
  it('falls back to the date added when the hire date is malformed', () => {
    expect(startedOn({ hireDate: '2026-13-40', createdAt: at('2026-09-01') })).toBe('2026-09-01');
    expect(startedOn({ hireDate: 'soon', createdAt: at('2026-09-01') })).toBe('2026-09-01');
    expect(monthsAtShop('soon', '2026-11')).toBe(0);
  });
  it('uses the hire date, else the resort date the person was added', () => {
    expect(startedOn({ hireDate: '2026-09-15', createdAt: at('2026-11-01') })).toBe('2026-09-15');
    expect(startedOn({ createdAt: at('2026-09-01', '00:30') })).toBe('2026-09-01');
    expect(monthValues({ staffId: mali, month: '2026-11', firstDay: startedOn({ createdAt: at('2026-09-01', '00:30') }), settings, appointments: [], previous: [] }).monthsAtShop).toBe(3);
  });
});

describe('month window', () => {
  it('runs from resort midnight on the 1st to resort midnight on the next 1st', () => {
    expect(monthWindow('2026-11')).toEqual({ from: at('2026-11-01', '00:00'), to: at('2026-12-01', '00:00') });
    expect(monthWindow('2026-12').to).toBe(at('2027-01-01', '00:00'));
  });
  it('counts a visit at 23:30 resort time on the last day in that month', () => {
    const lastNight = row({ start: at('2026-11-30', '23:30') });
    const firstMorning = row({ start: at('2026-12-01', '00:00') });
    const before = row({ start: at('2026-10-31', '23:59') });
    expect(values([lastNight, firstMorning, before], [], '2026-11').servicesDone).toBe(1);
    expect(values([lastNight, firstMorning, before], [], '2026-12').servicesDone).toBe(1);
  });
  it("ignores other people's appointments", () => {
    expect(values([row({ staffId: nok }), row()]).servicesDone).toBe(1);
  });
});

it('puts the values together for a month', () => {
  expect(values([
    row({ attendeeId: guest(1), addOns: [addOn] }),
    row({ attendeeId: guest(2), amountRefunded: 53500 }),
    row({ coverage: covered, amountPaid: 0 }),
    cancel(2, 'desk@example.com'),
  ], [row({ attendeeId: guest(1), start: at('2026-10-01') })])).toEqual({
    serviceSales: 150000, servicesDone: 3, addOnRate: 3333, rebookRate: 5000, lateCancels: 1, monthsAtShop: 11,
  });
});

describe('on the team', () => {
  const person = (over: Partial<Parameters<typeof onTeam>[0]> = {}) => ({ createdAt: at('2026-09-10'), status: 'active' as const, updatedAt: at('2026-09-10'), ...over });
  it('needs a row from the month the person was added or hired', () => {
    expect(onTeam(person(), '2026-08')).toBe(false);
    expect(onTeam(person(), '2026-09')).toBe(true);
    expect(onTeam(person({ hireDate: '2026-07-01' }), '2026-07')).toBe(true);
    expect(onTeam(person({ hireDate: '2026-12-01' }), '2026-09')).toBe(true);
  });
  it('keeps people archived during the month and drops those archived before it started', () => {
    expect(onTeam(person({ status: 'archived', updatedAt: at('2026-11-15') }), '2026-11')).toBe(true);
    expect(onTeam(person({ status: 'archived', archivedAt: at('2026-11-15'), updatedAt: at('2026-12-07') }), '2026-12')).toBe(false);
    expect(onTeam(person({ status: 'archived', updatedAt: at('2026-11-15') }), '2026-12')).toBe(false);
    expect(onTeam(person({ status: 'archived', updatedAt: at('2026-11-30', '23:59') }), '2026-12')).toBe(false);
  });
});
