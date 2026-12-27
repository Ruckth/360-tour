// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VISIT_PEOPLE, type VisitGrant, type VisitPerson } from '../../tests/support/visit-people';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { countDb } from '../../tests/support/count-reads';
import { addDays } from '../shared/dates';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { seedTestBranch } from '../testing/staff.test-support';
import { finishSteps } from './private/visits';
import { open as openEndpoint } from './visit';

// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type World = Awaited<ReturnType<typeof visitWorld>>;

/** Someone with the fixture person's list and role, as giveVisitLists sets them. The owner is the world's owner. */
async function as(world: World, person: VisitPerson) {
  const grant: VisitGrant = VISIT_PEOPLE[person];
  if (person === 'owner') return world.owner;
  return world.person(person, grant.access ? [...grant.access] : undefined, { role: grant.role === 'manager' && !grant.access ? 'manager' : 'cashier' });
}
const open = (client: World['owner'], args: { visit?: string; customerId?: Id<'customers'> }) => client.query(api.visits.visit.open, args);

async function massageToday(world: World) {
  const id = await world.appointment({ customerId: world.customerId });
  await world.t.run(ctx => ctx.db.insert('customerWarnings', {
    customerId: world.customerId, text: 'Private words', sensitivity: 'care', source: { kind: 'manual' }, from: TODAY, open: true, revision: 1, operationKey: 'w', by: 'x', at: NOON,
  }));
  return { id, key: `a_${id}` };
}

const stepIds = (result: Awaited<ReturnType<typeof open>>) => result.visit!.steps.map(step => step.id);
const mine = (result: Awaited<ReturnType<typeof open>>) => result.visit!.steps.filter(step => step.mine).map(step => step.id);
const cards = (result: Awaited<ReturnType<typeof open>>) => result.visit!.cards.map(card => card.id);

describe('what each person of the fixture gets', () => {
  const expected: Record<Exclude<VisitPerson, 'manager' | 'cashier'>, { steps: string[]; mine: string[]; cards: string[]; warnings: number | null; names: boolean }> = {
    owner: { steps: ['arrive', 'body', 'run', 'note', 'pay'], mine: ['arrive', 'body', 'run', 'note', 'pay'], cards: ['body', 'hist', 'cross', 'prefs', 'pack', 'files'], warnings: 1, names: true },
    nurse: { steps: ['arrive', 'body', 'run', 'note'], mine: ['arrive', 'note'], cards: ['hist', 'cross', 'pack', 'files'], warnings: 1, names: true },
    doctor: { steps: ['arrive', 'body', 'run', 'note'], mine: ['note'], cards: ['hist', 'cross', 'pack', 'files'], warnings: 1, names: false },
    therapist: { steps: ['arrive', 'body', 'run', 'note'], mine: ['body', 'run', 'note'], cards: ['body', 'hist', 'cross', 'prefs', 'pack', 'files'], warnings: 1, names: true },
    frontdesk: { steps: ['arrive', 'body', 'run', 'note', 'pay'], mine: ['arrive', 'note', 'pay'], cards: ['pack', 'files'], warnings: null, names: true },
  };

  it.each(Object.keys(expected) as (keyof typeof expected)[])('%s', async person => {
    const world = await visitWorld(modules);
    const { key } = await massageToday(world);
    const result = await open(await as(world, person), { visit: key });
    const want = expected[person];
    expect(stepIds(result)).toEqual(want.steps);
    expect(mine(result)).toEqual(want.mine);
    expect(cards(result)).toEqual(want.cards);
    expect(result.warnings).toBe(want.warnings);
    expect(result.customer).toEqual({ id: world.customerId, name: 'Example Customer', canContact: true, sessionsLeft: null, notes: null });
    expect(result.visit).toMatchObject({ key, today: true, activityKey: 'massage', status: 'booked', revision: 0, appointmentRevision: 0, unlinked: false, held: false, missingCount: 2, missingBlocks: false });
    expect(result.visit!.missing.map(form => form.name)).toEqual(want.names ? ['Before massage', 'Massage consent'] : []);
    // The short unsigned one is asked on the step, by someone who may fill it in; the consent opens as a form.
    expect(result.visit!.ask).toBe(want.names ? 'massageq' : null);
    // Nobody's contact details, and no staff email.
    expect(JSON.stringify(result)).not.toMatch(/081 000|customer@example|@example/);
  });

  // No list: today's rules, so the new page stays closed.
  it.each(['manager', 'cashier'] as const)('%s without a list', async person => {
    const world = await visitWorld(modules);
    const { key } = await massageToday(world);
    const client = await as(world, person);
    await expect(open(client, { visit: key })).rejects.toThrow('Not authorized');
  });
});

it('sends the profile notes with `care` only', async () => {
  const world = await visitWorld(modules);
  const { key } = await massageToday(world);
  await world.t.run(ctx => ctx.db.patch(world.customerId, { notes: 'Prefers a quiet room' }));
  expect((await open(await as(world, 'therapist'), { visit: key })).customer!.notes).toBe('Prefers a quiet room');
  expect((await open(await as(world, 'frontdesk'), { visit: key })).customer!.notes).toBeNull();
});

it('opens a visit without a linked customer, before anything is saved', async () => {
  const world = await visitWorld(modules);
  const key = `a_${await world.appointment()}`;
  const result = await open(world.owner, { visit: key });
  expect(result).toMatchObject({ customer: null, warnings: null, visits: [{ key, activityKey: 'massage' }], visit: { key, customerId: null, unlinked: true, revision: 0, missingCount: 2 } });
  expect(await world.t.run(ctx => ctx.db.query('visits').take(1))).toEqual([]);
});

it('counts and words the header\'s warnings by one rule: in effect today, strictest first', async () => {
  const world = await visitWorld(modules);
  const { key } = await massageToday(world);
  const warn = (text: string, more: { from?: string; until?: string; rule?: 'hold' | 'gentle' }) => world.t.run(ctx => ctx.db.insert('customerWarnings', {
    customerId: world.customerId, text, sensitivity: 'care', source: { kind: 'manual' }, from: TODAY, open: true, revision: 1, operationKey: text, by: 'x', at: NOON, ...more,
  }));
  await warn('Allergic to nut oil', {});
  await warn('Over', { from: '2026-01-01', until: '2026-01-02' });
  await warn('Later', { from: '2027-03-01' });
  await warn('Ask the doctor first', { rule: 'hold' });
  expect((await open(world.owner, { visit: key })).warnings).toBe(3);
  const shown = await world.owner.query(api.visits.warnings.list, { customerId: world.customerId, today: true });
  expect(shown.warnings.map(item => item.text)).toEqual(['Ask the doctor first', 'Allergic to nut oil', 'Private words']);
  // Without it, every open one stays listed, to close.
  expect((await world.owner.query(api.visits.warnings.list, { customerId: world.customerId })).warnings).toHaveLength(5);
});

it('keeps a visit still in service after midnight as today\'s, with its steps', async () => {
  const world = await visitWorld(modules);
  const key = `a_${await world.appointment({ customerId: world.customerId, time: '23:00', status: 'in_service' })}`;
  vi.setSystemTime(NOON + 12.5 * 3_600_000);
  expect((await open(world.owner, { customerId: world.customerId, visit: key })).visit).toMatchObject({ key, date: TODAY, today: true });
});

it('sends someone without `care` only today\'s visits, with no earlier name or date', async () => {
  const world = await visitWorld(modules);
  await massageToday(world);
  const past = await world.appointment({ customerId: world.customerId, serviceId: world.check, date: '2026-10-01', status: 'completed' });
  const desk = await world.person('desk', ['book']);
  const result = await open(desk, { customerId: world.customerId, visit: `a_${past}` });
  expect(result.visits.every(item => item.today)).toBe(true);
  expect(JSON.stringify(result)).not.toContain('2026-10-01');
  expect((await open(world.owner, { customerId: world.customerId, visit: `a_${past}` })).visit).toMatchObject({ date: '2026-10-01' });
});

/** The car from the airport: an appointment of the stay, by its service's name. */
async function ride(world: World, bookingId: Id<'bookings'>, more: { status?: 'booked' | 'cancelled' } = {}) {
  const serviceId = await world.t.run(async ctx => ctx.db.insert('services', { ...(await ctx.db.get(world.massage))!, _id: undefined, _creationTime: undefined, name: 'Airport transfer', slug: 'airport-transfer' } as never));
  const id = await world.appointment({ customerId: world.customerId, serviceId: serviceId as Id<'services'>, time: '12:00', ...more });
  await world.t.run(ctx => ctx.db.patch(id, { bookingId }));
  return id;
}

it('has an airport car step only with a ride booked, and opens a guest to check in on the stay', async () => {
  const world = await visitWorld(modules);
  const booking = await world.stay(TODAY, addDays(TODAY, 2), { customerId: world.customerId });
  const key = `b_${booking}_${TODAY}`;
  const steps = async () => stepIds(await open(world.owner, { visit: key }));
  await ride(world, booking, { status: 'cancelled' });
  expect(await steps()).toEqual(['register', 'bal', 'key', 'note']);
  const car = await ride(world, booking);
  expect(await steps()).toEqual(['car', 'register', 'bal', 'key', 'note']);
  expect((await open(world.owner, { customerId: world.customerId })).visit!.key).toBe(key);
  // Checked in, the ride is today's work again; a massage under way comes first either way.
  await world.t.run(ctx => ctx.db.patch(booking, { stayStatus: 'checked_in' }));
  expect((await open(world.owner, { customerId: world.customerId })).visit!.key).toBe(`a_${car}`);
  const running = await world.appointment({ customerId: world.customerId, status: 'in_service' });
  await world.t.run(ctx => ctx.db.patch(booking, { stayStatus: undefined }));
  expect((await open(world.owner, { customerId: world.customerId })).visit!.key).toBe(`a_${running}`);
});

it('opens a day of a stay, with the register and the balance', async () => {
  const world = await visitWorld(modules);
  const booking = await world.stay(TODAY, addDays(TODAY, 2), { customerId: world.customerId });
  const key = `b_${booking}_${TODAY}`;
  const result = await open(world.owner, { customerId: world.customerId });
  expect(result.visit).toMatchObject({ key, activityKey: 'stay', what: 'Stay, 1 night', place: 'Villa', start: null, appointmentId: null, bookingId: booking, status: 'booked', appointmentRevision: null, missingCount: 0 });
  expect(result.visit!.steps.map(({ id, state }) => [id, state])).toEqual([['register', 'done'], ['bal', 'open'], ['key', 'open'], ['note', 'open']]);
  await world.t.run(ctx => ctx.db.patch(booking, { stayStatus: 'checked_in' }));
  const after = await open(world.owner, { visit: key });
  expect(after.visit).toMatchObject({ status: 'arrived', currentStepId: 'bal' });
  expect(after.visit!.steps.find(step => step.id === 'key')!.state).toBe('done');
});

it('still opens a cancelled visit by its address, but not from the list', async () => {
  const world = await visitWorld(modules);
  const key = `a_${await world.appointment({ customerId: world.customerId, status: 'cancelled' })}`;
  const result = await open(world.owner, { visit: key });
  expect(result.visits).toEqual([]);
  expect(result.visit).toMatchObject({ status: 'cancelled', currentStepId: null, missingCount: 0 });
});

it('lists two activities and two visits of one activity today, the one in service first', async () => {
  const world = await visitWorld(modules);
  const early = await world.appointment({ customerId: world.customerId, time: '09:00', status: 'completed' });
  const later = await world.appointment({ customerId: world.customerId, time: '15:00' });
  const check = await world.appointment({ customerId: world.customerId, time: '16:00', serviceId: world.check, status: 'in_service' });
  // An older massage adds nothing: the activity already has today's.
  await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -10), status: 'completed' });
  const result = await open(world.owner, { customerId: world.customerId });
  expect(result.visits.map(item => item.key)).toEqual([`a_${check}`, `a_${later}`, `a_${early}`]);
  expect(result.visit!.key).toBe(`a_${check}`);
  expect((await open(world.owner, { customerId: world.customerId, visit: `a_${later}` })).visit!.key).toBe(`a_${later}`);
  expect((await open(world.owner, { visit: `a_${early}` })).visits).toHaveLength(3);
});

it('follows Settings for an earlier visit: today, the last year, always', async () => {
  const world = await visitWorld(modules);
  await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -400), status: 'completed' });
  await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -20), serviceId: world.check, status: 'completed' });
  await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -10), serviceId: world.facial, status: 'completed' });
  // Massage and health reach back a year, General only today.
  expect((await open(world.owner, { customerId: world.customerId })).visits.map(item => item.activityKey)).toEqual(['health']);
});

it('keeps another visit out of a customer page', async () => {
  const world = await visitWorld(modules);
  const { key } = await massageToday(world);
  const other = `a_${await world.appointment()}`;
  expect((await open(world.owner, { customerId: world.customerId, visit: other })).visit!.key).toBe(key);
});

it('refuses another branch, a customer who isn\'t here today, no argument, and everyone while off', async () => {
  const world = await visitWorld(modules);
  const { key } = await massageToday(world);
  const elsewhere = await world.t.run(ctx => seedTestBranch(ctx, 'elsewhere'));
  const away = await world.person('away', ['care'], { branchIds: [elsewhere] });
  await expect(open(away, { visit: key })).rejects.toThrow('isn\'t open to you');
  const tomorrow = await world.appointment({ date: addDays(TODAY, 1) });
  await expect(open(await as(world, 'therapist'), { visit: `a_${tomorrow}` })).rejects.toThrow('isn\'t open to you');
  await expect(open(world.owner, {})).rejects.toThrow('Open a visit');
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
  await expect(open(world.owner, { visit: key })).rejects.toThrow('switched off');
});

it('names who did a step, and who started without which forms', async () => {
  const world = await visitWorld(modules);
  const { id, key } = await massageToday(world);
  await world.t.run(async ctx => {
    await ctx.db.patch(id, { status: 'in_service' });
    await ctx.db.insert('visits', {
      appointmentId: id, serviceId: world.massage, date: TODAY, customerId: world.customerId, activityKey: 'massage', activityRevision: 0, forms: [],
      steps: [{ id: 'body', state: 'done', by: 'owner@example.com', at: NOON }], startedWithout: { missing: ['massagec'], by: 'owner@example.com', at: NOON },
      startedAt: NOON, revision: 2, createdAt: NOON, createdBy: 'x', updatedAt: NOON,
    });
  });
  const result = await open(world.owner, { visit: key });
  expect(result.visit).toMatchObject({ status: 'in_service', currentStepId: 'run', revision: 2, missingCount: 0, startedWithout: { missing: ['Massage consent'], count: 1, at: NOON } });
  expect(result.visit!.steps.find(step => step.id === 'body')).toMatchObject({ state: 'done', at: NOON });
  expect(result.visit!.steps.find(step => step.id === 'run')).toMatchObject({ state: 'running', by: null });
  const doctor = await open(await as(world, 'doctor'), { visit: key });
  expect(doctor.visit!.startedWithout).toMatchObject({ missing: [], count: 1 });
});

it('reads no more for a customer with a long history', async () => {
  const world = await visitWorld(modules);
  const { key } = await massageToday(world);
  const identity = { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' };
  const reads = () => world.t.run(async ctx => {
    const { db, stats } = countDb(ctx.db);
    const handler = (openEndpoint as unknown as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> })._handler;
    await handler({ ...ctx, db, auth: { getUserIdentity: async () => identity } }, { visit: key });
    return stats.documents;
  });
  for (let day = 1; day <= 70; day++) await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -day), status: 'completed' });
  const some = await reads();
  for (let day = 71; day <= 200; day++) await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -day), status: 'completed' });
  expect(await reads()).toBeLessThanOrEqual(some);
});

it('finishSteps marks the matching steps of the activity and keeps the others', async () => {
  const world = await visitWorld(modules);
  await world.t.run(async ctx => {
    const id = await ctx.db.insert('visits', {
      date: TODAY, activityKey: 'health', activityRevision: 0, forms: [], revision: 1, createdAt: NOON, createdBy: 'x', updatedAt: NOON,
      steps: [{ id: 'questions', state: 'skipped', by: 'a', at: 1 }, { id: 'vitals', state: 'skipped', by: 'a', at: 1 }],
    });
    const visit = (await ctx.db.get(id))!;
    expect(await finishSteps(ctx, visit, step => step.formKey === 'vitals' || step.formKey === 'bodyscan', 'b')).toEqual([
      { id: 'questions', state: 'skipped', by: 'a', at: 1 }, { id: 'vitals', state: 'done', by: 'b', at: NOON }, { id: 'scan', state: 'done', by: 'b', at: NOON },
    ]);
    expect(await finishSteps(ctx, visit, step => step.kind === 'note', 'b')).toBe(visit.steps);
  });
});
