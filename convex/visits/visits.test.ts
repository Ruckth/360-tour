// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { addDays } from '../shared/dates';
import { PRESET_FORMS } from '../shared/visitActivities';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { appointmentSource, ensureVisit, readVisit, readVisitSource, requireVisitSubject, sourceKey, visitState, isRepeat, operationOf, saveVisit } from './private/visits';
import { freezeFormVersion, readActivities, readForms, readFormVersion, SETTINGS_LIMIT } from './private/settings';
import { healthConsent, lastAnswer, openWarnings, WARNINGS_SHOWN } from './private/gate';

const modules = import.meta.glob('../**/*.ts');
type World = Awaited<ReturnType<typeof visitWorld>>;
const BY = 'staff@example.com';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

/** `revision`: of a page that shows whom the appointment or stay is for now. */
const ensure = (world: World, key: string, revision?: number) => world.t.run(async ctx => {
  const source = await readVisitSource(ctx, key);
  if (!source) throw new Error('no visit');
  return await ensureVisit(ctx, source, BY, revision === undefined ? 'no-page' : { customerId: source.customerId ?? null, revision });
});
const ensureFrom = (world: World, key: string, seen: { customerId: Id<'customers'> | null; revision: number }) => world.t.run(async ctx =>
  ensureVisit(ctx, (await readVisitSource(ctx, key))!, BY, seen));
const visits = (world: World) => world.t.run(ctx => ctx.db.query('visits').take(10));
const customer = (world: World, mergedInto?: Id<'customers'>) => world.t.run(ctx => ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1, ...(mergedInto ? { mergedInto } : {}) }));

describe('ensureVisit', () => {
  it.each([false, true])('never takes revision 0 from a page that showed someone else (a record made in between: %s)', async between => {
    const world = await visitWorld(modules);
    const appointmentId = await world.appointment({ customerId: world.customerId });
    const key = `a_${appointmentId}`, page = { customerId: world.customerId, revision: 0 };
    if (between) await ensureFrom(world, key, page);
    const other = await customer(world);
    await world.t.run(ctx => ctx.db.patch(appointmentId, { attendeeId: other }));
    const before = await visits(world);
    await expect(ensureFrom(world, key, page)).rejects.toThrow('Someone else changed this visit');
    await expect(ensureFrom(world, key, { customerId: null, revision: 0 })).rejects.toThrow('Someone else changed this visit');
    expect(await visits(world)).toEqual(before);
    expect(await ensureFrom(world, key, { customerId: other, revision: 0 })).toMatchObject({ customerId: other });
  });

  it('makes one per appointment, pins the activity and form versions, and keeps their questions', async () => {
    const world = await visitWorld(modules);
    const key = `a_${await world.appointment({ customerId: world.customerId })}`;
    const [first, second] = await Promise.all([ensure(world, key), ensure(world, key)]);
    expect(second).toEqual(first);
    expect(await visits(world)).toEqual([first]);
    expect(first).toMatchObject({ customerId: world.customerId, serviceId: world.massage, date: TODAY, activityKey: 'massage', activityRevision: 0, steps: [], revision: 1, createdBy: BY,
      forms: [{ formKey: 'massageq', version: 1 }, { formKey: 'massagec', version: 1 }] });
    await world.t.run(async ctx => {
      const versions = await ctx.db.query('visitFormVersions').take(10);
      expect(versions.map(({ formKey, version, questions }) => ({ formKey, version, questions }))).toEqual(PRESET_FORMS.slice(0, 2).map(({ key: formKey, version, questions }) => ({ formKey, version, questions })));
    });
  });

  it('makes one per booking and day', async () => {
    const world = await visitWorld(modules);
    const booking = await world.stay(TODAY, addDays(TODAY, 2), { customerId: world.customerId });
    const today = await ensure(world, `b_${booking}_${TODAY}`), again = await ensure(world, `b_${booking}_${TODAY}`), tomorrow = await ensure(world, `b_${booking}_${addDays(TODAY, 1)}`);
    expect(again._id).toBe(today._id);
    expect(tomorrow._id).not.toBe(today._id);
    expect(today).toMatchObject({ bookingId: booking, activityKey: 'stay', forms: [] });
    expect(today).not.toHaveProperty('appointmentId');
    // An appointment on the same day is its own visit.
    await ensure(world, `a_${await world.appointment({ customerId: world.customerId })}`);
    expect(await visits(world)).toHaveLength(3);
  });

  it('refuses a stale page, and accepts the revision it showed', async () => {
    const world = await visitWorld(modules);
    const key = `a_${await world.appointment()}`;
    await expect(ensure(world, key, 1)).rejects.toThrow('Someone else changed this visit');
    const visit = await ensure(world, key, 0);
    await expect(ensure(world, key, 0)).rejects.toThrow('Someone else changed this visit');
    expect(await ensure(world, key, visit.revision)).toEqual(visit);
  });

  it('refuses a cancelled appointment or stay, and a no-show', async () => {
    const world = await visitWorld(modules);
    for (const key of [`a_${await world.appointment({ status: 'cancelled' })}`, `a_${await world.appointment({ status: 'no_show' })}`, `b_${await world.stay(TODAY, addDays(TODAY, 1), { status: 'cancelled' })}_${TODAY}`]) {
      await expect(ensure(world, key), key).rejects.toThrow('cancelled or marked as a no-show');
    }
    expect(await visits(world)).toEqual([]);
  });

  const started = async (world: World, appointmentId: Id<'appointments'>) => {
    const visit = await ensure(world, `a_${appointmentId}`);
    await world.t.run(ctx => ctx.db.patch(visit._id, { steps: [{ id: 'body', state: 'done', by: BY, at: NOON }], startedWithout: { missing: ['massageq'], by: BY, at: NOON }, revision: 2 }));
    return visit._id;
  };

  it.each([
    ['another day', () => ({ start: NOON + 86_400_000 })],
    ['another service', (world: World) => ({ serviceId: world.facial })],
    ['another customer', (_: World, other: Id<'customers'>) => ({ attendeeId: other })],
    ['no customer any more', () => ({ attendeeId: undefined })],
  ] as [string, (world: World, other: Id<'customers'>) => Partial<Doc<'appointments'>>][])('begins a new record after %s and leaves the old one as it was', async (_, change) => {
    const world = await visitWorld(modules);
    const appointmentId = await world.appointment({ customerId: world.customerId });
    const id = await started(world, appointmentId);
    const before = await world.t.run(ctx => ctx.db.get(id));
    const patch = change(world, await customer(world));
    await world.t.run(ctx => ctx.db.patch(appointmentId, patch));
    // One answer everywhere: no record yet, before anything is written.
    await world.t.run(async ctx => {
      const source = appointmentSource((await ctx.db.get(appointmentId))!);
      expect((await visitState(ctx, source)).visit).toBeNull();
      expect(await readVisit(ctx, source)).toBeNull();
    });
    const seen = await world.owner.run(ctx => requireVisitSubject(ctx, 'any', `a_${appointmentId}`));
    expect(seen.visit).toBeNull();
    // A page still showing the earlier person can't save onto the next one; a fresh page (0) can.
    await expect(ensure(world, `a_${appointmentId}`, 2)).rejects.toThrow('Someone else changed this visit');
    const visit = await ensure(world, `a_${appointmentId}`, 0);
    expect(visit).toMatchObject({ steps: [], revision: 3 });
    expect(visit._id).not.toBe(id);
    expect(visit).not.toHaveProperty('startedWithout');
    expect(visit.customerId).toBe('attendeeId' in patch ? patch.attendeeId : world.customerId);
    expect(await world.t.run(ctx => ctx.db.get(id))).toEqual({ ...before, supersededAt: NOON });
    expect(await ensure(world, `a_${appointmentId}`, 3)).toEqual(visit);
    // Given back: still a new record, never the old one again.
    await world.t.run(ctx => ctx.db.patch(appointmentId, { start: NOON, serviceId: world.massage, attendeeId: (before as Doc<'visits'>).customerId }));
    const back = await ensure(world, `a_${appointmentId}`);
    if (visit._id !== back._id) expect(back).toMatchObject({ steps: [], revision: 4 });
    expect(back._id).not.toBe(id);
  });

  it('gives a stay handed to someone else a new record too', async () => {
    const world = await visitWorld(modules);
    const booking = await world.stay(TODAY, addDays(TODAY, 1), { customerId: world.customerId });
    const first = await ensure(world, `b_${booking}_${TODAY}`);
    const other = await customer(world);
    await world.t.run(ctx => ctx.db.patch(booking, { customerId: other }));
    const second = await ensure(world, `b_${booking}_${TODAY}`, 0);
    expect(second).toMatchObject({ customerId: other, revision: 2 });
    expect(second._id).not.toBe(first._id);
  });

  it('knows its last write when it is sent again', async () => {
    const world = await visitWorld(modules);
    const visit = await ensure(world, `a_${await world.appointment()}`, 0);
    const of = (operationKey: string, stepId = 'body', by = BY) => operationOf('step', by, { operationKey, stepId, seen: { revision: Math.random() } });
    const saved = await world.t.run(async ctx => saveVisit(ctx, visit, await of('op-1'), { steps: [{ id: 'body', state: 'done', by: BY, at: NOON }] }));
    expect(saved).toMatchObject({ revision: 2, operationKey: 'op-1', steps: [{ id: 'body' }] });
    expect([isRepeat(saved, await of('op-1')), isRepeat(saved, await of('op-2')), isRepeat(visit, await of('op-1')), isRepeat(null, await of('op-1'))]).toEqual([true, false, false, false]);
    for (const other of [await of('op-1', 'note'), await of('op-1', 'body', 'someone@example.com')]) expect(() => isRepeat(saved, other)).toThrow('already used');
  });

  it('keeps the steps when the same person is linked, merged, or the time moves within the day', async () => {
    const world = await visitWorld(modules);
    const appointmentId = await world.appointment();
    const id = await started(world, appointmentId);
    await world.t.run(ctx => ctx.db.patch(appointmentId, { attendeeId: world.customerId, start: NOON }));
    const linked = await ensure(world, `a_${appointmentId}`, 2);
    expect(linked).toMatchObject({ _id: id, customerId: world.customerId, revision: 3, steps: [{ id: 'body' }] });
    const kept = await customer(world);
    await world.t.run(async ctx => { await ctx.db.patch(world.customerId, { mergedInto: kept }); await ctx.db.patch(appointmentId, { attendeeId: kept }); });
    // The record keeps the id as written then.
    expect(await ensure(world, `a_${appointmentId}`)).toEqual(linked);
  });
});

describe('visit addresses and settings', () => {
  it('reads back its own address, and only days of the stay', async () => {
    const world = await visitWorld(modules);
    const booking = await world.stay(TODAY, addDays(TODAY, 1)), appointment = await world.appointment();
    await world.t.run(async ctx => {
      for (const key of [`a_${appointment}`, `b_${booking}_${addDays(TODAY, 1)}`]) expect(sourceKey((await readVisitSource(ctx, key))!)).toBe(key);
      for (const key of [`b_${booking}_${addDays(TODAY, 2)}`, `a_${booking}`, 'a_x', '']) expect(await readVisitSource(ctx, key), key).toBeNull();
    });
  });

  it('puts a saved form over the built-in one and reads old versions as they were asked', async () => {
    const world = await visitWorld(modules);
    await world.t.run(async ctx => {
      const preset = PRESET_FORMS[0];
      await freezeFormVersion(ctx, preset, BY);
      await freezeFormVersion(ctx, { ...preset, questions: [] }, BY); // Never changed after.
      const { key, version: _, questions, archived: _a, saved: _s, locked: _l, ...fields } = preset;
      void _; void _a; void _s; void _l;
      await ctx.db.insert('visitForms', { key, ...fields, name: 'My form', revision: 1, version: 2, updatedAt: 1, updatedBy: BY });
      await ctx.db.insert('visitFormVersions', { formKey: key, version: 2, name: 'My form', questions: questions.slice(0, 1), createdAt: 1, createdBy: BY });
      expect((await readForms(ctx)).find(form => form.key === key)).toMatchObject({ name: 'My form', version: 2, saved: true, questions: questions.slice(0, 1) });
      expect(await readFormVersion(ctx, key, 1)).toEqual({ name: preset.name, questions });
      expect(await readFormVersion(ctx, key, 3)).toBeNull();
      expect((await readForms(ctx)).length).toBe(PRESET_FORMS.length);
    });
  });

  it('refuses more settings than it can read', async () => {
    const world = await visitWorld(modules);
    await world.t.run(async ctx => {
      const { key: _, archived: _a, saved: _s, ...fields } = (await readActivities(ctx))[0];
      void _; void _a; void _s;
      for (let i = 0; i < SETTINGS_LIMIT; i++) await ctx.db.insert('visitActivities', { ...fields, key: `own-${i}`, revision: 1, updatedAt: 1, updatedBy: BY });
      expect((await readActivities(ctx)).length).toBe(SETTINGS_LIMIT + 4);
      await ctx.db.insert('visitActivities', { ...fields, key: 'one-more', revision: 1, updatedAt: 1, updatedBy: BY });
      await expect(readActivities(ctx)).rejects.toThrow('too many activities');
    });
  });
});

const warn = (ctx: MutationCtx, customerId: Id<'customers'>, more: Partial<Doc<'customerWarnings'>> = {}) => ctx.db.insert('customerWarnings', {
  customerId, text: 'Example', sensitivity: 'care', source: { kind: 'manual' }, rule: 'hold', from: TODAY, open: true, operationKey: 'w', by: BY, at: 1, revision: 1, ...more,
});
const answer = (ctx: MutationCtx, customerId: Id<'customers'>, formKey: string, more: Partial<Doc<'visitFormAnswers'>> = {}) => ctx.db.insert('visitFormAnswers', {
  customerId, formKey, version: 1, date: TODAY, complete: true, language: 'en', operationKey: 'o', by: BY, at: NOON, ...more,
});

describe('reads over merged profiles', () => {
  it('takes the latest answer, and a withdrawal on any profile until asked again', async () => {
    const world = await visitWorld(modules);
    const alias = await customer(world, world.customerId), ids = [world.customerId, alias];
    await world.t.run(async ctx => {
      expect(await healthConsent(ctx, ids)).toBeNull();
      const consent = (customerId: Id<'customers'>, state: 'agreed' | 'withdrawn', at: number) => ctx.db.insert('healthConsents', { customerId, state, wordingVersion: '1', language: 'en', how: 'signed', operationKey: `${at}`, by: BY, at });
      await consent(world.customerId, 'agreed', 10);
      expect(await healthConsent(ctx, ids)).toMatchObject({ at: 10 });
      await consent(alias, 'withdrawn', 10);
      expect(await healthConsent(ctx, ids)).toBeNull();
      await consent(alias, 'withdrawn', 20);
      expect(await healthConsent(ctx, ids)).toBeNull();
      await consent(world.customerId, 'agreed', 30);
      expect(await healthConsent(ctx, ids)).toMatchObject({ at: 30 });

      await answer(ctx, world.customerId, 'massageq', { at: 5 });
      await answer(ctx, alias, 'massageq', { at: 9 });
      expect(await lastAnswer(ctx, ids, 'massageq')).toMatchObject({ at: 9, customerId: alias });
      expect(await lastAnswer(ctx, ids, 'healthq')).toBeNull();
    });
  });

  it('gives the newest open warnings and says there are more, so old ones can always be closed', async () => {
    const world = await visitWorld(modules);
    const alias = await customer(world, world.customerId), ids = [world.customerId, alias];
    await world.t.run(async ctx => {
      const oldest = await warn(ctx, alias);
      for (let i = 1; i < WARNINGS_SHOWN; i++) await warn(ctx, world.customerId, i % 2 ? { rule: undefined } : {});
      await warn(ctx, world.customerId, { open: false });
      expect(await openWarnings(ctx, ids)).toMatchObject({ more: false, warnings: { length: WARNINGS_SHOWN } });
      const newest = await warn(ctx, alias);
      const { warnings, more } = await openWarnings(ctx, ids);
      expect(more).toBe(true);
      expect(warnings.map(({ _id }) => _id)).toContain(newest);
      expect(warnings.map(({ _id }) => _id)).not.toContain(oldest);
      await ctx.db.patch(newest, { open: false });
      expect((await openWarnings(ctx, ids)).warnings.map(({ _id }) => _id)).toContain(oldest);
    });
  });
});
