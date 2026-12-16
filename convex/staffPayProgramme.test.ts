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
    return who.mutation(api.services.pay.programme.save, { expectedVersion: now.version, expectedInForce: now.inForceVersion, programme, ...extra });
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
    await expect(s.owner.mutation(api.services.pay.programme.save, { expectedVersion: 0, expectedInForce: 0, programme }))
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
      expectedVersion: before.version, expectedInForce: before.inForceVersion,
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
    await expect(s.save(p => { p.metrics.rebookWindowDays = 90; }, { effectiveFrom: addDays(today(), 3) })).rejects.toThrow('Only rate and bonus changes');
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
        before: 'Trainee · Bronze · suggested ฿12,000 a month · group starter', after: 'Junior · Bronze · suggested ฿12,000 a month · group starter',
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
      await expect(list(manager, entityType)).rejects.toThrow();
  });
});
