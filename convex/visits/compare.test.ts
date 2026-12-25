// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';

/** visits/answers:compare, what the Compare screen reads: who may, over which profiles, how much. */

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));
type World = Awaited<ReturnType<typeof visitWorld>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

let keys = 0;
const stored = (world: World, more: { customerId?: World['customerId']; at?: number } = {}) => world.t.run(ctx => ctx.db.insert('visitFormAnswers', {
  customerId: more.customerId ?? world.customerId, formKey: 'massageq', version: 1, date: TODAY, complete: true,
  answers: { pressure: 'Firm', scent: 'Coconut', new: false, care: false }, language: 'en', operationKey: `c${++keys}`, by: 'x@example.com', at: more.at ?? ++keys,
}));
const consent = (world: World, state: 'agreed' | 'withdrawn', at: number) => world.t.run(ctx => ctx.db.insert('healthConsents', {
  customerId: world.customerId, state, wordingVersion: '1', language: 'en', how: 'signed', operationKey: `k${at}`, by: 'x', at,
}));
async function setup() {
  const world = await visitWorld(modules);
  await world.appointment({ customerId: world.customerId });
  await stored(world);
  return world;
}
const args = (world: World, limit = 10) => ({ customerId: world.customerId, formKey: 'massageq', limit });
const read = async (client: Pick<World['owner'], 'query' | 'mutation'>, world: World, limit?: number) => {
  await client.mutation(api.visits.health.open, { customerId: world.customerId });
  return client.query(api.visits.answers.compare, args(world, limit));
};

describe('answers:compare', () => {
  it('refuses without any switch, without the customer and while the page is off', async () => {
    const world = await setup();
    await expect((await world.person('none', [])).query(api.visits.answers.compare, args(world))).rejects.toThrow('Not authorized');
    const away = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', createdBy: 'x', createdAt: 1, updatedAt: 1 }));
    await expect((await world.person('forms', ['forms'])).query(api.visits.answers.compare, { ...args(world), customerId: away })).rejects.toThrow('isn\'t open to you');
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expect(world.owner.query(api.visits.answers.compare, args(world))).rejects.toThrow('switched off');
  });

  it('reads a merged customer as one, newest first, and never more than asked', async () => {
    const world = await setup();
    const alias = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Alias', createdBy: 'x', createdAt: 1, updatedAt: 1, mergedInto: world.customerId }));
    for (let i = 0; i < 4; i++) await stored(world, { customerId: alias, at: 1000 + i });
    const some = await read(world.owner, world, 3);
    expect(some.answers.map(answer => answer.at)).toEqual([1003, 1002, 1001]);
    expect(some.more).toBe(true);
    expect((await read(world.owner, world, 1000)).answers).toHaveLength(5);
  });

  it('sends health answers only while the customer agrees', async () => {
    const world = await setup();
    await consent(world, 'agreed', NOON - 2000);
    const before = (await read(world.owner, world)).answers[0];
    expect(before.answers).toMatchObject({ pressure: 'Firm', new: false, care: false });
    await consent(world, 'withdrawn', NOON - 1000);
    const after = (await read(world.owner, world)).answers[0];
    expect(Object.keys(after.answers).sort()).toEqual(['pressure', 'scent']);
    expect(after.hidden.sort()).toEqual(['care', 'new']);
    expect(JSON.stringify(after.answers)).not.toContain('false');
  });
});

it('answers:last reads the newest over merged profiles, or the one asked for when it is this customer’s and this form’s', async () => {
  const world = await setup();
  const [alias, stranger] = await world.t.run(async ctx => Promise.all([{ name: 'Alias', mergedInto: world.customerId }, { name: 'Other Example' }]
    .map(row => ctx.db.insert('customers', { ...row, createdBy: 'x', createdAt: 1, updatedAt: 1 }))));
  const older = await stored(world, { customerId: alias, at: 500 }), newest = await stored(world, { customerId: alias, at: 1000 }), foreign = await stored(world, { customerId: stranger, at: 2000 });
  await world.owner.mutation(api.visits.health.open, { customerId: world.customerId });
  const last = async (answerId?: typeof older, formKey = 'massageq') => (await world.owner.query(api.visits.answers.last, { customerId: world.customerId, formKey, answerId }))?.id ?? null;
  expect(await last()).toBe(newest);
  expect(await last(older)).toBe(older);
  expect(await last(foreign)).toBeNull();
  expect(await last(older, 'massagec')).toBeNull();
  await world.t.run(ctx => ctx.db.delete(older));
  expect(await last(older)).toBeNull();
});
