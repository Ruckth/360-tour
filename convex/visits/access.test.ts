// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { makeFunctionReference } from 'convex/server';
import { v } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { customerQuery, type CustomerActor } from '../auth/model';
import { CUSTOMER_ID_LIMIT, customerIdSet } from '../pos/model';
import { CUSTOMER_PERMISSIONS, type CustomerPermission } from '../shared/customerPermissions';
import { addDays, MAX_STAY_NIGHTS } from '../shared/dates';
import { resortDateTime } from '../shared/time';
import { insertFixture } from '../testing/completeFixture.test-support';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { seedTestBranch } from '../testing/staff.test-support';
import { requireCustomerSubject } from './model';
import { hasVisitToday, findLinkTarget } from './private/customerSubject';
import { recordCareRead, requireCareRead } from './private/careReads';
import { requireVisitSubject } from './private/visits';

// Test-only registrations, as in auth/accessBuilders.test.ts.
const probes = {
  care: customerQuery({ permission: 'care', args: {}, returns: v.array(v.string()), handler: ctx => [...(ctx as unknown as { customerStaff: CustomerActor }).customerStaff.permissions] }),
  any: customerQuery({ permission: 'any', args: {}, returns: v.null(), handler: () => null }),
  health: customerQuery({ permission: 'any', feature: 'health', args: {}, returns: v.null(), handler: () => null }),
  tax: customerQuery({ permission: 'any', feature: 'tax', args: {}, returns: v.null(), handler: () => null }),
  subject: customerQuery({
    permission: 'any', args: { customerId: v.id('customers') }, returns: v.array(v.id('customers')),
    handler: async (ctx, args) => (await requireCustomerSubject(ctx, 'care', args.customerId)).customerIds,
  }),
  visit: customerQuery({
    permission: 'any', args: { visit: v.string() }, returns: v.union(v.null(), v.id('customers')),
    handler: async (ctx, args) => (await requireVisitSubject(ctx, 'care', args.visit)).customer?._id ?? null,
  }),
};
// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const files = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));
const modules = { ...files, '../visitProbes.ts': async () => probes };
const probe = (name: keyof typeof probes) => makeFunctionReference<'query'>(`visitProbes:${name}`);

const REFUSED = 'Not authorized';
const OFF = 'switched off';
const CLOSED = 'isn\'t open to you';
type World = Awaited<ReturnType<typeof visitWorld>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const customer = (world: World, more: { mergedInto?: Id<'customers'> } = {}) =>
  world.t.run(ctx => ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1, ...more }));

describe('switches', () => {
  const myAccess = (client: World['owner']) => client.query(api.auth.staffAccess.myAccess, {});

  it('off: myAccess answers with the fields it had, whatever is in the grant', async () => {
    const world = await visitWorld(modules);
    const plain = await world.person('plain');
    const withMoney = await world.person('with-money', ['money', 'care']);
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    vi.stubEnv('HEALTH_RECORDS_ENABLED', 'true');
    vi.stubEnv('TAX_DOCUMENTS_ENABLED', 'true');
    const access = await myAccess(plain);
    expect(Object.keys(access).sort()).toEqual(['branches', 'capabilities', 'cashierRules', 'companyScope', 'email', 'howTo', 'marketingInvitation', 'marketingRole', 'pendingInvitation', 'role']);
    expect(access.capabilities).toEqual({
      checkout: true, approve: false, operations: false, manageTeam: false, settings: false, bookings: false, guestRegistration: false, services: false, customers: false,
      orders: false, chats: false, properties: false, roster: false, reports: false, marketing: false, staffPay: false,
    });
    // A list keeps closing what it closed, so their screens still ask by the day.
    expect({ ...await myAccess(withMoney), email: null }).toEqual({ ...access, email: null, ownList: true });
    expect(await myAccess(world.owner)).not.toHaveProperty('customerSwitches');
    expect(await myAccess(world.owner)).not.toHaveProperty('customerPermissions');
  });

  it('on: myAccess adds only which are on and the person\'s own switches, for people with a role', async () => {
    const world = await visitWorld(modules);
    const plain = await world.person('plain');
    const { customerSwitches, customerPermissions, ...rest } = await myAccess(plain);
    expect(customerSwitches).toEqual({ visit: true, health: false, tax: false });
    expect(customerPermissions).toEqual([]);
    // The pages show by these, and the hand-over lock by `mine`: always the same switches.
    for (const who of [plain, world.owner, await world.person('listed', ['care', 'photoSee'])]) {
      expect((await myAccess(who)).customerPermissions).toEqual((await who.query(makeFunctionReference<'query'>('visits/access:mine'), {}) as { permissions: string[] }).permissions);
    }
    vi.stubEnv('TAX_DOCUMENTS_ENABLED', 'true');
    expect((await myAccess(world.owner)).customerSwitches).toEqual({ visit: true, health: false, tax: true });
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    expect(await myAccess(plain)).toEqual(rest);
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    const nobody = await myAccess(world.t.withIdentity({ emailVerified: true, email: 'nobody@example.com', tokenIdentifier: 'issuer|nobody' }));
    expect(nobody).not.toHaveProperty('customerSwitches');
    expect(nobody).not.toHaveProperty('customerPermissions');
  });

  it('a list without money closes the till while the page is on; after it is switched off only "No till" does', async () => {
    const world = await visitWorld(modules);
    const careOnly = await world.person('care-only', ['care', 'openAll']);
    const till = () => careOnly.query(api.pos.catalog.stableCatalog, {});
    expect((await myAccess(careOnly)).capabilities).toMatchObject({ checkout: false, customerVisit: true });
    await expect(till()).rejects.toThrow();
    const noTill = await world.person('no-till', ['care', 'openAll', 'noTill']);
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    const opens = async (client: typeof careOnly) => Object.entries((await myAccess(client)).capabilities).filter(([, open]) => open).map(([key]) => key);
    expect(await opens(careOnly)).toEqual(['checkout']);
    await till();
    expect(await opens(noTill)).toEqual([]);
    await expect(noTill.query(api.pos.catalog.stableCatalog, {})).rejects.toThrow();
  });
});

describe('customerQuery', () => {
  it('needs its switch, then the person\'s own permission', async () => {
    const world = await visitWorld(modules);
    const [plain, none, note, care] = await Promise.all([world.person('plain'), world.person('none', []), world.person('note', ['note']), world.person('care', ['care', 'money'])]);
    expect(await world.owner.query(probe('care'), {})).toEqual([...CUSTOMER_PERMISSIONS]);
    expect(await care.query(probe('care'), {})).toEqual(['care', 'money']);
    for (const client of [world.t, plain, none, note]) await expect(client.query(probe('care'), {})).rejects.toThrow(REFUSED);
    for (const client of [world.t, plain, none]) await expect(client.query(probe('any'), {})).rejects.toThrow(REFUSED);
    expect(await note.query(probe('any'), {})).toBeNull();
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'false');
    for (const client of [world.owner, care, plain]) await expect(client.query(probe('care'), {})).rejects.toThrow(OFF);
  });

  it.each([['health', 'HEALTH_RECORDS_ENABLED'], ['tax', 'TAX_DOCUMENTS_ENABLED']] as const)('%s needs its own switch and the page\'s', async (name, env) => {
    const world = await visitWorld(modules);
    await expect(world.owner.query(probe(name), {})).rejects.toThrow(OFF);
    vi.stubEnv(env, 'true');
    expect(await world.owner.query(probe(name), {})).toBeNull();
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expect(world.owner.query(probe(name), {})).rejects.toThrow(OFF);
  });
});

describe('requireCustomerSubject', () => {
  const CARE: CustomerPermission[] = ['care'];
  const opens = async (world: World, client: World['owner'], customerId = world.customerId) => {
    try { return (await client.query(probe('subject'), { customerId })).length > 0; }
    catch (error) { expect(String(error)).toContain(CLOSED); return false; }
  };

  it('needs the switch even for a customer who is here', async () => {
    const world = await visitWorld(modules);
    await world.appointment({ customerId: world.customerId });
    await expect((await world.person('note', ['note', 'openAll'])).query(probe('subject'), { customerId: world.customerId })).rejects.toThrow(REFUSED);
  });

  it.each([
    ['an appointment today', '14:00', TODAY, 'booked', true],
    ['the first minute of today', '00:00', TODAY, 'booked', true],
    ['the last minute of today', '23:59', TODAY, 'completed', true],
    ['the last minute of yesterday', '23:59', addDays(TODAY, -1), 'booked', false],
    ['the first minute of tomorrow', '00:00', addDays(TODAY, 1), 'booked', false],
    ['a cancelled one', '14:00', TODAY, 'cancelled', false],
    ['a no-show', '14:00', TODAY, 'no_show', false],
  ] as const)('appointments: %s', async (_, time, date, status, open) => {
    const world = await visitWorld(modules);
    const care = await world.person('care', CARE);
    await world.appointment({ customerId: world.customerId, time, date, status });
    expect(await opens(world, care)).toBe(open);
  });

  it.each([
    ['arriving today', TODAY, addDays(TODAY, 2), 'confirmed', true],
    ['in the middle', addDays(TODAY, -3), addDays(TODAY, 3), 'confirmed', true],
    ['leaving today', addDays(TODAY, -3), TODAY, 'confirmed', true],
    ['the longest stay, leaving today', addDays(TODAY, -MAX_STAY_NIGHTS), TODAY, 'confirmed', true],
    ['left yesterday', addDays(TODAY, -3), addDays(TODAY, -1), 'confirmed', false],
    ['arriving tomorrow', addDays(TODAY, 1), addDays(TODAY, 2), 'confirmed', false],
    ['cancelled', TODAY, addDays(TODAY, 2), 'cancelled', false],
  ] as const)('stays: %s', async (_, checkIn, checkOut, status, open) => {
    const world = await visitWorld(modules);
    const care = await world.person('care', CARE);
    await world.stay(checkIn, checkOut, { customerId: world.customerId, status });
    expect(await opens(world, care)).toBe(open);
  });

  it('opens anyone with openAll, and says the same for "not today" and "no such customer"', async () => {
    const world = await visitWorld(modules);
    const [care, all] = [await world.person('care', CARE), await world.person('all', ['care', 'openAll'])];
    const gone = await customer(world);
    await world.t.run(ctx => ctx.db.delete(gone));
    expect(await opens(world, all)).toBe(true);
    const answers = await Promise.all([care.query(probe('subject'), { customerId: world.customerId }), care.query(probe('subject'), { customerId: gone }), all.query(probe('subject'), { customerId: gone })]
      .map(answer => answer.then(() => 'opened', (error: Error) => error.message)));
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toContain(CLOSED);
  });

  it('refuses someone who belongs to another branch, also with a customer here today', async () => {
    const world = await visitWorld(modules);
    await world.appointment({ customerId: world.customerId });
    const other = await world.t.run(ctx => seedTestBranch(ctx, 'other'));
    expect(await opens(world, await world.person('elsewhere', CARE, { branchIds: [other] }))).toBe(false);
    expect(await opens(world, await world.person('here', CARE, { branchIds: [other, world.branchId] }))).toBe(true);
  });

  it('follows merges both ways: a visit on either profile opens the person', async () => {
    const world = await visitWorld(modules);
    const care = await world.person('care', CARE);
    const alias = await customer(world, { mergedInto: world.customerId });
    await world.appointment({ customerId: alias });
    for (const id of [alias, world.customerId]) expect(await care.query(probe('subject'), { customerId: id })).toEqual([world.customerId, alias]);
  });
});

describe('requireVisitSubject', () => {
  it('opens today\'s visit without a customer, and no other day\'s', async () => {
    const world = await visitWorld(modules);
    const [care, all] = [await world.person('care', ['care']), await world.person('all', ['care', 'openAll'])];
    const today = await world.appointment(), before = await world.appointment({ date: addDays(TODAY, -1) });
    const stay = await world.stay(addDays(TODAY, -1), addDays(TODAY, 1));
    expect(await care.query(probe('visit'), { visit: `a_${today}` })).toBeNull();
    expect(await care.query(probe('visit'), { visit: `b_${stay}_${TODAY}` })).toBeNull();
    for (const visit of [`a_${before}`, `b_${stay}_${addDays(TODAY, -1)}`, `b_${stay}_${addDays(TODAY, 2)}`, 'a_nothing', 'junk']) {
      await expect(care.query(probe('visit'), { visit }), visit).rejects.toThrow(CLOSED);
    }
    expect(await all.query(probe('visit'), { visit: `a_${before}` })).toBeNull();
    await expect(all.query(probe('visit'), { visit: `b_${stay}_${addDays(TODAY, 2)}` })).rejects.toThrow(CLOSED);
    await expect((await world.person('note', ['note', 'openAll'])).query(probe('visit'), { visit: `a_${today}` })).rejects.toThrow(REFUSED);
  });

  it('opens an earlier visit of someone who is here today', async () => {
    const world = await visitWorld(modules);
    const care = await world.person('care', ['care']);
    const before = await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -30) });
    await expect(care.query(probe('visit'), { visit: `a_${before}` })).rejects.toThrow(CLOSED);
    await world.stay(TODAY, addDays(TODAY, 1), { customerId: world.customerId });
    expect(await care.query(probe('visit'), { visit: `a_${before}` })).toBe(world.customerId);
  });
});

describe('customerIdSet', () => {
  it('puts the kept profile first and climbs chains from any profile', async () => {
    const world = await visitWorld(modules);
    const middle = await customer(world, { mergedInto: world.customerId });
    const old = await customer(world, { mergedInto: middle });
    await customer(world);
    await world.t.run(async ctx => {
      for (const id of [world.customerId, middle, old]) expect(await customerIdSet(ctx, id)).toEqual([world.customerId, middle, old]);
      await ctx.db.delete(old);
      expect(await customerIdSet(ctx, old)).toEqual([]);
    });
  });

  it.each([[CUSTOMER_ID_LIMIT - 1, true], [CUSTOMER_ID_LIMIT, true], [CUSTOMER_ID_LIMIT + 1, false]] as const)('%i profiles: opens %s', async (total, opens) => {
    const world = await visitWorld(modules);
    await world.t.run(async ctx => { for (let i = 1; i < total; i++) await ctx.db.insert('customers', { name: 'Alias', createdBy: 'test', createdAt: 1, updatedAt: 1, mergedInto: world.customerId }); });
    const read = world.t.run(async ctx => (await customerIdSet(ctx, world.customerId)).length);
    if (opens) expect(await read).toBe(total); else await expect(read).rejects.toThrow('too many merged profiles');
  });

  it('refuses a loop instead of running on', async () => {
    const world = await visitWorld(modules);
    const other = await customer(world, { mergedInto: world.customerId });
    await world.t.run(ctx => ctx.db.patch(world.customerId, { mergedInto: other }));
    await expect(world.t.run(ctx => customerIdSet(ctx, other))).rejects.toThrow('too many merged profiles');
  });
});

it('hasVisitToday reads only the rows around today', async () => {
  const world = await visitWorld(modules);
  await world.t.run(async ctx => {
    for (let day = 1; day <= 60; day++) for (const date of [addDays(TODAY, -day), addDays(TODAY, day)]) {
      const start = resortDateTime(date, '10:00');
      await insertFixture(ctx, 'appointments', { attendeeId: world.customerId, serviceId: world.massage, staffId: world.staffId, start, end: start + 1, blockedUntil: start + 1, guestName: 'Guest', guestPhone: '', price: 1, currency: 'THB', status: 'booked', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'VISIT', accessToken: 'visit', createdAt: 1 });
    }
    let rows = 0;
    // Every query must end in take(): count what comes back, refuse anything open-ended.
    const watch = (query: object): object => new Proxy(query, { get: (target, key) => {
      const value: unknown = Reflect.get(target, key);
      if (key === 'collect' || key === Symbol.asyncIterator) throw new Error('unbounded read');
      if (typeof value !== 'function') return value;
      if (key === 'take') return async (count: number) => { const page = await (value as (n: number) => Promise<unknown[]>).call(target, count); rows += page.length; return page; };
      return (...args: unknown[]) => watch((value as (...a: unknown[]) => object).apply(target, args));
    } });
    const db = new Proxy(ctx.db, { get: (target, key) => key === 'query' ? (table: 'appointments') => watch(target.query(table)) : Reflect.get(target, key) as unknown });
    expect(await hasVisitToday({ ...ctx, db }, [world.customerId])).toBe(false);
    expect(rows).toBe(0);
  });
  await world.appointment({ customerId: world.customerId });
  expect(await world.t.run(ctx => hasVisitToday(ctx, [world.customerId]))).toBe(true);
});

it('a customer being erased is closed at once to everyone, from any of their profiles', async () => {
  const world = await visitWorld(modules);
  const alias = await customer(world, { mergedInto: world.customerId });
  const visit = `a_${await world.appointment({ customerId: world.customerId })}`;
  expect(await world.owner.query(probe('visit'), { visit })).toBe(world.customerId);
  await world.t.run(ctx => ctx.db.patch(alias, { erasingAt: 1 }));
  for (const customerId of [alias, world.customerId]) await expect(world.owner.query(probe('subject'), { customerId })).rejects.toThrow(CLOSED);
  await expect(world.owner.query(probe('visit'), { visit })).rejects.toThrow(CLOSED);
});

it('findLinkTarget takes a whole phone or email of exactly one person, with one answer for everything else', async () => {
  const world = await visitWorld(modules);
  const actor = (...permissions: CustomerPermission[]) => ({ permissions, email: 'desk@example.com' } as unknown as CustomerActor);
  const link = (who: CustomerActor, target: Parameters<typeof findLinkTarget>[2]) => world.t.run(async ctx => (await findLinkTarget(ctx, who, target))?._id ?? null);
  const other = await customer(world), book = actor('book'), all = actor('book', 'openAll');
  for (const match of ['0810000001', '+66 81 000 0001', ' Customer@Example.com ']) expect(await link(book, { match }), match).toBe(world.customerId);
  expect(await link(book, { customerId: world.customerId, match: '0810000001' })).toBe(world.customerId);
  expect(await link(all, { customerId: other })).toBe(other);
  const refusals = [
    await link(book, { customerId: world.customerId }), await link(book, { match: '0001' }), await link(book, { match: '0899999999' }), await link(book, { match: 'customer' }),
    await link(book, { customerId: other, match: '0810000001' }), await link(book, {}), await link(all, {}),
  ];
  // Two people share the number.
  await world.t.run(ctx => ctx.db.patch(other, { phoneDigits: '0810000001' }));
  refusals.push(await link(book, { match: '0810000001' }));
  await world.t.run(ctx => ctx.db.patch(other, { mergedInto: world.customerId }));
  expect(await link(book, { match: '0810000001' })).toBe(world.customerId);
  await world.t.run(ctx => ctx.db.patch(world.customerId, { archivedAt: 1 }));
  refusals.push(await link(book, { match: '0810000001' }), await link(all, { customerId: world.customerId }));
  expect(refusals).toEqual(refusals.map(() => null));
  // Someone this person added today, whose details they typed themselves, needs no match.
  const own = await customer(world);
  await world.t.run(ctx => ctx.db.patch(own, { createdBy: 'desk@example.com', createdAt: Date.now() }));
  expect(await link(book, { customerId: own })).toBe(own);
});

it('health and photos stay closed until this person opened this customer\'s today, and one row counts it', async () => {
  const world = await visitWorld(modules);
  const alias = await customer(world, { mergedInto: world.customerId }), ids = [world.customerId, alias];
  const me = { email: 'me@example.com' } as CustomerActor, colleague = { email: 'colleague@example.com' } as CustomerActor;
  await world.t.run(async ctx => {
    const reads = (actor: CustomerActor, what: 'health' | 'photos', customerIds = ids) => requireCareRead(ctx, actor, customerIds, what).then(() => true, () => false);
    expect(await reads(me, 'health')).toBe(false);
    await recordCareRead(ctx, me, alias, 'health');
    await recordCareRead(ctx, me, alias, 'health');
    expect(await ctx.db.query('careReads').take(5)).toMatchObject([{ viewer: 'me@example.com', day: TODAY, what: 'health', times: 2 }]);
    expect([await reads(me, 'health'), await reads(me, 'photos'), await reads(colleague, 'health'), await reads(me, 'health', [world.customerId])]).toEqual([true, false, false, false]);
    vi.setSystemTime(NOON + 86_400_000);
    expect(await reads(me, 'health')).toBe(false);
  });
});

describe('see the page as: one of their customers', () => {
  async function setup() {
    const world = await visitWorld(modules);
    await world.appointment({ customerId: world.customerId });
    await world.person('therapist', ['treat', 'care']);
    const grantId = await world.t.run(async ctx => (await ctx.db.query('staffGrants').take(20)).find(grant => grant.email.startsWith('therapist'))!._id);
    const look = (client: World['owner'], customerId = world.customerId) => client.query(api.visits.access.seeAsPage, { grantId, customerId });
    return { ...world, grantId, look };
  }

  it('answers what they get from visit:open, and writes nothing', async () => {
    const world = await setup();
    const result = await world.look(world.owner);
    if (result.kind !== 'page') throw new Error('closed');
    expect([...result.permissions].sort()).toEqual(['care', 'treat']);
    expect(result.page.visit!.steps.filter(step => step.mine).map(step => step.id)).toEqual(['body', 'run']);
    expect(await world.t.run(ctx => ctx.db.query('careReads').take(1))).toEqual([]);
  });

  // `manageTeam` is the owner's alone today; coveringSubject still asks what a later role would need.
  it('refuses a manager, whatever their switches', async () => {
    const world = await setup();
    await expect(world.look(await world.person('covering', ['treat', 'care'], { role: 'manager' }))).rejects.toThrow(REFUSED);
  });

  it('is closed for a customer they couldn’t open, and to someone without the team', async () => {
    const world = await setup();
    expect(await world.look(world.owner, await customer(world))).toEqual({ kind: 'closed' });
    await expect(world.look(await world.person('desk', ['treat', 'care']))).rejects.toThrow(REFUSED);
  });
});
