// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { expect, it, vi } from 'vitest';
import { internal } from '../_generated/api';
import crons from '../crons';
import { NOON, visitWorld } from '../testing/customerVisit.test-support';
import { LINK_KEPT_MS } from './linkCleanup';

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

it('removes results links only once they ran out a month ago, and is scheduled with the other clean-ups', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  const world = await visitWorld(modules);
  const [old, recent] = await world.t.run(async ctx => {
    const by = { operationKey: 'link', by: 'x', at: NOON };
    const consentId = await ctx.db.insert('healthConsents', { customerId: world.customerId, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', ...by });
    const link = (expiresAt: number) => ctx.db.insert('resultLinks', { customerId: world.customerId, tokenHash: String(expiresAt), what: { resultIds: [] }, language: 'en', consentId, expiresAt, ...by });
    return [await link(NOON - LINK_KEPT_MS - 1), await link(NOON - 1000)];
  });
  expect(await world.t.mutation(internal.visits.linkCleanup.purgeExpired, {})).toBe(1);
  await world.t.run(async ctx => {
    expect(await ctx.db.get(old)).toBeNull();
    expect(await ctx.db.get(recent)).not.toBeNull();
  });
  const scheduled = Object.values(crons.crons).map(job => job.name);
  expect(scheduled).toEqual(expect.arrayContaining(['visits/fileCleanup:purgeBin', 'visits/fileCleanup:purgeUploads', 'visits/linkCleanup:purgeExpired', 'visits/erasureJob:resumeStale']));
  vi.useRealTimers();
});
