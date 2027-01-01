import { convexTest } from 'convex-test';
import { vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { sourceEntries } from '../services/private/pay/ledger';
import { PAY_DEFAULTS, type Group } from '../shared/staffPay/programme';
import { asTestOwner, seedTestBranch } from './staff.test-support';
import { insertFixture } from './completeFixture.test-support';
import { reportsOn } from './reports.test-support';
import { takePayment } from './takePayment.test-support';

const modules = import.meta.glob('../**/*.ts');
export const paidAt = Date.parse('2026-12-16T03:00:00Z');
export const nextMonth = Date.parse('2027-01-10T03:00:00Z');
export const commission = api.services.pay.commission;
export const pct = (bps: number) => ({ kind: 'percent', bps }) as const;

export async function commissionSetup() {
  vi.useFakeTimers();
  vi.setSystemTime(paidAt);
  vi.stubEnv('STAFF_PAY_ENABLED', 'true');
  const t = await reportsOn(convexTest(schema, modules));
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
  const branchId = await owner.run(ctx => seedTestBranch(ctx));
  const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
  await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [branchId] });
  await manager.mutation(api.auth.staffAccess.claimInvite, {});
  const person = (name: string) => t.run(ctx => ctx.db.insert('staff', {
    name, role: 'Therapist', color: '#336699', workingHours: [], breaks: [], status: 'active', createdAt: paidAt, updatedAt: paidAt,
  }));
  const a = await person('Bee'), b = await person('Mali'), c = await person('Nok');
  const serviceId = await t.run(ctx => ctx.db.insert('services', {
    name: 'Massage', slug: 'massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 107000,
    currency: 'THB', staffIds: [a,b], status: 'active', createdAt: paidAt, updatedAt: paidAt,
  }));
  const group = (id: string, rate: ReturnType<typeof pct>): Group => ({ id, name: id, overrides: [],
    rates: { service: rate, product: rate, package: rate, session: { kind: 'fixed', amount: 5000 }, stayAddon: rate } });
  const programme = { ...PAY_DEFAULTS, groups: [group('junior', pct(500)), group('senior', pct(1000)), ...PAY_DEFAULTS.groups] };
  await owner.mutation(api.services.pay.programme.save, { expectedVersion: 0, expectedInForce: 0, expectedScheduled: [], programme, reason: 'Opening rates' });
  for (const [staffId, groupId] of [[a, 'junior'], [b, 'senior']] as const) {
    await owner.mutation(api.services.pay.plans.set, { staffId, expectedLatestRowId: null, change: { group: { groupId } },
      effectiveFrom: '2026-12-01', reason: 'Starting plan' });
  }
  const visit = (over: Partial<Doc<'appointments'>> = {}) => t.run(ctx => insertFixture(ctx, 'appointments', {
    serviceId, staffId: a, start: paidAt + 3600000, end: paidAt + 7200000, blockedUntil: paidAt + 7200000, guestName: 'Guest',
    guestPhone: '', source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 107000, currency: 'THB',
    confirmationCode: 'SPA001', accessToken: 'test', createdAt: paidAt, ...over,
  }));
  const walkIn = async () => {
    const sale = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
    await owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: sale.lineId, staffId: a });
    return { ...sale, sourceKey: 'line:' + sale.lineId };
  };
  const pay = async (orderId: Id<'orders'>) => {
    const current = (await owner.query(api.pos.orders.getOrder, { orderId }))!;
    await takePayment(owner, { orderId, idempotencyKey: 'pay:' + orderId,
      expectedRevision: current.order.revision, expectedDue: current.totals.due, tenders: [{ method: 'cash', amount: current.totals.due }] });
  };
  // The harness counts turns, not time, while a scheduled function's file loads, and gives up after 10,000. On a busy
  // machine these files take longer than that, so they are loaded first.
  const drain = async () => {
    await Promise.all(['../pos/customerFollowUps.ts', '../pos/customerValue.ts', '../services/pay/commission.ts'].map(file => modules[file]()));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const rows = (key: string) => t.run(ctx => sourceEntries(ctx, key));
  const sync = (sourceKey: string) => t.mutation(internal.services.pay.commission.reconcile, { sourceKey, eventAt: Date.now(), reason: 'resync' });
  return { t, owner, manager, a, b, c, programme, visit, walkIn, serviceId, pay, drain, rows, sync };
}
export function resetCommission() {
  vi.useRealTimers();
  vi.unstubAllEnvs();
}
