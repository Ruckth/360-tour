// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { CustomerPermission } from '../shared/customerPermissions';
import { HEALTH_CONSENT_VERSION } from '../shared/healthConsent';
import { NOON, visitWorld } from '../testing/customerVisit.test-support';

/**
 * What must never happen on a visit, however late or repeated a request is: a withdrawn consent coming
 * back, another guest's answers counting, a start past a Yes nobody read, a write on a moved booking.
 */

// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type World = Awaited<ReturnType<typeof visitWorld>>;
type Client = World['owner'];

async function setup(more: Parameters<World['appointment']>[0] = {}) {
  const world = await visitWorld(modules);
  const id = await world.appointment({ customerId: world.customerId, status: 'arrived', ...more });
  // The therapist works all week, so a correction's occupancy check has nothing to say.
  await world.t.run(ctx => ctx.db.patch(world.staffId, { workingHours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, start: '08:00', end: '20:00' })) }));
  const person = (access: CustomerPermission[], name = access.join('-')) => world.person(name, access);
  const customer = (name: string) => world.t.run(ctx => ctx.db.insert('customers', { name, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  const merge = (sourceId: Id<'customers'>, destinationId: Id<'customers'>) =>
    world.owner.mutation(api.pos.customers.mergeCustomers, { sourceId, destinationId, sourceRevision: 0, destinationRevision: 0, reason: 'Same person', idempotencyKey: `merge-${sourceId}`.slice(0, 90) });
  const later = (ms = 1000) => vi.setSystemTime(Date.now() + ms);
  const visit = `a_${id}`;
  const agreed = (customerId = world.customerId) => world.t.run(ctx => ctx.db.insert('healthConsents', {
    customerId, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', at: NOON - 1000, by: 'x', operationKey: `c-${customerId}`,
  }));
  /** The page of one visit as `client` sees it now. */
  const open = async (key = visit, client: Client = world.owner) => (await client.query(api.visits.visit.open, { visit: key })).visit!;
  const seen = async (key = visit) => {
    const view = await open(key);
    return { customerId: view.customerId, booking: view.booking, revision: view.revision };
  };
  let operation = 0;
  const change = async (key = visit) => ({ visit: key, seen: await seen(key), operationKey: `op-${++operation}` });
  const status = async (key = visit) => ({ ...await change(key), expectedAppointmentRevision: (await open(key)).appointmentRevision! });
  /** What a form opened now would send, whenever it is sent. */
  const form = async (key = visit, formKey = 'massageq') => {
    const [prepared, about] = [await world.owner.query(api.visits.answers.prepare, { visit: key, formKey }), await seen(key)];
    return { visit: key, seen: about, seenAnswer: prepared.newest, version: prepared.version, formKey, language: 'en' as const, carried: [], confirmed: [], partial: true };
  };
  const YES = { answers: { new: true }, details: { new: 'Invented words' } }, NO = { answers: { new: false }, details: {} };
  const answer = async (said: { answers: Record<string, boolean>; details: Record<string, string> }, opened?: Awaited<ReturnType<typeof form>>, client: Client = world.owner) =>
    client.mutation(api.visits.answers.save, { ...opened ?? await form(), ...said, operationKey: `answer-${++operation}` });
  /** `read`: every new answer the page shows now; else as if none was read. */
  const start = async ({ key = visit, read = false, client = world.owner }: { key?: string; read?: boolean; client?: Client } = {}) => client.mutation(api.visits.visit.start, {
    ...await status(key), startWithout: ['massageq', 'massagec'], startAnyway: 2, ...(read ? { read: (await open(key)).newWarnings.map(warning => warning.answerId) } : {}),
  });
  const link = async (customerId: Id<'customers'> | null) => world.owner.mutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, {
    appointmentId: id, customerId, expectedRevision: (await world.t.run(ctx => ctx.db.get(id)))!.revision ?? 0, reason: 'Other guest',
  });
  const statusNow = (appointment = id) => world.t.run(async ctx => (await ctx.db.get(appointment))!.status);
  const live = (appointment = id) => world.t.run(async ctx => (await ctx.db.query('visits').withIndex('by_appointmentId_and_supersededAt', q => q.eq('appointmentId', appointment).eq('supersededAt', undefined)).unique()));
  /** Every Yes still kept as unread on any record of the booking. */
  const unread = (appointment = id) => world.t.run(async ctx => (await ctx.db.query('visits').withIndex('by_appointmentId_and_supersededAt', q => q.eq('appointmentId', appointment)).collect()).flatMap(row => row.unread ?? []));
  const forward = (to: 'in_service' | 'completed') => world.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: id, status: to });
  const correct = async (to: 'arrived' | 'in_service' | 'completed') => world.owner.mutation(api.services.commands.correctAppointmentStatus.correctAppointmentStatus, {
    appointmentId: id, status: to, effectiveAt: Date.now(), expectedRevision: (await world.t.run(ctx => ctx.db.get(id)))!.revision ?? 0, reason: 'Corrected',
  });
  return { ...world, id, visit, person, customer, merge, later, agreed, open, seen, change, status, form, YES, NO, answer, start, link, statusNow, live, unread, forward, correct };
}

describe('a withdrawn consent stays withdrawn', () => {
  async function consents() {
    const world = await setup();
    const standing = async (customerId = world.customerId) => (await world.owner.query(api.visits.health.status, { customerId })).consent;
    const agree = (operationKey: string, seen: Id<'healthConsents'> | null | undefined, more: { customerId?: Id<'customers'>; language?: 'th' } = {}) => world.owner.mutation(api.visits.health.consent, {
      customerId: world.customerId, state: 'agreed', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'said_in_person', operationKey, ...(seen === undefined ? {} : { seen }), ...more,
    });
    const withdraw = (customerId = world.customerId) => world.owner.mutation(api.visits.health.consent, {
      customerId, state: 'withdrawn', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'said_in_person', operationKey: `no-${customerId}`,
    });
    return { ...world, standing, agree, withdraw };
  }
  const AGAIN = 'This changed meanwhile. Ask the customer again.';

  it('an agreement repeated late, after it changed nothing the first time, undoes no withdrawal', async () => {
    const world = await consents();
    const first = await world.agree('a', null);
    // The second tab's own tap changed nothing, so its key was never kept.
    expect(await world.agree('b', null)).toEqual(first);
    world.later();
    await world.withdraw();
    world.later();
    await expect(world.agree('b', null)).rejects.toThrow(AGAIN);
    await expect(world.agree('c', first.consentId)).rejects.toThrow(AGAIN);
    // A page from before this rule sends nothing at all.
    await expect(world.agree('d', undefined)).rejects.toThrow(AGAIN);
    expect((await world.standing())?.state).toBe('withdrawn');
    // Asked again by someone who saw the withdrawal, the customer agrees with the same taps as ever.
    await world.agree('e', (await world.standing())!.id);
    expect((await world.standing())?.state).toBe('agreed');
  });

  it('a withdrawal repeated late, after it changed nothing the first time, undoes no newer agreement', async () => {
    const world = await consents();
    const withdraw = (operationKey: string) => world.owner.mutation(api.visits.health.consent, {
      customerId: world.customerId, state: 'withdrawn', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'said_in_person', operationKey,
    });
    await world.agree('a', null);
    world.later();
    await withdraw('no-1');
    const second = await withdraw('no-2');
    world.later();
    await world.agree('b', second.consentId);
    world.later();
    expect(await withdraw('no-2')).toEqual(second);
    expect((await world.standing())?.state).toBe('agreed');
  });

  it('a signature given before the agreement changed is refused, and a new one takes the same taps', async () => {
    const world = await consents();
    const sign = () => world.t.run(async ctx => ctx.db.insert('customerFiles', {
      customerId: world.customerId, area: 'health', kind: 'signature', sensitivity: 'plain', storageId: await ctx.storage.store(new Blob(['x'])), contentType: 'image/png', size: 1,
      takenAt: Date.now(), takenBy: 'x', uploadedAt: Date.now(), revision: 1,
    }));
    const signed = (signatureFileId: Id<'customerFiles'>, seen: Id<'healthConsents'> | null, operationKey: string) => world.owner.mutation(api.visits.health.consent, {
      customerId: world.customerId, state: 'agreed', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'signed', signatureFileId, seen, operationKey,
    });
    const before = await sign();
    world.later();
    // A second tab: agreed in person, then withdrawn.
    await world.agree('spoken', null);
    world.later();
    const between = await sign();
    await world.withdraw();
    const withdrawn = (await world.standing())!.id;
    world.later();
    await expect(signed(before, null, 's1')).rejects.toThrow(AGAIN);
    for (const old of [before, between]) await expect(signed(old, withdrawn, 's2')).rejects.toThrow('Sign again');
    expect((await world.standing())?.state).toBe('withdrawn');
    await signed(await sign(), withdrawn, 's3');
    expect(await world.standing()).toMatchObject({ state: 'agreed', how: 'signed' });
  });

  it('nor across a merge, whichever profile it was withdrawn on', async () => {
    const world = await consents();
    const other = await world.customer('Second Example');
    await world.t.run(ctx => ctx.db.patch(other, { phoneDigits: '0810000001' }));
    await world.appointment({ customerId: other });
    await world.agree('o', null, { customerId: other });
    world.later();
    await world.withdraw(other);
    world.later();
    // Newer than the withdrawal, but given before anyone knew they are one person.
    const old = await world.agree('a', null);
    await world.merge(other, world.customerId);
    world.later();
    const seen = await world.standing();
    expect(seen?.state).toBe('withdrawn');
    await expect(world.agree('late', old.consentId)).rejects.toThrow(AGAIN);
    await world.agree('asked', seen!.id);
    expect((await world.standing())?.state).toBe('agreed');
  });

  it('an agreement in an earlier wording is renewed, and the same one again is nothing', async () => {
    const world = await consents();
    const old = await world.t.run(ctx => ctx.db.insert('healthConsents', { customerId: world.customerId, state: 'agreed', wordingVersion: 'before', language: 'en', how: 'signed', at: NOON - 1000, by: 'x', operationKey: 'old' }));
    await expect(world.agree('a', null)).rejects.toThrow(AGAIN);
    const renewed = await world.agree('b', old);
    expect(await world.agree('c', old)).toEqual(renewed);
  });
});

describe('a treatment never starts past a Yes nobody read', () => {
  const READ = 'Something was answered that must be read first.';
  const calendar = api.services.commands;

  it('until whoever starts has read it, and then the visit keeps who and when', async () => {
    const world = await setup();
    await world.agreed();
    const { answerId, warningIds } = await world.answer(world.YES);
    expect(await world.start()).toMatchObject({ kind: 'blocked', code: 'new_warning', message: `${READ} Read it, then start.` });
    // A person who starts without `care` is told that there is something, not what.
    const therapist = await world.person(['treat']);
    expect((await world.open(world.visit, therapist)).newWarnings).toEqual([{ answerId, formKey: 'massageq', text: 'Needs care. Ask before treatment.', detail: null }]);
    expect(await world.start({ read: true, client: therapist })).toMatchObject({ kind: 'started' });
    expect(await world.live()).toMatchObject({ startedWith: { warningIds, answerIds: [answerId], by: 'treat@example.com', at: NOON } });
    expect((await world.live())!.unread).toBeUndefined();
  });

  it('a form left open since before the Yes can’t take it back unseen; after looking it can', async () => {
    const world = await setup();
    await world.agreed();
    const stale = await world.form();
    const yes = await world.answer(world.YES, stale);
    await expect(world.answer(world.NO, stale)).rejects.toThrow('Someone answered this form meanwhile. Check their answers, then save.');
    await expect(world.answer(world.NO, { ...stale, seenAnswer: undefined! })).rejects.toThrow('meanwhile');
    expect((await world.open()).newWarnings).toMatchObject([{ answerId: yes.answerId }]);
    expect(await world.start()).toMatchObject({ code: 'new_warning' });
    // The other form of the visit is nobody's concern here.
    const other = await world.form(world.visit, 'massagec');
    expect(other.seenAnswer).toBeNull();
    await world.answer(world.NO, await world.form());
    expect((await world.open()).newWarnings).toEqual([]);
    expect(await world.start()).toMatchObject({ kind: 'started' });
  });

  it('an unfinished set that says nothing about the question leaves its Yes unread', async () => {
    const world = await setup();
    await world.agreed();
    const { answerId } = await world.answer(world.YES);
    await world.owner.mutation(api.visits.answers.save, { ...await world.form(), answers: { pressure: 'Medium' }, details: {}, operationKey: 'only-pressure' });
    expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
    expect(await world.start()).toMatchObject({ code: 'new_warning' });
  });

  it('another visit, a closed warning and a hundred newer ones change nothing about this one', async () => {
    const world = await setup();
    await world.agreed();
    const { warningIds: [warningId] } = await world.answer(world.YES);
    const second = await world.appointment({ customerId: world.customerId, time: '16:00', status: 'arrived' });
    // The same question on the next booking updates the shared warning, and a No there closes it.
    for (const said of [world.YES, world.NO]) {
      await world.answer(said, await world.form(`a_${second}`));
      expect((await world.open()).newWarnings).toHaveLength(1);
      expect(await world.start()).toMatchObject({ code: 'new_warning' });
    }
    expect(await world.t.run(ctx => ctx.db.get(warningId))).toMatchObject({ open: false });
    expect(await world.start({ key: `a_${second}` })).toMatchObject({ kind: 'started' });
    world.later();
    await world.t.run(async ctx => {
      for (let n = 0; n < 101; n++) await ctx.db.insert('customerWarnings', { customerId: world.customerId, text: 'Example', sensitivity: 'care', source: { kind: 'manual' }, from: '2026-11-10', open: true, revision: 1, operationKey: `m${n}`, by: 'x', at: NOON });
    });
    expect(await world.start()).toMatchObject({ code: 'new_warning' });
    expect(await world.start({ read: true })).toMatchObject({ kind: 'started' });
  });

  it('a Yes that may not be kept is just as unread', async () => {
    const world = await setup();
    const { answerId, kept } = await world.owner.mutation(api.visits.answers.save, { ...await world.form(), answers: { care: true }, details: { care: 'Invented words' }, operationKey: 'unkept' });
    expect(kept).toBe(false);
    expect((await world.open()).newWarnings).toEqual([expect.objectContaining({ answerId, text: 'Needs care. Ask before treatment.', detail: null })]);
    expect(await world.start()).toMatchObject({ code: 'new_warning' });
  });

  it('it stays with the person when the booking moves, and never with somebody else', async () => {
    const world = await setup();
    await world.agreed();
    const { answerId } = await world.answer(world.YES);
    await world.t.run(async ctx => {
      const row = (await ctx.db.get(world.id))!;
      await ctx.db.patch(world.id, { serviceId: world.facial, revision: (row.revision ?? 0) + 1 });
    });
    expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
    // The first write on the moved booking begins a new record and takes it along.
    await world.owner.mutation(api.visits.answers.save, { ...await world.form(world.visit, 'massagec'), answers: { comfort: 'x' }, details: {}, operationKey: 'other-form' }).catch(() => null);
    expect(await world.start()).toMatchObject({ code: 'new_warning' });
    await world.link(await world.customer('Second Example'));
    expect((await world.open()).newWarnings).toEqual([]);
    await world.link(null);
    await world.link(world.customerId);
    expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
  });

  it('a form left open can’t take back a Yes given before the booking had another guest in between', async () => {
    const world = await setup();
    await world.agreed();
    const stale = await world.form();
    const { answerId } = await world.answer(world.YES, stale);
    world.later();
    await world.link(await world.customer('Second Example'));
    await world.answer(world.NO);
    await world.link(world.customerId);
    // Their own earlier answers are the newest there are, whichever record of the booking holds them.
    expect((await world.form()).seenAnswer).toBe(answerId);
    for (let tries = 0; tries < 2; tries++) {
      await expect(world.answer(world.NO, { ...stale, seen: await world.seen() })).rejects.toThrow('Someone answered this form meanwhile. Check their answers, then save.');
      expect(await world.start()).toMatchObject({ code: 'new_warning' });
      // The second time a record of their own has begun, without any answers to this form.
      await world.owner.mutation(api.visits.visit.skipStep, { ...await world.change(), stepId: 'body' });
    }
    await world.answer(world.NO);
    expect((await world.open()).newWarnings).toEqual([]);
    expect(await world.start()).toMatchObject({ kind: 'started' });
  });

  /** Their Yes, the booking on a double profile with a record of its own, and the two merged, whichever is kept. */
  async function mergedDouble(keep: 'the first' | 'the double', running = false, between?: (world: Awaited<ReturnType<typeof setup>>) => Promise<unknown>) {
    const world = await setup();
    await world.agreed();
    const { answerId } = await world.answer(world.YES);
    const double = await world.customer('Example Double');
    world.later();
    if (running) await world.correct('in_service');
    await world.link(double);
    await world.owner.mutation(api.visits.visit.skipStep, { ...await world.change(), stepId: 'body' });
    await between?.(world);
    expect((await world.open()).newWarnings).toEqual([]);
    world.later();
    await (keep === 'the first' ? world.merge(double, world.customerId) : world.merge(world.customerId, double));
    return { ...world, answerId, double };
  }

  describe.each(['the first', 'the double'] as const)('two profiles merged, %s one kept', keep => {
    it('leave it unread at every start, and it is read once', async () => {
      const world = await mergedDouble(keep);
      expect((await world.open()).newWarnings).toMatchObject([{ answerId: world.answerId, detail: null }]);
      expect((await world.form()).seenAnswer).toBe(world.answerId);
      await expect(world.forward('in_service')).rejects.toThrow(READ);
      expect(await world.start()).toMatchObject({ code: 'new_warning' });
      expect(await world.start({ read: true })).toMatchObject({ kind: 'started' });
      expect(await world.unread()).toEqual([]);
      // Moved on, unlinked and linked again: what was read once stays read.
      await world.correct('arrived');
      await world.link(null);
      await world.link(keep === 'the first' ? world.customerId : world.double);
      expect((await world.open()).newWarnings).toEqual([]);
      expect(await world.start()).toMatchObject({ kind: 'started' });
    });

    it('hold up the finish of a treatment that runs, until it is read', async () => {
      const world = await mergedDouble(keep, true);
      expect((await world.open()).newWarnings).toMatchObject([{ answerId: world.answerId }]);
      await expect(world.forward('completed')).rejects.toThrow(READ);
      await expect(world.owner.mutation(api.visits.visit.finish, await world.status())).rejects.toThrow(READ);
      await world.owner.mutation(api.visits.visit.confirmRead, { ...await world.change(), read: [world.answerId] });
      expect(await world.unread()).toEqual([]);
      await world.forward('completed');
      expect(await world.statusNow()).toBe('completed');
    });

    it('keep it when the double answered the same form No in between, and when the booking moves on after', async () => {
      const world = await mergedDouble(keep, false, async ({ answer, NO, later }) => { later(); await answer(NO); });
      await world.t.run(async ctx => ctx.db.patch(world.id, { serviceId: world.facial }));
      expect((await world.open()).newWarnings).toMatchObject([{ answerId: world.answerId }]);
      await world.owner.mutation(api.visits.care.saveNote, { ...await world.change(), quick: [], text: 'Welcome', base: 0 });
      expect((await world.open()).newWarnings).toMatchObject([{ answerId: world.answerId }]);
      expect(await world.start()).toMatchObject({ code: 'new_warning' });
      // Answered again by someone who saw that very answer, it is gone for good.
      await world.answer(world.NO);
      expect(await world.unread()).toEqual([]);
    });
  });

  it('one answered while an earlier start ran is from before the next one, also when it stood on a double profile', async () => {
    const world = await setup();
    await world.agreed();
    await world.start();
    const { answerId } = await world.answer(world.YES);
    const double = await world.customer('Example Double');
    await world.link(double);
    await world.correct('arrived');
    world.later();
    expect(await world.start()).toMatchObject({ kind: 'started' });
    world.later();
    await world.merge(world.customerId, double);
    expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
    await expect(world.forward('completed')).rejects.toThrow(READ);
  });

  it.each(['read at a start', 'answered again'])('a copy left on an earlier record, %s since, never comes back', async way => {
    const world = await setup();
    await world.agreed();
    await world.answer(world.YES);
    const copy = (await world.live())!;
    world.later();
    await world.t.run(async ctx => ctx.db.patch(world.id, { serviceId: world.facial }));
    if (way === 'answered again') await world.answer(world.NO);
    else expect(await world.start({ read: true })).toMatchObject({ kind: 'started' });
    // As written before a record took along what stood on the last one.
    await world.t.run(ctx => ctx.db.patch(copy._id, { unread: copy.unread }));
    expect((await world.open()).newWarnings).toEqual([]);
    expect((await world.form()).seenAnswer).not.toBe(copy.unread![0].answerId);
    const double = await world.customer('Example Double');
    world.later();
    await world.merge(double, world.customerId);
    await world.link(null);
    await world.link(world.customerId);
    expect((await world.open()).newWarnings).toEqual([]);
    await world.owner.mutation(api.visits.care.saveNote, { ...await world.change(), quick: [], text: 'Welcome', base: 0 });
    expect(await world.unread()).toEqual([]);
  });

  describe('taken back by somebody who couldn’t read it', () => {
    it('from a form in the guest’s hands it stays, whatever they answer', async () => {
      const world = await setup();
      await world.agreed();
      const { answerId } = await world.answer(world.YES);
      const handed = async (said: typeof world.YES | typeof world.NO) => world.owner.mutation(api.visits.answers.save, { ...await world.form(), ...said, handedOver: true, operationKey: `handed-${Date.now()}` });
      const no = await handed(world.NO);
      expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
      expect(await world.start()).toMatchObject({ code: 'new_warning' });
      // Seeing their No is not having seen the Yes before it.
      expect((await world.form()).seenAnswer).toBe(no.answerId);
      await world.answer(world.NO);
      expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
      expect(await world.start({ read: true })).toMatchObject({ kind: 'started' });
    });

    it('a Yes given again by the guest takes its place, and is read once', async () => {
      const world = await setup();
      await world.agreed();
      await world.answer(world.YES);
      const { answerId } = await world.owner.mutation(api.visits.answers.save, { ...await world.form(), ...world.YES, handedOver: true, operationKey: 'handed' });
      expect((await world.open()).newWarnings.map(warning => warning.answerId)).toEqual([answerId]);
    });

    it('nor by staff who may fill in the form and not read what it said', async () => {
      const world = await setup();
      const { answerId } = await world.answer({ answers: { care: true }, details: { care: 'Invented words' } });
      const desk = await world.person(['forms']);
      const opened = async () => ({ ...await world.form(), partial: undefined, answers: { pressure: 'Medium', scent: 'Unscented', new: false, care: false }, details: {} });
      await desk.mutation(api.visits.answers.save, { ...await opened(), operationKey: 'desk' });
      expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
    });
  });

  it.each(['staff', 'the guest'])('a Yes given again by %s while it runs holds up the finish as the first one did', async who => {
    const world = await setup();
    await world.agreed();
    await world.answer(world.YES);
    await world.correct('in_service');
    await expect(world.forward('completed')).rejects.toThrow(READ);
    const { answerId } = await world.owner.mutation(api.visits.answers.save, { ...await world.form(), ...world.YES, ...(who === 'staff' ? {} : { handedOver: true }), operationKey: 'again' });
    expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
    await expect(world.forward('completed')).rejects.toThrow(READ);
    await world.owner.mutation(api.visits.visit.confirmRead, { ...await world.change(), read: [answerId] });
    await world.forward('completed');
    expect(await world.statusNow()).toBe('completed');
  });

  it('looking at a later, unfinished set is not having seen the Yes before it', async () => {
    const world = await setup();
    await world.agreed();
    const { answerId } = await world.answer(world.YES);
    await world.answer({ answers: { care: false }, details: {} });
    await world.answer(world.NO);
    expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
    expect(await world.start()).toMatchObject({ code: 'new_warning' });
    expect(await world.start({ read: true })).toMatchObject({ kind: 'started' });
  });

  it('says the words of that very answer, whatever was said on another visit since', async () => {
    const world = await setup();
    await world.agreed();
    await world.owner.mutation(api.visits.health.open, { customerId: world.customerId });
    const { answerId } = await world.answer(world.YES);
    const second = `a_${await world.appointment({ customerId: world.customerId, time: '16:00', status: 'arrived' })}`;
    const other = await world.answer({ answers: { new: true }, details: { new: 'Something else' } }, await world.form(second));
    const words = async (key: string, client = world.owner) => (await world.open(key, client)).newWarnings;
    expect(await words(world.visit)).toMatchObject([{ answerId, text: 'New pain or injury', detail: 'Invented words' }]);
    expect(await words(second)).toMatchObject([{ answerId: other.answerId, detail: 'Something else' }]);
    // Closed there, it still says here what was answered here.
    await world.answer(world.NO, await world.form(second));
    expect(await words(world.visit)).toMatchObject([{ answerId, detail: 'Invented words' }]);
    // Who may read them, and when, is as for the answer itself.
    expect(await words(world.visit, await world.person(['treat', 'care']))).toMatchObject([{ text: 'New pain or injury', detail: null }]);
    expect(await words(world.visit, await world.person(['treat']))).toMatchObject([{ text: 'Needs care. Ask before treatment.', detail: null }]);
    vi.stubEnv('HEALTH_RECORDS_ENABLED', '');
    expect(await words(world.visit)).toMatchObject([{ text: 'Ask the customer before treatment', detail: null }]);
  });

  it('what was typed after a Yes that may not be kept is nowhere', async () => {
    const world = await setup();
    const { answerId } = await world.answer(world.YES);
    const stored = JSON.stringify(await world.t.run(async ctx => [await ctx.db.get(answerId), await ctx.db.query('visits').collect(), await ctx.db.query('customerWarnings').collect()]));
    expect(stored).not.toContain('Invented words');
    expect((await world.open()).newWarnings).toMatchObject([{ text: 'Needs care. Ask before treatment.', detail: null }]);
  });

  describe('nor finishes past one given before it began', () => {
    const forward = (world: Awaited<ReturnType<typeof setup>>, status: 'in_service' | 'completed') =>
      world.owner.mutation(calendar.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: world.id, status });
    const finish = async (world: Awaited<ReturnType<typeof setup>>, client = world.owner) => client.mutation(api.visits.visit.finish, await world.status());

    /** Their Yes, then the start while the booking was nobody's, then they are linked again. */
    async function startedUnread() {
      const world = await setup();
      await world.agreed();
      const { answerId, warningIds } = await world.answer(world.YES);
      await world.link(null);
      world.later();
      await forward(world, 'in_service');
      world.later();
      await world.link(world.customerId);
      return { ...world, answerId, warningIds };
    }

    it('the running visit shows it, and it is finished once whoever treats says it is read', async () => {
      const world = await startedUnread();
      expect((await world.open()).newWarnings).toMatchObject([{ answerId: world.answerId }]);
      await expect(finish(world)).rejects.toThrow(`${READ} Read it, then finish.`);
      await expect(forward(world, 'completed')).rejects.toThrow(`${READ} Open the customer's visit.`);
      const therapist = await world.person(['treat']);
      const read = { ...await world.change(), read: [world.answerId] };
      await expect((await world.person(['care'])).mutation(api.visits.visit.confirmRead, read)).rejects.toThrow('Not authorized');
      await expect(therapist.mutation(api.visits.visit.confirmRead, { ...read, read: [] })).rejects.toThrow(READ);
      const saved = await therapist.mutation(api.visits.visit.confirmRead, read);
      // Sent again after a lost reply, or tapped in a second tab.
      expect(await therapist.mutation(api.visits.visit.confirmRead, read)).toEqual(saved);
      await expect(world.owner.mutation(api.visits.visit.confirmRead, read)).rejects.toThrow('already used');
      expect((await world.live())!).toMatchObject({ readLate: [{ warningIds: world.warningIds, answerIds: [world.answerId], by: 'treat@example.com', at: Date.now() }] });
      expect((await world.live())!.unread).toBeUndefined();
      expect(await world.open()).toMatchObject({ newWarnings: [], startedWith: null, readLate: { by: expect.any(String), at: Date.now() } });
      await finish(world);
      expect(await world.statusNow()).toBe('completed');
    });

    it('also after a correction started it with a reason, and with the record begun again', async () => {
      const world = await setup();
      await world.agreed();
      const { answerId } = await world.answer(world.YES);
      const correct = async (status: 'in_service' | 'completed' | 'arrived', reason = 'Typed in late') => world.owner.mutation(calendar.correctAppointmentStatus.correctAppointmentStatus, {
        appointmentId: world.id, status, effectiveAt: NOON - 60_000, expectedRevision: (await world.t.run(ctx => ctx.db.get(world.id)))!.revision ?? 0, reason,
      });
      await correct('in_service');
      expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
      await expect(finish(world)).rejects.toThrow(READ);
      await world.t.run(async ctx => ctx.db.patch(world.id, { serviceId: world.facial }));
      await expect(forward(world, 'completed')).rejects.toThrow(READ);
      // A correction with its reason passes, as it does for a start.
      await correct('completed');
      expect(await world.statusNow()).toBe('completed');
      await correct('arrived');
      expect(await world.start()).toMatchObject({ code: 'new_warning' });
    });

    it('a Yes answered while it runs holds up no Finish, but would the next start', async () => {
      const world = await setup();
      await world.agreed();
      await world.start();
      const { answerId } = await world.answer(world.YES);
      expect((await world.open()).newWarnings).toEqual([]);
      const reopen = async () => world.owner.mutation(calendar.correctAppointmentStatus.correctAppointmentStatus, {
        appointmentId: world.id, status: 'arrived', effectiveAt: NOON, expectedRevision: (await world.t.run(ctx => ctx.db.get(world.id)))!.revision ?? 0, reason: 'Started by mistake',
      });
      await reopen();
      expect((await world.open()).newWarnings).toMatchObject([{ answerId }]);
      expect(await world.start()).toMatchObject({ code: 'new_warning' });
      await world.owner.mutation(calendar.correctAppointmentStatus.correctAppointmentStatus, {
        appointmentId: world.id, status: 'in_service', effectiveAt: NOON, expectedRevision: (await world.t.run(ctx => ctx.db.get(world.id)))!.revision ?? 0, reason: 'Started after all',
      });
      await expect(finish(world)).rejects.toThrow(READ);
      await world.owner.mutation(api.visits.visit.confirmRead, { ...await world.change(), read: [answerId] });
      await finish(world);
      expect(await world.statusNow()).toBe('completed');
    });

    it('without one, or with the page off, nothing is asked', async () => {
      const world = await setup();
      await world.agreed();
      await world.start();
      await world.answer(world.YES);
      await finish(world);
      const other = await startedUnread();
      vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
      await forward(other, 'completed');
      expect(await other.statusNow()).toBe('completed');
    });
  });

  describe('from every command that can start or finish a treatment', () => {
    const appointmentOf = (world: Awaited<ReturnType<typeof setup>>) => world.t.run(async ctx => (await ctx.db.get(world.id))!);

    it('the calendar’s forward step, to running or straight to done', async () => {
      const world = await setup();
      await world.agreed();
      await world.answer(world.YES);
      for (const status of ['in_service', 'completed'] as const) {
        await expect(world.owner.mutation(calendar.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: world.id, status }))
          .rejects.toThrow(`${READ} Open the customer's visit.`);
      }
      expect(await world.statusNow()).toBe('arrived');
      // Read on the page, it runs; the calendar may then finish it.
      await world.start({ read: true });
      await world.owner.mutation(calendar.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: world.id, status: 'completed' });
      expect(await world.statusNow()).toBe('completed');
    });

    it('a correction needs a reason, starts, and leaves it unread', async () => {
      const world = await setup();
      await world.agreed();
      await world.answer(world.YES);
      const correct = async (status: 'in_service' | 'completed', reason?: string) => world.owner.mutation(calendar.correctAppointmentStatus.correctAppointmentStatus, {
        appointmentId: world.id, status, effectiveAt: NOON, expectedRevision: (await appointmentOf(world)).revision ?? 0, ...(reason ? { reason } : {}),
      });
      await expect(correct('completed')).rejects.toThrow('goes against');
      await correct('completed', 'Done before it was typed in');
      expect(await world.statusNow()).toBe('completed');
      expect(await world.live()).toMatchObject({ unread: [{ formKey: 'massageq' }] });
    });

    it('a form that is only missing still doesn’t stop the calendar', async () => {
      const world = await setup();
      await world.owner.mutation(calendar.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: world.id, status: 'in_service' });
      expect(await world.statusNow()).toBe('in_service');
    });

    it('the page’s Finish never starts one', async () => {
      const world = await setup();
      await world.agreed();
      await world.answer(world.YES);
      await expect(world.owner.mutation(api.visits.visit.finish, await world.status())).rejects.toThrow('isn’t running');
    });
  });
});

describe('a save sent again', () => {
  const USED = 'This was already used. Reload and try again.';

  it('answers a form only while the person may still fill it in, and only for the same content', async () => {
    const world = await setup();
    await world.agreed();
    const nurse = await world.person(['forms', 'treat'], 'nurse');
    const args: typeof api.visits.answers.save._args = { ...await world.form(), answers: { new: true, pressure: 'Medium' }, details: { new: 'Invented words' }, operationKey: 'tap' };
    const saved = await nurse.mutation(api.visits.answers.save, args);
    // A lost reply: the page may show a newer visit by now, and that is all that may differ.
    expect(await nurse.mutation(api.visits.answers.save, { ...args, seen: await world.seen(), seenAnswer: saved.answerId })).toEqual(saved);
    for (const other of [{ answers: { new: true, pressure: 'Firm' } }, { answers: { new: true } }, { details: { new: 'Other words' } }, { language: 'th' }] as Partial<typeof args>[]) {
      await expect(nurse.mutation(api.visits.answers.save, { ...args, ...other })).rejects.toThrow(USED);
    }
    await expect(world.owner.mutation(api.visits.answers.save, args)).rejects.toThrow(USED);
    await world.t.run(async ctx => {
      const grant = await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'nurse@example.com')).first();
      await ctx.db.patch(grant!._id, { customerAccess: ['treat'] });
    });
    await expect(nurse.mutation(api.visits.answers.save, args)).rejects.toThrow('Not authorized');
    expect(await world.t.run(ctx => ctx.db.query('visitFormAnswers').take(9))).toHaveLength(1);
  });

  it('a form’s words count too after another visit said something newer, and so does the visit', async () => {
    const world = await setup();
    await world.agreed();
    const args = { ...await world.form(), ...world.YES, operationKey: 'tap' };
    const saved = await world.owner.mutation(api.visits.answers.save, args);
    const second = `a_${await world.appointment({ customerId: world.customerId, time: '16:00', status: 'arrived' })}`;
    await world.answer({ answers: { new: true }, details: { new: 'Something else' } }, await world.form(second));
    await expect(world.owner.mutation(api.visits.answers.save, { ...args, details: { new: 'Something else' } })).rejects.toThrow(USED);
    await expect(world.owner.mutation(api.visits.answers.save, { ...args, visit: second, seen: await world.seen(second) })).rejects.toThrow(USED);
    // The very same one is told what it wrote, so the page still asks to read it first.
    expect(await world.owner.mutation(api.visits.answers.save, args)).toEqual(saved);
  });

  it('a health result and a review are for the visit they were sent for', async () => {
    const world = await setup();
    await world.agreed();
    const second = `a_${await world.appointment({ customerId: world.customerId, time: '16:00', status: 'arrived' })}`;
    const at = async (visit: string) => ({ visit, booking: (await world.seen(visit)).booking });
    const result = { customerId: world.customerId, kind: 'lab' as const, date: '2026-11-10', values: [{ key: 'ldl', label: 'x', value: 100, unit: 'mg/dL' }], source: 'typed' as const, operationKey: 'result' };
    const review = { customerId: world.customerId, summary: 'Invented words', nextCheckMonths: 3, massageRule: 'any' as const, operationKey: 'review', seen: { reviewId: null, rules: [] } };
    for (const save of [
      async (where: object) => world.owner.mutation(api.visits.health.saveResult, { ...result, ...where }),
      async (where: object) => world.owner.mutation(api.visits.health.saveReview, { ...review, ...where }),
    ]) {
      // No record of either visit has begun, so only the visit's address can tell them apart.
      const first = await save(await at(world.visit));
      expect(await save(await at(world.visit))).toEqual(first);
      await expect(save(await at(second))).rejects.toThrow(USED);
      await expect(save({})).rejects.toThrow(USED);
    }
  });

  it('answers with a form whose health answers were not kept, too', async () => {
    const world = await setup();
    const args = { ...await world.form(), answers: { pressure: 'Medium', scent: 'Coconut', new: true, care: false }, details: { new: 'Invented words' }, partial: false, operationKey: 'tap' };
    const saved = await world.owner.mutation(api.visits.answers.save, args);
    expect(saved.kept).toBe(false);
    expect(await world.owner.mutation(api.visits.answers.save, args)).toEqual(saved);
    // Other words can't be told from the first ones, since neither may be kept: it says so again.
    expect(await world.owner.mutation(api.visits.answers.save, { ...args, details: { new: 'Other words' } })).toEqual(saved);
    // All that was kept of them is that care is needed, so all clear is something else.
    await expect(world.owner.mutation(api.visits.answers.save, { ...args, answers: { ...args.answers, new: false }, details: {} })).rejects.toThrow(USED);
  });

  it('answers steps, the body map, choices and notes only to who sent them, with what they sent', async () => {
    const world = await setup();
    const other = await world.person(['treat', 'note', 'care'], 'other');
    const spots = [{ side: 'back' as const, zone: 'low', mark: 'focus' as const }];
    const writes = [
      { call: (client: Client, args: Awaited<ReturnType<typeof world.change>>, changed: boolean) => client.mutation(api.visits.care.saveMap, { ...args, spots: changed ? [] : spots }) },
      { call: (client: Client, args: Awaited<ReturnType<typeof world.change>>, changed: boolean) => client.mutation(api.visits.care.savePreferences, { ...args, scent: changed ? 'Coconut' : 'Lemongrass' }) },
      { call: (client: Client, args: Awaited<ReturnType<typeof world.change>>, changed: boolean) => client.mutation(api.visits.care.saveNote, { ...args, text: changed ? 'Other words' : 'Invented words', quick: [], base: 0 }) },
    ];
    for (const { call } of writes) {
      const args = await world.change();
      const saved = await call(world.owner, args, false);
      expect(await call(world.owner, { ...args, seen: await world.seen() }, false)).toEqual(saved);
      await expect(call(world.owner, args, true)).rejects.toThrow(USED);
      await expect(call(other, args, false)).rejects.toThrow(USED);
    }
    const args = await world.status();
    const start = (client: Client, more: { startWithout: string[] }) => client.mutation(api.visits.visit.start, { ...args, ...more });
    const started = await start(world.owner, { startWithout: ['massageq', 'massagec'] });
    expect(await start(world.owner, { startWithout: ['massageq', 'massagec'] })).toEqual(started);
    await expect(start(other, { startWithout: ['massageq', 'massagec'] })).rejects.toThrow(USED);
    await expect(world.owner.mutation(api.visits.visit.finish, args)).rejects.toThrow(USED);
  });

  it('a step is answered only while the person still has its permission', async () => {
    const world = await setup();
    const helper = await world.person(['treat', 'note'], 'helper');
    const step = (await world.open()).steps.find(item => item.kind === 'body')!;
    const args = { ...await world.change(), stepId: step.id };
    const saved = await helper.mutation(api.visits.visit.skipStep, args);
    expect(await helper.mutation(api.visits.visit.skipStep, args)).toEqual(saved);
    await expect(helper.mutation(api.visits.visit.undoStep, args)).rejects.toThrow(USED);
    await world.t.run(async ctx => {
      const grant = await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'helper@example.com')).first();
      await ctx.db.patch(grant!._id, { customerAccess: ['care'] });
    });
    await expect(helper.mutation(api.visits.visit.skipStep, args)).rejects.toThrow('Not authorized');
  });

  it('health records and warnings compare what was sent', async () => {
    const world = await setup();
    await world.agreed();
    const { customerId } = world;
    const result = { customerId, kind: 'vitals' as const, date: '2026-11-10', values: [{ key: 'sys', label: 'x', value: 131, unit: 'x' }, { key: 'dia', label: 'x', value: 84, unit: 'x' }], source: 'typed' as const, operationKey: 'result' };
    const goal = { customerId, metric: 'weight', target: 75, unit: 'kg', operationKey: 'goal' };
    const warning = { customerId, text: 'Invented words', sensitivity: 'care' as const, operationKey: 'warning' };
    const review = { customerId, summary: 'Invented words', nextCheckMonths: 3, massageRule: 'gentle' as const, until: '2026-12-01', operationKey: 'review', seen: { reviewId: null, rules: [] } };
    const consent = { customerId, state: 'withdrawn' as const, wordingVersion: HEALTH_CONSENT_VERSION, language: 'en' as const, how: 'said_in_person' as const, operationKey: 'consent' };
    const { visits } = api, { owner } = world;
    const pairs: [() => Promise<unknown>, () => Promise<unknown>][] = [
      [() => owner.mutation(visits.health.saveResult, result), () => owner.mutation(visits.health.saveResult, { ...result, values: [result.values[0], { ...result.values[1], value: 85 }] })],
      [() => owner.mutation(visits.health.setGoal, goal), () => owner.mutation(visits.health.setGoal, { ...goal, target: 76 })],
      [() => owner.mutation(visits.warnings.open, warning), () => owner.mutation(visits.warnings.open, { ...warning, detail: 'More' })],
      [() => owner.mutation(visits.health.saveReview, review), () => owner.mutation(visits.health.saveReview, { ...review, until: '2026-12-02' })],
      [() => owner.mutation(visits.health.consent, consent), () => owner.mutation(visits.health.consent, { ...consent, state: 'agreed' })],
    ];
    for (const [same, changed] of pairs) {
      const saved = await same();
      expect(await same()).toEqual(saved);
      await expect(changed()).rejects.toThrow(USED);
    }
  });
});

describe('a booking that moved', () => {
  const MOVED = 'This booking was moved to 11 Nov. Check, then save.', SERVICE = 'This booking is for another service now. Check, then save.';
  type Setup = Awaited<ReturnType<typeof setup>>;
  const toTomorrow = async (world: Setup) => world.owner.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, {
    appointmentId: world.id, expectedRevision: (await world.open()).appointmentRevision!, start: NOON + 86_400_000, staffId: world.staffId,
  });

  /** Every write of the page, as `about` was shown. `saved`: what it leaves behind. */
  async function writes(world: Setup) {
    const { customerId, owner, visit } = world, { visits } = api;
    const step = (await world.open()).steps.find(item => item.kind === 'body')!.id;
    const form = await world.form();
    const upload = (booking: string | undefined) => ({ customerId, takenAt: NOON, purpose: { kind: 'photo' as const, area: 'massage', sensitivity: 'plain' as const, visit, ...(booking ? { booking } : {}) } });
    type Args = Awaited<ReturnType<typeof world.change>>;
    return {
      form: (args: Args) => owner.mutation(visits.answers.save, { ...form, ...world.NO, ...args }),
      map: (args: Args) => owner.mutation(visits.care.saveMap, { ...args, spots: [] }),
      preferences: (args: Args) => owner.mutation(visits.care.savePreferences, { ...args, scent: 'Lemongrass' }),
      note: (args: Args) => owner.mutation(visits.care.saveNote, { ...args, text: 'Invented words', quick: [], base: 0 }),
      step: (args: Args) => owner.mutation(visits.visit.skipStep, { ...args, stepId: step }),
      photo: ({ seen }: Args) => owner.mutation(visits.files.beginUpload, upload(seen.booking)),
      result: ({ seen, operationKey }: Args) => owner.mutation(visits.health.saveResult, {
        customerId, visit, booking: seen.booking, kind: 'vitals', date: '2026-11-10', values: [{ key: 'sys', label: 'x', value: 131, unit: 'x' }, { key: 'dia', label: 'x', value: 84, unit: 'x' }], source: 'typed', operationKey,
      }),
      review: ({ seen, operationKey }: Args) => owner.mutation(visits.health.saveReview, {
        customerId, visit, booking: seen.booking, summary: 'Invented words', nextCheckMonths: 3, massageRule: 'any', operationKey, seen: { reviewId: null, rules: [] },
      }),
    };
  }
  const NAMES = ['form', 'map', 'preferences', 'note', 'step', 'photo', 'result', 'review'] as const;

  it.each(NAMES)('%s: refused after a move to another day, and saved once the page shows it', async name => {
    const world = await setup();
    await world.agreed();
    const write = (await writes(world))[name], before = await world.change();
    await toTomorrow(world);
    const refused = await write(before).catch(error => error);
    expect(refused.message).toBe(MOVED);
    const now = await world.seen();
    // What the page needs to try again after the person looked.
    expect(refused.data).toEqual({ code: 'visit_moved', message: MOVED, booking: now.booking });
    expect(await world.live()).toBeNull();
    await write({ ...before, seen: now });
  });

  it('the status changes are refused too', async () => {
    const world = await setup({ status: 'booked' });
    const before = await world.status();
    await toTomorrow(world);
    const expectedAppointmentRevision = (await world.open()).appointmentRevision!;
    await expect(world.owner.mutation(api.visits.visit.arrive, { ...before, expectedAppointmentRevision })).rejects.toThrow(MOVED);
    await expect(world.owner.mutation(api.visits.visit.start, { ...before, expectedAppointmentRevision })).rejects.toThrow(MOVED);
    await expect(world.owner.mutation(api.visits.visit.finish, { ...before, expectedAppointmentRevision })).rejects.toThrow(MOVED);
    expect(await world.statusNow()).toBe('booked');
  });

  it('another service on the same day is refused; another hour is not', async () => {
    const world = await setup();
    const write = (await writes(world)).note, before = await world.change();
    await world.t.run(async ctx => ctx.db.patch(world.id, { start: (await ctx.db.get(world.id))!.start + 3_600_000 }));
    await write(before);
    const again = await world.change();
    await world.t.run(ctx => ctx.db.patch(world.id, { serviceId: world.facial }));
    await expect(write(again)).rejects.toThrow(SERVICE);
  });

  it('a file whose booking moved while it was being sent needs a new ticket', async () => {
    const world = await setup();
    const { booking } = await world.seen();
    const { ticket } = await world.owner.mutation(api.visits.files.beginUpload, { customerId: world.customerId, takenAt: NOON, purpose: { kind: 'photo', area: 'massage', sensitivity: 'plain', visit: world.visit, booking } });
    await toTomorrow(world);
    const storageId = await world.t.run(ctx => ctx.storage.store(new Blob(['x'])));
    await expect(world.owner.mutation(internal.visits.fileTransfer.attachUpload, { ticket, storageId, contentType: 'image/jpeg', size: 1 })).rejects.toThrow();
    expect(await world.t.run(ctx => ctx.db.query('customerFiles').collect())).toEqual([]);
  });

  it('a photo for a visit names the booking the page showed', async () => {
    const world = await setup();
    await expect((await writes(world)).photo({ ...await world.change(), seen: { customerId: world.customerId, booking: '', revision: 0 } })).rejects.toThrow('Check, then save.');
  });
});

describe('another guest on the same appointment', () => {
  const FIELD = { type: 'choice' as const, purpose: 'To prepare', subject: 'activity' as const, audience: ['desk' as const], visibility: 'standard' as const, required: true };
  const A = { oil: 'Herbal', pressure: 'Firm' };
  const NOTHING = { booked: [], asked: [], before: { count: 2, answers: {}, fields: ['pressure', 'oil'] }, calendar: {}, assigned: [] };

  /** A booking for `customerId` that asked about pressure, and asks about oil before the service. */
  async function booked(linked = true) {
    const world = await setup(linked ? {} : { customerId: undefined });
    const other = await world.customer('Other Example');
    await world.t.run(async ctx => {
      await ctx.db.patch(world.id, { intakeRevision: 'one' });
      await ctx.db.insert('serviceStaffIdentities', { staffId: world.staffId, tokenIdentifier: 'issuer|owner' });
      await ctx.db.insert('appointmentIntakeAnswers', {
        appointmentId: world.id, subject: 'activity', revision: 3, bookingAnswers: { pressure: 'Firm' }, snapshot: { revision: 'one', fields: [
          { ...FIELD, key: 'pressure', label: 'Pressure', choices: ['Gentle', 'Medium', 'Firm'], stage: 'booking', fulfillmentAudience: 'assigned' },
          { ...FIELD, key: 'oil', label: 'Oil', choices: ['Plain', 'Herbal'], stage: 'beforeService', fulfillmentAudience: 'assigned' },
        ] },
      });
    });
    const appointment = () => world.t.run(async ctx => (await ctx.db.get(world.id))!);
    const link = async (customerId: Id<'customers'> | null) => world.owner.mutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, {
      appointmentId: world.id, customerId, expectedRevision: (await appointment()).revision ?? 0, reason: 'Different guest',
    });
    const calendar = async () => (await world.owner.query(api.services.intake.appointmentDetails, { appointmentId: world.id }))!;
    type Page = Awaited<ReturnType<typeof calendar>>;
    /** `page`: the calendar's panel as it stood when the typing began; else as it stands now. */
    const save = async (answers: Record<string, string>, page?: Page) => {
      const { revision, appointmentRevision } = page ?? await calendar();
      return world.owner.mutation(api.services.intake.saveBeforeServiceAnswers, { appointmentId: world.id, expectedRevision: revision, ...(appointmentRevision === undefined ? {} : { expectedAppointmentRevision: appointmentRevision }), answers });
    };
    /** Everywhere the answers of the booking show or count. */
    const shown = async () => {
      const details = await calendar(), { beforeService } = await world.open();
      return {
        booked: (await world.owner.query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' })).booked.map(item => item.value),
        asked: ((await world.owner.query(api.visits.care.current, { visit: world.visit })).map?.asked ?? []).map(item => item.value),
        before: beforeService && { count: beforeService.count, answers: beforeService.answers, fields: beforeService.fields.map(field => field.key) },
        calendar: { ...details.bookingAnswers, ...details.beforeServiceAnswers },
        assigned: (await world.owner.query(api.services.intake.assignedFulfillment, { appointmentId: world.id }))!.answers.map(item => item.value),
      };
    };
    const row = () => world.t.run(ctx => ctx.db.query('appointmentIntakeAnswers').withIndex('by_appointmentId', q => q.eq('appointmentId', world.id)).unique());
    const aside = () => world.t.run(ctx => ctx.db.query('setAsideIntakeAnswers').collect());
    const past = async (customerId = world.customerId) => (await world.owner.query(api.visits.visit.pastBookings, { customerId })).bookings;
    /** The page off, `work`, and on again: time goes on meanwhile. */
    const whileOff = async (work: () => Promise<unknown>) => {
      world.later();
      vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
      await work();
      vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
      world.later();
    };
    return { ...world, other, link, calendar, save, shown, row, aside, past, whileOff };
  }
  const ALL = { booked: ['Firm', 'Herbal'], asked: ['firm'], before: null, calendar: A, assigned: ['Firm', 'Herbal'] };
  const ASKED = { bookingAnswers: {}, snapshot: { fields: [{ key: 'pressure', stage: 'beforeService' }, { key: 'oil', stage: 'beforeService' }] } };

  it.each(['another guest', 'nobody, then another guest'])('the answers of the first guest neither show nor count for %s, and are kept as theirs', async way => {
    const world = await booked();
    await world.save({ oil: 'Herbal' });
    expect(await world.shown()).toEqual(ALL);
    if (way !== 'another guest') {
      await world.link(null);
      expect(await world.shown()).toMatchObject({ booked: [], calendar: {}, assigned: [] });
    }
    await world.link(world.other);
    expect(await world.shown()).toEqual(NOTHING);
    // Neither the page nor the calendar starts.
    expect(await world.start()).toMatchObject({ kind: 'blocked', code: 'before_service' });
    await expect(world.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: world.id, status: 'in_service' })).rejects.toThrow('Complete before-service details first: Pressure, Oil');
    expect(await world.statusNow()).toBe('arrived');
    // One row for the appointment, with the questions; what was answered went to the first guest's own.
    expect(await world.row()).toMatchObject(ASKED);
    expect(await world.row()).not.toHaveProperty('beforeServiceAnswers');
    expect(await world.aside()).toMatchObject([{ appointmentId: world.id, customerId: world.customerId, at: NOON, answered: { bookingAnswers: { pressure: 'Firm' }, beforeServiceAnswers: { oil: 'Herbal' } } }]);
    expect((await world.past()).map(entry => entry.answers.map(({ value }) => value))).toEqual([['Firm', 'Herbal']]);
    expect(await world.past(world.other)).toEqual([]);
  });

  it('answered by the new guest, only theirs count, and the first guest coming back is asked again', async () => {
    const world = await booked();
    await world.save({ oil: 'Herbal' });
    await world.link(world.other);
    await world.save({ pressure: 'Gentle', oil: 'Plain' });
    expect(await world.shown()).toEqual({ booked: ['Gentle', 'Plain'], asked: ['gentle'], before: null, calendar: { pressure: 'Gentle', oil: 'Plain' }, assigned: ['Gentle', 'Plain'] });
    world.later();
    await world.link(world.customerId);
    expect(await world.shown()).toEqual(NOTHING);
    expect(await world.start()).toMatchObject({ kind: 'blocked', code: 'before_service' });
    await world.save({ pressure: 'Medium', oil: 'Plain' });
    expect(await world.start()).toMatchObject({ kind: 'started' });
    expect((await world.aside()).map(({ customerId }) => customerId)).toEqual([world.customerId, world.other]);
  });

  it('what was typed for one guest is refused once for the next, whoever answered in between', async () => {
    const world = await booked();
    const first = await world.calendar();
    await world.link(world.other);
    await expect(world.save(A, first)).rejects.toThrow('This appointment is for another guest now. Check, then save.');
    // The other tab saves the same for the new guest, and the first guest is put back.
    const next = await world.calendar();
    await world.save(A, next);
    await world.link(world.customerId);
    await expect(world.save(A, next)).rejects.toThrow('another guest now');
    expect(await world.shown()).toEqual(NOTHING);
    // Nobody, and then somebody.
    await world.link(null);
    const nobody = await world.calendar();
    await world.link(world.other);
    await expect(world.save(A, nobody)).rejects.toThrow('another guest now');
    await world.save(A);
    expect((await world.shown()).calendar).toEqual(A);
  });

  it('the calendar saves nothing typed for another day, another therapist or a changed booking, and says what changed', async () => {
    const world = await booked();
    const open = await world.calendar();
    const revision = async () => (await world.open()).appointmentRevision!;
    await world.owner.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: world.id, expectedRevision: await revision(), start: NOON + 86_400_000, staffId: world.staffId });
    await expect(world.save(A, open)).rejects.toThrow('This appointment was moved to 11 Nov, 12:00. Check, then save.');
    const moved = await world.calendar();
    vi.setSystemTime(NOON + 2 * 86_400_000);
    await world.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: world.id, status: 'no_show' });
    await expect(world.save(A, moved)).rejects.toThrow('unavailable');
    expect((await world.row())!.beforeServiceAnswers).toBeUndefined();
    // A page from before this rule names no revision at all.
    const again = await booked();
    await expect(again.owner.mutation(api.services.intake.saveBeforeServiceAnswers, { appointmentId: again.id, expectedRevision: 3, answers: { oil: 'Plain' } })).rejects.toThrow('Reload the page');
  });

  it('a note or a payment since holds up nothing, a move still does after one, and too many changes always do', async () => {
    const world = await booked();
    const revision = async () => (await world.open()).appointmentRevision!;
    const note = async (notes: string) => world.owner.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, {
      appointmentId: world.id, expectedRevision: await revision(), guestName: 'Example Guest', guestPhone: '+66 81 000 0000', notes,
    });
    let open = await world.calendar();
    await note('Window seat');
    await world.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId: world.id, method: 'cash', expectedRevision: await revision(), idempotencyKey: 'paid-once' });
    expect((await world.calendar()).appointmentRevision).toBeGreaterThan(open.appointmentRevision!);
    await world.save({ oil: 'Plain' }, open);
    expect((await world.row())!.beforeServiceAnswers).toEqual({ oil: 'Plain' });
    open = await world.calendar();
    await world.owner.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: world.id, expectedRevision: await revision(), start: NOON + 86_400_000, staffId: world.staffId });
    await note('Away from the door');
    await expect(world.save(A, open)).rejects.toThrow('This appointment was moved to 11 Nov, 12:00. Check, then save.');
    const far = await world.calendar();
    await world.t.run(async ctx => ctx.db.patch(world.id, { revision: far.appointmentRevision! + 101 }));
    await expect(world.save(A, far)).rejects.toThrow('This appointment was changed. Check, then save.');
  });

  it('the first customer linked to a visit keeps its answers, also under a merged profile', async () => {
    const world = await booked(false);
    await world.save({ oil: 'Herbal' });
    const { revision } = await world.calendar();
    await world.link(world.customerId);
    expect(await world.shown()).toEqual(ALL);
    // A draft opened while nobody was linked is looked at once more.
    expect((await world.calendar()).revision).toBe(revision + 1);
    expect(await world.aside()).toEqual([]);
    await world.merge(world.other, world.customerId);
    expect(await world.shown()).toEqual(ALL);
  });

  it.each(['another guest', 'nobody, then another guest', 'another guest and back'])('%s while the page was off: the answers count for nobody and are asked again', async way => {
    const world = await booked();
    await world.whileOff(async () => {
      await world.save({ oil: 'Herbal' });
      if (way.startsWith('nobody')) await world.link(null);
      await world.link(world.other);
      if (way.endsWith('back')) await world.link(world.customerId);
      // As ever while it is off, and nothing new is written.
      expect((await world.calendar()).beforeServiceAnswers).toEqual({ oil: 'Herbal' });
      expect(await world.row()).toMatchObject({ revision: 4, bookingAnswers: { pressure: 'Firm' } });
      expect(await world.aside()).toEqual([]);
    });
    expect(await world.shown()).toEqual(NOTHING);
    expect(await world.past(way.endsWith('back') ? world.customerId : world.other)).toEqual([]);
    expect(await world.start()).toMatchObject({ kind: 'blocked', code: 'before_service' });
    // Asked again, the new answers count. Nobody can say whose the old ones were, so no copy of them is kept.
    await world.save({ pressure: 'Gentle', oil: 'Plain' });
    expect(await world.shown()).toMatchObject({ booked: ['Gentle', 'Plain'], before: null });
    expect(await world.aside()).toEqual([expect.not.objectContaining({ answered: expect.anything() })]);
    await world.whileOff(async () => {});
    expect(await world.shown()).toMatchObject({ booked: ['Gentle', 'Plain'], before: null });
    expect(await world.start()).toMatchObject({ kind: 'started' });
    expect(await world.row()).toMatchObject({ bookingAnswers: {}, beforeServiceAnswers: { pressure: 'Gentle', oil: 'Plain' } });
  });

  it('a booking nobody had answered yet when its guest changed with the page off keeps the next answers', async () => {
    const world = await booked();
    await world.t.run(async ctx => ctx.db.patch((await ctx.db.query('appointmentIntakeAnswers').first())!._id, { bookingAnswers: {} }));
    await world.whileOff(() => world.link(world.other));
    await world.save({ pressure: 'Gentle', oil: 'Plain' });
    expect((await world.shown()).calendar).toEqual({ pressure: 'Gentle', oil: 'Plain' });
    // A hundred changes later nobody looks back that far: asked again rather than guessed, and then it counts.
    world.later();
    await world.t.run(async ctx => {
      const [change] = await ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', world.id)).order('desc').take(1);
      const { _id, _creationTime, ...row } = change;
      for (let i = 0; i <= 100; i++) await ctx.db.insert('recordChanges', { ...row, at: Date.now(), appointmentAudit: { ...row.appointmentAudit!, changes: [{ field: 'notes', from: null, to: 'x' }] } });
      return [_id, _creationTime];
    });
    expect((await world.shown()).calendar).toEqual({});
    world.later();
    await world.save({ pressure: 'Gentle', oil: 'Plain' });
    expect((await world.shown()).calendar).toEqual({ pressure: 'Gentle', oil: 'Plain' });
  });

  describe.each(['another guest', 'nobody', 'another guest while the page was off', 'another guest, and the page off after'])('a running treatment given to %s', way => {
    it.each(['the page', 'the calendar', 'a correction'])('is finished from %s, though its questions are closed', async from => {
      const world = await booked();
      await world.save({ oil: 'Herbal' });
      await world.start();
      const change = () => world.link(way === 'nobody' ? null : world.other);
      await (way.endsWith('was off') ? world.whileOff(change) : change());
      if (way.endsWith('after')) {
        if (from === 'the page') return;
        vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
      }
      await (from === 'the page' ? world.owner.mutation(api.visits.visit.finish, await world.status()) : from === 'the calendar' ? world.forward('completed') : world.correct('completed'));
      expect(await world.statusNow()).toBe('completed');
    });
  });

  it('one that isn’t running is asked first, also straight to finished', async () => {
    const world = await booked();
    await world.save({ oil: 'Herbal' });
    await world.link(world.other);
    for (const move of [world.forward, world.correct]) for (const to of ['in_service', 'completed'] as const) await expect(move(to)).rejects.toThrow('Complete before-service details first');
    expect(await world.statusNow()).toBe('arrived');
  });

  it.each(['on', 'off'])('one marked completed that never ran asks the next guest before it runs, the page %s', async page => {
    const world = await booked();
    await world.save({ oil: 'Herbal' });
    await world.forward('completed');
    await world.link(world.other);
    if (page === 'off') vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expect(world.correct('in_service')).rejects.toThrow('Complete before-service details first');
  });

  it('changed while the page was off and again while it is on: still nobody’s', async () => {
    const world = await booked();
    await world.save({ oil: 'Herbal' });
    await world.whileOff(() => world.link(world.other));
    await world.link(world.customerId);
    expect(await world.shown()).toEqual(NOTHING);
    expect(await world.aside()).toEqual([expect.not.objectContaining({ customerId: expect.anything() })]);
    expect([...await world.past(), ...await world.past(world.other)]).toEqual([]);
  });

  it('changed while the page was on, everything reads as ever once it is off', async () => {
    const world = await booked();
    await world.save({ oil: 'Herbal' });
    await world.link(world.other);
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    const { revision, ...page } = await world.calendar();
    expect(page).not.toHaveProperty('appointmentRevision');
    await world.owner.mutation(api.services.intake.saveBeforeServiceAnswers, { appointmentId: world.id, expectedRevision: revision, answers: { pressure: 'Gentle', oil: 'Plain' } });
    await world.link(world.customerId);
    expect((await world.calendar()).beforeServiceAnswers).toEqual({ pressure: 'Gentle', oil: 'Plain' });
    expect(await world.aside()).toHaveLength(1);
  });

  it('more profiles merged while the page was off than may be merged while it is on lock no page', async () => {
    const world = await booked();
    await world.t.run(async ctx => {
      await ctx.db.delete((await ctx.db.query('serviceStaffIdentities').first())!._id);
      for (let i = 0; i < 99; i++) await ctx.db.insert('customers', { name: 'Old Example', createdBy: 'test', createdAt: 1, updatedAt: 1, archivedAt: 1, mergedInto: world.customerId, mergedAt: 1 });
    });
    await world.save({ oil: 'Herbal' });
    await world.whileOff(async () => { await world.merge(world.other, world.customerId); await world.calendar(); });
    expect(await world.calendar()).toMatchObject({ beforeServiceAnswers: { oil: 'Herbal' } });
    expect(await world.open()).toMatchObject({ customerId: world.customerId });
    expect(await world.start()).toMatchObject({ kind: 'started' });
    await expect(world.merge(await world.customer('Third Example'), world.customerId)).rejects.toThrow('too many to merge');
  });
});

describe('what each person reads, switch by switch', () => {
  const SWITCHES = ['care', 'treat', 'note', 'healthSee', 'healthAdd', 'photoSee', 'photoAdd', 'forms', 'ids', 'del', 'book', 'money', 'setup'] as const;
  type Switch = (typeof SWITCHES)[number];
  const FIELD = { type: 'choice' as const, purpose: 'To prepare', subject: 'activity' as const, audience: ['desk' as const], visibility: 'standard' as const };
  let people = 0;
  /** Who finds these words anywhere in what `ask` answers them; a refusal shows nothing. */
  async function readers(world: Awaited<ReturnType<typeof setup>>, words: string, ask: (client: Client) => Promise<unknown>) {
    const found: Switch[] = [];
    for (const key of SWITCHES) {
      const answer = await ask(await world.person([key], `only-${key.toLowerCase()}-${++people}`)).catch((error: { data?: { code: string } }) => { expect(error.data).toMatchObject({ code: 'not_authorized' }); return ''; });
      if (JSON.stringify(answer).includes(words)) found.push(key);
    }
    return found.sort();
  }
  async function answered() {
    const world = await setup();
    await world.agreed();
    await world.t.run(async ctx => {
      await ctx.db.patch(world.id, { intakeRevision: 'one' });
      await ctx.db.insert('appointmentIntakeAnswers', {
        appointmentId: world.id, subject: 'activity', revision: 3, bookingAnswers: { pressure: 'Firm', hint: 'PRIVATEHINT' }, beforeServiceAnswers: { oil: 'HERBALOIL', later: 'PRIVATELATER' }, snapshot: { revision: 'one', fields: [
          { ...FIELD, key: 'pressure', label: 'Pressure', choices: ['Gentle', 'Firm'], stage: 'booking', required: true },
          { ...FIELD, key: 'hint', label: 'Hint', type: 'text', stage: 'booking', visibility: 'restricted', required: false },
          { ...FIELD, key: 'oil', label: 'Oil', choices: ['Plain', 'HERBALOIL'], stage: 'beforeService', required: true },
          { ...FIELD, key: 'later', label: 'Later', type: 'text', stage: 'beforeService', visibility: 'restricted', required: false },
          { ...FIELD, key: 'music', label: 'Music', choices: ['Yes', 'No'], stage: 'beforeService', required: false },
        ] },
      });
    });
    return world;
  }

  it('the booking’s answers: all with `care`, the standard ones with `treat`, nobody else, wherever they show', async () => {
    const world = await answered();
    const prepare = (client: Client) => client.query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' });
    const page = (client: Client) => client.query(api.visits.visit.open, { visit: world.visit });
    const current = (client: Client) => client.query(api.visits.care.current, { visit: world.visit });
    expect(await readers(world, 'HERBALOIL', prepare)).toEqual(['care', 'treat']);
    expect(await readers(world, 'PRIVATEHINT', prepare)).toEqual(['care']);
    expect(await readers(world, 'HERBALOIL', page)).toEqual(['treat']);
    expect(await readers(world, 'PRIVATELATER', page)).toEqual([]);
    expect(await readers(world, '"from":"booking"', current)).toEqual(['care', 'treat']);
  });

  it('a new Yes, and that somebody started after reading it: `treat` and `care`, its words only `care`', async () => {
    const world = await answered();
    const saved = await world.answer(world.YES);
    const page = (client: Client) => client.query(api.visits.visit.open, { visit: world.visit });
    expect(await readers(world, saved.answerId, page)).toEqual(['care', 'treat']);
    expect(await readers(world, 'Invented words', page)).toEqual([]);
    // Prepared answers name it for whoever may open the form.
    expect(await readers(world, saved.answerId, client => client.query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' }))).toEqual(['care', 'forms', 'treat']);
    await world.start({ read: true });
    expect(await readers(world, '"startedWith":{', page)).toEqual(['care', 'treat']);
  });

  it('a doctor’s stop: `treat` and `care`', async () => {
    const world = await setup();
    await world.t.run(ctx => ctx.db.insert('customerWarnings', {
      customerId: world.customerId, text: 'Invented rule', sensitivity: 'care', source: { kind: 'manual' }, rule: 'hold', from: '2026-11-10', open: true, revision: 1, operationKey: 'w', by: 'x', at: NOON,
    }));
    const page = (client: Client) => client.query(api.visits.visit.open, { visit: world.visit });
    expect(await readers(world, '"held":true', page)).toEqual(['care', 'treat']);
  });

  it('whether health answers are kept: who fills in the form or works with health results', async () => {
    const world = await answered();
    for (const [access, kept] of [[['forms'], true], [['care'], null], [['treat'], null], [['care', 'healthSee'], true], [['treat', 'healthAdd'], true]] as [CustomerPermission[], boolean | null][]) {
      expect((await (await world.person(access)).query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' })).keepsHealth).toBe(kept);
    }
  });

  it('a form’s earlier answers: nobody who may read none of them learns there are any', async () => {
    const world = await answered();
    const saved = await world.answer(world.NO);
    const who = ['care', 'forms', 'healthSee'];
    expect(await readers(world, saved.answerId, client => client.query(api.visits.answers.last, { customerId: world.customerId, formKey: 'massageq' }).catch(error => { if (error.data.code === 'not_opened') return saved.answerId; throw error; }))).toEqual(who);
    expect(await readers(world, saved.answerId, client => client.query(api.visits.answers.compare, { customerId: world.customerId, formKey: 'massageq', limit: 3 }).catch(error => { if (error.data.code === 'not_opened') return saved.answerId; throw error; }))).toEqual(who);
  });

  it('a note on a visit that moved on is not listed for someone who may not read notes', async () => {
    const world = await setup();
    const args = await world.change();
    await world.owner.mutation(api.visits.care.saveNote, { ...args, text: 'Invented words', quick: [], base: 0 });
    await world.t.run(async ctx => {
      await ctx.db.patch((await ctx.db.query('visits').first())!._id, { startedAt: NOON });
      await ctx.db.patch(world.id, { serviceId: world.facial });
    });
    const visits = async (access: CustomerPermission[]) => (await (await world.person(access)).query(api.visits.care.history, { customerId: world.customerId, limit: 5 })).visits.length;
    expect([await visits(['care']), await visits(['treat'])]).toEqual([1, 0]);
  });
});

describe('a form in the hands of the guest it was handed to', () => {
  it('asks and names nothing once the visit is somebody else’s, and is the same person’s after a merge', async () => {
    const world = await setup();
    const other = await world.customer('Other Example');
    const form = (handedTo = world.customerId) => world.owner.query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq', handedTo });
    expect(await form()).toMatchObject({ customerId: world.customerId, canFill: true });
    for (const next of [other, null]) {
      await world.link(next);
      const refused = form();
      await expect(refused).rejects.toThrow('This visit is for somebody else now.');
      await expect(refused).rejects.not.toThrow('Other Example');
    }
    await world.link(world.customerId);
    world.later();
    await world.merge(world.customerId, other);
    expect(await form()).toMatchObject({ customerId: other, canFill: true });
    // The profile merged away was handed the device after the merge, by a page still open.
    expect(await form(other)).toMatchObject({ customerId: other });
  });
});

describe('until when somebody may see a customer', () => {
  const HOUR = 3_600_000, MIDNIGHT = NOON + 12 * HOUR;
  const until = async (client: Client, about: { customerId?: Id<'customers'>; visit?: string }) => {
    const answer = await client.query(api.visits.access.until, { ...about, ask: Date.now() });
    expect(answer.now).toBe(Date.now());
    return answer.until;
  };

  it('to the end of the resort day, and never for someone who may open any customer', async () => {
    const world = await setup(), near = await world.person(['treat']), all = await world.person(['treat', 'openAll'], 'all');
    for (const about of [{ customerId: world.customerId }, { visit: world.visit }]) {
      expect(await until(near, about)).toBe(MIDNIGHT);
      expect(await until(all, about)).toBeNull();
      expect(await until(world.owner, about)).toBeNull();
    }
    vi.setSystemTime(MIDNIGHT);
    for (const about of [{ customerId: world.customerId }, { visit: world.visit }]) {
      await expect(until(near, about)).rejects.toMatchObject({ data: { code: 'customer_unavailable' } });
      expect(await until(all, about)).toBeNull();
    }
  });

  it('a treatment still going on at midnight: 12 hours from its start, and no longer than it goes on', async () => {
    const world = await setup({ status: 'in_service', time: '23:00' }), near = await world.person(['treat']);
    const start = NOON + 11 * HOUR;
    vi.setSystemTime(MIDNIGHT + HOUR);
    for (const about of [{ customerId: world.customerId }, { visit: world.visit }]) expect(await until(near, about)).toBe(start + 12 * HOUR);
    vi.setSystemTime(start + 12 * HOUR - 1);
    expect((await open(world, near)).key).toBe(world.visit);
    vi.setSystemTime(start + 12 * HOUR);
    await expect(until(near, { customerId: world.customerId })).rejects.toMatchObject({ data: { code: 'customer_unavailable' } });
    vi.setSystemTime(MIDNIGHT + HOUR);
    await world.t.run(ctx => ctx.db.patch(world.id, { status: 'completed' }));
    await expect(until(near, { visit: world.visit })).rejects.toMatchObject({ data: { code: 'customer_unavailable' } });
  });

  it('the longest of their visits counts, also asked about the one that ends first', async () => {
    const world = await setup({ status: 'in_service', time: '23:00' }), near = await world.person(['treat']);
    await world.appointment({ customerId: world.customerId, date: '2026-11-11', time: '15:00' });
    vi.setSystemTime(MIDNIGHT + HOUR);
    for (const about of [{ customerId: world.customerId }, { visit: world.visit }]) expect(await until(near, about)).toBe(MIDNIGHT + 24 * HOUR);
  });

  it('a visit without a customer: as long as the visit itself', async () => {
    const world = await setup(), near = await world.person(['treat']);
    const alone = `a_${await world.appointment()}`;
    expect(await near.query(api.visits.access.until, { visit: alone, ask: 1 })).toEqual({ now: NOON, until: MIDNIGHT, customerId: null });
    vi.setSystemTime(MIDNIGHT);
    await expect(until(near, { visit: alone })).rejects.toMatchObject({ data: { code: 'customer_unavailable' } });
  });

  const open = (world: Awaited<ReturnType<typeof setup>>, client: Client) => world.open(world.visit, client);
});
