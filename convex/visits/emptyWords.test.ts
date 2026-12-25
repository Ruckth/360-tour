// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { NOON, visitWorld } from '../testing/customerVisit.test-support';

/** "No forms yet" is only for someone no form is closed to, and says nothing about the customer's forms. */

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it('says whether any kind of form is closed to the person, from the settings only', async () => {
  const world = await visitWorld(modules);
  const everyKind = async (client: Pick<typeof world.owner, 'query'>) => (await client.query(api.visits.visit.pastForms, { customerId: world.customerId })).everyKind;
  expect(await everyKind(world.owner)).toBe(true);
  const desk = await world.person('desk', ['openAll', 'book']);
  expect(await everyKind(desk)).toBe(false);
});

// So "No forms yet" can't stand in front of a hidden health form: the list never leaves one out for the health switch.
it('lists a health form, by name and date, with health records on or off', async () => {
  const world = await visitWorld(modules);
  await world.t.run(ctx => ctx.db.insert('visitFormAnswers', { customerId: world.customerId, formKey: 'massageq', version: 1, date: '2026-01-01', complete: true, answers: {}, language: 'en', operationKey: 'earlier', by: 'earlier@example.com', at: NOON - 86_400_000 }));
  for (const records of ['true', '']) {
    vi.stubEnv('HEALTH_RECORDS_ENABLED', records);
    const { forms } = await world.owner.query(api.visits.visit.pastForms, { customerId: world.customerId });
    expect(forms.map(form => [form.formKey, form.health])).toEqual([['massageq', true]]);
  }
});
