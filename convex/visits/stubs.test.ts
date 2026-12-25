// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { makeFunctionReference } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { CustomerRequirement } from '../auth/model';
import { CUSTOMER_PERMISSIONS } from '../shared/customerPermissions';
import { addDays } from '../shared/dates';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';

/**
 * The endpoints of the customer visit page: which switch and permission each one needs, and that each
 * checks the customer or visit it is given. A part that builds an endpoint only adds its name to
 * BUILT; the access tests keep covering it.
 */
// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));
const files = import.meta.glob<Record<string, { isQuery?: true; exportArgs?: () => string }>>([
  './*.ts', '../pos/taxDocuments.ts', '../pos/customerCompanies.ts', '../pos/customerMoney.ts', '!./*.test.ts', '!./fileTransfer.ts', '!./fileCleanup.ts', '!./erasureJob.ts', '!./linkCleanup.ts', '!./erasure.ts', '!./model.ts', '!./tables.ts', '!./validators.ts',
  // The customer's own results page: public by secret link, not an endpoint of the staff page (resultPage.test.ts).
  '!./resultPage.ts',
], { eager: true });
const endpoints = new Map<string, { isQuery?: true; exportArgs?: () => string }>(Object.entries(files).flatMap(([path, file]) => Object.entries(file)
  .filter(([, value]) => typeof value?.exportArgs === 'function')
  .map(([name, value]) => [`${path.replace(/^\.\.\//, '').replace(/^\.\//, 'visits/').slice(0, -3)}:${name}`, value] as const)));

/** `manageTeam`: the owner, who sets the lists. */
/** `closed`: what it does for someone the customer isn't open to, where it doesn't refuse. */
type Policy = { need: CustomerRequirement | 'manageTeam'; feature?: 'health' | 'tax'; closed?: null | false };
const POLICY: Record<string, Policy> = {
  // Links into the page: no link, not an error. `erased` is no for a record that isn't open to them.
  'visits/pageLink:target': { need: 'any', closed: null }, 'visits/pageLink:erased': { need: 'any', closed: false },
  'visits/access:until': { need: 'any' }, 'visits/access:people': { need: 'manageTeam' }, 'visits/access:setPerson': { need: 'manageTeam' }, 'visits/access:invite': { need: 'manageTeam' }, 'visits/access:seeAs': { need: 'manageTeam' }, 'visits/access:seeAsPage': { need: 'manageTeam' },
  'visits/activities:list': { need: 'any' }, 'visits/activities:save': { need: 'setup' }, 'visits/activities:archive': { need: 'setup' },
  'visits/activities:options': { need: 'setup' }, 'visits/answers:prepare': { need: 'any' },
  'visits/forms:list': { need: 'any' }, 'visits/forms:save': { need: 'setup' }, 'visits/forms:archive': { need: 'setup' },
  'visits/answers:save': { need: 'any' }, 'visits/answers:last': { need: 'any' }, 'visits/answers:compare': { need: 'any' },
  'visits/files:list': { need: 'any' }, 'visits/files:open': { need: 'photoSee' }, 'visits/files:beginUpload': { need: 'any' }, 'visits/files:remove': { need: 'del' }, 'visits/files:restore': { need: 'del' },
  'visits/files:mark': { need: 'any' }, 'visits/files:correct': { need: 'any' }, 'visits/files:moveTargets': { need: 'openAll' }, 'visits/files:openedBy': { need: 'setup' },
  'visits/health:saveResult': { need: 'healthAdd', feature: 'health' }, 'visits/health:open': { need: 'healthSee', feature: 'health' }, 'visits/health:results': { need: 'healthSee', feature: 'health' },
  'visits/health:saveReview': { need: 'healthAdd', feature: 'health' }, 'visits/health:setGoal': { need: 'healthAdd', feature: 'health' },
  'visits/health:share': { need: 'healthAdd', feature: 'health' },
  // Whether records may be kept, without any number: healthSee or healthAdd (checked in the handler).
  'visits/health:status': { need: 'any' },
  // Withdrawing consent and stopping a link work with health records off.
  'visits/health:consent': { need: 'healthAdd' }, 'visits/health:stopShare': { need: 'healthAdd' },
  'visits/warnings:list': { need: 'care' }, 'visits/warnings:rules': { need: 'treat' }, 'visits/warnings:open': { need: 'note' }, 'visits/warnings:close': { need: 'any' },
  'visits/health:standing': { need: 'any' },
  'visits/visit:open': { need: 'any' }, 'visits/visit:pastForms': { need: 'any' }, 'visits/visit:pastBookings': { need: 'any' }, 'visits/visit:arrive': { need: 'book' }, 'visits/visit:start': { need: 'treat' }, 'visits/visit:finish': { need: 'treat' }, 'visits/visit:confirmRead': { need: 'treat' },
  'visits/visit:completeStep': { need: 'any' }, 'visits/visit:skipStep': { need: 'any' }, 'visits/visit:undoStep': { need: 'any' },
  'visits/care:saveMap': { need: 'treat' }, 'visits/care:savePreferences': { need: 'treat' }, 'visits/care:saveNote': { need: 'note' }, 'visits/care:history': { need: 'any' },
  'visits/care:current': { need: 'any' }, 'visits/care:packages': { need: 'any' },
  'visits/stay:handKey': { need: 'book' }, 'visits/stay:details': { need: 'any' }, 'visits/stay:registrationState': { need: 'any' }, 'visits/stay:balance': { need: 'money' },
  'visits/day:list': { need: 'any' }, 'visits/day:next': { need: 'any' }, 'visits/day:contact': { need: 'book' }, 'visits/day:updateContact': { need: 'book' }, 'visits/day:moveNext': { need: 'book' }, 'visits/day:cancelNext': { need: 'book' }, 'visits/day:freeTimes': { need: 'book' },
  'visits/day:bookNext': { need: 'book' }, 'visits/day:linkCustomer': { need: 'book' }, 'visits/day:createCustomer': { need: 'book' }, 'visits/day:bookOptions': { need: 'book' }, 'visits/day:stopSharing': { need: 'healthAdd' },
  
  'pos/taxDocuments:list': { need: 'money' }, 'pos/taxDocuments:printed': { need: 'money' }, 'pos/taxDocuments:sendLink': { need: 'money' }, 'pos/taxDocuments:stopLink': { need: 'money' },
  'pos/taxDocuments:issue': { need: 'money', feature: 'tax' }, 'pos/taxDocuments:cancel': { need: 'refund', feature: 'tax' }, 'pos/taxDocuments:replace': { need: 'refund', feature: 'tax' },
  'pos/taxDocuments:creditFor': { need: 'refund', feature: 'tax' }, 'pos/taxDocuments:skipCredit': { need: 'refund', feature: 'tax' },
  'pos/taxDocuments:get': { need: 'money' }, 'pos/taxDocuments:settings': { need: 'setup' }, 'pos/taxDocuments:saveSettings': { need: 'setup' },
  'pos/customerMoney:transactions': { need: 'money' }, 'pos/customerMoney:payments': { need: 'money' }, 'pos/customerMoney:unpaid': { need: 'money' }, 'pos/customerMoney:balances': { need: 'money' },
  'pos/customerMoney:refundTargets': { need: 'refund' },
  'pos/customerCompanies:list': { need: 'money', feature: 'tax' }, 'pos/customerCompanies:save': { need: 'money', feature: 'tax' },
};
const NAMES = Object.keys(POLICY) as `${string}:${string}`[];
const BUILT = ['visits/access:until', 'visits/pageLink:target', 'visits/pageLink:erased', 'visits/visit:arrive', 'visits/visit:start', 'visits/visit:finish', 'visits/visit:confirmRead', 'visits/visit:completeStep', 'visits/visit:skipStep', 'visits/visit:undoStep', 'visits/visit:pastForms', 'visits/visit:pastBookings', 'visits/access:people', 'visits/access:setPerson', 'visits/access:invite', 'visits/access:seeAs', 'visits/access:seeAsPage', 'visits/files:open', 'visits/health:open', 'visits/warnings:rules', 'visits/health:status', 'visits/health:standing', 'visits/health:saveResult', 'visits/health:results', 'visits/health:saveReview', 'visits/health:setGoal', 'visits/health:consent', 'visits/health:share', 'visits/health:stopShare', 'visits/warnings:list', 'visits/warnings:open', 'visits/warnings:close', 'visits/activities:list', 'visits/activities:options', 'visits/activities:save', 'visits/activities:archive', 'visits/forms:list', 'visits/forms:save', 'visits/forms:archive', 'visits/answers:prepare', 'visits/answers:save', 'visits/answers:last', 'visits/answers:compare', 'visits/files:list', 'visits/files:beginUpload', 'visits/files:remove', 'visits/files:restore', 'visits/files:mark', 'visits/files:correct', 'visits/files:moveTargets', 'visits/files:openedBy', 'visits/visit:open', 'visits/stay:handKey', 'visits/stay:details', 'visits/stay:registrationState', 'visits/stay:balance', 'visits/care:saveMap', 'visits/care:savePreferences', 'visits/care:saveNote', 'visits/care:history', 'visits/care:current', 'visits/care:packages',
  ...['list', 'get', 'issue', 'cancel', 'replace', 'creditFor', 'skipCredit', 'printed', 'sendLink', 'stopLink', 'settings', 'saveSettings'].map(name => `pos/taxDocuments:${name}`), 'pos/customerCompanies:list', 'pos/customerCompanies:save',
  ...['transactions', 'payments', 'unpaid', 'balances', 'refundTargets'].map(name => `pos/customerMoney:${name}`),
  ...['list', 'next', 'contact', 'updateContact', 'freeTimes', 'bookOptions', 'bookNext', 'moveNext', 'cancelNext', 'linkCustomer', 'createCustomer', 'stopSharing'].map(name => `visits/day:${name}`)];
const NOT_BUILT = new Set<string>(NAMES.filter(name => !BUILT.includes(name)));

type ArgType = { type: string; value?: unknown; tableName?: string };
type World = Awaited<ReturnType<typeof visitWorld>>;
/** The smallest arguments the endpoint's own validator accepts, with a real customer and visit. */
function sample(arg: ArgType, ids: Record<string, string>, name = ''): unknown {
  switch (arg.type) {
    case 'object': return Object.fromEntries(Object.entries(arg.value as Record<string, { fieldType: ArgType; optional: boolean }>)
      .filter(([key, field]) => !field.optional || ids.given === key).map(([key, field]) => [key, sample(field.fieldType, ids, key)]));
    // A page cursor has to be one the server made; the first page has none.
    case 'union': return name === 'cursor' ? null : sample((arg.value as ArgType[]).find(({ type }) => type !== 'null')!, ids, name);
    case 'literal': return arg.value;
    case 'array': return [];
    case 'record': return {};
    case 'boolean': return false;
    case 'number': return 1;
    case 'string': return name === 'visit' ? ids.visit : name === 'match' ? '+66 81 000 0001' : name === 'formKey' ? ids.formKey ?? 'x' : 'x';
    case 'id': return ids[arg.tableName!] ?? `10099${arg.tableName}`;
    default: throw new Error(`No sample for ${arg.type} (${name})`);
  }
}
const argsOf = (name: string) => JSON.parse(endpoints.get(name)!.exportArgs!()) as ArgType;
function call(client: Pick<World['owner'], 'query' | 'mutation'>, name: `${string}:${string}`, ids: Record<string, string>) {
  const args = sample(argsOf(name), ids) as Record<string, unknown>;
  return endpoints.get(name)!.isQuery ? client.query(makeFunctionReference<'query'>(name), args) : client.mutation(makeFunctionReference<'mutation'>(name), args);
}

/** One stored row of each kind an endpoint is given by id, for this customer. */
function rowsOf(world: World, customerId: World['customerId']) {
  return world.t.run(async ctx => {
    const by = { operationKey: 'row', by: 'x', at: NOON };
    const consentId = await ctx.db.insert('healthConsents', { customerId, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', ...by });
    return {
      customerFiles: await ctx.db.insert('customerFiles', { customerId, area: 'massage', kind: 'photo', sensitivity: 'plain', storageId: await ctx.storage.store(new Blob(['x'])), contentType: 'image/jpeg', size: 1, takenAt: NOON, takenBy: 'x', uploadedAt: NOON, revision: 1 }),
      resultLinks: await ctx.db.insert('resultLinks', { customerId, tokenHash: `hash-${customerId}`, what: { resultIds: [] }, language: 'en', consentId, expiresAt: NOON + 1000, ...by }),
      customerWarnings: await ctx.db.insert('customerWarnings', { customerId, text: 'Private words', sensitivity: 'care', source: { kind: 'manual' }, from: TODAY, open: true, revision: 1, ...by }),
    };
  });
}

async function setup() {
  const world = await visitWorld(modules);
  const appointment = await world.appointment({ customerId: world.customerId });
  const rows = await rowsOf(world, world.customerId);
  return { ...world, ids: { customers: world.customerId, visit: `a_${appointment}`, ...rows } as Record<string, string> };
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED', 'TAX_DOCUMENTS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it('lists every endpoint of the page', () => {
  expect([...endpoints.keys()].sort()).toEqual([...NAMES, 'visits/access:mine'].sort());
});

describe.each(NAMES)('%s', name => {
  const { need, feature, closed } = POLICY[name];

  it('refuses while its switch is off, for the owner too', async () => {
    const { owner, ids } = await setup();
    if (feature) {
      vi.stubEnv(feature === 'health' ? 'HEALTH_RECORDS_ENABLED' : 'TAX_DOCUMENTS_ENABLED', '');
      await expect(call(owner, name, ids)).rejects.toThrow('switched off');
      vi.stubEnv(feature === 'health' ? 'HEALTH_RECORDS_ENABLED' : 'TAX_DOCUMENTS_ENABLED', 'true');
    }
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expect(call(owner, name, ids)).rejects.toThrow('switched off');
  });

  it('refuses everyone without the permission', async () => {
    const world = await setup();
    const rest = CUSTOMER_PERMISSIONS.filter(key => key !== need);
    const clients = [world.t, await world.person('plain'), await world.person('none', []), ...(need === 'any' ? [] : [await world.person('rest', rest)])];
    for (const client of clients) await expect(call(client, name, world.ids)).rejects.toThrow(/Not (authorized|authenticated)/);
  });

  it('refuses a customer or visit that isn\'t open to the person', async () => {
    const fields = argsOf(name).value as Record<string, unknown>;
    const given = ['visit', 'customerId'].filter(key => key in fields);
    if (need === 'manageTeam' || !given.length) return;
    const world = await setup();
    const away = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    const later = `a_${await world.appointment({ customerId: away, date: addDays(TODAY, 1) })}`;
    const someone = await world.person('someone', CUSTOMER_PERMISSIONS.filter(key => key !== 'openAll'));
    for (const key of given) {
      const answer = call(someone, name, { customers: away, visit: later, given: key });
      if (closed === undefined) await expect(answer, key).rejects.toThrow('isn\'t open to you');
      else await expect(answer, key).resolves.toBe(closed);
    }
  });

  it.runIf(NOT_BUILT.has(name))('says it isn\'t built yet to someone who may use it', async () => {
    const world = await setup();
    const client = need === 'manageTeam' ? world.owner : await world.person('allowed', need === 'any' ? ['care'] : need === 'refund' ? ['money', 'refund'] : [need]);
    if (name === 'visits/health:results') {
      await expect(call(client, name, world.ids)).rejects.toThrow('Open this customer\'s health results first');
      await call(client, 'visits/health:open', world.ids);
    }
    await expect(call(client, name, { ...world.ids, given: 'match' })).rejects.toThrow('isn\'t built yet');
  });
});

it('visits/access:mine answers with the person\'s own switches, and refuses while the page is off', async () => {
  const world = await setup();
  const mine = makeFunctionReference<'query'>('visits/access:mine');
  expect(await world.owner.query(mine, {})).toEqual({ owner: true, permissions: [...CUSTOMER_PERMISSIONS] });
  expect(await (await world.person('some', ['note', 'care'])).query(mine, {})).toEqual({ owner: false, permissions: ['care', 'note'] });
  expect(await (await world.person('lead', [], { role: 'manager' })).query(mine, {})).toEqual({ owner: false, permissions: ['money', 'refund'] });
  expect(await (await world.person('plain')).query(mine, {})).toEqual({ owner: false, permissions: [] });
  await expect(world.t.query(mine, {})).rejects.toThrow();
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
  await expect(world.owner.query(mine, {})).rejects.toThrow('switched off');
});

it('visits/warnings:rules says only which rules run today', async () => {
  const world = await setup();
  const rules = async () => call(await treat, 'visits/warnings:rules', world.ids);
  const treat = world.person('treat', ['treat']);
  expect(await rules()).toEqual({ hold: false, gentle: false });
  await world.t.run(async ctx => {
    for (const more of [{ rule: 'gentle' as const }, { rule: 'hold' as const, until: addDays(TODAY, -1) }, {}]) await ctx.db.insert('customerWarnings', {
      customerId: world.customerId, text: 'Private words', sensitivity: 'health', source: { kind: 'manual' }, from: addDays(TODAY, -5), open: true, operationKey: 'w', by: 'x', at: 1, revision: 1, ...more,
    });
  });
  expect(await rules()).toEqual({ hold: false, gentle: true });
});

/**
 * What each endpoint of visits/* must check before it does anything. A new endpoint is added here, and a
 * builder who drops one of its checks fails the test of it below.
 * - `customer`, `visit`: the given one is open to the person (requireCustomerSubject, requireVisitSubject).
 * - `row`: the customer of the stored row named by id, the same way.
 * - `seen`: a write on a visit refuses a page that showed someone else (requireVisitWrite).
 * - `careRead`: health results, health answers and photos only after they were opened today (requireCareRead).
 */
type Check = 'customer' | 'visit' | 'row' | 'seen' | 'careRead';
const visitWrite: Check[] = ['visit', 'seen'];
const CHECKS: Record<string, Check[]> = {
  'visits/pageLink:target': ['visit', 'customer'], 'visits/pageLink:erased': ['customer'],
  'visits/access:until': ['visit', 'customer'], 'visits/access:people': [], 'visits/access:setPerson': [], 'visits/access:invite': [], 'visits/access:seeAs': [], 'visits/access:seeAsPage': ['customer'],
  'visits/activities:list': [], 'visits/activities:save': [], 'visits/activities:archive': [],
  'visits/activities:options': [], 'visits/answers:prepare': ['visit'],
  'visits/forms:list': [], 'visits/forms:save': [], 'visits/forms:archive': [],
  'visits/answers:save': visitWrite, 'visits/answers:last': ['customer', 'careRead'], 'visits/answers:compare': ['customer', 'careRead'],
  'visits/care:saveMap': visitWrite, 'visits/care:savePreferences': visitWrite, 'visits/care:saveNote': visitWrite, 'visits/care:history': ['customer'],
  'visits/care:current': ['visit'], 'visits/care:packages': ['customer'],
  'visits/day:list': [], 'visits/day:next': [], 'visits/day:freeTimes': [], 'visits/day:createCustomer': [], 'visits/day:linkCustomer': ['visit', 'customer'],
  'visits/day:contact': ['customer'], 'visits/day:bookOptions': ['customer'], 'visits/day:stopSharing': [], 'visits/day:updateContact': ['customer'], 'visits/day:bookNext': ['customer'], 'visits/day:moveNext': ['customer'], 'visits/day:cancelNext': ['customer'],
  'visits/files:list': ['customer', 'careRead'], 'visits/files:open': ['customer'], 'visits/files:beginUpload': ['customer'],
  'visits/files:moveTargets': ['customer'], 'visits/files:openedBy': ['row'], 'visits/files:remove': ['row'], 'visits/files:restore': ['row'], 'visits/files:mark': ['row'], 'visits/files:correct': ['row', 'customer'],
  'visits/health:open': ['customer'], 'visits/health:results': ['customer', 'careRead'], 'visits/health:saveResult': ['customer'], 'visits/health:saveReview': ['customer'],
  'visits/health:setGoal': ['customer'], 'visits/health:status': ['customer'], 'visits/health:standing': ['customer'], 'visits/health:consent': ['customer'], 'visits/health:share': ['customer'], 'visits/health:stopShare': ['row'],
  'visits/stay:handKey': visitWrite, 'visits/stay:details': ['visit'], 'visits/stay:registrationState': ['visit'], 'visits/stay:balance': ['visit'],
  'visits/visit:open': ['visit', 'customer'], 'visits/visit:pastForms': ['customer'], 'visits/visit:pastBookings': ['customer'], 'visits/visit:arrive': visitWrite, 'visits/visit:start': visitWrite, 'visits/visit:finish': visitWrite, 'visits/visit:confirmRead': visitWrite,
  'visits/visit:completeStep': visitWrite, 'visits/visit:skipStep': visitWrite, 'visits/visit:undoStep': visitWrite,
  // The owner's own (requireOwner): who is open today doesn't come into it.
  
  'visits/warnings:list': ['customer'], 'visits/warnings:rules': ['customer'], 'visits/warnings:open': ['customer'], 'visits/warnings:close': ['row'],
};
/** Past the checks: a built endpoint answers, a stub says so. */
const expectPast = (name: string, result: Promise<unknown>) => NOT_BUILT.has(name) ? expect(result).rejects.toThrow('isn\'t built yet') : result;
const withCheck = (check: Check) => Object.keys(CHECKS).filter(name => CHECKS[name].includes(check)) as `${string}:${string}`[];
type Fields = Record<string, unknown>;
const argNames = (name: string) => argsOf(name).value as Fields;

it('has the checks of every endpoint of visits/*', () => {
  expect(Object.keys(CHECKS).sort()).toEqual(NAMES.filter(name => name.startsWith('visits/')).sort());
  for (const [name, checks] of Object.entries(CHECKS)) {
    const fields = argNames(name);
    if ('customerId' in fields && POLICY[name].need !== 'manageTeam') expect(checks, name).toContain('customer');
    // With a customerId beside it, `visit` only says where something happened.
    if ('visit' in fields && !('customerId' in fields)) expect(checks, name).toContain('visit');
    if (['fileId', 'linkId', 'warningId'].some(key => key in fields) && !('customerId' in fields && 'kind' in fields)) expect(checks, name).toContain('row');
    // A write given a visit says whom the page showed. linkCustomer changes who that is, behind the appointment's or booking's revision.
    if (!endpoints.get(name)!.isQuery && 'visit' in fields && !('customerId' in fields) && name !== 'visits/day:linkCustomer') expect(checks, name).toContain('seen');
    if (checks.includes('seen')) {
      expect(fields, name).toHaveProperty('seen');
      expect(fields, name).not.toHaveProperty('expectedRevision');
    }
  }
});

it.each(withCheck('row'))('%s: refuses a row of a customer who isn\'t open to the person, and one that is gone', async name => {
  const world = await setup();
  const away = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  const rows = await rowsOf(world, away);
  const someone = await world.person('someone', CUSTOMER_PERMISSIONS.filter(key => key !== 'openAll'));
  // Stopping a link is open on any day to someone who works here (health.test.ts): it reads nothing.
  if (name !== 'visits/health:stopShare') await expect(call(someone, name, { ...world.ids, ...rows })).rejects.toThrow('isn\'t open to you');
  await world.t.run(async ctx => { for (const id of Object.values(rows)) await ctx.db.delete(id); });
  await expect(call(world.owner, name, { ...world.ids, ...rows })).rejects.toThrow('isn\'t open to you');
});

describe('seen', () => {
  const save = async (client: World['owner'], name: `${string}:${string}`, visit: string, customerId: string | null) => {
    const { booking } = (await client.query(api.visits.visit.open, { visit })).visit!;
    return client.mutation(makeFunctionReference<'mutation'>(name), {
      ...sample(argsOf(name), { visit }) as object, seen: { customerId, booking, revision: 0 },
      // A first note: there is none it could have started from.
      ...(name === 'visits/care:saveNote' ? { base: 0 } : {}),
    });
  };
  const STALE = 'Someone else changed this visit';

  it.each(withCheck('seen'))('%s: a first save never lands on the person the visit was given to', async name => {
    const world = await setup();
    const appointmentId = world.ids.visit.slice(2) as Id<'appointments'>;
    const other = await world.t.run(async ctx => {
      const other = await ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(appointmentId, { attendeeId: other });
      return other;
    });
    await expect(save(world.owner, name, world.ids.visit, world.customerId)).rejects.toThrow(STALE);
    await expect(save(world.owner, name, world.ids.visit, null)).rejects.toThrow(STALE);
    expect(await world.t.run(ctx => ctx.db.query('visits').take(1))).toEqual([]);
    // The right person gets past the check: a care write saves. Another then refuses or stops for its own
    // reason (the sample names no form or step), never because the page is stale.
    const past = save(world.owner, name, world.ids.visit, other);
    if (name.startsWith('visits/care:')) await expect(past).resolves.toMatchObject({ revision: 2 });
    else if (NOT_BUILT.has(name)) await expect(past).rejects.toThrow('isn\'t built yet');
    // The sample visit is an appointment, which the key of a stay refuses for that.
    else if (name === 'visits/stay:handKey') await expect(past).rejects.toThrow('isn\'t a stay');
    else expect(await past.then(() => '', (error: Error) => error.message)).not.toContain(STALE);
  });

  it('counts merged profiles as one person, and "no customer" only while there is none', async () => {
    const world = await setup();
    const alias = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Alias', createdBy: 'test', createdAt: 1, updatedAt: 1, mergedInto: world.customerId }));
    await expect(save(world.owner, 'visits/care:saveNote', world.ids.visit, alias)).resolves.toBeDefined();
    const unlinked = `a_${await world.appointment()}`;
    await expect(save(world.owner, 'visits/care:saveNote', unlinked, null)).rejects.toThrow('Link a customer');
    await expect(save(world.owner, 'visits/care:saveNote', unlinked, world.customerId)).rejects.toThrow(STALE);
  });
});

describe('careRead', () => {
  const READS: Record<string, { open: `${string}:${string}`; refusal: string }> = {
    'visits/health:results': { open: 'visits/health:open', refusal: 'health results first' },
    'visits/answers:last': { open: 'visits/health:open', refusal: 'health results first' },
    'visits/answers:compare': { open: 'visits/health:open', refusal: 'health results first' },
    'visits/files:list': { open: 'visits/files:open', refusal: 'photos first' },
  };

  it.each(withCheck('careRead'))('%s: refuses until they were opened today', async name => {
    const world = await setup();
    const ids = { ...world.ids, formKey: 'healthq' };
    const { open, refusal } = READS[name];
    await expect(call(world.owner, name, ids)).rejects.toThrow(refusal);
    await call(world.owner, open, ids);
    await expectPast(name, call(world.owner, name, ids));
  });

  it('asks nothing of a reader whose answer holds nothing private: no switch for it, or a form without health questions', async () => {
    const world = await setup();
    const care = await world.person('care', ['care']);
    for (const name of ['visits/answers:last', 'visits/answers:compare', 'visits/files:list'] as const) {
      await expectPast(name, call(care, name, { ...world.ids, formKey: 'healthq' }));
    }
    for (const name of ['visits/answers:last', 'visits/answers:compare'] as const) await expect(call(world.owner, name, { ...world.ids, formKey: 'massagec' })).resolves.toBeDefined();
  });
});
