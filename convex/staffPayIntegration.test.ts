// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { commissionSetup, nextMonth, resetCommission } from './testing/staffCommission.test-support';

afterEach(resetCommission);

it('uses final walk-in sales to promote a therapist and pays the new rate only from the scheduled month', async () => {
  const s = await commissionSetup();
  const programme = structuredClone(s.programme);
  programme.levels = [
    { id: 'start', name: 'Starter', metal: 'bronze', salary: 0, groupId: 'junior' },
    { id: 'advanced', name: 'Advanced', metal: 'silver', salary: 0, groupId: 'senior' },
  ];
  programme.rules = [{ id: 'sales', kind: 'up', fromLevelId: 'start', toLevelId: 'advanced',
    match: 'all', months: 1, groupChange: 'auto', conditions: [{ metric: 'serviceSales', op: 'gte', value: 100000 }] }];
  await s.owner.mutation(api.services.pay.programme.save, {
    expectedVersion: 1, expectedInForce: 1, expectedScheduled: [], programme,
  });
  const plan = await s.owner.query(api.services.pay.plans.forStaff, { staffId: s.a });
  await s.owner.mutation(api.services.pay.plans.set, {
    staffId: s.a, expectedLatestRowId: plan!.current.latestRowId, expectedCancellations: plan!.current.cancellations,
    change: { levelId: 'start', group: { follow: 'level' } }, reason: 'Follow the ladder', effectiveFrom: '2026-12-16',
  });
  const sale = async () => {
    const { orderId, sourceKey } = await s.walkIn();
    await s.pay(orderId);
    await s.drain();
    return sourceKey;
  };
  const first = await sale();
  expect(await s.rows(first)).toMatchObject([{ groupId: 'junior', amount: 5000 }]);
  vi.setSystemTime(nextMonth);
  await s.t.mutation(internal.services.pay.metricSnapshots.run, { step: 'start', cursor: null, runAt: 0 });
  await s.drain();
  await s.t.mutation(internal.services.pay.levels.evaluate, { cursor: null });
  await s.drain();
  expect(await s.owner.query(api.services.pay.plans.forStaff, { staffId: s.a })).toMatchObject({
    current: { levelId: 'start' }, scheduled: [{ change: { levelId: 'advanced' }, effectiveFrom: '2027-02-01' }],
  });
  vi.setSystemTime(Date.parse('2027-02-01T03:00:00Z'));
  expect(await s.rows(await sale())).toMatchObject([{ groupId: 'senior', amount: 10000 }]);
  await s.sync(first);
  expect(await s.rows(first)).toMatchObject([{ groupId: 'junior', amount: 5000 }]);
});
