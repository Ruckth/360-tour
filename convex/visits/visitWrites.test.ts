// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { v, type Infer } from 'convex/values';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { CustomerPermission } from '../shared/customerPermissions';
import { formFields } from '../shared/visitActivities';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';

// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type World = Awaited<ReturnType<typeof visitWorld>>;
type Client = World['owner'];

async function setup(more: Parameters<World['appointment']>[0] = {}) {
  const world = await visitWorld(modules);
  const id = await world.appointment({ customerId: world.customerId, ...more });
  const key = `a_${id}`;
  const open = async (client: Client = world.owner) => (await client.query(api.visits.visit.open, { visit: key })).visit!;
  let operation = 0;
  /** What a page showing the visit now would send. */
  const change = async (operationKey = `op-${++operation}`) => {
    const view = await open();
    return { visit: key, seen: { customerId: view.customerId, booking: view.booking, revision: view.revision }, operationKey };
  };
  const status = async (operationKey?: string) => ({ ...await change(operationKey), expectedAppointmentRevision: (await open()).appointmentRevision! });
  const appointment = () => world.t.run(async ctx => (await ctx.db.get(id))!);
  const records = () => world.t.run(ctx => ctx.db.query('visits').take(10));
  const warn = (rule: 'hold' | 'gentle') => world.t.run(ctx => ctx.db.insert('customerWarnings', {
    customerId: world.customerId, text: 'Private words', sensitivity: 'care', source: { kind: 'manual' }, rule, from: TODAY, open: true, revision: 1, operationKey: 'w', by: 'x', at: NOON,
  }));
  const person = (access: CustomerPermission[], name = access.join('-')) => world.person(name, access);
  return { ...world, id, key, open, change, status, appointment, records, warn, person };
}
const BOTH = ['massageq', 'massagec'];

describe('arrive and finish', { timeout: 20_000 }, () => {
  it('marks arrived once, with both revisions', async () => {
    const world = await setup();
    const desk = await world.person(['book']);
    const args = await world.status('arrive');
    const first = await desk.mutation(api.visits.visit.arrive, args);
    expect(first).toEqual({ revision: expect.any(Number), appointmentRevision: 1 });
    expect((await world.appointment()).status).toBe('arrived');
    // The same tap sent again answers with what is saved.
    expect(await desk.mutation(api.visits.visit.arrive, args)).toEqual(first);
    expect((await world.appointment()).revision).toBe(1);
  });

  it('refuses a page that is behind, and saves nothing', async () => {
    const world = await setup();
    const args = await world.status();
    await expect(world.owner.mutation(api.visits.visit.arrive, { ...args, expectedAppointmentRevision: 4 })).rejects.toThrow('changed since you opened it');
    await expect(world.owner.mutation(api.visits.visit.arrive, { ...args, seen: { ...args.seen, revision: 3 } })).rejects.toThrow('Someone else changed this visit');
    expect((await world.appointment()).status).toBe('booked');
    expect(await world.records()).toEqual([]);
  });

  it('needs `book` to mark arrived and `treat` to finish', async () => {
    const world = await setup({ status: 'booked' });
    const therapist = await world.person(['treat']);
    await expect(therapist.mutation(api.visits.visit.arrive, await world.status())).rejects.toThrow('Not authorized');
    const desk = await world.person(['book']);
    await expect(desk.mutation(api.visits.visit.finish, await world.status())).rejects.toThrow('Not authorized');
  });

  it('arrives and starts only today’s visit, and points to the calendar for another day', async () => {
    const world = await setup({ date: '2026-12-22' });
    await expect(world.owner.mutation(api.visits.visit.arrive, await world.status())).rejects.toThrow('calendar');
    await expect(world.owner.mutation(api.visits.visit.start, { ...await world.status(), startWithout: BOTH })).rejects.toThrow('calendar');
    expect((await world.appointment()).status).toBe('booked');
    expect(await world.records()).toEqual([]);
  });

  it('finishes only a running treatment', async () => {
    const world = await setup({ status: 'arrived' });
    await expect(world.owner.mutation(api.visits.visit.finish, await world.status())).rejects.toThrow('isn’t running');
    await world.t.run(ctx => ctx.db.patch(world.id, { status: 'in_service' }));
    const args = await world.status('finish');
    const done = await world.owner.mutation(api.visits.visit.finish, args);
    expect(await world.owner.mutation(api.visits.visit.finish, args)).toEqual(done);
    expect((await world.appointment()).status).toBe('completed');
  });

  it('says a stay is checked in with the key', async () => {
    const world = await setup();
    const booking = await world.stay(TODAY, TODAY, { customerId: world.customerId });
    await expect(world.owner.mutation(api.visits.visit.arrive, {
      visit: `b_${booking}_${TODAY}`, seen: { customerId: world.customerId, booking: TODAY, revision: 0 }, operationKey: 'k', expectedAppointmentRevision: 0,
    })).rejects.toThrow('This is a stay');
  });
});

describe('start', () => {
  it('stops at missing forms and saves nothing, then starts without the ones named', async () => {
    const world = await setup({ status: 'arrived' });
    const stopped = await world.owner.mutation(api.visits.visit.start, await world.status('one'));
    expect(stopped).toMatchObject({ kind: 'blocked', code: 'missing_forms', missing: [{ key: 'massageq' }, { key: 'massagec' }] });
    // Naming only one of them is no "start anyway".
    expect(await world.owner.mutation(api.visits.visit.start, { ...await world.status(), startWithout: ['massageq'] })).toMatchObject({ kind: 'blocked', missing: [{ key: 'massagec' }] });
    expect((await world.appointment()).status).toBe('arrived');
    expect(await world.records()).toEqual([]);

    const args = { ...await world.status('start'), startWithout: BOTH };
    const started = await world.owner.mutation(api.visits.visit.start, args);
    expect(started).toMatchObject({ kind: 'started', appointmentRevision: 1 });
    expect(await world.owner.mutation(api.visits.visit.start, args)).toEqual(started);
    expect((await world.appointment()).status).toBe('in_service');
    expect(await world.records()).toMatchObject([{ startedAt: NOON, startedWithout: { missing: BOTH, at: NOON } }]);
    expect(await world.open()).toMatchObject({ currentStepId: 'run', startedWithout: { count: 2 } });
  });

  it('tells someone without `forms` only how many, and lets them start anyway', async () => {
    const world = await setup({ status: 'arrived' });
    const therapist = await world.person(['treat']);
    const stopped = await therapist.mutation(api.visits.visit.start, await world.status());
    expect(stopped).toEqual({ kind: 'blocked', code: 'missing_forms', message: '2 forms are not filled in.', missing: [] });
    // A count the page didn't show is no consent to the rest.
    expect(await therapist.mutation(api.visits.visit.start, { ...await world.status(), startAnyway: 1 })).toMatchObject({ kind: 'blocked' });
    expect(await therapist.mutation(api.visits.visit.start, { ...await world.status(), startAnyway: 2 })).toMatchObject({ kind: 'started' });
    expect(await world.records()).toMatchObject([{ startedWithout: { missing: BOTH } }]);
  });

  it('never starts past a doctor\'s hold or a "must answer" form, also not anyway', async () => {
    const world = await setup({ status: 'arrived' });
    const warning = await world.warn('hold');
    const args = { ...await world.status(), startWithout: BOTH, startAnyway: 2 };
    expect(await world.owner.mutation(api.visits.visit.start, args)).toMatchObject({ kind: 'blocked', code: 'doctor_hold' });
    await world.t.run(ctx => ctx.db.patch(warning, { open: false }));
    await world.owner.mutation(api.visits.forms.save, await mustAnswer(world));
    expect(await world.owner.mutation(api.visits.visit.start, { ...await world.status(), startWithout: BOTH })).toMatchObject({ kind: 'blocked', code: 'must_answer' });
    expect((await world.appointment()).status).toBe('arrived');
    expect(await world.records()).toEqual([]);
  });

  it('asks the booking\'s missing before-service answer and saves it with the start', async () => {
    const world = await setup({ status: 'arrived' });
    const intake = await world.t.run(async ctx => {
      await ctx.db.patch(world.id, { intakeRevision: 'one' });
      return ctx.db.insert('appointmentIntakeAnswers', {
        appointmentId: world.id, subject: 'activity', revision: 3, bookingAnswers: {}, snapshot: { revision: 'one', fields: [
          { key: 'oil', label: 'Which oil?', type: 'choice', choices: ['Plain', 'Herbal'], purpose: 'To prepare', subject: 'activity', stage: 'beforeService', audience: ['desk'], visibility: 'standard', required: true },
          // Optional ones are asked too; they never count and never stop a start.
          { key: 'music', label: 'Any music?', type: 'choice', choices: ['Yes', 'No'], purpose: 'To prepare', subject: 'activity', stage: 'beforeService', audience: ['desk'], visibility: 'standard', required: false },
          { key: 'secret', label: 'Registration', type: 'text', purpose: 'Register', subject: 'occupant', stage: 'arrival', audience: ['registration'], visibility: 'restricted', required: true },
        ] },
      });
    });
    const therapist = await world.person(['treat']);
    expect((await world.open(therapist)).beforeService).toMatchObject({ count: 1, revision: 3, answers: {}, fields: [{ key: 'oil' }, { key: 'music' }] });
    // Without `treat`, only that something is unanswered.
    expect((await world.open(await world.person(['book']))).beforeService).toEqual({ count: 1, revision: 3, fields: [], answers: {} });

    const anyway = async () => ({ ...await world.status(), startAnyway: 2 });
    expect(await therapist.mutation(api.visits.visit.start, await anyway())).toMatchObject({ kind: 'blocked', code: 'before_service' });
    await expect(therapist.mutation(api.visits.visit.start, { ...await anyway(), beforeService: { expectedRevision: 2, answers: { oil: 'Plain' } } }))
      .rejects.toThrow('answers changed');
    expect((await world.appointment()).status).toBe('arrived');
    expect(await world.records()).toEqual([]);

    // Relinked while the answer was chosen: the page still shows the first customer, so nothing is saved for the new one.
    const page = { ...await anyway(), beforeService: { expectedRevision: 3, answers: { oil: 'Plain' } } };
    const other = await world.t.run(async ctx => {
      const other = await ctx.db.insert('customers', { name: 'Other Example', createdBy: 'test', createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(world.id, { attendeeId: other });
      return other;
    });
    await expect(therapist.mutation(api.visits.visit.start, page)).rejects.toThrow('Someone else changed this visit');
    expect((await world.t.run(ctx => ctx.db.get(intake)))!.beforeServiceAnswers).toBeUndefined();
    expect(other).not.toBe(world.customerId);
    await world.t.run(ctx => ctx.db.patch(world.id, { attendeeId: world.customerId }));

    expect(await therapist.mutation(api.visits.visit.start, { ...await anyway(), beforeService: { expectedRevision: 3, answers: { oil: 'Plain' } } })).toMatchObject({ kind: 'started' });
    expect(await world.t.run(ctx => ctx.db.get(intake))).toMatchObject({ beforeServiceAnswers: { oil: 'Plain' }, revision: 4 });
  });

  it('refuses stale revisions and a second person\'s tap', async () => {
    const world = await setup({ status: 'arrived' });
    const first = { ...await world.status('first'), startWithout: BOTH };
    const second = { ...first, operationKey: 'second' };
    await expect(world.owner.mutation(api.visits.visit.start, { ...first, expectedAppointmentRevision: 9 })).rejects.toThrow('changed since you opened it');
    expect(await world.records()).toEqual([]);
    await world.owner.mutation(api.visits.visit.start, first);
    await expect(world.owner.mutation(api.visits.visit.start, second)).rejects.toThrow('Someone else changed this visit');
    expect(await world.records()).toHaveLength(1);
  });
});

/** Makes the "before massage" form one that must be answered. */
async function mustAnswer(world: Awaited<ReturnType<typeof setup>>) {
  const current = (await world.owner.query(api.visits.forms.list, {})).find(item => item.key === 'massageq')!;
  const form = Object.fromEntries(Object.keys(formFields).map(name => [name, current[name as keyof typeof formFields]])) as Infer<ReturnType<typeof v.object<typeof formFields>>>;
  return { key: current.key, expectedRevision: current.revision, form: { ...form, mustAnswer: true }, questions: current.questions };
}

describe('the page\'s own steps', () => {
  const states = async (world: Awaited<ReturnType<typeof setup>>) => Object.fromEntries((await world.open()).steps.map(step => [step.id, step.state]));

  it('are skipped and undone, once per tap', async () => {
    const world = await setup({ status: 'arrived' });
    const args = { ...await world.change('skip'), stepId: 'body' };
    const skipped = await world.owner.mutation(api.visits.visit.skipStep, args);
    expect(await world.owner.mutation(api.visits.visit.skipStep, args)).toEqual(skipped);
    expect(await states(world)).toMatchObject({ body: 'skipped' });
    await world.owner.mutation(api.visits.visit.undoStep, { ...await world.change(), stepId: 'body' });
    expect(await states(world)).toMatchObject({ body: 'open' });
  });

  it('are done by saving them, never by a tick, unless they are ticks', async () => {
    const world = await setup({ status: 'arrived' });
    await expect(world.owner.mutation(api.visits.visit.completeStep, { ...await world.change(), stepId: 'note' })).rejects.toThrow('Save it to finish');
    const booking = await world.stay(TODAY, TODAY, { customerId: world.customerId });
    const visit = `b_${booking}_${TODAY}`;
    await world.owner.mutation(api.visits.visit.completeStep, { visit, seen: { customerId: world.customerId, booking: TODAY, revision: 0 }, operationKey: 'car', stepId: 'car' });
    expect(await world.records()).toMatchObject([{ steps: [{ id: 'car', state: 'done' }] }]);
  });

  it('are the only ones changed here', async () => {
    const world = await setup({ status: 'arrived' });
    for (const stepId of ['arrive', 'run', 'pay', 'nothing']) {
      await expect(world.owner.mutation(api.visits.visit.undoStep, { ...await world.change(), stepId }), stepId).rejects.toThrow('can’t be changed here');
    }
  });

  it('need the step\'s own switch', async () => {
    const world = await setup({ status: 'arrived' });
    // The body map is a therapist's, the note anyone's with `note`.
    const writer = await world.person(['note']);
    await expect(writer.mutation(api.visits.visit.skipStep, { ...await world.change(), stepId: 'body' })).rejects.toThrow('Not authorized');
    await writer.mutation(api.visits.visit.skipStep, { ...await world.change(), stepId: 'note' });
  });

  it('never overwrite what someone else just saved', async () => {
    const world = await setup({ status: 'arrived' });
    const behind = { ...await world.change('a'), stepId: 'note' };
    await world.owner.mutation(api.visits.visit.skipStep, { ...await world.change('b'), stepId: 'body' });
    await expect(world.owner.mutation(api.visits.visit.skipStep, behind)).rejects.toThrow('Someone else changed this visit');
    expect(await states(world)).toMatchObject({ body: 'skipped', note: 'open' });
  });

  it('are closed on a cancelled visit', async () => {
    const world = await setup({ status: 'cancelled' });
    await expect(world.owner.mutation(api.visits.visit.skipStep, { ...await world.change(), stepId: 'note' })).rejects.toThrow('cancelled');
  });
});

it('saves nothing for a page that showed the visit\'s earlier customer', async () => {
  const world = await setup({ status: 'arrived' });
  const before = await world.status();
  const other: Id<'customers'> = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Other Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  await world.t.run(ctx => ctx.db.patch(world.id, { attendeeId: other }));
  const { expectedAppointmentRevision, ...page } = before;
  for (const call of [
    () => world.owner.mutation(api.visits.visit.start, { ...before, startWithout: BOTH }),
    () => world.owner.mutation(api.visits.visit.arrive, before),
    () => world.owner.mutation(api.visits.visit.finish, before),
    () => world.owner.mutation(api.visits.visit.skipStep, { ...page, stepId: 'note' }),
  ]) await expect(call()).rejects.toThrow('Someone else changed this visit');
  expect(expectedAppointmentRevision).toBe(0);
  expect((await world.appointment()).status).toBe('arrived');
  expect(await world.records()).toEqual([]);
});

describe('what was answered on the step is saved before a start', { timeout: 20_000 }, () => {
  /** Never what was answered: this is in a reply people without `care` get too. */
  const STOPPED = 'Something was answered that must be read first. Read it, then start.';
  const PAIN = { answers: { new: true }, details: { new: 'Left knee, since Monday' } };
  /** `records`: health records on and agreed to, so a Yes keeps its words. */
  async function answered(records = true) {
    if (records) vi.stubEnv('HEALTH_RECORDS_ENABLED', 'true');
    const world = await setup({ status: 'arrived' });
    if (records) await world.t.run(ctx => ctx.db.insert('healthConsents', {
      customerId: world.customerId, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', at: NOON - 1000, by: 'x', operationKey: 'c',
    }));
    const save = async (answers: Record<string, string | boolean>, details: Record<string, string> = {}, partial = true, client: Client = world.owner) => {
      const form = await client.query(api.visits.answers.prepare, { visit: world.key, formKey: 'massageq' });
      const { seen, operationKey, visit } = await world.change();
      return client.mutation(api.visits.answers.save, {
        visit, seen, operationKey, formKey: 'massageq', version: form.version, seenAnswer: form.newest, answers, details, language: 'en', carried: [], confirmed: [], ...(partial ? { partial } : {}),
      });
    };
    const start = async (more: { read?: Id<'visitFormAnswers'>[] } = {}, client: Client = world.owner) =>
      client.mutation(api.visits.visit.start, { ...await world.status(), startWithout: BOTH, ...more });
    return { ...world, save, start };
  }

  it('keeps an unfinished set, still counted as missing, and writes the warning of a Yes', async () => {
    const world = await answered();
    const saved = await world.save(PAIN.answers, PAIN.details);
    expect(saved.warningIds).toHaveLength(1);
    // Health words are sent once this person's reading of them is on record.
    expect((await world.open()).newWarnings[0].detail).toBeNull();
    await world.owner.mutation(api.visits.health.open, { customerId: world.customerId });
    const view = await world.open();
    expect(view.missing.map(form => form.key)).toContain('massageq');
    expect(view.newWarnings).toEqual([{ answerId: saved.answerId, formKey: 'massageq', text: 'New pain or injury', detail: 'Left knee, since Monday' }]);
    const [row] = await world.t.run(ctx => ctx.db.query('visitFormAnswers').take(5));
    expect(row).toMatchObject({ complete: false, answers: { new: true } });
  });

  it('refuses a Yes without its words, a wrong value, and an unfinished set not sent as one', async () => {
    const world = await answered();
    await expect(world.save({ new: true })).rejects.toThrow();
    await expect(world.save({ pressure: 'Crushing' })).rejects.toThrow();
    await expect(world.save({ care: false }, {}, false)).rejects.toThrow();
    expect(await world.t.run(ctx => ctx.db.query('visitFormAnswers').take(5))).toEqual([]);
  });

  it('refuses a start that says nothing about the new warning, from any page, then records who read it', async () => {
    const world = await answered();
    const { warningIds, answerId } = await world.save(PAIN.answers, PAIN.details);
    const second = await world.person(['treat', 'care', 'healthSee']);
    await second.mutation(api.visits.health.open, { customerId: world.customerId });
    const stopped = await world.start({}, second);
    expect(stopped).toMatchObject({ kind: 'blocked', code: 'new_warning', message: STOPPED });
    expect((await world.appointment()).status).toBe('arrived');
    expect(await world.start({ read: [answerId] }, second)).toMatchObject({ kind: 'started' });
    expect((await world.records())[0].startedWith).toMatchObject({ warningIds, answerIds: [answerId], by: expect.stringContaining('treat-care-healthsee') });
    expect((await world.open()).startedWith).not.toBeNull();
  });

  it('says only that care is needed to someone who starts without `care`', async () => {
    const world = await answered();
    await world.save(PAIN.answers, PAIN.details);
    const stopped = await world.start({}, await world.person(['treat']));
    expect(stopped).toMatchObject({ code: 'new_warning', message: STOPPED });
    expect(JSON.stringify(stopped)).not.toContain('knee');
  });

  it('writes "needs care" for a Yes it may not keep, and stops the start the same way', async () => {
    const world = await answered(false);
    const saved = await world.save({ care: true }, { care: 'Pregnant, 5 months' });
    expect(saved).toMatchObject({ kept: false, warningIds: [expect.any(String)] });
    expect(await world.start()).toMatchObject({ code: 'new_warning', message: STOPPED });
  });

  it('starts in one tap after "all clear"', async () => {
    const world = await answered();
    const { warningIds } = await world.save({ pressure: 'Medium', scent: 'Coconut', new: false, care: false }, {}, false);
    expect(warningIds).toEqual([]);
    expect((await world.open()).newWarnings).toEqual([]);
    expect(await world.start()).toMatchObject({ kind: 'started' });
    expect((await world.records())[0].startedWith).toBeUndefined();
  });
});

describe('a stay that is over', () => {
  it('says checked out, or ended when its dates are past', async () => {
    const world = await setup();
    const open = (id: Id<'bookings'>, date: string) => world.owner.query(api.visits.visit.open, { visit: `b_${id}_${date}` });
    const left = await world.stay('2026-11-07', TODAY, { customerId: world.customerId });
    expect((await open(left, TODAY)).visit!.ended).toBeNull();
    await world.t.run(ctx => ctx.db.patch(left, { stayStatus: 'checked_out' }));
    expect((await open(left, TODAY)).visit!.ended).toBe('checked_out');
    const past = await world.stay('2026-11-01', '2026-11-03', { customerId: world.customerId });
    expect((await open(past, '2026-11-01')).visit!.ended).toBe('ended');
  });
});
