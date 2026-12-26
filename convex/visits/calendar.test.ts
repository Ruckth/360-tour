// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { readForms } from './private/settings';

/** The old calendar's two status commands with the visit page's gate, as a manager without a list uses them. */
const modules = import.meta.glob('../**/*.ts');
type World = Awaited<ReturnType<typeof visitWorld>>;
type Status = 'arrived' | 'in_service' | 'completed';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup(status: 'booked' | 'arrived' = 'arrived') {
  const world = await visitWorld(modules);
  const manager = await world.person('lead', undefined, { role: 'manager' });
  const id = await world.appointment({ customerId: world.customerId, status });
  // The therapist works all week, so a correction's occupancy check has nothing to say.
  await world.t.run(ctx => ctx.db.patch(world.staffId, { workingHours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, start: '08:00', end: '20:00' })) }));
  return { ...world, manager, id };
}
const forward = async (world: Awaited<ReturnType<typeof setup>>, status: Status) =>
  world.manager.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: world.id, status });
const correct = async (world: Awaited<ReturnType<typeof setup>>, status: Status, reason?: string, effectiveAt = NOON) => {
  const { revision } = (await world.t.run(ctx => ctx.db.get(world.id)))!;
  return world.manager.mutation(api.services.commands.correctAppointmentStatus.correctAppointmentStatus,
    { appointmentId: world.id, status, expectedRevision: revision ?? 0, effectiveAt, ...(reason ? { reason } : {}) });
};
const hold = (world: World) => world.t.run(ctx => ctx.db.insert('customerWarnings', {
  customerId: world.customerId, text: 'Private words', sensitivity: 'health', source: { kind: 'manual' }, rule: 'hold', from: TODAY, open: true, operationKey: 'w', by: 'x', at: 1, revision: 1,
}));
const mustAnswer = (world: World) => world.t.run(async ctx => {
  const { archived: _a, saved: _s, locked: _l, questions: _q, ...form } = (await readForms(ctx)).find(({ key }) => key === 'massageq')!;
  void _a; void _s; void _l; void _q;
  await ctx.db.insert('visitForms', { ...form, mustAnswer: true, revision: 1, updatedAt: 1, updatedBy: 'x' });
});
const state = (world: Awaited<ReturnType<typeof setup>>) => world.t.run(async ctx => ({
  status: (await ctx.db.get(world.id))!.status,
  visits: await ctx.db.query('visits').take(5),
  history: JSON.stringify(await ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', world.id)).take(10)),
}));

describe('with the page off', () => {
  beforeEach(() => vi.stubEnv('CUSTOMER_VISIT_ENABLED', ''));

  it('starts and completes as today, over a hold and a "Must answer" form, and keeps no visit', async () => {
    const world = await setup();
    await hold(world);
    await mustAnswer(world);
    await forward(world, 'in_service');
    await forward(world, 'completed');
    const after = await state(world);
    expect(after).toMatchObject({ status: 'completed', visits: [] });
    expect(after.history).not.toContain('against the rule');
  });

  it('corrects as today, without a reason', async () => {
    const world = await setup('booked');
    await hold(world);
    await correct(world, 'completed');
    const after = await state(world);
    expect(after).toMatchObject({ status: 'completed', visits: [] });
    expect(after.history).not.toContain('against the rule');
  });
});

describe('the calendar\'s forward step', () => {
  it('is blocked by a hold, changing nothing', async () => {
    const world = await setup();
    await hold(world);
    for (const to of ['in_service', 'completed'] as const) await expect(forward(world, to)).rejects.toThrow('Ask the doctor before treatment');
    expect(await state(world)).toMatchObject({ status: 'arrived', visits: [] });
  });

  it('is blocked by a "Must answer" form', async () => {
    const world = await setup();
    await mustAnswer(world);
    await expect(forward(world, 'in_service')).rejects.toThrow('A form must be filled in before starting. Ask someone who can open the visit.');
    await expect(forward(world, 'in_service')).rejects.not.toThrow('Before massage');
    expect(await state(world)).toMatchObject({ status: 'arrived', visits: [] });
  });

  it('starts with forms only missing, and records when and without what', async () => {
    const world = await setup();
    await forward(world, 'in_service');
    expect(await state(world)).toMatchObject({
      status: 'in_service',
      visits: [{ startedAt: NOON, startedWithout: { missing: ['massageq', 'massagec'], by: 'lead@example.com', at: NOON } }],
    });
  });

  it('does not stop a move that starts nothing', async () => {
    const world = await setup('booked');
    await hold(world);
    await forward(world, 'arrived');
    expect(await state(world)).toMatchObject({ status: 'arrived', visits: [] });
  });
});

describe('the correction', () => {
  it('against a hold needs a reason, and is recorded as against the rule', async () => {
    const world = await setup('booked');
    await hold(world);
    await expect(correct(world, 'completed')).rejects.toThrow('Explain why');
    expect(await state(world)).toMatchObject({ status: 'booked', visits: [] });
    await correct(world, 'completed', 'It was given before the rule was seen');
    const after = await state(world);
    expect(after).toMatchObject({ status: 'completed', visits: [{ startedWithout: { missing: ['massageq', 'massagec'] } }] });
    expect(after.history).toContain('Recorded against a rule of the visit page');
    expect(after.history).not.toContain('doctor_hold');
    expect(after.history).not.toContain('Private words');
  });

  it('with forms only missing needs no reason, and records them', async () => {
    const world = await setup('booked');
    await correct(world, 'completed');
    const after = await state(world);
    expect(after).toMatchObject({ status: 'completed', visits: [{ startedWithout: { missing: ['massageq', 'massagec'] } }] });
    expect(after.history).not.toContain('against the rule');
  });

  it('to "in service" keeps the time it happened, not the time it was entered', async () => {
    const world = await setup('booked');
    await correct(world, 'in_service', undefined, NOON - 30 * 60_000);
    expect(await state(world)).toMatchObject({ visits: [{ startedAt: NOON - 30 * 60_000, startedWithout: { at: NOON - 30 * 60_000 } }] });
  });

  it('against a "Must answer" form needs a reason', async () => {
    const world = await setup('booked');
    await mustAnswer(world);
    await expect(correct(world, 'completed')).rejects.toThrow('Explain why');
    await correct(world, 'completed', 'Asked on paper');
    const { history } = await state(world);
    expect(history).toContain('Recorded against a rule of the visit page');
    expect(history).not.toContain('must_answer');
  });
});
