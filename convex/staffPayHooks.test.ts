// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { recordAppointmentChange } from './services/private/appointmentChanges';
import { commission, commissionSetup, nextMonth, paidAt, resetCommission } from './testing/staffCommission.test-support';

afterEach(resetCommission);

it('credits the walk-in once, reconciles links in both directions and reverses the void', async () => {
  const s = await commissionSetup();
  const { orderId, lineId, sourceKey } = await s.walkIn();
  await s.pay(orderId);
  await s.drain();
  expect(await s.rows(sourceKey)).toMatchObject([{ amount: 5000, reason: 'paid' }]);
  const appointmentId = await s.visit();
  const link = await s.owner.mutation(api.pos.commands.linkPaidLine.linkPaidLine, { orderId, lineId, appointmentId,
    expectedTargetRevision: 0, expectedCorrectionRevision: 0, idempotencyKey: 'link-attempt', reason: 'Assign to guest' });
  await s.drain();
  expect((await s.rows(sourceKey)).map(r => r.amount)).toEqual([5000, -5000]);
  expect(await s.rows('appointment:' + appointmentId)).toMatchObject([{ amount: 5000 }]);
  await s.owner.mutation(api.pos.commands.unlinkPaidLine.unlinkPaidLine, { orderId, linkId: link.linkId,
    expectedCorrectionRevision: 1, idempotencyKey: 'unlink-attempt', reason: 'Wrong guest' });
  await s.drain();
  expect((await s.rows(sourceKey)).map(r => r.amount)).toEqual([5000, -5000, 5000]);
  expect((await s.rows('appointment:' + appointmentId)).map(r => r.amount)).toEqual([5000, -5000]);
  await s.owner.mutation(api.pos.commands.voidOrder.voidOrder, { orderId, reason: 'Wrong sale' });
  await s.drain();
  expect((await s.rows(sourceKey)).slice(-1)[0]).toMatchObject({ amount: -5000, reason: 'void' });
});

it('previews a walk-in, then posts a partial refund in the month it happened', async () => {
  const s = await commissionSetup();
  const { orderId, lineId, sourceKey } = await s.walkIn();
  expect(await s.manager.query(commission.forOrder, { orderId })).toMatchObject({ totals: [{ staffId: s.a, amount: 5000 }] });
  await s.pay(orderId);
  await s.drain();
  vi.setSystemTime(nextMonth);
  await s.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId, lineId, amount: 53500, method: 'cash',
    currency: 'THB', reason: 'Short visit', idempotencyKey: 'refund-001' });
  await s.drain();
  expect(await s.rows(sourceKey)).toMatchObject([{ amount: 5000 }, { amount: -2500, month: '2027-01', reason: 'refund', units: -0.5 }]);
  expect(await s.manager.query(commission.forOrder, { orderId })).toMatchObject({ totals: [{ staffId: s.a, amount: 2500 }] });
});

it('pays a desk appointment, transfers it at each original rate and reverses a no-show', async () => {
  const s = await commissionSetup();
  const appointmentId = await s.visit();
  const key = 'appointment:' + appointmentId;
  await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid,
    { appointmentId, expectedRevision: 0, method: 'cash', effectiveAt: paidAt, idempotencyKey: 'manual-pay-001' });
  await s.drain();
  vi.setSystemTime(nextMonth);
  expect(await s.manager.query(commission.previewStaffChange, { appointmentId, staffId: s.b }))
    .toMatchObject({ from: { amount: 5000 }, to: { amount: 10000 }, month: '2026-12', monthClosed: false });
  await s.t.run(async ctx => recordAppointmentChange(ctx, (await ctx.db.get(appointmentId))!, { staffId: s.b },
    { actor: 'desk', kind: 'rescheduled' }));
  await s.drain();
  expect(await s.rows(key)).toEqual(expect.arrayContaining([
    expect.objectContaining({ staffId: s.a, amount: -5000, month: '2026-12' }),
    expect.objectContaining({ staffId: s.b, amount: 10000, month: '2026-12' }),
  ]));
  await s.t.run(async ctx => recordAppointmentChange(ctx, (await ctx.db.get(appointmentId))!, { status: 'no_show' },
    { actor: 'desk', kind: 'status' }));
  await s.drain();
  expect((await s.rows(key)).slice(-1)[0]).toMatchObject({ amount: -10000, month: '2027-01', reason: 'status' });
});

it('leaves checkout and recovery idle when disabled', async () => {
  const s = await commissionSetup();
  vi.stubEnv('STAFF_PAY_ENABLED', 'false');
  const { orderId, sourceKey } = await s.walkIn();
  await s.pay(orderId);
  await s.t.mutation(internal.services.pay.commission.sweep, { phase: 'orders', cursor: null, since: 0 });
  await s.drain();
  expect(await s.rows(sourceKey)).toEqual([]);
  expect(await s.owner.query(commission.forOrder, { orderId })).toEqual({ enabled: false });
  await expect(s.owner.mutation(commission.setOverride, { sourceKey, override: null, expectedRevision: 0, reason: 'Clear' })).rejects.toThrow('switched off');
});

it('keeps earnings on a date correction and reverses an unreceived payment exactly once', async () => {
  const s = await commissionSetup();
  const { orderId, sourceKey } = await s.walkIn();
  await s.pay(orderId);
  await s.drain();
  await s.owner.mutation(api.pos.commands.amendOrderPayment.amendOrderPayment,
    { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'correct-date', reason: 'Correct date', effectiveAt: paidAt - 1000 });
  await s.drain();
  expect(await s.rows(sourceKey)).toHaveLength(1);
  const args = { orderId, expectedCorrectionRevision: 1, idempotencyKey: 'void-unreceived-sale', reason: 'No payment' };
  await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, args);
  await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, args);
  await s.drain();
  expect(await s.rows(sourceKey)).toMatchObject([{ amount: 5000 }, { amount: -5000, reason: 'void' }]);
});

it('previews a linked appointment and credits it exactly once at checkout', async () => {
  const s = await commissionSetup();
  const appointmentId = await s.visit();
  const { orderId } = await s.owner.mutation(api.pos.commands.attach.attach, { appointmentId });
  const preview = await s.owner.query(commission.forOrder, { orderId });
  expect(preview).toMatchObject({ lines: [{ sourceKey: 'appointment:' + appointmentId, people: [{ amount: 5000 }] }] });
  await s.pay(orderId);
  await s.drain();
  expect(await s.t.run(ctx => ctx.db.query('commissionEntries').take(5))).toMatchObject([
    { sourceKey: 'appointment:' + appointmentId, staffId: s.a, amount: 5000, reason: 'paid' },
  ]);
});
