// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { addDays } from '../shared/dates';
import { openGate } from '../shared/visitGate';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import * as model from './model';
import { WARNINGS_SHOWN, lastAnswer, visitGate, startCheck } from './private/gate';
import { readActivities, readForms } from './private/settings';
import { ensureVisit, appointmentSource } from './private/visits';

const modules = import.meta.glob('../**/*.ts');
type World = Awaited<ReturnType<typeof visitWorld>>;
const BY = 'staff@example.com';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const ensure = (world: World, id: Id<'appointments'>) => world.t.run(async ctx => ensureVisit(ctx, appointmentSource((await ctx.db.get(id))!), BY, 'no-page'));
const gate = (world: World, id: Id<'appointments'>, to: Doc<'appointments'>['status'] = 'in_service') => world.t.run(async ctx => visitGate(ctx, (await ctx.db.get(id))!, to));
const service = (world: World, name: string) => world.t.run(async ctx => {
  const { _id, _creationTime, ...row } = (await ctx.db.get(world.massage))!;
  void _id; void _creationTime;
  return ctx.db.insert('services', { ...row, name, slug: name });
});
const hold = (world: World, more: Partial<Doc<'customerWarnings'>> = {}) => world.t.run(ctx => ctx.db.insert('customerWarnings', {
  customerId: world.customerId, text: 'Private words', sensitivity: 'health', source: { kind: 'manual' }, rule: 'hold', from: TODAY, open: true, operationKey: 'w', by: BY, at: 1, revision: 1, ...more,
}));
const answer = (ctx: MutationCtx, customerId: Id<'customers'>, formKey: string, more: Partial<Doc<'visitFormAnswers'>> = {}) => ctx.db.insert('visitFormAnswers', {
  customerId, formKey, version: 1, date: TODAY, complete: true, language: 'en', operationKey: 'o', by: BY, at: NOON, ...more,
});

describe('blocker 1: a visit given to someone else', () => {
  it('never hands the earlier person\'s body map to the next one, and keeps the finished visit as evidence', async () => {
    const world = await visitWorld(modules);
    const appointmentId = await world.appointment({ customerId: world.customerId });
    const old = await ensure(world, appointmentId);
    const evidence = { startedAt: NOON, startedWithout: { missing: ['massageq'], by: BY, at: NOON }, steps: [{ id: 'body', state: 'done' as const, by: BY, at: NOON }], revision: 5 };
    const other = await world.t.run(async ctx => {
      await ctx.db.patch(old._id, evidence);
      await ctx.db.insert('bodyMaps', { customerId: world.customerId, visitId: old._id, date: TODAY, spots: [], operationKey: 'm', revision: 1, by: BY, at: NOON });
      const other = await ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(appointmentId, { status: 'completed', attendeeId: other });
      return other;
    });
    const next = await ensure(world, appointmentId);
    await world.t.run(async ctx => {
      expect(await ctx.db.query('bodyMaps').withIndex('by_visitId', q => q.eq('visitId', next._id)).take(5)).toEqual([]);
      expect(await ctx.db.get(old._id)).toMatchObject({ ...evidence, customerId: world.customerId });
    });
    expect(next).toMatchObject({ customerId: other, steps: [] });
  });
});

describe('blocker 2: a doctor\'s hold', () => {
  it.each(['Deep tissue after check-up', 'Body scan and Thai stretch', 'Full health check'])('stops "%s", which only its name puts in an activity', async name => {
    const world = await visitWorld(modules);
    await hold(world);
    expect(await gate(world, await world.appointment({ customerId: world.customerId, serviceId: await service(world, name) }))).toMatchObject({ code: 'doctor_hold' });
  });

  it('stops a treatment whose step was switched off in Settings', async () => {
    const world = await visitWorld(modules);
    await hold(world);
    await world.t.run(async ctx => {
      const { archived: _a, saved: _s, ...massage } = (await readActivities(ctx)).find(({ key }) => key === 'massage')!;
      void _a; void _s;
      await ctx.db.insert('visitActivities', { ...massage, gate: false, serviceIds: [world.massage], steps: massage.steps.map(step => ({ ...step, on: false })), revision: 1, updatedAt: 1, updatedBy: BY });
    });
    expect(await gate(world, await world.appointment({ customerId: world.customerId }))).toMatchObject({ code: 'doctor_hold' });
  });

  it('counts when it runs today or on the appointment\'s day', async () => {
    const world = await visitWorld(modules);
    const warning = await hold(world, { until: addDays(TODAY, 1) });
    const [later, before] = [await world.appointment({ customerId: world.customerId, date: addDays(TODAY, 3) }), await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -1), time: '23:30' })];
    for (const id of [later, before]) expect(await gate(world, id)).toMatchObject({ code: 'doctor_hold' });
    await world.t.run(ctx => ctx.db.patch(warning, { from: addDays(TODAY, 3), until: addDays(TODAY, 3) }));
    expect(await gate(world, later)).toMatchObject({ code: 'doctor_hold' });
    expect(await gate(world, before)).not.toMatchObject({ code: 'doctor_hold' });
  });

  it('leaves only a saved activity that allows it open, without add-ons, and only when every activity with the service allows it', async () => {
    const world = await visitWorld(modules);
    await hold(world);
    const id = await world.appointment({ customerId: world.customerId, serviceId: world.check });
    const save = (key: string, more: object) => world.t.run(async ctx => {
      const { archived: _a, saved: _s, ...activity } = (await readActivities(ctx)).find(item => item.key === key)!;
      void _a; void _s;
      return ctx.db.insert('visitActivities', { ...activity, serviceIds: [world.check], revision: 1, updatedAt: 1, updatedBy: BY, ...more });
    });
    // Saved with the switch on: it is off until someone says so in Settings.
    const health = await save('health', { allowedDuringHold: true });
    expect(await gate(world, id)).toEqual(openGate);
    await world.t.run(ctx => ctx.db.patch(health, { allowedDuringHold: false }));
    expect(await gate(world, id)).toMatchObject({ code: 'doctor_hold' });
    await world.t.run(ctx => ctx.db.patch(health, { allowedDuringHold: true }));
    await world.t.run(async ctx => {
      const addOnId = await ctx.db.insert('serviceAddOns', { name: 'Foot massage', durationMin: 30, price: 500, currency: 'THB', categories: [], serviceIds: [world.check], status: 'active', createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(id, { addOns: [{ addOnId, name: 'Foot massage', minutes: 30, price: 500 }] });
    });
    expect(await gate(world, id)).toMatchObject({ code: 'doctor_hold' });
    await world.t.run(ctx => ctx.db.patch(id, { addOns: undefined }));
    expect(await gate(world, id)).toEqual(openGate);
    await save('massage', {});
    expect(await gate(world, id)).toMatchObject({ code: 'doctor_hold' });
  });

  it('gives no reason, is found on a merged profile, and ends with the rule', async () => {
    const world = await visitWorld(modules);
    const alias = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Alias', createdBy: 'test', createdAt: 1, updatedAt: 1, mergedInto: world.customerId }));
    const warning = await hold(world, { customerId: alias });
    const id = await world.appointment({ customerId: world.customerId, serviceId: world.facial });
    expect(JSON.stringify(await gate(world, id))).not.toContain('Private words');
    expect(await gate(world, id)).toMatchObject({ code: 'doctor_hold', message: 'Ask the doctor before treatment.' });
    for (const change of [{ until: addDays(TODAY, -1) }, { until: undefined, from: addDays(TODAY, 1) }, { from: TODAY, rule: 'gentle' as const }, { rule: 'hold' as const, open: false }]) {
      await world.t.run(ctx => ctx.db.patch(warning, change));
      expect(await gate(world, id), JSON.stringify(change)).toEqual(openGate);
    }
  });

  it('is found behind any number of other warnings, which don\'t stop a start themselves', async () => {
    const world = await visitWorld(modules);
    const id = await world.appointment({ customerId: world.customerId, serviceId: world.facial });
    for (let i = 0; i < 2 * WARNINGS_SHOWN; i++) await hold(world, { rule: i % 2 ? 'gentle' : undefined });
    expect(await gate(world, id)).toEqual(openGate);
    const old = await hold(world);
    for (let i = 0; i < 5; i++) await hold(world, { until: addDays(TODAY, -1) });
    expect(await gate(world, id)).toMatchObject({ code: 'doctor_hold' });
    await world.t.run(ctx => ctx.db.patch(old, { open: false }));
    expect(await gate(world, id)).toEqual(openGate);
    // More run-out holds than one read: it waits rather than guesses.
    for (let i = 0; i < WARNINGS_SHOWN; i++) await hold(world, { until: addDays(TODAY, -1) });
    expect(await gate(world, id)).toMatchObject({ code: 'doctor_hold' });
  });
});

const FORMS = ['massageq', 'massagec'];
const mustAnswer = (world: World) => world.t.run(async ctx => {
  const { archived: _a, saved: _s, locked: _l, questions: _q, ...form } = (await readForms(ctx)).find(({ key }) => key === 'massageq')!;
  void _a; void _s; void _l; void _q;
  await ctx.db.insert('visitForms', { ...form, mustAnswer: true, revision: 1, updatedAt: 1, updatedBy: BY });
});

describe('blocker 3: the calendar', () => {
  /** What the calendar command does: gate, change, record. */
  const command = (world: World, id: Id<'appointments'>, to: 'arrived' | 'in_service' | 'completed') => world.t.run(async ctx => {
    const appointment = (await ctx.db.get(id))!;
    const { gate: answer, missing } = await model.calendarGate(ctx, appointment, to);
    if (answer.kind === 'blocked') return answer.code;
    await ctx.db.patch(id, { status: to });
    return await model.recordStart(ctx, appointment, { missing, by: BY });
  });

  it('starts with forms only missing, as before the page, and keeps when and without what', async () => {
    const world = await visitWorld(modules);
    const id = await world.appointment({ customerId: world.customerId });
    expect(await command(world, id, 'arrived')).toBeNull();
    const visit = await command(world, id, 'in_service');
    expect(visit).toMatchObject({ customerId: world.customerId, startedAt: NOON, startedWithout: { missing: FORMS, by: BY, at: NOON } });
    vi.setSystemTime(NOON + 60_000);
    expect(await command(world, id, 'completed')).toBeNull();
    expect(await world.t.run(ctx => ctx.db.query('visits').take(5))).toEqual([visit]);
  });

  it('completed at once: keeps what was missing, but no start time it doesn\'t know', async () => {
    const world = await visitWorld(modules);
    const visit = await command(world, await world.appointment({ customerId: world.customerId }), 'completed');
    expect(visit).toMatchObject({ startedWithout: { missing: FORMS } });
    expect(visit).not.toHaveProperty('startedAt');
  });

  it('still stops for a hold and a "Must answer" form, naming neither reason nor form', async () => {
    const world = await visitWorld(modules);
    const id = await world.appointment({ customerId: world.customerId });
    await mustAnswer(world);
    const answer = () => world.t.run(async ctx => (await model.calendarGate(ctx, (await ctx.db.get(id))!, 'in_service')).gate);
    expect(await answer()).toMatchObject({ code: 'must_answer', message: 'A form must be filled in before starting. Ask someone who can open the visit.' });
    await hold(world);
    expect(await answer()).toMatchObject({ code: 'doctor_hold', message: 'Ask the doctor before treatment.' });
    expect(await world.t.run(ctx => ctx.db.query('visits').take(5))).toEqual([]);
  });

  it('writes nothing for a customer being erased, or with the page off', async () => {
    const world = await visitWorld(modules);
    await world.t.run(ctx => ctx.db.patch(world.customerId, { erasingAt: 1 }));
    expect(await command(world, await world.appointment({ customerId: world.customerId }), 'in_service')).toBeNull();
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    expect(await command(world, await world.appointment(), 'in_service')).toBeNull();
    expect(await world.t.run(ctx => ctx.db.query('visits').take(5))).toEqual([]);
  });
});

describe('visitGate', () => {
  it('is open without a read while the page is off, for a move that neither starts nor finishes', async () => {
    const world = await visitWorld(modules);
    const id = await world.appointment({ customerId: world.customerId });
    const appointment = (await world.t.run(ctx => ctx.db.get(id)))!;
    const noReads = { get db(): never { throw new Error('read'); } } as unknown as MutationCtx;
    for (const to of ['booked', 'arrived', 'cancelled', 'no_show'] as const) expect(await visitGate(noReads, appointment, to)).toBe(openGate);
    expect(await visitGate(noReads, { ...appointment, status: 'completed' }, 'in_service')).toBe(openGate);
    await expect(visitGate(noReads, appointment, 'in_service')).rejects.toThrow('read');
    await expect(visitGate(noReads, { ...appointment, status: 'in_service' }, 'completed')).rejects.toThrow('read');
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    expect(await visitGate(noReads, { ...appointment, status: 'in_service' }, 'completed')).toBe(openGate);
    for (const to of ['arrived', 'in_service', 'completed', 'cancelled'] as const) {
      expect(await visitGate(noReads, appointment, to)).toBe(openGate);
      expect(await model.calendarGate(noReads, appointment, to)).toEqual({ gate: openGate, missing: null });
    }
    expect(await model.recordStart(noReads, appointment, { missing: [], by: BY })).toBeNull();
  });

  it('takes "start anyway" as an argument, so a start that was refused leaves nothing accepted', async () => {
    const world = await visitWorld(modules);
    const id = await world.appointment({ customerId: world.customerId });
    const start = (accepted: string[]) => world.t.run(async ctx => visitGate(ctx, (await ctx.db.get(id))!, 'in_service', { accepted }));
    for (const to of ['in_service', 'completed'] as const) expect(await gate(world, id, to)).toMatchObject({ code: 'missing_forms', message: expect.stringContaining('Before massage, Massage consent') });
    expect(await start(['massageq'])).toMatchObject({ code: 'missing_forms', message: expect.not.stringContaining('Before massage') });
    const warning = await hold(world);
    expect(await start(FORMS)).toMatchObject({ code: 'doctor_hold' });
    await world.t.run(ctx => ctx.db.patch(warning, { open: false }));
    expect(await start([])).toMatchObject({ code: 'missing_forms' });
    expect(await start(FORMS)).toEqual(openGate);
    await mustAnswer(world);
    expect(await start(FORMS)).toMatchObject({ code: 'must_answer' });
  });

  it('asks an "every visit" form again on a second visit the same day, but not a yearly one', async () => {
    const world = await visitWorld(modules);
    const [first, second] = [await world.appointment({ customerId: world.customerId }), await world.appointment({ customerId: world.customerId, time: '18:00' })];
    const visit = await ensure(world, first);
    await world.t.run(async ctx => { await answer(ctx, world.customerId, 'massageq', { visitId: visit._id }); await answer(ctx, world.customerId, 'massagec', { visitId: visit._id }); });
    expect(await gate(world, first)).toEqual(openGate);
    const check = () => world.t.run(async ctx => startCheck(ctx, (await ctx.db.get(second))!));
    expect(await check()).toEqual({ held: false, unlinked: false, unread: [], missing: [{ key: 'massageq', name: 'Before massage', mustAnswer: false }] });
    await ensure(world, second);
    expect((await check()).missing.map(({ key }) => key)).toEqual(['massageq']);
    // The answers of the first visit can still be offered.
    expect(await world.t.run(ctx => lastAnswer(ctx, [world.customerId], 'massageq'))).toMatchObject({ visitId: visit._id });
  });

  it('says when no customer is linked, so nobody could check for warnings', async () => {
    const world = await visitWorld(modules);
    const id = await world.appointment();
    expect(await world.t.run(async ctx => startCheck(ctx, (await ctx.db.get(id))!))).toMatchObject({ held: false, unlinked: true, missing: [{ key: 'massageq' }, { key: 'massagec' }] });
  });
});
