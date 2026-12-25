// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { MESSAGE_LANGUAGES } from '../shared/guestProfileOptions';
import { HEALTH_CONSENT_VERSION } from '../shared/healthConsent';
import { NOON, visitWorld } from '../testing/customerVisit.test-support';
import { consentShown } from './private/consentWords';

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it.each(MESSAGE_LANGUAGES)('%s: an agreement keeps the words the customer was shown', async language => {
  const world = await visitWorld(modules);
  const { customerId } = world;
  await world.appointment({ customerId });
  const agree = (operationKey: string) => world.owner.mutation(api.visits.health.consent, { customerId, state: 'agreed', wordingVersion: HEALTH_CONSENT_VERSION, language, how: 'said_in_person', seen: null, operationKey });
  const { consentId } = await agree('one');
  const words = consentShown(language);
  expect(words.title).not.toBe('');
  expect(words.paragraphs).toHaveLength(6);
  const row = () => world.t.run(ctx => ctx.db.get(consentId));
  expect((await row())?.shown).toEqual(words);
  expect((await world.owner.query(api.visits.health.status, { customerId })).consent).toMatchObject({ language, shown: words });
  // Agreeing again changes nothing, and taking it back adds a row without words.
  await agree('two');
  const { consentId: withdrawn } = await world.owner.mutation(api.visits.health.consent, { customerId, state: 'withdrawn', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'said_in_person', operationKey: 'three' });
  expect((await row())?.shown).toEqual(words);
  expect((await world.t.run(ctx => ctx.db.get(withdrawn)))?.shown).toBeUndefined();
});

it('an agreement from before the words were kept is shown without them', async () => {
  const world = await visitWorld(modules);
  const { customerId } = world;
  await world.appointment({ customerId });
  await world.t.run(ctx => ctx.db.insert('healthConsents', { customerId, state: 'agreed', wordingVersion: HEALTH_CONSENT_VERSION, language: 'th', how: 'signed', operationKey: 'old', by: 'x', at: NOON }));
  expect((await world.owner.query(api.visits.health.status, { customerId })).consent).toMatchObject({ shown: null });
});
