// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';

/** One pressure and one scent: what the booking's before-service questions are answered replaces what the body map says, and "Gentle only today" counts there too. */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const FIELD = { type: 'choice' as const, purpose: 'To prepare', subject: 'activity' as const, stage: 'beforeService' as const, audience: ['desk' as const], visibility: 'standard' as const, required: true };
type Pressure = 'gentle' | 'medium' | 'firm';

/** A massage of today that asks pressure, scent and where to meet before the service. */
async function booked(linked = true) {
  const world = await visitWorld(modules);
  const { owner, t } = world;
  const id = await world.appointment({ customerId: linked ? world.customerId : undefined, status: 'arrived' }), visit = `a_${id}`;
  await t.run(async ctx => {
    await ctx.db.patch(id, { intakeRevision: 'one' });
    await ctx.db.insert('appointmentIntakeAnswers', { appointmentId: id, subject: 'activity', revision: 1, bookingAnswers: {}, snapshot: { revision: 'one', fields: [
      { ...FIELD, key: 'pressure', label: 'Pressure', choices: ['Gentle', 'Medium', 'Firm', 'Discuss on arrival'] },
      { ...FIELD, key: 'scent', label: 'Scent', choices: ['Lemongrass', 'Coconut', 'Unscented'] },
      { ...FIELD, key: 'meeting', label: 'Meeting point', type: 'text' as const, required: false },
    ] } });
  });
  let operation = 0;
  const open = async () => (await owner.query(api.visits.visit.open, { visit })).visit!;
  const change = async () => { const view = await open(); return { visit, seen: { customerId: view.customerId, booking: view.booking, revision: view.revision }, operationKey: `op-${++operation}` }; };
  const map = async () => { const { map: now } = await owner.query(api.visits.care.current, { visit }); return now && [now.pressure, now.scent]; };
  const pick = async (pressure: Pressure | null, scent: string | null) => owner.mutation(api.visits.care.savePreferences, { ...await change(), pressure, scent });
  const details = async () => (await owner.query(api.services.intake.appointmentDetails, { appointmentId: id }))!;
  const calendar = async (answers: Record<string, string>) => {
    const { revision, appointmentRevision } = await details();
    return owner.mutation(api.services.intake.saveBeforeServiceAnswers, { appointmentId: id, expectedRevision: revision, ...(appointmentRevision === undefined ? {} : { expectedAppointmentRevision: appointmentRevision }), answers });
  };
  const start = async (answers: Record<string, string>) => {
    const view = await open();
    return owner.mutation(api.visits.visit.start, { ...await change(), expectedAppointmentRevision: view.appointmentRevision!, startWithout: ['massageq', 'massagec'], startAnyway: view.missingCount, beforeService: { expectedRevision: view.beforeService!.revision, answers } });
  };
  const gentle = () => t.run(ctx => ctx.db.insert('customerWarnings', {
    customerId: world.customerId, text: 'Private words', sensitivity: 'health', source: { kind: 'manual' }, rule: 'gentle', from: TODAY, open: true, operationKey: 'g', by: 'x', at: 1, revision: 1,
  }));
  const rows = (table: 'bodyMaps' | 'visits') => t.run(ctx => ctx.db.query(table).collect());
  const status = () => t.run(async ctx => (await ctx.db.get(id))!.status);
  return { ...world, id, visit, open, map, pick, details, calendar, start, gentle, rows, status };
}
type World = Awaited<ReturnType<typeof booked>>;
const ways = ['at the start', 'from the calendar'] as const;
const answer = (world: World, way: typeof ways[number], answers: Record<string, string>) => way === 'at the start' ? world.start(answers) : world.calendar(answers);

it.each(ways)('answered %s, they replace what the body map said', async way => {
  const world = await booked();
  await world.pick('firm', 'Lemongrass');
  await answer(world, way, { pressure: 'Gentle', scent: 'Coconut' });
  expect(await world.map()).toEqual(['gentle', 'Coconut']);
  expect(await world.rows('bodyMaps')).toHaveLength(1);
});

it.each(ways)('answered %s before any map, they are on the page too', async way => {
  const world = await booked();
  await answer(world, way, { pressure: 'Medium', scent: 'Coconut' });
  expect(await world.map()).toEqual(['medium', 'Coconut']);
});

it('a newer choice on the map stays when the same answers are sent again', async () => {
  const world = await booked();
  await world.calendar({ pressure: 'Medium', scent: 'Coconut' });
  await world.pick('gentle', 'Lemongrass');
  await world.calendar({ pressure: 'Medium', scent: 'Coconut', meeting: 'Lobby' });
  expect(await world.map()).toEqual(['gentle', 'Lemongrass']);
  // Only what was answered anew.
  await world.calendar({ pressure: 'Firm', scent: 'Coconut', meeting: 'Lobby' });
  expect(await world.map()).toEqual(['firm', 'Lemongrass']);
});

it('“Discuss on arrival” is no pressure and takes none away', async () => {
  const world = await booked();
  await world.pick('medium', null);
  await world.calendar({ pressure: 'Discuss on arrival', scent: 'Coconut' });
  expect(await world.map()).toEqual(['medium', 'Coconut']);
});

it('a page that still shows the choice from before saves nothing over it', async () => {
  const world = await booked();
  await world.pick('firm', null);
  const view = await world.open();
  await world.calendar({ pressure: 'Gentle', scent: 'Coconut' });
  await expect(world.owner.mutation(api.visits.care.savePreferences, { visit: world.visit, seen: { customerId: view.customerId, booking: view.booking, revision: view.revision }, operationKey: 'late-1', pressure: 'firm', scent: null })).rejects.toThrow();
  expect(await world.map()).toEqual(['gentle', 'Coconut']);
});

it('the map of a profile merged since is theirs as well', async () => {
  const world = await booked();
  await world.pick('firm', 'Lemongrass');
  const kept = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Kept Example', createdBy: 'test', createdAt: 1, updatedAt: 1 })) as Id<'customers'>;
  vi.setSystemTime(NOON + 1000);
  await world.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: world.customerId, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same person', idempotencyKey: 'merge-example-1' });
  await world.calendar({ pressure: 'Gentle', scent: 'Coconut' });
  expect(await world.map()).toEqual(['gentle', 'Coconut']);
  expect(await world.rows('bodyMaps')).toHaveLength(1);
});

it.each(ways)('“Gentle only today” refuses a firmer one %s, with no reason, and keeps nothing', async way => {
  const world = await booked();
  await world.gentle();
  for (const pressure of ['Medium', 'Firm']) {
    const refused = answer(world, way, { pressure, scent: 'Coconut' });
    await expect(refused).rejects.toThrow('Gentle only today.');
    await expect(refused).rejects.not.toThrow('Private words');
  }
  expect([await world.status(), (await world.details()).beforeServiceAnswers, await world.rows('bodyMaps')]).toEqual(['arrived', undefined, []]);
  await answer(world, way, { pressure: 'Gentle', scent: 'Coconut' });
  expect(await world.map()).toEqual(['gentle', 'Coconut']);
});

it('“Discuss on arrival” is no firmer one, and passes while the rule runs', async () => {
  const world = await booked();
  await world.gentle();
  await world.calendar({ pressure: 'Discuss on arrival', scent: 'Coconut' });
  expect(await world.map()).toEqual([null, 'Coconut']);
});

it('with the visit page off, and for a booking of nobody’s, only the booking keeps the answers', async () => {
  const world = await booked();
  await world.gentle();
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
  await world.calendar({ pressure: 'Firm', scent: 'Coconut' });
  expect((await world.details()).beforeServiceAnswers).toEqual({ pressure: 'Firm', scent: 'Coconut' });
  expect([...await world.rows('bodyMaps'), ...await world.rows('visits')]).toEqual([]);
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  const nobody = await booked(false);
  await nobody.calendar({ pressure: 'Firm', scent: 'Coconut' });
  expect([...await nobody.rows('bodyMaps'), ...await nobody.rows('visits')]).toEqual([]);
});

it('for a booking still linked to an erased customer, only the booking keeps the answers, and the next guest’s map is their own', async () => {
  const world = await booked();
  await world.t.run(ctx => ctx.db.patch(world.customerId, { erasedAt: 1, archivedAt: 1 }));
  await world.calendar({ pressure: 'Firm', scent: 'Coconut' });
  expect([...await world.rows('bodyMaps'), ...await world.rows('visits')]).toEqual([]);
  const next = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Next Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  await world.t.run(ctx => ctx.db.patch(world.id, { attendeeId: next }));
  await world.pick('gentle', 'Lemongrass');
  expect(await world.map()).toEqual(['gentle', 'Lemongrass']);
  expect(await world.rows('bodyMaps')).toEqual([expect.objectContaining({ customerId: next })]);
});
