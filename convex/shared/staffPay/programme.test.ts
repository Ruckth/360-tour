import { describe, expect, it } from 'vitest';
import type { Id } from '../../_generated/dataModel';
import {
  METRIC_IDS, METRIC_META, PATH_KIND, PAY_DEFAULTS, SALE_TYPES, SETTING_KEYS, SYSTEM_GROUP_ID, changedPaths, diffPay, getPath,
  metricValueText, nextLevel, pathKind, payProblems, prevLevel, rateText, saveKind, setPath, settingKeyOf, valueText,
  type Group, type PayProgramme,
} from './programme';

const none = { kind: 'none' } as const;
const pct = (bps: number) => ({ kind: 'percent', bps }) as const;
const fixed = (amount: number) => ({ kind: 'fixed', amount }) as const;
const rates = (service: Group['rates']['service'] = none): Group['rates'] => ({ service, product: none, package: none, session: none, stayAddon: none });

/** A small ladder: trainee → therapist → senior, two groups, one up rule, one keep rule, one challenge. */
function ladder(): PayProgramme {
  return {
    ...structuredClone(PAY_DEFAULTS),
    levels: [
      { id: 'trainee', name: 'Trainee', metal: 'bronze', salary: 1_200_000, groupId: 'starter' },
      { id: 'therapist', name: 'Therapist', metal: 'silver', salary: 1_500_000, groupId: 'therapist' },
      { id: 'senior', name: 'Senior', metal: 'gold', salary: 1_800_000, groupId: 'therapist' },
    ],
    groups: [
      { id: 'starter', name: 'Starter', rates: rates(pct(500)), overrides: [] },
      { id: 'therapist', name: 'Therapist', rates: { ...rates(pct(1000)), session: fixed(10_000) },
        overrides: [{ saleType: 'service', scope: 'item', refId: 'svc1', label: 'Signature ritual', rate: fixed(35_000) }] },
      ...structuredClone(PAY_DEFAULTS.groups),
    ],
    rules: [
      { id: 'up1', kind: 'up', fromLevelId: 'trainee', toLevelId: 'therapist', match: 'all', months: 3, groupChange: 'auto',
        conditions: [{ metric: 'serviceSales', op: 'gte', value: 6_000_000 }, { metric: 'rebookRate', op: 'gte', value: 4000 }] },
      { id: 'keep1', kind: 'keep', levelId: 'senior', match: 'any', graceMonths: 1, conditions: [{ metric: 'lateCancels', op: 'lte', value: 2 }] },
    ],
    challenges: [{ id: 'dec', month: '2026-12', title: 'Rebook rush', metric: 'servicesDone', target: 40, amount: 100_000, who: { kind: 'everyone' }, mode: 'team' }],
  };
}

const problemsAfter = (edit: (p: PayProgramme) => void) => {
  const p = ladder();
  edit(p);
  return payProblems(p);
};

describe('pay programme defaults and metadata', () => {
  it('starts with no levels, one “No commission” group and the default windows, and passes its own checks', () => {
    expect(payProblems(PAY_DEFAULTS)).toEqual([]);
    expect(payProblems(ladder())).toEqual([]);
    expect(PAY_DEFAULTS.groups).toEqual([{ id: SYSTEM_GROUP_ID, name: 'No commission', system: true, rates: rates(), overrides: [] }]);
    expect(PAY_DEFAULTS).toMatchObject({
      levels: [], rules: [], challenges: [], staffView: { selfView: false, leaderboard: 'top3', leaderboardMetric: 'rebookRate' },
      metrics: { rebookWindowDays: 60, lateCancelHours: 24 },
    });
    expect(SALE_TYPES).toEqual(['service', 'product', 'package', 'session', 'stayAddon']);
  });

  it('labels every metric with its unit, and only sales and counts add up to a team total', () => {
    expect(METRIC_IDS.map(id => METRIC_META[id].label)).toEqual([
      'Service sales', 'Services done', 'Add-on rate', 'Rebook rate', 'Late cancels', 'Months at the shop', 'Retail sales', 'Packages sold',
    ]);
    expect(METRIC_IDS.filter(id => METRIC_META[id].additive)).toEqual(['serviceSales', 'servicesDone', 'retailSales', 'packagesSold']);
    expect([metricValueText('serviceSales', 6_000_000), metricValueText('rebookRate', 4000), metricValueText('servicesDone', 12)]).toEqual(['฿60,000', '40%', '12']);
    expect([rateText(none), rateText(pct(1000)), rateText(fixed(35_000))]).toEqual(['None', '10%', '฿350']);
  });

  it('walks the ladder in order', () => {
    const p = ladder();
    expect(nextLevel(p, null)?.id).toBe('trainee');
    expect(nextLevel(p, 'trainee')?.id).toBe('therapist');
    expect(nextLevel(p, 'senior')).toBeNull();
    expect(nextLevel(p, 'gone')).toBeNull();
    expect(prevLevel(p, 'senior')?.id).toBe('therapist');
    expect(prevLevel(p, 'trainee')).toBeNull();
    expect(prevLevel(p, null)).toBeNull();
  });
});

describe('pay programme bounds', () => {
  it('bounds rates, salaries, bonuses and metric windows', () => {
    expect(problemsAfter(p => { p.groups[0]!.rates.service = pct(0); })).toEqual(['Group Starter · Service: a percent rate is 0.01–50%.']);
    expect(problemsAfter(p => { p.groups[0]!.rates.service = pct(5_001); })).toHaveLength(1);
    expect(problemsAfter(p => { p.groups[0]!.rates.service = pct(5_000); })).toEqual([]);
    expect(problemsAfter(p => { p.groups[0]!.rates.product = fixed(999); })).toEqual(['Group Starter · Product: a fixed rate is ฿10–5,000.']);
    expect(problemsAfter(p => { p.groups[0]!.rates.product = fixed(500_001); })).toHaveLength(1);
    expect(problemsAfter(p => { p.groups[1]!.overrides[0]!.rate = pct(1.5); })).toEqual(['Group Therapist · Signature ritual: a percent rate is 0.01–50%.']);
    expect(problemsAfter(p => { p.levels[0]!.salary = 20_000_001; })).toEqual(['Level Trainee: the suggested salary is ฿0–200,000 a month.']);
    expect(problemsAfter(p => { p.levels[0]!.salary = 0; })).toEqual([]);
    expect(problemsAfter(p => { p.challenges[0]!.amount = 99; })).toEqual(['Challenge Rebook rush: the bonus is ฿1–100,000.']);
    expect(problemsAfter(p => { p.challenges[0]!.amount = 10_000_001; })).toHaveLength(1);
    expect(problemsAfter(p => { p.challenges[0]!.target = 0; })).toEqual(['Challenge Rebook rush: the target is above 0.']);
    expect(problemsAfter(p => { p.challenges[0]!.month = '2026-13'; })).toEqual(['Challenge Rebook rush: pick a month.']);
    expect(problemsAfter(p => { p.metrics.rebookWindowDays = 13; })).toEqual(['Rebook window: 14–180 days.']);
    expect(problemsAfter(p => { p.metrics.rebookWindowDays = 181; })).toHaveLength(1);
    expect(problemsAfter(p => { p.metrics.lateCancelHours = 0; })).toEqual(['Late cancel: 1–72 hours before the start.']);
    expect(problemsAfter(p => { p.metrics.lateCancelHours = 73; })).toHaveLength(1);
    expect(problemsAfter(p => { p.rules[0]!.conditions[1]!.value = 10_001; })).toEqual(['Rule: Rebook rate is 0–100%.']);
  });

  it('checks ids, names and counts', () => {
    expect(problemsAfter(p => { p.levels[0]!.id = 'Trainee'; })).toContain('Each level id is 1–40 lowercase letters, digits, - or _.');
    expect(problemsAfter(p => { p.levels[1]!.id = 'trainee'; })).toContain('Each level needs its own id.');
    expect(problemsAfter(p => { p.groups[0]!.name = ' '; })).toEqual(['Group starter: a name is 1–40 characters.']);
    expect(problemsAfter(p => { p.levels[0]!.name = 'x'.repeat(41); })).toHaveLength(1);
    expect(problemsAfter(p => { p.challenges[0]!.title = ''; })).toHaveLength(1);
    expect(problemsAfter(p => {
      p.levels = Array.from({ length: 13 }, (_, i) => ({ id: `l${i}`, name: `L${i}`, metal: 'bronze', salary: 0, groupId: 'none' }));
      p.rules = [];
    })).toEqual(['Add at most 12 levels.']);
    expect(problemsAfter(p => { p.rules[0]!.conditions = []; })).toEqual(['A rule has 1–8 conditions.']);
  });

  it('keeps exactly one “No commission” group that earns nothing, and levels in groups that exist', () => {
    expect(problemsAfter(p => { p.groups = p.groups.filter(g => g.id !== SYSTEM_GROUP_ID); })).toContain('Keep exactly one “No commission” group.');
    expect(problemsAfter(p => { p.groups[0]!.system = true; })).toContain('Keep exactly one “No commission” group.');
    expect(problemsAfter(p => { p.groups[2]!.rates.product = pct(500); })).toEqual(['The “No commission” group earns nothing.']);
    expect(problemsAfter(p => { p.levels[0]!.groupId = 'gone'; })).toEqual(['Level Trainee: pick a commission group that exists.']);
    expect(problemsAfter(p => { p.groups[1]!.overrides.push({ ...p.groups[1]!.overrides[0]! }); })).toEqual(['Group Therapist: one override per item or category and sale type.']);
  });

  it('allows one level-up rule per level, always to a higher level, and one keep rule per level', () => {
    expect(problemsAfter(p => { p.rules.push({ ...p.rules[0]!, id: 'up2' }); })).toEqual(['Add at most one level-up rule per level.']);
    expect(problemsAfter(p => { p.rules.push({ id: 'up2', kind: 'up', fromLevelId: 'senior', toLevelId: 'therapist', match: 'all', months: 2, groupChange: 'ask', conditions: [{ metric: 'servicesDone', op: 'gte', value: 50 }] }); }))
      .toEqual(['A level-up rule moves to a higher level.']);
    expect(problemsAfter(p => { p.rules.push({ id: 'up2', kind: 'up', fromLevelId: 'therapist', toLevelId: 'master', match: 'all', months: 2, groupChange: 'ask', conditions: [{ metric: 'servicesDone', op: 'gte', value: 50 }] }); }))
      .toEqual(['A level-up rule moves between levels that exist.']);
    expect(problemsAfter(p => { const up = p.rules[0]!; if (up.kind === 'up') up.months = 13; })).toEqual(['A level-up rule looks at 1–12 months running.']);
    expect(problemsAfter(p => { const keep = p.rules[1]!; if (keep.kind === 'keep') keep.graceMonths = 7; })).toEqual(['A keep rule allows 1–6 grace months.']);
    expect(problemsAfter(p => { p.rules.push({ ...p.rules[1]!, id: 'keep2' }); })).toEqual(['Add at most one keep rule per level.']);
  });

  it('allows a team total only for metrics that add up', () => {
    expect(problemsAfter(p => { p.challenges[0]!.metric = 'rebookRate'; p.challenges[0]!.target = 4000; })).toEqual(['Challenge Rebook rush: a team total works only for sales and counts.']);
    expect(problemsAfter(p => { p.challenges[0]!.metric = 'rebookRate'; p.challenges[0]!.target = 4000; p.challenges[0]!.mode = 'each'; })).toEqual([]);
    expect(problemsAfter(p => { p.challenges[0]!.who = { kind: 'people', staffIds: [] }; })).toEqual(['Challenge Rebook rush: pick 1–50 people.']);
    expect(problemsAfter(p => { p.challenges[0]!.who = { kind: 'people', staffIds: ['s1' as Id<'staff'>] }; })).toEqual([]);
  });
});

describe('pay programme change paths', () => {
  it('classifies every setting: rates, overrides and bonuses are money; everything else applies now', () => {
    expect(Object.keys(PATH_KIND).sort()).toEqual([...SETTING_KEYS].sort());
    expect(SETTING_KEYS.filter(key => PATH_KIND[key] === 'money')).toEqual(['levels.groupId', 'groups.rates', 'groups.overrides', 'challenges.amount']);
    expect([
      'levels.senior', 'levels.senior.groupId', 'levels.order', 'groups.starter', 'groups.starter.rates', 'groups.starter.overrides', 'rules.up1',
      'challenges.dec', 'challenges.dec.amount', 'metrics.lateCancelHours',
    ].map(pathKind)).toEqual(['instant', 'money', 'instant', 'instant', 'money', 'money', 'instant', 'instant', 'money', 'instant']);
    expect(settingKeyOf('groups.starter.name')).toBeNull();
    expect(settingKeyOf('levels')).toBeNull();
    expect(() => pathKind('staffView')).toThrow('Unknown pay programme path');
  });

  it('diffs item by item with readable values and flags money changes', () => {
    const before = ladder();
    const after = ladder();
    after.groups[0]!.rates.service = pct(1000);
    after.groups[0]!.rates.product = fixed(5_000);
    after.groups[1]!.overrides = [];
    after.challenges[0]!.amount = 150_000;
    expect(diffPay(before, after)).toEqual({
      money: true,
      changes: [
        { path: 'groups.starter.rates', before: 'Service 5%', after: 'Service 10% · Product ฿50' },
        { path: 'groups.therapist.overrides', before: 'Signature ritual (Service) ฿350', after: 'None' },
        { path: 'challenges.dec.amount', before: '฿1,000', after: '฿1,500' },
      ],
    });
    const named = ladder();
    named.groups[0]!.name = 'Junior';
    named.levels[2]!.salary = 2_000_000;
    named.staffView.leaderboard = 'team';
    named.metrics.rebookWindowDays = 90;
    expect(diffPay(before, named)).toEqual({
      money: false,
      changes: [
        { path: 'levels.senior', before: 'Senior · Gold · suggested ฿18,000 a month', after: 'Senior · Gold · suggested ฿20,000 a month' },
        { path: 'groups.starter', before: 'Starter', after: 'Junior' },
        { path: 'staffView.leaderboard', before: 'Top 3', after: 'Team totals' },
        { path: 'metrics.rebookWindowDays', before: '60 days', after: '90 days' },
      ],
    });
    expect(valueText('rules.up1', getPath(before, 'rules.up1')))
      .toBe('trainee → therapist: all of Service sales ≥ ฿60,000, Rebook rate ≥ 40% for 3 months running · group moves on its own');
    expect(valueText('challenges.dec', getPath(before, 'challenges.dec'))).toBe('Rebook rush · 2026-12 · Services done 40 · everyone · team total');
    expect(valueText('rules.gone', undefined)).toBe('None');
  });

  it('adds a group with no commission as a plain change, and carries rates and bonuses with an added or removed item', () => {
    const before = ladder();
    const plain = ladder();
    plain.groups.push({ id: 'desk', name: 'Front desk', rates: rates(), overrides: [] });
    expect(changedPaths(before, plain)).toEqual(['groups.desk']);
    expect(saveKind(before, plain, changedPaths(before, plain))).toEqual({ kind: 'instant' });

    const paid = ladder();
    paid.groups.push({ id: 'desk', name: 'Front desk', rates: rates(pct(300)), overrides: [] });
    expect(changedPaths(before, paid)).toEqual(['groups.desk', 'groups.desk.rates']);
    expect(saveKind(before, paid, changedPaths(before, paid))).toEqual({ kind: 'money', structural: true });

    const removed = ladder();
    removed.challenges = [];
    expect(saveKind(before, removed, changedPaths(before, removed))).toEqual({ kind: 'money', structural: true });

    const mixed = ladder();
    mixed.groups[0]!.rates.service = pct(600);
    mixed.groups[0]!.name = 'Junior';
    expect(saveKind(before, mixed, changedPaths(before, mixed))).toEqual({
      kind: 'mixed', message: 'Save rates separately: rates, bonuses and level groups need a reason and a start date. Save the other changes first.',
    });

    // Raising one group's rate while adding another group with rates: the raise would otherwise start today.
    const both = ladder();
    both.groups[0]!.rates.service = pct(900);
    both.groups.unshift({ id: 'desk', name: 'Front desk', rates: rates(pct(300)), overrides: [] });
    expect(saveKind(before, both, changedPaths(before, both))).toEqual({
      kind: 'mixed', message: 'Add or remove a group or challenge in a save of its own, then change other rates, bonuses or level groups.',
    });
    // Adding and removing challenges together is one save that applies today.
    const swapped = ladder();
    swapped.challenges = [{ ...swapped.challenges[0]!, id: 'jan', month: '2027-01' }];
    expect(saveKind(before, swapped, changedPaths(before, swapped))).toEqual({ kind: 'money', structural: true });
  });

  it('sets and removes one path at a time, so a scheduled rate change keeps a later rename', () => {
    const p = ladder();
    const renamed = setPath(p, 'groups.starter', { id: 'starter', name: 'Junior' });
    expect(renamed.groups[0]).toEqual({ ...p.groups[0], name: 'Junior' });
    const rerated = setPath(renamed, 'groups.starter.rates', rates(pct(700)));
    expect(rerated.groups[0]).toMatchObject({ name: 'Junior', rates: { service: pct(700) } });
    expect(setPath(p, 'groups.gone.rates', rates(pct(700)))).toEqual(p);
    expect(setPath(p, 'groups.starter', undefined).groups.map(g => g.id)).toEqual(['therapist', 'none']);
    const added = setPath(setPath(p, 'challenges.jan', { ...getPath(p, 'challenges.dec') as object, id: 'jan', month: '2027-01' }), 'challenges.jan.amount', 50_000);
    expect(added.challenges[1]).toMatchObject({ id: 'jan', month: '2027-01', amount: 50_000 });
    expect(setPath(p, 'challenges.dec', { ...getPath(p, 'challenges.dec') as object, title: 'Rebook week' }).challenges[0]).toMatchObject({ title: 'Rebook week', amount: 100_000 });
    expect(setPath(p, 'levels.senior', undefined).levels.map(l => l.id)).toEqual(['trainee', 'therapist']);
    expect(setPath(p, 'staffView.selfView', true).staffView.selfView).toBe(true);
    expect(changedPaths(p, setPath(p, 'metrics.lateCancelHours', 12))).toEqual(['metrics.lateCancelHours']);
  });
});

describe('pay programme levels: their group and their order', () => {
  it('makes a level’s group a money change, except on a new or removed level', () => {
    const before = ladder();
    const moved = ladder();
    moved.levels[0]!.groupId = 'therapist';
    expect(changedPaths(before, moved)).toEqual(['levels.trainee.groupId']);
    expect(diffPay(before, moved)).toEqual({ money: true, changes: [{ path: 'levels.trainee.groupId', before: 'starter', after: 'therapist' }] });
    expect(saveKind(before, moved, ['levels.trainee.groupId'])).toEqual({ kind: 'money', structural: false });

    const added = ladder();
    added.levels.push({ id: 'master', name: 'Master', metal: 'platinum', salary: 2_500_000, groupId: 'therapist' });
    expect(changedPaths(before, added)).toEqual(['levels.master', 'levels.master.groupId']);
    expect(saveKind(before, added, changedPaths(before, added))).toEqual({ kind: 'instant' });
    expect(diffPay(before, added).money).toBe(false);

    // Moving a level off a group and removing that group in one save says what to do.
    const away = ladder();
    away.levels[0]!.groupId = 'therapist';
    away.groups = away.groups.filter(group => group.id !== 'starter');
    expect(saveKind(before, away, changedPaths(before, away))).toEqual({
      kind: 'mixed', message: 'Move the level to its new group first, with a reason and a start date. Remove the old group once the move has started.',
    });
  });

  it('records a reorder (alone or with other changes), not a level added at the top or removed', () => {
    const before = ladder();
    const swapped = ladder();
    swapped.levels = [swapped.levels[1]!, swapped.levels[0]!, swapped.levels[2]!];
    expect(diffPay(before, swapped)).toEqual({
      money: false, changes: [{ path: 'levels.order', before: 'trainee → therapist → senior', after: 'therapist → trainee → senior' }],
    });
    const renamedToo = structuredClone(swapped);
    renamedToo.levels[2]!.name = 'Lead';
    expect(changedPaths(before, renamedToo)).toEqual(['levels.senior', 'levels.order']);

    const top = ladder();
    top.levels.push({ id: 'master', name: 'Master', metal: 'platinum', salary: 0, groupId: 'therapist' });
    expect(changedPaths(before, top)).not.toContain('levels.order');
    const between = ladder();
    between.levels.splice(1, 0, { id: 'junior', name: 'Junior', metal: 'bronze', salary: 0, groupId: 'starter' });
    expect(changedPaths(before, between)).toEqual(['levels.junior', 'levels.junior.groupId', 'levels.order']);
    const removed = ladder();
    removed.levels.splice(1, 1);
    removed.rules = removed.rules.filter(rule => rule.kind === 'keep');
    expect(changedPaths(before, removed)).toEqual(['levels.therapist', 'levels.therapist.groupId', 'rules.up1']);

    expect(setPath(before, 'levels.order', ['senior', 'trainee']).levels.map(l => l.id)).toEqual(['senior', 'trainee', 'therapist']);
    const created = setPath(setPath(before, 'levels.master', { id: 'master', name: 'Master', metal: 'platinum', salary: 0 }), 'levels.master.groupId', 'therapist');
    expect(created.levels[3]).toEqual({ id: 'master', name: 'Master', metal: 'platinum', salary: 0, groupId: 'therapist' });
    expect(setPath(before, 'levels.gone.groupId', 'therapist')).toEqual(before);
    expect(problemsAfter(p => { p.levels.push({ id: 'order', name: 'Order', metal: 'gold', salary: 0, groupId: 'none' }); })).toEqual(['A level id can’t be “order”.']);
  });
});
