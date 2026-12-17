// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';
import { payProgrammeAt, payProgrammeVersion } from './services/private/pay/programme';
import { addDays } from './shared/dates';
import { PAY_DEFAULTS, type Group, type PayProgramme } from './shared/staffPay/programme';
import { resortMidnight, resortTodayIso } from './shared/time';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
/** 10:00 at the resort on 16 Dec 2026. */
const START = Date.parse('2026-12-16T03:00:00Z');
let clock = START;

beforeEach(() => {
  clock = START;
  vi.stubEnv('STAFF_PAY_ENABLED', 'true');
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const none = { kind: 'none' } as const;
const noRates = (): Group['rates'] => ({ service: none, product: none, package: none, session: none, stayAddon: none });
const pct = (bps: number) => ({ kind: 'percent', bps }) as const;
const today = () => resortTodayIso(clock);
const page = { numItems: 20, cursor: null };

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
  type User = typeof owner;
  const branchId = await owner.run(ctx => seedTestBranch(ctx));
  const desk = async (role: 'manager' | 'cashier') => {
    const email = `${role}@example.com`;
    await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [branchId] });
    const user = t.withIdentity({ emailVerified: true, email, tokenIdentifier: `issuer|${email}` });
    await user.mutation(api.auth.staffAccess.claimInvite, {});
    return user;
  };
  const current = async () => {
    const now = await owner.query(api.services.pay.programme.current, {});
    if (!now.enabled) throw new Error('Staff pay is off');
    return now;
  };
  /** Saves the programme in force with one edit, as the settings screens do. */
  const save = async (edit: (p: PayProgramme) => void, extra: { reason?: string; effectiveFrom?: string } = {}, who: User = owner) => {
    const now = await current();
    const programme = structuredClone(now.programme);
    edit(programme);
    return who.mutation(api.services.pay.programme.save, { expectedVersion: now.version, expectedInForce: now.inForceVersion, expectedScheduled: now.scheduled.map(row => row.version), programme, ...extra });
  };
  const undo = (version: number) => owner.mutation(api.services.pay.programme.undo, { version });
  const cancel = (version: number) => owner.mutation(api.services.pay.programme.cancelScheduled, { version });
  const row = (version: number) =>
    t.run(ctx => ctx.db.query('payProgrammeVersions').withIndex('by_version', q => q.eq('version', version)).unique());
  const history = async () => (await owner.query(api.services.pay.programme.history, { paginationOpts: page })).page;
  const addStaff = (name: string) => t.run(ctx => ctx.db.insert('staff', {
    name, role: 'Therapist', color: '#336699', status: 'active', workingHours: [], breaks: [], createdAt: clock, updatedAt: clock,
  }));
  /** A Starter group on a Trainee level (one save), then its 5% service rate from today (a money save). */
  const ladder = async () => {
    await save(p => {
      p.groups.unshift({ id: 'starter', name: 'Starter', rates: noRates(), overrides: [] });
      p.levels.push({ id: 'trainee', name: 'Trainee', metal: 'bronze', salary: 1_200_000, groupId: 'starter' });
    });
    await save(p => { p.groups[0]!.rates.service = pct(500); }, { reason: 'Opening rates', effectiveFrom: today() });
  };
  return { t, owner, desk, current, save, undo, cancel, row, history, addStaff, ladder };
}

describe('staff pay programme', () => {
  it('pages active package IDs in catalogue order for owners only while enabled', async () => {
    const s = await setup();
    const [second, first] = await s.t.run(async ctx => {
      const add = (name: string, sort: number, status: 'active' | 'draft' | 'archived') =>
        ctx.db.insert('packages', { name, sort, status, revision: 1 });
      await add('Old', 0, 'archived');
      await add('Draft', 1, 'draft');
      return [await add('Relax', 3, 'active'), await add('Renew', 2, 'active')];
    });
    const query = api.services.pay.programme.packageOptions;
    const result = await s.owner.query(query, { paginationOpts: { ...page, numItems: 1 } });
    expect(result.page).toEqual([{ _id: first, name: 'Renew' }]);
    expect((await s.owner.query(query, { paginationOpts: { ...page, cursor: result.continueCursor } })).page)
      .toEqual([{ _id: second, name: 'Relax' }]);
    const manager = await s.desk('manager');
    await expect(manager.query(query, { paginationOpts: page })).rejects.toThrow('Not authorized');
    vi.stubEnv('STAFF_PAY_ENABLED', 'false');
    expect((await s.owner.query(query, { paginationOpts: page })).page).toEqual([]);
  });

  it('lets only the owner read and change it', async () => {
    const s = await setup();
    const manager = await s.desk('manager');
    const cashier = await s.desk('cashier');
    for (const who of [manager, cashier]) {
      await expect(who.query(api.services.pay.programme.current, {})).rejects.toThrow('Not authorized');
      await expect(who.query(api.services.pay.programme.history, { paginationOpts: page })).rejects.toThrow('Not authorized');
      await expect(s.save(p => { p.metrics.lateCancelHours = 12; }, {}, who)).rejects.toThrow('Not authorized');
      await expect(who.mutation(api.services.pay.programme.undo, { version: 1 })).rejects.toThrow('Not authorized');
    }
    expect(await s.current()).toMatchObject({ version: 0, inForceVersion: 0, defaultsInUse: true, programme: PAY_DEFAULTS, scheduled: [] });
    expect(await s.save(p => { p.metrics.lateCancelHours = 12; })).toEqual({ version: 1 });
    const now = await s.current();
    expect(now).toMatchObject({ version: 1, inForceVersion: 1, defaultsInUse: false, effectiveFrom: today(), scheduled: [] });
    expect(now.programme.metrics.lateCancelHours).toBe(12);
  });

  it('returns nothing and refuses every change while the switch is off', async () => {
    vi.stubEnv('STAFF_PAY_ENABLED', '');
    const s = await setup();
    expect(await s.owner.query(api.services.pay.programme.current, {})).toEqual({ enabled: false });
    expect(await s.owner.query(api.services.pay.programme.history, { paginationOpts: page })).toMatchObject({ page: [], isDone: true });
    const programme = { ...PAY_DEFAULTS, metrics: { rebookWindowDays: 90, lateCancelHours: 24 } };
    await expect(s.owner.mutation(api.services.pay.programme.save, { expectedVersion: 0, expectedInForce: 0, expectedScheduled: [], programme }))
      .rejects.toThrow('Staff pay is switched off.');
    await expect(s.undo(1)).rejects.toThrow('Staff pay is switched off.');
    await expect(s.cancel(1)).rejects.toThrow('Staff pay is switched off.');
    expect(await s.t.run(ctx => ctx.db.query('payProgrammeVersions').take(1))).toEqual([]);
  });

  it('refuses stale, invalid, unchanged, mixed and badly dated saves, and rate changes without a reason', async () => {
    const s = await setup();
    await s.ladder();
    const before = await s.current();
    await s.save(p => { p.metrics.lateCancelHours = 12; });
    await expect(s.owner.mutation(api.services.pay.programme.save, {
      expectedVersion: before.version, expectedInForce: before.inForceVersion, expectedScheduled: before.scheduled.map(row => row.version),
      programme: { ...before.programme, metrics: { ...before.programme.metrics, rebookWindowDays: 90 } },
    })).rejects.toThrow('These pay settings changed');
    await expect(s.save(p => { p.metrics.rebookWindowDays = 7; })).rejects.toThrow('Rebook window: 14–180 days.');
    await expect(s.save(() => {})).rejects.toThrow('Nothing changed');
    const rerate = (p: PayProgramme) => { p.groups[0]!.rates.product = pct(500); };
    await expect(s.save(rerate)).rejects.toThrow('reason');
    await expect(s.save(rerate, { reason: '   ' })).rejects.toThrow('reason');
    await expect(s.save(rerate, { reason: 'x'.repeat(501) })).rejects.toThrow('1–500');
    await expect(s.save(p => { rerate(p); p.groups[0]!.name = 'Junior'; }, { reason: 'Both at once' })).rejects.toThrow('Save rates separately');
    await expect(s.save(p => { p.groups.find(g => g.id === 'none')!.name = 'Nothing'; })).rejects.toThrow('can’t be renamed or removed');
    await expect(s.save(p => { p.metrics.rebookWindowDays = 90; }, { effectiveFrom: addDays(today(), 3) })).rejects.toThrow('Only rates, bonuses and level groups can start on a later date.');
    await expect(s.save(rerate, { reason: 'Later', effectiveFrom: addDays(today(), 366) })).rejects.toThrow('within the next year');
    await expect(s.save(rerate, { reason: 'Earlier', effectiveFrom: addDays(today(), -1) })).rejects.toThrow('within the next year');

    // A new group with its rates is one rate change that applies today.
    const desk: Group = { id: 'desk', name: 'Front desk', rates: { ...noRates(), product: pct(300) }, overrides: [] };
    await expect(s.save(p => { p.groups.unshift(desk); }, { reason: 'Desk sells', effectiveFrom: addDays(today(), 5) })).rejects.toThrow('applies today');
    await expect(s.save(p => { p.groups.unshift(desk); })).rejects.toThrow('reason');
    expect(await s.save(p => { p.groups.unshift(desk); }, { reason: 'Desk sells' })).toEqual({ version: 4 });
    expect((await s.current()).programme.groups[0]).toEqual(desk);
  });

  it('starts a rate change on the 1st of next month by default and keeps it out of force until then', async () => {
    const s = await setup();
    await s.ladder();
    expect(await s.save(p => { p.groups[0]!.rates.service = pct(800); }, { reason: 'New year rates' })).toEqual({ version: 3 });
    const now = await s.current();
    expect(now.programme.groups[0]!.rates.service).toEqual(pct(500));
    expect(now).toMatchObject({
      version: 3, inForceVersion: 2,
      scheduled: [{ version: 3, effectiveFrom: '2027-01-01', reason: 'New year rates', changes: [{ path: 'groups.starter.rates', before: 'Service 5%', after: 'Service 8%' }] }],
    });
    const inForceAt = (at: number) => s.t.run(ctx => payProgrammeAt(ctx, at));
    clock = resortMidnight('2027-01-01') - 1;
    expect((await inForceAt(clock)).version).toBe(2);
    clock = resortMidnight('2027-01-01');
    expect(await inForceAt(clock)).toMatchObject({ version: 3, effectiveFrom: '2027-01-01', defaults: false });
    expect((await s.current()).programme.groups[0]!.rates.service).toEqual(pct(800));
    // Any version stays readable by number; 0 is the defaults.
    expect((await s.t.run(ctx => payProgrammeVersion(ctx, 2)))!.programme.groups[0]!.rates.service).toEqual(pct(500));
    expect(await s.t.run(ctx => payProgrammeVersion(ctx, 0))).toMatchObject({ version: 0, programme: PAY_DEFAULTS, defaults: true });
    expect(await s.t.run(ctx => payProgrammeVersion(ctx, 99))).toBeNull();
  });

  it('carries a change that applies now into a scheduled version, undoes within a minute and cancels a scheduled change', async () => {
    const s = await setup();
    await s.ladder();
    const scheduled = await s.save(p => { p.groups[0]!.rates.service = pct(800); }, { reason: 'New year rates', effectiveFrom: '2027-01-01' });
    const instant = await s.save(p => { p.levels[0]!.name = 'Junior'; });
    const rebased = (await s.row(scheduled.version))!;
    expect(rebased.programme.levels[0]!.name).toBe('Junior');
    expect(rebased.programme.groups[0]!.rates.service).toEqual(pct(800));
    expect(rebased.changes).toEqual([
      { path: 'groups.starter.rates', before: 'Service 5%', after: 'Service 8%' },
      {
        path: 'levels.trainee', from: instant.version,
        before: 'Trainee · Bronze · suggested ฿12,000 a month', after: 'Junior · Bronze · suggested ฿12,000 a month',
      },
    ]);

    // One pending start date per row: a second scheduled rate replaces the first; its Undo brings the first back.
    const replacing = await s.save(p => { p.groups[0]!.rates.service = pct(900); }, { reason: 'Even better', effectiveFrom: '2027-02-01' });
    expect(await s.row(scheduled.version)).toMatchObject({ status: 'cancelled', replacedBy: replacing.version });
    await s.undo(replacing.version);
    expect(await s.row(scheduled.version)).toMatchObject({ status: 'active' });

    clock += 30_000;
    await expect(s.undo(instant.version)).rejects.toThrow('A later change was saved');
    const late = await s.save(p => { p.metrics.lateCancelHours = 12; });
    await s.undo(late.version);
    expect((await s.current()).programme.metrics.lateCancelHours).toBe(24);
    await expect(s.undo(late.version)).rejects.toThrow('already undone');
    const later = await s.save(p => { p.metrics.lateCancelHours = 6; });
    clock += 61_000;
    await expect(s.undo(later.version)).rejects.toThrow('only available for a minute');

    await expect(s.cancel(later.version)).rejects.toThrow('hasn’t started');
    await s.cancel(scheduled.version);
    expect((await s.current()).scheduled).toEqual([]);
    clock = resortMidnight('2027-01-01');
    expect((await s.current()).programme.groups[0]!.rates.service).toEqual(pct(500));
    expect((await s.history()).map(r => [r.version, r.status])).toEqual([
      [7, 'active'], [6, 'undone'], [5, 'undone'], [4, 'active'], [3, 'cancelled'], [2, 'active'], [1, 'active'],
    ]);
  });

  it.each(['cancel', 'undo'] as const)('rejects a stale save after a scheduled %s', async action => {
    const s = await setup();
    await s.ladder();
    const january = await s.save(p => { p.groups[0]!.rates.service = pct(800); }, { reason: 'January' });
    const february = await s.save(p => { p.levels[0]!.groupId = 'none'; }, { reason: 'February', effectiveFrom: '2027-02-01' });
    const before = await s.current();
    if (action === 'cancel') await s.cancel(january.version);
    else await s.undo(february.version);
    await expect(s.owner.mutation(api.services.pay.programme.save, {
      expectedVersion: before.version, expectedInForce: before.inForceVersion, expectedScheduled: before.scheduled.map(row => row.version),
      programme: { ...before.programme, metrics: { ...before.programme.metrics, rebookWindowDays: 90 } },
    })).rejects.toThrow('These pay settings changed');
    await expect(s.save(p => { p.metrics.rebookWindowDays = 90; })).resolves.toEqual({ version: february.version + 1 });
  });

  it('records the original rate when replacing a rate carried by an intervening scheduled version', async () => {
    const s = await setup();
    await s.ladder();
    await s.save(p => { p.groups[0]!.rates.service = pct(800); }, { reason: 'January' });
    await s.save(p => { p.levels[0]!.groupId = 'none'; }, { reason: 'February', effectiveFrom: '2027-02-01' });
    const march = await s.save(p => { p.groups[0]!.rates.service = pct(900); }, { reason: 'March', effectiveFrom: '2027-03-01' });
    const audit = await s.owner.query(api.settings.recordHistory.list, { entityType: 'staffPayProgramme', paginationOpts: page });
    const changes = [{ path: 'groups.starter.rates', before: 'Service 5%', after: 'Service 9%' }];
    expect((await s.row(march.version))?.changes).toEqual(changes);
    expect(audit.page[0]?.after).toMatchObject({ version: march.version, changes });
  });

  it('does not revive an explicitly cancelled change on undo of a partial replacement', async () => {
    const s = await setup();
    await s.ladder();
    const original = await s.save(p => {
      p.groups[0]!.rates.service = pct(800);
      p.levels[0]!.groupId = 'none';
    }, { reason: 'January' });
    const replacement = await s.save(p => { p.groups[0]!.rates.service = pct(900); }, { reason: 'February', effectiveFrom: '2027-02-01' });
    await s.cancel(original.version);
    await s.undo(replacement.version);
    expect((await s.current()).scheduled).toEqual([]);
  });

  it('refuses undo after a scheduled version has already inherited the change at midnight', async () => {
    const s = await setup();
    await s.ladder();
    await s.save(p => { p.groups[0]!.rates.service = pct(800); }, { reason: 'January' });
    clock = resortMidnight('2027-01-01') - 10000;
    const instant = await s.save(p => { p.levels[0]!.name = 'Junior'; });
    clock += 20000;
    await expect(s.undo(instant.version)).rejects.toThrow('Another version has started');
    expect((await s.current()).programme.levels[0]!.name).toBe('Junior');
  });

  it('refuses to remove a level or group someone is on or will be on, or a group with a rate change waiting', async () => {
    const s = await setup();
    await s.ladder();
    await s.save(p => { p.groups.unshift({ id: 'desk', name: 'Front desk', rates: noRates(), overrides: [] }); });
    const ying = await s.addStaff('Ying');
    const fah = await s.addStaff('Fah');
    await s.owner.mutation(api.services.pay.plans.set, { staffId: ying, expectedLatestRowId: null, change: { levelId: 'trainee' }, effectiveFrom: today(), reason: 'Starts as a trainee' });
    // Starts on the 1st of next month.
    await s.owner.mutation(api.services.pay.plans.set, { staffId: fah, expectedLatestRowId: null, change: { group: { groupId: 'desk' } }, reason: 'Moves to the desk' });
    expect((await s.current()).usage).toEqual({ levels: { trainee: 1 }, groups: { starter: 1, none: 1 } });

    await expect(s.save(p => { p.levels = []; })).rejects.toThrow('Someone is on this level');
    await expect(s.save(p => { p.groups = p.groups.filter(g => g.id !== 'desk'); })).rejects.toThrow('Someone earns in this group');
    await expect(s.save(p => { p.groups = p.groups.filter(g => g.id !== 'starter'); }, { reason: 'Gone' })).rejects.toThrow('pick a commission group that exists');

    await s.save(p => { p.groups.unshift({ id: 'spare', name: 'Spare', rates: noRates(), overrides: [] }); });
    const trial = await s.save(p => { p.groups[0]!.rates.product = pct(200); }, { reason: 'Trial', effectiveFrom: addDays(today(), 3) });
    await expect(s.save(p => { p.groups = p.groups.filter(g => g.id !== 'spare'); })).rejects.toThrow('waiting for its start date');
    await s.cancel(trial.version);
    await s.save(p => { p.groups = p.groups.filter(g => g.id !== 'spare'); });
    expect((await s.current()).programme.groups.map(g => g.id)).toEqual(['desk', 'starter', 'none']);
  });

  it('counts archived people’s plans when a level is removed, and refuses an undo that would remove a level in use', async () => {
    const s = await setup();
    await s.ladder();
    const added = await s.save(p => { p.levels.push({ id: 'senior', name: 'Senior', metal: 'gold', salary: 1_800_000, groupId: 'starter' }); });
    const nok = await s.addStaff('Nok');
    await s.owner.mutation(api.services.pay.plans.set, { staffId: nok, expectedLatestRowId: null, change: { levelId: 'senior' }, effectiveFrom: today(), reason: 'Senior from today' });
    await expect(s.undo(added.version)).rejects.toThrow('Someone is on this level');
    expect((await s.current()).programme.levels.map(l => l.id)).toEqual(['trainee', 'senior']);

    await s.t.run(ctx => ctx.db.patch(nok, { status: 'archived' }));
    expect((await s.current()).usage).toEqual({ levels: {}, groups: {} });
    await expect(s.save(p => { p.levels = p.levels.filter(l => l.id !== 'senior'); })).rejects.toThrow('Someone is on this level');
    await s.t.run(async ctx => {
      const rows = await ctx.db.query('staffPayPlans').withIndex('by_staffId_and_effectiveFrom', q => q.eq('staffId', nok)).collect();
      for (const row of rows) await ctx.db.patch(row._id, { status: 'cancelled' });
    });
    await s.save(p => { p.levels = p.levels.filter(l => l.id !== 'senior'); });
    expect((await s.current()).programme.levels.map(l => l.id)).toEqual(['trainee']);
  });

  it('refuses a raise saved with a new group, and saves each on its own', async () => {
    const s = await setup();
    await s.ladder();
    const desk: Group = { id: 'desk', name: 'Front desk', rates: { ...noRates(), product: pct(300) }, overrides: [] };
    const raiseAndAdd = (p: PayProgramme) => { p.groups[0]!.rates.service = pct(900); p.groups.unshift(desk); };
    await expect(s.save(raiseAndAdd, { reason: 'Both' })).rejects.toThrow('Add or remove a group or challenge in a save of its own');
    await expect(s.save(raiseAndAdd, { reason: 'Both', effectiveFrom: today() })).rejects.toThrow('Add or remove a group or challenge in a save of its own');
    expect(await s.save(p => { p.groups.unshift(desk); }, { reason: 'Desk sells' })).toEqual({ version: 3 });
    expect(await s.save(p => { p.groups[1]!.rates.service = pct(900); }, { reason: 'Raise' })).toEqual({ version: 4 });
    const now = await s.current();
    expect(now.programme.groups.map(g => [g.id, g.rates.service])).toEqual([['desk', none], ['starter', pct(500)], ['none', none]]);
    expect(now.scheduled).toMatchObject([{ version: 4, effectiveFrom: '2027-01-01', changes: [{ path: 'groups.starter.rates' }] }]);
  });

  it('treats a level’s group as a rate change, and says how to move a level off a group being removed', async () => {
    const s = await setup();
    await s.ladder();
    await s.save(p => { p.groups.unshift({ id: 'desk', name: 'Front desk', rates: noRates(), overrides: [] }); });
    const move = (p: PayProgramme) => { p.levels[0]!.groupId = 'desk'; };
    await expect(s.save(move)).rejects.toThrow('reason');
    await expect(s.save(p => { move(p); p.levels[0]!.name = 'Junior'; }, { reason: 'Both' })).rejects.toThrow('Save rates separately');
    await expect(s.save(p => { move(p); p.groups = p.groups.filter(g => g.id !== 'starter'); }, { reason: 'Swap' }))
      .rejects.toThrow('Move the level to its new group first, with a reason and a start date. Remove the old group once the move has started.');
    expect(await s.save(move, { reason: 'Trainees work the desk' })).toEqual({ version: 4 });
    expect(await s.current()).toMatchObject({
      inForceVersion: 3,
      scheduled: [{ version: 4, effectiveFrom: '2027-01-01', changes: [{ path: 'levels.trainee.groupId', before: 'starter', after: 'desk' }] }],
    });
    expect((await s.current()).programme.levels[0]!.groupId).toBe('starter');
    // The move waits for its start date, so the group it moves to can't go.
    await expect(s.save(p => { p.groups = p.groups.filter(g => g.id !== 'desk'); })).rejects.toThrow('waiting for its start date');
    await s.cancel(4);
    const later = await s.save(move, { reason: 'Later', effectiveFrom: addDays(today(), 10) });
    expect(await s.row(later.version)).toMatchObject({ effectiveFrom: addDays(today(), 10), money: true });
    clock = resortMidnight(addDays(today(), 10));
    expect((await s.current()).programme.levels[0]!.groupId).toBe('desk');
    await s.save(p => { p.groups = p.groups.filter(g => g.id !== 'starter'); }, { reason: 'Starter retired' });
    expect((await s.current()).programme.groups.map(g => g.id)).toEqual(['desk', 'none']);
  });

  it('saves a level reorder on its own or with other changes, and undoes it', async () => {
    const s = await setup();
    await s.ladder();
    await s.save(p => {
      p.levels.push({ id: 'therapist', name: 'Therapist', metal: 'silver', salary: 1_500_000, groupId: 'starter' });
      p.levels.push({ id: 'senior', name: 'Senior', metal: 'gold', salary: 1_800_000, groupId: 'starter' });
    });
    const ids = async () => (await s.current()).programme.levels.map(l => l.id);
    const swap = (p: PayProgramme) => { p.levels = [p.levels[1]!, p.levels[0]!, p.levels[2]!]; };
    const alone = await s.save(swap);
    expect(await ids()).toEqual(['therapist', 'trainee', 'senior']);
    expect((await s.history())[0]).toMatchObject({
      version: alone.version, money: false,
      changes: [{ path: 'levels.order', before: 'trainee → therapist → senior', after: 'therapist → trainee → senior' }],
    });
    await s.undo(alone.version);
    expect(await ids()).toEqual(['trainee', 'therapist', 'senior']);
    await s.save(p => { swap(p); p.levels[2]!.name = 'Lead'; });
    expect(await ids()).toEqual(['therapist', 'trainee', 'senior']);
    expect((await s.history())[0]!.changes.map(c => c.path)).toEqual(['levels.senior', 'levels.order']);
  });

  it('adds and removes a challenge as a bonus change that applies today', async () => {
    const s = await setup();
    const rush = { id: 'dec', month: '2026-12', title: 'Rebook rush', metric: 'servicesDone', target: 40, amount: 100_000, who: { kind: 'everyone' }, mode: 'team' } as const;
    const add = (p: PayProgramme) => { p.challenges.push(rush); };
    await expect(s.save(add)).rejects.toThrow('reason');
    await expect(s.save(add, { reason: 'December push', effectiveFrom: addDays(today(), 1) })).rejects.toThrow('applies today');
    expect(await s.save(add, { reason: 'December push' })).toEqual({ version: 1 });
    expect(await s.current()).toMatchObject({ inForceVersion: 1, scheduled: [], programme: { challenges: [rush] } });
    expect((await s.history())[0]).toMatchObject({ money: true, effectiveFrom: today(), changes: [{ path: 'challenges.dec' }, { path: 'challenges.dec.amount', before: 'None', after: '฿1,000' }] });
    await expect(s.save(p => { p.challenges = []; })).rejects.toThrow('reason');
    expect(await s.save(p => { p.challenges = []; }, { reason: 'Too easy' })).toEqual({ version: 2 });
    expect((await s.current()).programme.challenges).toEqual([]);
  });

  it('lists history newest first and keeps pay record history owner-only', async () => {
    const s = await setup();
    const manager = await s.desk('manager');
    await s.ladder();
    await s.save(p => { p.staffView.selfView = true; });
    const rows = await s.history();
    expect(rows.map(r => [r.version, r.money, r.status])).toEqual([[3, false, 'active'], [2, true, 'active'], [1, false, 'active']]);
    expect(rows[1]).toMatchObject({
      savedByEmail: 'owner@example.com', reason: 'Opening rates', effectiveFrom: today(),
      changes: [{ path: 'groups.starter.rates', before: 'None', after: 'Service 5%' }],
    });
    expect(rows[0]!.changes).toEqual([{ path: 'staffView.selfView', before: 'Off', after: 'On' }]);

    const list = (who: typeof s.owner, entityType: string) =>
      who.query(api.settings.recordHistory.list, { entityType, paginationOpts: { numItems: 10, cursor: null } });
    expect((await list(s.owner, 'staffPayProgramme')).page.map(r => r.kind)).toEqual(['saved', 'saved', 'saved']);
    for (const entityType of ['staffPayProgramme', 'staffPayPlan', 'staffPayRequest', 'staffPayMonth', 'commissionSource'])
      await expect(list(manager, entityType)).rejects.toThrow('Not authorized');
  });
});
