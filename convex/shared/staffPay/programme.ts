// invariant-only: plain Errors here are invariants (an unknown path is a programming error). User-facing refusals use shared/refuse.
import { v, type Infer } from 'convex/values';
import { bahtText, percentText, sameValue } from '../referralProgram';

/**
 * Staff pay programme: one versioned document the owner edits in Staff › Pay (levels, commission groups,
 * level-up and keep rules, monthly challenges, what staff see, metric windows). Money is integer satang and
 * percentages basis points. Nothing else hard-codes a rate, level, rule, window or bound.
 */

export const SALE_TYPES = ['service', 'product', 'package', 'session', 'stayAddon'] as const;
export type SaleType = (typeof SALE_TYPES)[number];
export const saleTypeValidator = v.union(
  v.literal('service'), v.literal('product'), v.literal('package'), v.literal('session'), v.literal('stayAddon'),
);

export const rateValidator = v.union(
  v.object({ kind: v.literal('none') }),
  v.object({ kind: v.literal('percent'), bps: v.number() }),
  v.object({ kind: v.literal('fixed'), amount: v.number() }),
);
/** `fixed.amount` is satang per unit (qty or session). */
export type Rate = Infer<typeof rateValidator>;

export const METRIC_IDS = [
  'serviceSales', 'servicesDone', 'addOnRate', 'rebookRate', 'lateCancels', 'monthsAtShop', 'retailSales', 'packagesSold',
] as const;
export type MetricId = (typeof METRIC_IDS)[number];
/** Higher-is-better performance metrics permitted for monthly challenges (excludes late cancels and tenure). */
export const CHALLENGE_METRICS = [
  'serviceSales', 'servicesDone', 'addOnRate', 'rebookRate', 'retailSales', 'packagesSold',
] as const satisfies readonly MetricId[];
export function isChallengeMetric(metric: MetricId): boolean {
  return (CHALLENGE_METRICS as readonly MetricId[]).includes(metric);
}
const metricValidator = v.union(
  v.literal('serviceSales'), v.literal('servicesDone'), v.literal('addOnRate'), v.literal('rebookRate'),
  v.literal('lateCancels'), v.literal('monthsAtShop'), v.literal('retailSales'), v.literal('packagesSold'),
);

/** additive = a team total means something (challenge `team` mode). */
export const METRIC_META: Record<MetricId, { label: string; unit: 'money' | 'percent' | 'count'; additive: boolean }> = {
  serviceSales: { label: 'Service sales', unit: 'money', additive: true },
  servicesDone: { label: 'Services done', unit: 'count', additive: true },
  addOnRate: { label: 'Add-on rate', unit: 'percent', additive: false },
  rebookRate: { label: 'Rebook rate', unit: 'percent', additive: false },
  lateCancels: { label: 'Late cancels', unit: 'count', additive: false },
  monthsAtShop: { label: 'Months at the shop', unit: 'count', additive: false },
  retailSales: { label: 'Retail sales', unit: 'money', additive: true },
  packagesSold: { label: 'Packages sold', unit: 'count', additive: true },
};

const match = v.union(v.literal('all'), v.literal('any'));
/** `value` is satang, basis points or a count, by the metric's unit. */
const conditionValidator = v.object({ metric: metricValidator, op: v.union(v.literal('gte'), v.literal('lte')), value: v.number() });
const levelValidator = v.object({
  id: v.string(), name: v.string(),
  metal: v.union(v.literal('bronze'), v.literal('silver'), v.literal('gold'), v.literal('platinum')),
  /** Suggested monthly salary, satang. Changing it changes nobody's salary. */
  salary: v.number(),
  groupId: v.string(),
});
const overrideValidator = v.object({
  saleType: saleTypeValidator, scope: v.union(v.literal('item'), v.literal('category')), refId: v.string(), label: v.string(), rate: rateValidator,
});
const ratesValidator = v.object({ service: rateValidator, product: rateValidator, package: rateValidator, session: rateValidator, stayAddon: rateValidator });
const groupValidator = v.object({
  id: v.string(), name: v.string(), system: v.optional(v.literal(true)), rates: ratesValidator, overrides: v.array(overrideValidator),
});
const upRuleValidator = v.object({
  id: v.string(), kind: v.literal('up'), fromLevelId: v.string(), toLevelId: v.string(), match, months: v.number(),
  conditions: v.array(conditionValidator), groupChange: v.union(v.literal('auto'), v.literal('ask')),
});
const keepRuleValidator = v.object({
  id: v.string(), kind: v.literal('keep'), levelId: v.string(), match, graceMonths: v.number(), conditions: v.array(conditionValidator),
});
const challengeValidator = v.object({
  id: v.string(), month: v.string(), title: v.string(), metric: metricValidator, target: v.number(),
  /** Bonus, satang. */
  amount: v.number(),
  who: v.union(v.object({ kind: v.literal('everyone') }), v.object({ kind: v.literal('people'), staffIds: v.array(v.id('staff')) })),
  mode: v.union(v.literal('each'), v.literal('team')),
});

export const payProgrammeValidator = v.object({
  levels: v.array(levelValidator),
  groups: v.array(groupValidator),
  rules: v.array(v.union(upRuleValidator, keepRuleValidator)),
  challenges: v.array(challengeValidator),
  staffView: v.object({
    selfView: v.boolean(),
    leaderboard: v.union(v.literal('off'), v.literal('top3'), v.literal('team')),
    leaderboardMetric: v.union(v.literal('rebookRate'), v.literal('addOnRate'), v.literal('servicesDone'), v.literal('packagesSold')),
  }),
  metrics: v.object({ rebookWindowDays: v.number(), lateCancelHours: v.number() }),
});
export type PayProgramme = Infer<typeof payProgrammeValidator>;
export type Level = PayProgramme['levels'][number];
export type Metal = Level['metal'];
export type Group = PayProgramme['groups'][number];
export type Override = Group['overrides'][number];
export type UpRule = Infer<typeof upRuleValidator>;
export type KeepRule = Infer<typeof keepRuleValidator>;
export type Condition = UpRule['conditions'][number];
export type Challenge = PayProgramme['challenges'][number];

/** The system group everyone without a plan (or with an unknown group) sits in. */
export const SYSTEM_GROUP_ID = 'none';
const NONE: Rate = { kind: 'none' };
const NO_RATES: Group['rates'] = { service: NONE, product: NONE, package: NONE, session: NONE, stayAddon: NONE };

/** Version 0: the owner builds the ladder; nothing is hard-coded. */
export const PAY_DEFAULTS: PayProgramme = {
  levels: [],
  groups: [{ id: SYSTEM_GROUP_ID, name: 'No commission', system: true, rates: NO_RATES, overrides: [] }],
  rules: [],
  challenges: [],
  staffView: { selfView: false, leaderboard: 'top3', leaderboardMetric: 'rebookRate' },
  metrics: { rebookWindowDays: 60, lateCancelHours: 24 },
};

/** The level after `levelId` in ladder order (the first level for someone without one); null at the top. */
export function nextLevel(p: PayProgramme, levelId: string | null): Level | null {
  if (levelId === null) return p.levels[0] ?? null;
  const at = p.levels.findIndex(level => level.id === levelId);
  return at < 0 ? null : p.levels[at + 1] ?? null;
}

/** The level before `levelId` in ladder order; null at the bottom or without a level. */
export function prevLevel(p: PayProgramme, levelId: string | null): Level | null {
  const at = levelId === null ? -1 : p.levels.findIndex(level => level.id === levelId);
  return at > 0 ? p.levels[at - 1]! : null;
}

/* ---------- Change paths: what a save changes and how it applies ---------- */

/**
 * Change paths: `levels.<id>` (name, metal, suggested salary), `levels.<id>.groupId`, `levels.order`, `groups.<id>`
 * (name), `groups.<id>.rates`, `groups.<id>.overrides`, `rules.<id>`, `challenges.<id>` (everything but the bonus),
 * `challenges.<id>.amount`, and one path per staff-view and metric setting.
 */
export const SETTING_KEYS = [
  'levels', 'levels.groupId', 'levels.order', 'groups', 'groups.rates', 'groups.overrides', 'rules', 'challenges', 'challenges.amount',
  'staffView.selfView', 'staffView.leaderboard', 'staffView.leaderboardMetric', 'metrics.rebookWindowDays', 'metrics.lateCancelHours',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/**
 * money = what people earn: commission rates and overrides, a level's commission group (everyone who follows the level
 * moves with it) and challenge bonuses. Needs a reason; may start later (default the 1st of next month).
 * instant = applies now, no reason.
 */
export type ChangeKind = 'money' | 'instant';
export const PATH_KIND: Record<SettingKey, ChangeKind> = {
  levels: 'instant', 'levels.groupId': 'money', 'levels.order': 'instant',
  groups: 'instant', 'groups.rates': 'money', 'groups.overrides': 'money', rules: 'instant',
  challenges: 'instant', 'challenges.amount': 'money',
  'staffView.selfView': 'instant', 'staffView.leaderboard': 'instant', 'staffView.leaderboardMetric': 'instant',
  'metrics.rebookWindowDays': 'instant', 'metrics.lateCancelHours': 'instant',
};

/** The ladder order (level ids, bottom first). A level can't have the id `order`. */
const ORDER = 'levels.order';
const SETTINGS: readonly SettingKey[] = SETTING_KEYS.filter(key => key.startsWith('staffView.') || key.startsWith('metrics.'));
const SUB_PATHS = new Set<string>(['levels.groupId', 'groups.rates', 'groups.overrides', 'challenges.amount']);

function parsePath(path: string): { key: SettingKey; id: string } | null {
  if (path === ORDER || (SETTINGS as readonly string[]).includes(path)) return { key: path as SettingKey, id: '' };
  const [list, id, field, ...rest] = path.split('.');
  if (!id || rest.length) return null;
  if (field === undefined) return list === 'levels' || list === 'groups' || list === 'rules' || list === 'challenges' ? { key: list, id } : null;
  const key = `${list}.${field}`;
  return SUB_PATHS.has(key) ? { key: key as SettingKey, id } : null;
}

/** `groups.senior.rates` → `groups.rates`; unknown paths → null. */
export function settingKeyOf(path: string): SettingKey | null {
  return parsePath(path)?.key ?? null;
}

function parsed(path: string) {
  const at = parsePath(path);
  if (!at) throw new Error(`Unknown pay programme path ${path}`);
  return at;
}

export function pathKind(path: string): ChangeKind {
  return PATH_KIND[parsed(path).key];
}

const withoutAmount = ({ amount, ...rest }: Challenge) => (void amount, rest);
const withoutGroup = ({ groupId, ...rest }: Level) => (void groupId, rest);

/**
 * One change path's value (undefined when the item is absent). An absent group reads as no rates and no
 * overrides, so adding a group with no commission is a plain change that applies now.
 */
export function getPath(p: PayProgramme, path: string): unknown {
  const { key, id } = parsed(path);
  const level = p.levels.find(item => item.id === id);
  const group = p.groups.find(item => item.id === id);
  const challenge = p.challenges.find(item => item.id === id);
  switch (key) {
    case 'levels': return level && withoutGroup(level);
    case 'levels.groupId': return level?.groupId;
    case 'levels.order': return p.levels.map(item => item.id);
    case 'groups': return group && { id: group.id, name: group.name, ...(group.system ? { system: group.system } : {}) };
    case 'groups.rates': return group?.rates ?? NO_RATES;
    case 'groups.overrides': return group?.overrides ?? [];
    case 'rules': return p.rules.find(item => item.id === id);
    case 'challenges': return challenge && withoutAmount(challenge);
    case 'challenges.amount': return challenge?.amount;
    case 'staffView.selfView': return p.staffView.selfView;
    case 'staffView.leaderboard': return p.staffView.leaderboard;
    case 'staffView.leaderboardMetric': return p.staffView.leaderboardMetric;
    case 'metrics.rebookWindowDays': return p.metrics.rebookWindowDays;
    case 'metrics.lateCancelHours': return p.metrics.lateCancelHours;
  }
}

/** Replace, append or (undefined) remove one keyed item. */
function keyed<T extends { id: string }>(items: readonly T[], id: string, next: T | undefined): T[] {
  const at = items.findIndex(item => item.id === id);
  if (next === undefined) return items.filter((_, index) => index !== at);
  return at < 0 ? [...items, next] : items.map((item, index) => (index === at ? next : item));
}

/**
 * A copy with one path set. An item path (`levels.<id>`, `groups.<id>`, `challenges.<id>`) adds the item when it is
 * absent (in “No commission”, with no rates or a 0 bonus, until its own money path sets them) and removes it on
 * undefined; a money path of an absent item does nothing. `levels.order` reorders the levels it names.
 */
export function setPath(p: PayProgramme, path: string, next: unknown): PayProgramme {
  const { key, id } = parsed(path);
  const level = p.levels.find(item => item.id === id);
  const group = p.groups.find(item => item.id === id);
  const challenge = p.challenges.find(item => item.id === id);
  switch (key) {
    case 'levels': {
      const shell = next as Omit<Level, 'groupId'> | undefined;
      return { ...p, levels: keyed(p.levels, id, shell && { ...shell, groupId: level?.groupId ?? SYSTEM_GROUP_ID }) };
    }
    case 'levels.groupId':
      return level && next !== undefined ? { ...p, levels: keyed(p.levels, id, { ...level, groupId: next as string }) } : p;
    case 'levels.order': {
      const rank = new Map((next as string[]).map((levelId, index) => [levelId, index]));
      const at = (item: Level) => rank.get(item.id) ?? rank.size;
      return { ...p, levels: [...p.levels].sort((a, b) => at(a) - at(b)) };
    }
    case 'rules': return { ...p, rules: keyed(p.rules, id, next as PayProgramme['rules'][number] | undefined) };
    case 'groups': {
      const shell = next as Pick<Group, 'id' | 'name' | 'system'> | undefined;
      const item = shell && { ...shell, rates: group?.rates ?? NO_RATES, overrides: group?.overrides ?? [] };
      return { ...p, groups: keyed(p.groups, id, item) };
    }
    case 'groups.rates': return group ? { ...p, groups: keyed(p.groups, id, { ...group, rates: next as Group['rates'] }) } : p;
    case 'groups.overrides': return group ? { ...p, groups: keyed(p.groups, id, { ...group, overrides: next as Override[] }) } : p;
    case 'challenges': {
      const details = next as Omit<Challenge, 'amount'> | undefined;
      return { ...p, challenges: keyed(p.challenges, id, details && { ...details, amount: challenge?.amount ?? 0 }) };
    }
    case 'challenges.amount':
      return challenge && next !== undefined ? { ...p, challenges: keyed(p.challenges, id, { ...challenge, amount: next as number }) } : p;
    case 'staffView.selfView': return { ...p, staffView: { ...p.staffView, selfView: next as boolean } };
    case 'staffView.leaderboard': return { ...p, staffView: { ...p.staffView, leaderboard: next as PayProgramme['staffView']['leaderboard'] } };
    case 'staffView.leaderboardMetric':
      return { ...p, staffView: { ...p.staffView, leaderboardMetric: next as PayProgramme['staffView']['leaderboardMetric'] } };
    case 'metrics.rebookWindowDays': return { ...p, metrics: { ...p.metrics, rebookWindowDays: next as number } };
    case 'metrics.lateCancelHours': return { ...p, metrics: { ...p.metrics, lateCancelHours: next as number } };
  }
}

const ids = (...lists: { id: string }[][]) => [...new Set(lists.flat().map(item => item.id))];

/** A real reorder, not just levels removed or added at the top: kept levels changed order, or a new one went in between. */
function reordered(before: readonly string[], after: readonly string[]) {
  const kept = after.filter(id => before.includes(id));
  if (!sameValue(kept, before.filter(id => after.includes(id)))) return true;
  const last = kept.length ? after.indexOf(kept[kept.length - 1]!) : -1;
  return after.slice(0, last).some(id => !before.includes(id));
}

/** Every change path that differs, item by item; an item path comes before its money paths, and levels before their order. */
export function changedPaths(before: PayProgramme, after: PayProgramme): string[] {
  const differs = (path: string) => !sameValue(getPath(before, path), getPath(after, path));
  const order = (p: PayProgramme) => p.levels.map(level => level.id);
  return [
    ...ids(before.levels, after.levels).flatMap(id => [`levels.${id}`, `levels.${id}.groupId`]).filter(differs),
    ...(reordered(order(before), order(after)) ? [ORDER] : []),
    ...[
      ...ids(before.groups, after.groups).flatMap(id => [`groups.${id}`, `groups.${id}.rates`, `groups.${id}.overrides`]),
      ...ids(before.rules, after.rules).map(id => `rules.${id}`),
      ...ids(before.challenges, after.challenges).flatMap(id => [`challenges.${id}`, `challenges.${id}.amount`]),
      ...SETTINGS,
    ].filter(differs),
  ];
}

export type PayChange = { path: string; before: string; after: string };

/** Path-level changes with readable before → after text (“10%”, “฿350”, “None”), and whether the save is a money change. */
export function diffPay(before: PayProgramme, after: PayProgramme): { changes: PayChange[]; money: boolean } {
  const paths = changedPaths(before, after);
  const changes = paths.map(path => ({ path, before: valueText(path, getPath(before, path)), after: valueText(path, getPath(after, path)) }));
  return { changes, money: saveKind(before, after, paths).kind !== 'instant' };
}

export type SaveKind = { kind: 'instant' } | { kind: 'money'; structural: boolean } | { kind: 'mixed'; message: string };

/**
 * How a save applies. Money changes (with a reason, maybe from a later date) and instant changes are saved separately.
 * Two exceptions: a new or removed level takes its group along as an instant change (nobody follows it yet, or any
 * more); a new or removed group or challenge takes its rates or bonus along, as a money save that applies today
 * (`structural`) and holds nothing else.
 */
export function saveKind(before: PayProgramme, after: PayProgramme, paths: readonly string[]): SaveKind {
  const itemOf = (path: string) => path.split('.').slice(0, 2).join('.');
  const addedOrRemoved = (item: string) => getPath(before, item) === undefined || getPath(after, item) === undefined;
  const money = paths.filter(path => pathKind(path) === 'money' && !(settingKeyOf(path) === 'levels.groupId' && addedOrRemoved(itemOf(path))));
  if (!money.length) return { kind: 'instant' };
  const carried = new Set(money.map(itemOf).filter(addedOrRemoved));
  const instant = paths.filter(path => !money.includes(path) && !carried.has(path));
  const structural = money.filter(path => carried.has(itemOf(path))).length;
  if (!instant.length && (structural === 0 || structural === money.length)) return { kind: 'money', structural: structural > 0 };
  const removedGroups = before.groups.filter(group => !after.groups.some(next => next.id === group.id)).map(group => group.id);
  const movesOffRemoved = money.some(path => settingKeyOf(path) === 'levels.groupId' && removedGroups.includes(getPath(before, path) as string));
  const message = movesOffRemoved
    ? 'Move the level to its new group first, with a reason and a start date. Remove the old group once the move has started.'
    : structural
      ? 'Add or remove a group or challenge in a save of its own, then change other rates, bonuses or level groups.'
      : 'Save rates separately: rates, bonuses and level groups need a reason and a start date. Save the other changes first.';
  return { kind: 'mixed', message };
}

/* ---------- Readable values (History, scheduled rows) ---------- */

const SALE_LABEL: Record<SaleType, string> = {
  service: 'Service', product: 'Product', package: 'Package', session: 'Session used', stayAddon: 'Stay add-on',
};
const METAL_LABEL: Record<Metal, string> = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold', platinum: 'Platinum' };
const LEADERBOARD: Record<PayProgramme['staffView']['leaderboard'], string> = { off: 'Off', top3: 'Top 3', team: 'Team totals' };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** 10% · ฿350 · None */
export function rateText(rate: Rate) {
  return rate.kind === 'none' ? 'None' : rate.kind === 'percent' ? percentText(rate.bps) : bahtText(rate.amount);
}

/** A metric value in its unit: ฿60,000 · 40% · 12. */
export function metricValueText(metric: MetricId, value: number) {
  const unit = METRIC_META[metric].unit;
  return unit === 'money' ? bahtText(value) : unit === 'percent' ? percentText(value) : String(value);
}

const conditionText = (c: Condition) => `${METRIC_META[c.metric].label} ${c.op === 'gte' ? '≥' : '≤'} ${metricValueText(c.metric, c.value)}`;
const conditionsText = (rule: { match: 'all' | 'any'; conditions: Condition[] }) =>
  `${rule.match === 'all' ? 'all of' : 'any of'} ${rule.conditions.map(conditionText).join(', ')}`;

function ruleText(rule: PayProgramme['rules'][number]) {
  if (rule.kind === 'keep') return `Keep ${rule.levelId}: ${conditionsText(rule)} · ${plural(rule.graceMonths, 'grace month')}`;
  return `${rule.fromLevelId} → ${rule.toLevelId}: ${conditionsText(rule)} for ${plural(rule.months, 'month')} running · `
    + `group ${rule.groupChange === 'auto' ? 'moves on its own' : 'waits for you'}`;
}

export function valueText(path: string, value: unknown): string {
  if (value === undefined) return 'None';
  switch (parsed(path).key) {
    case 'levels': {
      const level = value as Omit<Level, 'groupId'>;
      return `${level.name} · ${METAL_LABEL[level.metal]} · suggested ${bahtText(level.salary)} a month`;
    }
    case 'levels.groupId': return String(value);
    case 'levels.order': return (value as string[]).join(' → ') || 'None';
    case 'groups': return (value as Group).name;
    case 'groups.rates': {
      const rates = value as Group['rates'];
      const on = SALE_TYPES.filter(type => rates[type].kind !== 'none');
      return on.length ? on.map(type => `${SALE_LABEL[type]} ${rateText(rates[type])}`).join(' · ') : 'None';
    }
    case 'groups.overrides': {
      const list = value as Override[];
      return list.length ? list.map(o => `${o.label} (${SALE_LABEL[o.saleType]}) ${rateText(o.rate)}`).join(', ') : 'None';
    }
    case 'rules': return ruleText(value as PayProgramme['rules'][number]);
    case 'challenges': {
      const c = value as Omit<Challenge, 'amount'>;
      const who = c.who.kind === 'everyone' ? 'everyone' : c.who.staffIds.length === 1 ? '1 person' : `${c.who.staffIds.length} people`;
      return `${c.title} · ${c.month} · ${METRIC_META[c.metric].label} ${metricValueText(c.metric, c.target)} · ${who} · ${c.mode === 'team' ? 'team total' : 'each person'}`;
    }
    case 'challenges.amount': return bahtText(value as number);
    case 'staffView.selfView': return value ? 'On' : 'Off';
    case 'staffView.leaderboard': return LEADERBOARD[value as PayProgramme['staffView']['leaderboard']];
    case 'staffView.leaderboardMetric': return METRIC_META[value as MetricId].label;
    case 'metrics.rebookWindowDays': return plural(value as number, 'day');
    case 'metrics.lateCancelHours': return plural(value as number, 'hour');
  }
}

/* ---------- Validation ---------- */

const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const isInt = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
const unique = (items: readonly unknown[]) => new Set(items).size === items.length;
const goodName = (name: string, max = 40) => name.trim().length > 0 && name.length <= max && name === name.trim();
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function rateProblem(rate: Rate, label: string): string | null {
  if (rate.kind === 'percent' && !isInt(rate.bps, 1, 5_000)) return `${label}: a percent rate is 0.01–50%.`;
  if (rate.kind === 'fixed' && !isInt(rate.amount, 1_000, 500_000)) return `${label}: a fixed rate is ฿10–5,000.`;
  return null;
}

function conditionProblem(c: Condition): string | null {
  const { label, unit } = METRIC_META[c.metric];
  if (unit === 'percent') return isInt(c.value, 0, 10_000) ? null : `Rule: ${label} is 0–100%.`;
  return isInt(c.value, 0, 1_000_000_000) ? null : `Rule: ${label} needs a whole value of 0 or more.`;
}

/** User-facing English problems with a whole programme; empty when valid. */
export function payProblems(p: PayProgramme): string[] {
  const problems: string[] = [];
  const check = (ok: boolean, message: string) => {
    if (!ok) problems.push(message);
  };
  const add = (problem: string | null) => {
    if (problem) problems.push(problem);
  };

  check(p.levels.length <= 12, 'Add at most 12 levels.');
  check(p.groups.length <= 20, 'Add at most 20 commission groups.');
  check(p.rules.length <= 30, 'Add at most 30 rules.');
  check(p.challenges.length <= 50, 'Add at most 50 challenges.');
  for (const [list, label] of [[p.levels, 'level'], [p.groups, 'group'], [p.rules, 'rule'], [p.challenges, 'challenge']] as const) {
    check(list.every(item => ID.test(item.id)), `Each ${label} id is 1–40 lowercase letters, digits, - or _.`);
    check(unique(list.map(item => item.id)), `Each ${label} needs its own id.`);
  }
  check(p.levels.every(level => level.id !== 'order'), 'A level id can’t be “order”.');

  const groupIds = new Set(p.groups.map(group => group.id));
  const system = p.groups.filter(group => group.system);
  check(system.length === 1 && system[0]!.id === SYSTEM_GROUP_ID && groupIds.has(SYSTEM_GROUP_ID), 'Keep exactly one “No commission” group.');
  for (const group of p.groups) {
    const label = `Group ${group.name.trim() || group.id}`;
    check(goodName(group.name), `${label}: a name is 1–40 characters.`);
    if (group.id === SYSTEM_GROUP_ID) {
      check(SALE_TYPES.every(type => group.rates[type].kind === 'none') && !group.overrides.length, 'The “No commission” group earns nothing.');
      continue;
    }
    for (const type of SALE_TYPES) add(rateProblem(group.rates[type], `${label} · ${SALE_LABEL[type]}`));
    check(group.overrides.length <= 50, `${label}: add at most 50 overrides.`);
    check(unique(group.overrides.map(o => `${o.saleType}|${o.scope}|${o.refId}`)), `${label}: one override per item or category and sale type.`);
    for (const o of group.overrides) {
      check(o.refId.length > 0 && o.refId.length <= 64, `${label}: an override needs the item or category it applies to.`);
      check(goodName(o.label, 80), `${label}: an override label is 1–80 characters.`);
      add(rateProblem(o.rate, `${label} · ${o.label}`));
    }
  }

  const order = new Map(p.levels.map((level, index) => [level.id, index]));
  for (const level of p.levels) {
    const label = `Level ${level.name.trim() || level.id}`;
    check(goodName(level.name), `${label}: a name is 1–40 characters.`);
    check(isInt(level.salary, 0, 20_000_000), `${label}: the suggested salary is ฿0–200,000 a month.`);
    check(groupIds.has(level.groupId), `${label}: pick a commission group that exists.`);
  }

  const upFrom: string[] = [];
  const keepFor: string[] = [];
  for (const rule of p.rules) {
    check(rule.conditions.length >= 1 && rule.conditions.length <= 8, 'A rule has 1–8 conditions.');
    for (const c of rule.conditions) add(conditionProblem(c));
    if (rule.kind === 'up') {
      upFrom.push(rule.fromLevelId);
      const from = order.get(rule.fromLevelId);
      const to = order.get(rule.toLevelId);
      check(from !== undefined && to !== undefined, 'A level-up rule moves between levels that exist.');
      check(from === undefined || to === undefined || to > from, 'A level-up rule moves to a higher level.');
      check(isInt(rule.months, 1, 12), 'A level-up rule looks at 1–12 months running.');
    } else {
      keepFor.push(rule.levelId);
      check(order.has(rule.levelId), 'A keep rule applies to a level that exists.');
      check(isInt(rule.graceMonths, 1, 6), 'A keep rule allows 1–6 grace months.');
    }
  }
  check(unique(upFrom), 'Add at most one level-up rule per level.');
  check(unique(keepFor), 'Add at most one keep rule per level.');

  for (const c of p.challenges) {
    const label = `Challenge ${c.title.trim() || c.id}`;
    check(goodName(c.title), `${label}: a title is 1–40 characters.`);
    check(MONTH.test(c.month), `${label}: pick a month.`);
    check(isChallengeMetric(c.metric), `${label}: pick a sales, count or rate metric.`);
    check(Number.isSafeInteger(c.target) && c.target > 0 && c.target <= 1_000_000_000, `${label}: the target is above 0.`);
    check(METRIC_META[c.metric].unit !== 'percent' || c.target <= 10_000, `${label}: a rate target is at most 100%.`);
    check(isInt(c.amount, 100, 10_000_000), `${label}: the bonus is ฿1–100,000.`);
    check(c.mode === 'each' || METRIC_META[c.metric].additive, `${label}: a team total works only for sales and counts.`);
    if (c.who.kind === 'people') check(c.who.staffIds.length >= 1 && c.who.staffIds.length <= 50 && unique(c.who.staffIds), `${label}: pick 1–50 people.`);
  }

  check(isInt(p.metrics.rebookWindowDays, 14, 180), 'Rebook window: 14–180 days.');
  check(isInt(p.metrics.lateCancelHours, 1, 72), 'Late cancel: 1–72 hours before the start.');
  return problems;
}
