// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id, TableNames } from '../_generated/dataModel';
import { insertRow } from '../../tests/support/schema-rows';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { healthConsent } from './private/gate';
import { liveLinks } from './private/health';
import { heldRecords } from './private/held';

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const world = await visitWorld(modules);
  const manager = await world.person('manager', undefined, { role: 'manager' });
  const customer = (name: string) => world.t.run(ctx => ctx.db.insert('customers', { name, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  const insert = <T extends TableNames>(table: T, set: Record<string, unknown>) => world.t.run(ctx => insertRow(ctx, table, set));
  const merge = (client: typeof manager, sourceId: Id<'customers'>, destinationId: Id<'customers'>, key = `merge-${sourceId}`) =>
    client.mutation(api.pos.customers.mergeCustomers, { sourceId, destinationId, sourceRevision: 0, destinationRevision: 0, reason: 'Same person', idempotencyKey: key.slice(0, 90) });
  const link = (customerId: Id<'customers'>) => world.t.run(async ctx => {
    const consentId = await ctx.db.insert('healthConsents', { customerId, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', operationKey: 'c', by: 'x', at: NOON });
    return ctx.db.insert('resultLinks', { customerId, tokenHash: `t${customerId}`, what: { resultIds: [] }, language: 'en', consentId, expiresAt: NOON + 1000, operationKey: 'l', by: 'x', at: NOON });
  });
  return { ...world, manager, customer, insert, merge, link };
}

/** One row of every kind that makes a profile the owner's to merge. */
const HELD: [TableNames, Record<string, unknown>][] = [
  ['visits', { date: TODAY }], ['visitFormAnswers', {}], ['customerWarnings', {}], ['bodyMaps', {}], ['careNotes', {}], ['customerFiles', {}], ['healthConsents', {}],
  ['healthResults', {}], ['healthReviews', {}], ['healthGoals', {}], ['resultLinks', {}], ['taxDocuments', {}], ['customerCompanies', {}], ['setAsideIntakeAnswers', {}],
];

describe('merging two customers', () => {
  it.each(HELD)('takes the owner when either side has a row in %s', async (table, set) => {
    const world = await setup();
    for (const side of ['source', 'destination'] as const) {
      const [source, destination] = [await world.customer('One Example'), await world.customer('Two Example')];
      await world.insert(table, { customerId: side === 'source' ? source : destination, ...set });
      await expect(world.merge(world.manager, source, destination)).rejects.toThrow(/owner|Not authorized/i);
      await expect(world.t.run(ctx => ctx.db.get(source))).resolves.not.toHaveProperty('mergedInto');
      await expect(world.merge(world.owner, source, destination)).resolves.toMatchObject({ replayed: false });
    }
  });

  it('stays as before for two profiles without any: a manager may, also with the switches off', async () => {
    const world = await setup();
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    const [source, destination] = [await world.customer('One Example'), await world.customer('Two Example')];
    await expect(world.merge(world.manager, source, destination)).resolves.toMatchObject({ replayed: false });
  });

  it('refuses, before the first write, to put together more profiles than can be read', async () => {
    const world = await setup();
    const [source, destination] = [await world.customer('One Example'), await world.customer('Two Example')];
    const aliases = (into: Id<'customers'>, count: number) => world.t.run(async ctx => {
      for (let i = 0; i < count; i++) await ctx.db.insert('customers', { name: 'Old Example', createdBy: 'test', createdAt: 1, updatedAt: 1, archivedAt: 1, mergedInto: into, mergedAt: 1 });
    });
    // 50 with the source and 51 with the kept one: each readable, together one too many.
    await aliases(source, 49);
    await aliases(destination, 50);
    const link = await world.link(destination);
    await expect(world.merge(world.owner, source, destination)).rejects.toThrow('These profiles are too many to merge. Ask support.');
    await world.t.run(async ctx => {
      expect(await ctx.db.get(source)).not.toHaveProperty('mergedInto');
      expect((await ctx.db.get(link))!.revokedAt).toBeUndefined();
      expect(await ctx.db.query('customerMergeJobs').collect()).toEqual([]);
    });
    // One fewer fits.
    await world.t.run(async ctx => { const [old] = await ctx.db.query('customers').withIndex('by_mergedInto', q => q.eq('mergedInto', source)).take(1); await ctx.db.delete(old._id); });
    await expect(world.merge(world.owner, source, destination)).resolves.toMatchObject({ replayed: false });
  });

  it('counts a profile merged earlier into either side', async () => {
    const world = await setup();
    const [alias, source, destination] = [await world.customer('Old Example'), await world.customer('One Example'), await world.customer('Two Example')];
    await world.t.run(ctx => ctx.db.patch(alias, { mergedInto: source, mergedAt: 1 }));
    await world.insert('careNotes', { customerId: alias });
    await expect(world.merge(world.manager, source, destination)).rejects.toThrow(/owner|Not authorized/i);
  });

  it('stops the results links of both sides, and a retry leaves later links alone', async () => {
    const world = await setup();
    const [source, destination] = [await world.customer('One Example'), await world.customer('Two Example')];
    const links = [await world.link(source), await world.link(destination)];
    await world.merge(world.owner, source, destination, 'merge-attempt-1');
    await world.t.run(async ctx => { for (const id of links) expect((await ctx.db.get(id))!.revokedAt).toBe(NOON); });
    const later = await world.link(destination);
    await world.merge(world.owner, source, destination, 'merge-attempt-1');
    expect(await world.t.run(ctx => liveLinks(ctx, [source, destination]))).toMatchObject([{ _id: later }]);
  });

  it('lets a withdrawal on either side count until the customer is asked again', async () => {
    const world = await setup();
    const [source, destination] = [await world.customer('One Example'), await world.customer('Two Example')];
    const consent = (customerId: Id<'customers'>, state: 'agreed' | 'withdrawn', at: number) => world.insert('healthConsents', { customerId, state, at });
    const standing = () => world.t.run(ctx => healthConsent(ctx, [destination, source]));
    // The withdrawal is older than the other side's agreement, and still counts.
    await consent(source, 'withdrawn', NOON - 2000);
    await consent(destination, 'agreed', NOON - 1000);
    await world.merge(world.owner, source, destination);
    expect(await standing()).toBeNull();
    await consent(destination, 'agreed', NOON + 1000);
    expect(await standing()).not.toBeNull();
  });

  it('refuses an erased customer', async () => {
    const world = await setup();
    const [source, destination] = [await world.customer('One Example'), await world.customer('Two Example')];
    for (const mark of [{ erasingAt: NOON }, { erasedAt: NOON }]) {
      await world.t.run(ctx => ctx.db.patch(destination, mark));
      await expect(world.merge(world.owner, source, destination)).rejects.toThrow('can’t be merged');
      await world.t.run(ctx => ctx.db.patch(destination, { erasingAt: undefined, erasedAt: undefined }));
    }
  });
});

describe('records after many merges', () => {
  it('are read together over eleven merged profiles, from any of their ids, without moving', async () => {
    const world = await setup();
    const kept = world.customerId;
    await world.appointment({ customerId: kept });
    const aliases: Id<'customers'>[] = [];
    for (let index = 0; index < 11; index++) {
      const alias = await world.customer(`Alias ${index}`);
      // A chain, as merges of merged profiles make.
      await world.t.run(ctx => ctx.db.patch(alias, { mergedInto: index < 5 ? kept : aliases[index - 5], mergedAt: 1, archivedAt: 1 }));
      aliases.push(alias);
      for (const [table, set] of HELD) await world.insert(table, { customerId: alias, ...set, ...(table === 'careNotes' || table === 'bodyMaps' ? { date: TODAY, text: `note ${index}` } : {}), ...(table === 'customerWarnings' ? { open: true, sensitivity: 'care', from: TODAY, text: `warning ${index}`, at: NOON } : {}) });
    }
    const held = await world.t.run(ctx => heldRecords(ctx, [kept, ...aliases]));
    for (const row of held.filter(row => row.category !== 'openings' && row.category !== 'notes')) expect(row.count, row.category).toBeGreaterThanOrEqual(11);
    expect(held).toContainEqual({ category: 'notes', more: false });
    for (const customerId of [kept, aliases[10]]) {
      const warnings = JSON.stringify(await world.owner.query(api.visits.warnings.list, { customerId }));
      for (let index = 0; index < 11; index++) expect(warnings).toContain(`warning ${index}`);
      await world.owner.mutation(api.visits.files.open, { customerId });
      const files = await world.owner.query(api.visits.files.list, { customerId, bin: false, order: 'newest' as const, paginationOpts: { numItems: 50, cursor: null } });
      expect(files.page).toHaveLength(11);
    }
    // Nothing moved: each row still names the profile it was written with.
    const owners = await world.t.run(async ctx => (await ctx.db.query('careNotes').collect()).map(row => row.customerId));
    expect(owners.sort()).toEqual([...aliases].sort());
  });
});
