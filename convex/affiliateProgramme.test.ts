// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';
import { addDays } from './shared/dates';
import { PROGRAMME_DEFAULTS, type ProgrammeSettings } from './shared/referralProgram';
import { resortMidnight, resortTodayIso } from './shared/time';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const START = Date.parse('2026-11-07T10:00:00Z');
let clock = START;

beforeEach(() => {
  clock = START;
  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  type User = typeof owner;
  const staff = async (role: 'manager' | 'marketer' | 'finance') => {
    const email = `${role}@example.com`;
    await owner.mutation(api.marketing.access.setGrant, { expectedGrant: null, email, role });
    const user = t.withIdentity({ emailVerified: true, email, tokenIdentifier: email });
    await user.mutation(api.marketing.access.claimInvite, {});
    return user;
  };
  const current = (who: User = owner) => who.query(api.marketing.program.current, {});
  /** Saves the settings in force with one edit, as the Settings screen does. */
  const save = async (who: User, edit: (settings: ProgrammeSettings) => void, extra: { reason?: string; effectiveFrom?: string; adoptDefaults?: boolean } = {}) => {
    const now = await current(who);
    const settings = structuredClone(now.settings);
    edit(settings);
    return who.mutation(api.marketing.program.save, { expectedVersion: now.version, expectedInForce: now.inForceVersion, settings, ...extra });
  };
  const undo = (who: User, version: number) => who.mutation(api.marketing.program.undo, { version });
  const row = (version: number) =>
    t.run(ctx => ctx.db.query('affiliateProgramVersions').withIndex('by_version', q => q.eq('version', version)).unique());
  const history = async (who: User = owner) =>
    (await who.query(api.marketing.program.history, { paginationOpts: { numItems: 20, cursor: null } })).page;
  return { t, owner, staff, current, save, undo, row, history };
}

const today = () => resortTodayIso(clock);

describe('affiliate programme settings', () => {
  it('reads the defaults and refuses every change while the switch is off', async () => {
    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', '');
    const s = await setup();
    expect(await s.current()).toMatchObject({
      enabled: false, version: 0, inForceVersion: 0, defaultsInUse: true, settings: PROGRAMME_DEFAULTS, scheduled: [],
    });
    await expect(s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: 'Longer hold' })).rejects.toThrow('not switched on');
    await expect(s.undo(s.owner, 1)).rejects.toThrow('not switched on');
    await expect(s.owner.mutation(api.marketing.program.cancelScheduled, { version: 1 })).rejects.toThrow('not switched on');
    expect(await s.t.run(ctx => ctx.db.query('affiliateProgramVersions').take(1))).toEqual([]);
  });

  it('lets only the owner change money and owner rows, with a reason for money; managers change sharing rows', async () => {
    const s = await setup();
    const manager = await s.staff('manager');
    const marketer = await s.staff('marketer');
    const finance = await s.staff('finance');
    expect(await s.current(manager)).toMatchObject({ canEdit: true, canEditMoney: false });
    expect(await s.current(marketer)).toMatchObject({ canEdit: false, canEditMoney: false });
    expect(await s.current()).toMatchObject({ canEdit: true, canEditMoney: true });

    // Sharing rows: owner or manager, no reason needed.
    expect(await s.save(manager, x => { x.invites.channels = x.invites.channels.slice(0, 1); })).toEqual({ version: 1 });
    expect(await s.save(manager, x => { x.attribution.deviceLimit = 5; })).toEqual({ version: 2 });
    // Money rows and owner rows: owner only.
    await expect(s.save(manager, x => { x.payouts.holdDays = 21; }, { reason: 'Longer hold' })).rejects.toThrow('Only the owner');
    await expect(s.save(manager, x => { x.portal.showAmounts = true; })).rejects.toThrow('Only the owner');
    await expect(s.save(marketer, x => { x.attribution.deviceLimit = 4; })).rejects.toThrow();
    await expect(s.save(finance, x => { x.attribution.deviceLimit = 4; })).rejects.toThrow();
    // Money needs a reason; owner rows that apply now don't.
    await expect(s.save(s.owner, x => { x.payouts.holdDays = 21; })).rejects.toThrow('reason');
    await expect(s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: '   ' })).rejects.toThrow('reason');
    expect(await s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: 'Longer hold for refunds' })).toEqual({ version: 3 });
    expect(await s.save(s.owner, x => { x.portal.showAmounts = true; })).toEqual({ version: 4 });

    const now = await s.current();
    expect(now).toMatchObject({ version: 4, inForceVersion: 4, defaultsInUse: false, effectiveFrom: today() });
    expect(now.settings.payouts.holdDays).toBe(21);
    expect(now.settings.portal.showAmounts).toBe(true);
    expect(now.settings.attribution.deviceLimit).toBe(5);
    expect(now.settings.invites.channels).toHaveLength(1);
  });

  it('refuses stale, invalid, unchanged and badly dated saves', async () => {
    const s = await setup();
    const before = await s.current();
    await s.save(s.owner, x => { x.portal.showAmounts = true; });
    await expect(s.owner.mutation(api.marketing.program.save, {
      expectedVersion: before.version, expectedInForce: before.inForceVersion,
      settings: { ...before.settings, portal: { ...before.settings.portal, showDates: false } },
    })).rejects.toThrow('These settings changed');
    await expect(s.save(s.owner, x => { x.invites.capPerYear = 0; }, { reason: 'No more rewards' })).rejects.toThrow('Yearly cap');
    await expect(s.save(s.owner, x => { x.payouts.holdDays = 61; }, { reason: 'Very long hold' })).rejects.toThrow('Hold: 0–60 days');
    await expect(s.save(s.owner, () => {})).rejects.toThrow('Nothing changed');
    await expect(s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: 'x'.repeat(501) })).rejects.toThrow('1–500');
    await expect(s.save(s.owner, x => { x.portal.showDates = false; }, { effectiveFrom: addDays(today(), 3) })).rejects.toThrow('Only money rules');
    await expect(s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: 'Later', effectiveFrom: addDays(today(), 366) })).rejects.toThrow('within the next year');
    await expect(s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: 'Earlier', effectiveFrom: addDays(today(), -1) })).rejects.toThrow('within the next year');
  });

  it('saves the defaults unchanged once (owner only, with a reason, starting now); then an unchanged save is NO_CHANGE', async () => {
    const s = await setup();
    const manager = await s.staff('manager');
    const adopt = (who: typeof s.owner, extra: { reason?: string; effectiveFrom?: string } = {}) =>
      s.save(who, () => {}, { adoptDefaults: true, ...extra });
    await expect(s.save(s.owner, () => {}, { reason: 'Keep these' })).rejects.toThrow('Nothing changed');
    await expect(adopt(manager, { reason: 'Keep these' })).rejects.toThrow('Only the owner');
    await expect(adopt(s.owner)).rejects.toThrow('reason');
    await expect(adopt(s.owner, { reason: 'Keep these', effectiveFrom: addDays(today(), 3) })).rejects.toThrow('Only money rules');
    expect(await s.t.run(ctx => ctx.db.query('affiliateProgramVersions').take(1))).toEqual([]);

    expect(await adopt(s.owner, { reason: 'Keep these' })).toEqual({ version: 1 });
    expect(await s.current()).toMatchObject({
      version: 1, inForceVersion: 1, defaultsInUse: false, effectiveFrom: today(), settings: PROGRAMME_DEFAULTS,
    });
    expect((await s.history())[0]).toMatchObject({ version: 1, changes: [], money: false, reason: 'Keep these', status: 'active' });
    await expect(adopt(s.owner, { reason: 'Again' })).rejects.toThrow('Nothing changed');
    await expect(s.save(s.owner, () => {}, { reason: 'Again' })).rejects.toThrow('Nothing changed');

    // Undo puts the defaults back in use, so they can be saved again.
    await s.undo(s.owner, 1);
    expect(await s.current()).toMatchObject({ version: 1, inForceVersion: 0, defaultsInUse: true });
    expect(await adopt(s.owner, { reason: 'Keep these after all' })).toEqual({ version: 2 });
    // A real change with the flag is an ordinary save.
    expect(await s.save(s.owner, x => { x.portal.showAmounts = true; }, { adoptDefaults: true })).toEqual({ version: 3 });
  });

  it('keeps a scheduled money change out of force until its day, rebases it on later saves, replaces and cancels it', async () => {
    const s = await setup();
    const manager = await s.staff('manager');
    const start = addDays(today(), 7);
    expect(await s.save(s.owner, x => { x.invites.reward = { kind: 'fixed', amount: 80_000 }; }, { reason: 'Bigger reward', effectiveFrom: start }))
      .toEqual({ version: 1 });
    let now = await s.current();
    expect(now.settings.invites.reward).toEqual(PROGRAMME_DEFAULTS.invites.reward);
    expect(now).toMatchObject({
      version: 1, inForceVersion: 0, defaultsInUse: true,
      scheduled: [{ version: 1, effectiveFrom: start, reason: 'Bigger reward', changes: [{ path: 'invites.reward', before: '฿500 credit', after: '฿800 credit' }] }],
    });

    // A save that applies now is carried into the scheduled version ("also includes v2").
    await s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: 'Longer hold' });
    const rebased = (await s.row(1))!;
    expect(rebased.settings.payouts.holdDays).toBe(21);
    expect(rebased.settings.invites.reward).toEqual({ kind: 'fixed', amount: 80_000 });
    expect(rebased.changes).toEqual([
      { path: 'invites.reward', before: '฿500 credit', after: '฿800 credit' },
      { path: 'payouts.holdDays', before: '14 days', after: '21 days', from: 2 },
    ]);
    // Changing it back drops the carried row.
    await s.save(s.owner, x => { x.payouts.holdDays = 14; }, { reason: 'Back to two weeks' });
    expect((await s.row(1))!.changes).toEqual([{ path: 'invites.reward', before: '฿500 credit', after: '฿800 credit' }]);

    // One pending start date per row: a second scheduled reward replaces the first.
    expect(await s.save(s.owner, x => { x.invites.reward = { kind: 'fixed', amount: 90_000 }; }, { reason: 'Even bigger', effectiveFrom: addDays(today(), 10) }))
      .toEqual({ version: 4 });
    expect(await s.row(1)).toMatchObject({ status: 'cancelled', replacedBy: 4 });
    expect((await s.current()).scheduled.map(row => row.version)).toEqual([4]);

    // Only the owner cancels a change that hasn't started.
    await expect(manager.mutation(api.marketing.program.cancelScheduled, { version: 4 })).rejects.toThrow();
    await expect(s.owner.mutation(api.marketing.program.cancelScheduled, { version: 3 })).rejects.toThrow('hasn’t started');
    await s.owner.mutation(api.marketing.program.cancelScheduled, { version: 4 });
    expect((await s.current()).scheduled).toEqual([]);
    expect((await s.history()).map(row => [row.version, row.status])).toEqual([[4, 'cancelled'], [3, 'active'], [2, 'active'], [1, 'cancelled']]);

    // A scheduled change takes effect at the resort's midnight on its start date.
    const later = addDays(today(), 5);
    const { version } = await s.save(s.owner, x => { x.payouts.minPayout = 100_000; }, { reason: 'Fewer transfers', effectiveFrom: later });
    clock = resortMidnight(later) - 1;
    expect((await s.current()).settings.payouts.minPayout).toBe(PROGRAMME_DEFAULTS.payouts.minPayout);
    clock = resortMidnight(later);
    now = await s.current();
    expect(now).toMatchObject({ inForceVersion: version, effectiveFrom: later, scheduled: [] });
    expect(now.settings.payouts.minPayout).toBe(100_000);
  });

  it('refuses a document edited from a version that stopped being in force when a scheduled change started', async () => {
    const s = await setup();
    const start = addDays(today(), 3);
    await s.save(s.owner, x => { x.invites.reward = { kind: 'fixed', amount: 80_000 }; }, { reason: 'Bigger reward', effectiveFrom: start });
    const stale = await s.current();
    expect(stale).toMatchObject({ version: 1, inForceVersion: 0 });
    clock = resortMidnight(start) + 1_000;
    // Still the newest version number, but the document holds the old reward: saving it would undo the change.
    const next = structuredClone(stale.settings);
    next.payouts.holdDays = 21;
    await expect(s.owner.mutation(api.marketing.program.save, {
      expectedVersion: stale.version, expectedInForce: stale.inForceVersion, settings: next, reason: 'Longer hold',
    })).rejects.toThrow('These settings changed');
    let now = await s.current();
    expect(now).toMatchObject({ version: 1, inForceVersion: 1 });
    expect(now.settings.invites.reward).toEqual({ kind: 'fixed', amount: 80_000 });
    // Loaded again, the same edit keeps the scheduled values.
    expect(await s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: 'Longer hold' })).toEqual({ version: 2 });
    now = await s.current();
    expect(now.settings.invites.reward).toEqual({ kind: 'fixed', amount: 80_000 });
    expect(now.settings.payouts.holdDays).toBe(21);
  });

  it('takes over only the rows a new scheduled save changes, and Undo gives them back', async () => {
    const s = await setup();
    const springFrom = addDays(today(), 7);
    const summerFrom = addDays(today(), 10);
    const spring = await s.save(s.owner, x => {
      x.invites.reward = { kind: 'fixed', amount: 80_000 };
      x.payouts.holdDays = 21;
    }, { reason: 'Spring rules', effectiveFrom: springFrom });
    const summer = await s.save(s.owner, x => { x.invites.reward = { kind: 'fixed', amount: 90_000 }; }, { reason: 'Even bigger', effectiveFrom: summerFrom });
    let first = (await s.row(spring.version))!;
    // Spring keeps its hold and drops its reward, which now starts with summer.
    expect(first).toMatchObject({ status: 'active', replacedBy: summer.version });
    expect(first.settings.invites.reward).toEqual(PROGRAMME_DEFAULTS.invites.reward);
    expect(first.settings.payouts.holdDays).toBe(21);
    expect(first.changes).toEqual([
      { path: 'invites.reward', before: '฿500 credit', after: '฿800 credit', replacedBy: summer.version, replacedValue: expect.any(String) },
      { path: 'payouts.holdDays', before: '14 days', after: '21 days' },
    ]);
    expect((await s.current()).scheduled.map(row => [row.version, row.changes.map(change => change.path)])).toEqual([
      [spring.version, ['payouts.holdDays']], [summer.version, ['invites.reward']],
    ]);
    const shown = (await s.history()).find(row => row.version === spring.version)!;
    expect(shown.changes[0]).toEqual({ path: 'invites.reward', before: '฿500 credit', after: '฿800 credit', replacedBy: summer.version });

    clock = resortMidnight(springFrom);
    expect((await s.current()).settings).toMatchObject({ invites: { reward: PROGRAMME_DEFAULTS.invites.reward }, payouts: { holdDays: 21 } });
    clock = resortMidnight(summerFrom);
    expect((await s.current()).settings).toMatchObject({ invites: { reward: { kind: 'fixed', amount: 90_000 } }, payouts: { holdDays: 21 } });

    clock = START + 10_000;
    await s.undo(s.owner, summer.version);
    first = (await s.row(spring.version))!;
    expect(first.replacedBy).toBeUndefined();
    expect(first.settings.invites.reward).toEqual({ kind: 'fixed', amount: 80_000 });
    expect(first.changes).toEqual([
      { path: 'invites.reward', before: '฿500 credit', after: '฿800 credit' },
      { path: 'payouts.holdDays', before: '14 days', after: '21 days' },
    ]);
    expect((await s.current()).scheduled.map(row => row.version)).toEqual([spring.version]);
  });

  it('puts values back into later scheduled versions on undo and cancel, naming only active versions', async () => {
    const s = await setup();
    const own = { path: 'invites.reward', before: '฿500 credit', after: '฿800 credit' };
    const later = await s.save(s.owner, x => { x.invites.reward = { kind: 'fixed', amount: 80_000 }; }, { reason: 'Bigger reward', effectiveFrom: addDays(today(), 10) });
    const sooner = await s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: 'Longer hold', effectiveFrom: addDays(today(), 5) });
    expect((await s.row(later.version))!.changes).toEqual([own, { path: 'payouts.holdDays', before: '14 days', after: '21 days', from: sooner.version }]);

    // An even sooner hold takes the row over: the later version now includes it from there.
    const soonest = await s.save(s.owner, x => { x.payouts.holdDays = 30; }, { reason: 'Longest hold', effectiveFrom: addDays(today(), 3) });
    expect(await s.row(sooner.version)).toMatchObject({ status: 'cancelled', replacedBy: soonest.version });
    expect((await s.row(later.version))!.changes).toEqual([own, { path: 'payouts.holdDays', before: '14 days', after: '30 days', from: soonest.version }]);

    // Undo: the replaced version comes back and the later one names it again, not the undone save.
    await s.undo(s.owner, soonest.version);
    expect(await s.row(sooner.version)).toMatchObject({ status: 'active' });
    let last = (await s.row(later.version))!;
    expect(last.changes).toEqual([own, { path: 'payouts.holdDays', before: '14 days', after: '21 days', from: sooner.version }]);
    expect(last.settings.payouts.holdDays).toBe(21);

    // A change that applies now is carried in, and its undo takes it back out.
    const instant = await s.save(s.owner, x => { x.attribution.deviceLimit = 5; });
    expect((await s.row(later.version))!.changes).toContainEqual({ path: 'attribution.deviceLimit', before: '3 a week', after: '5 a week', from: instant.version });
    await s.undo(s.owner, instant.version);
    last = (await s.row(later.version))!;
    expect(last.settings.attribution.deviceLimit).toBe(3);
    const named = (await s.t.run(ctx => ctx.db.query('affiliateProgramVersions').take(20))).flatMap(row => row.changes.map(change => change.from));
    expect(named).not.toContain(soonest.version);
    expect(named).not.toContain(instant.version);

    // Cancelling the sooner version puts the default hold back into the later one.
    await s.owner.mutation(api.marketing.program.cancelScheduled, { version: sooner.version });
    last = (await s.row(later.version))!;
    expect(last.changes).toEqual([own]);
    expect(last.settings.payouts.holdDays).toBe(PROGRAMME_DEFAULTS.payouts.holdDays);
  });

  it('undoes only the saver’s own newest change, within a minute', async () => {
    const s = await setup();
    const manager = await s.staff('manager');
    const first = await s.save(s.owner, x => { x.attribution.deviceLimit = 5; });
    await expect(s.undo(manager, first.version)).rejects.toThrow('Only the person who saved');
    clock += 61_000;
    await expect(s.undo(s.owner, first.version)).rejects.toThrow('only available for a minute');

    const second = await s.save(s.owner, x => { x.attribution.deviceLimit = 4; });
    const third = await s.save(manager, x => { x.invites.channels = x.invites.channels.slice(0, 2); });
    await expect(s.undo(s.owner, second.version)).rejects.toThrow('A later change was saved');
    clock += 30_000;
    await s.undo(manager, third.version);
    expect((await s.current()).settings.invites.channels).toEqual(PROGRAMME_DEFAULTS.invites.channels);
    await expect(s.undo(manager, third.version)).rejects.toThrow('already undone');
    expect((await s.history()).find(row => row.version === third.version)).toMatchObject({ status: 'undone' });
    // The token stays the newest number: a later save still works.
    expect(await s.save(s.owner, x => { x.attribution.deviceLimit = 3; })).toEqual({ version: third.version + 1 });

    // Undoing a scheduled save brings back the scheduled change it replaced.
    const replaced = await s.save(s.owner, x => { x.payouts.minPayout = 100_000; }, { reason: 'Fewer transfers', effectiveFrom: addDays(today(), 5) });
    const replacing = await s.save(s.owner, x => { x.payouts.minPayout = 200_000; }, { reason: 'Even fewer', effectiveFrom: addDays(today(), 6) });
    expect((await s.current()).scheduled.map(row => row.version)).toEqual([replacing.version]);
    await s.undo(s.owner, replacing.version);
    expect((await s.current()).scheduled.map(row => row.version)).toEqual([replaced.version]);
    const restored = (await s.row(replaced.version))!;
    expect(restored.status).toBe('active');
    expect(restored.replacedBy).toBeUndefined();
  });

  it('lists history newest first with readable changes, hiding who and why from marketers', async () => {
    const s = await setup();
    const marketer = await s.staff('marketer');
    await s.save(s.owner, x => { x.payouts.holdDays = 21; }, { reason: 'Longer hold' });
    await s.save(s.owner, x => { x.partners.types = x.partners.types.map(type => type.id === 'driver' ? { ...type, rates: { ...type.rates, spa: { kind: 'percent', bps: 1200 } } } : type); }, { reason: 'Drivers asked' });
    const rows = await s.history();
    expect(rows.map(row => [row.version, row.status, row.money])).toEqual([[2, 'active', true], [1, 'active', true]]);
    expect(rows[1]).toMatchObject({
      savedByEmail: 'owner@example.com', reason: 'Longer hold', reasonHidden: false, effectiveFrom: today(),
      changes: [{ path: 'payouts.holdDays', before: '14 days', after: '21 days' }],
    });
    expect(rows[0]!.changes).toEqual([expect.objectContaining({ path: 'partners.types.driver' })]);
    expect((await s.history(marketer))[1]).toMatchObject({ savedByEmail: 'Staff', reason: null, reasonHidden: true });
    const audit = await s.t.run(ctx => ctx.db.query('recordChanges').take(20));
    expect(audit.filter(entry => entry.entityType === 'affiliateProgram').map(entry => entry.kind)).toEqual(['saved', 'saved']);
  });
});
