// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { erasureWorld, OONA } from './testing/erasure.test-support';
import { NOON } from './testing/customerVisit.test-support';
import { expectStoredRows } from './testing/reportCompare.test-support';
import { reportsOn } from './testing/reports.test-support';

const modules = import.meta.glob('./**/*.ts');
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'CUSTOMER_ERASE_ENABLED', 'STAFF_PAY_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('erasing a customer takes the name out of the report rows too, and leaves the amounts', async () => {
  const at = await erasureWorld(modules), { customerId } = at;
  await reportsOn(at.t);
  const contact = { customerId, guestName: OONA.name, guestPhone: OONA.phone, guestPhoneDigits: '66812349911' }, paid = { currency: 'THB', effectiveAt: NOON, recordedAt: NOON, status: 'recorded', method: 'cash' };
  const bookingId = await at.insert('bookings', { ...contact, status: 'confirmed', stayStatus: 'checked_out', checkIn: '2026-10-01', checkOut: '2026-10-03', currency: 'THB', amountPaid: 900, createdAt: NOON });
  await at.insert('bookingPayments', { bookingId, amount: 900, origin: 'manual', ...paid });
  const appointmentId = await at.insert('appointments', { ...contact, attendeeId: customerId, serviceNameSnapshot: 'Massage', status: 'completed', currency: 'THB', price: 700, amountPaid: 700, amountRefunded: 0, start: NOON - 5 * 86_400_000 });
  await at.insert('appointmentPayments', { appointmentId, amount: 700, ...paid });
  const orderId = await at.insert('orders', { customerId, status: 'paid', 'customerSnapshot.name': OONA.name, currency: 'THB', total: 500, paidAt: NOON, paymentEffectiveAt: NOON, orderNumber: 7 });
  // What was sold without a seller always carries the catalogue's name.
  await at.insert('orderLines', { orderId, kind: 'extra', name: 'Gold', membershipPlanId: await at.insert('membershipPlans', { name: 'Gold' }), unitPrice: 500, qty: 1, currency: 'THB' });
  await at.insert('orderPayments', { orderId, amount: 500, createdAt: NOON });
  const rows = () => at.t.run(async ctx => ({ sales: await ctx.db.query('reportSales').collect(), gaps: await ctx.db.query('commissionGaps').collect(),
    lines: await ctx.db.query('profitLines').collect(), history: await ctx.db.query('customerSpaHistory').collect() }));
  const before = await rows();
  expect(before.sales.map(row => row.sale?.label)).toEqual([OONA.name, OONA.name, OONA.name]);
  expect(before.history).toMatchObject([{ name: OONA.name, days: [{ amount: 654 }] }]);

  await at.erase();
  await expectStoredRows(at.t, 'after erasing');
  const after = await rows();
  expect(JSON.stringify(after)).not.toMatch(/Oona|Brandvik/i);
  expect(after.sales.map(row => row.sale?.collected)).toEqual(before.sales.map(row => row.sale?.collected));
  expect(after.gaps).toEqual(before.gaps);
  // Profitability: what was earned stays, under no name.
  expect(after.lines).toEqual(before.lines);
  expect(after.history.map(row => row.days)).toEqual(before.history.map(row => row.days));
  expect(after.gaps).toMatchObject([{ name: 'Gold', amount: 500 }]);
});
