// invariant-only: plain Errors here are invariants (an unknown path is a programming error). User-facing refusals use shared/refuse.
import { v, type Infer } from 'convex/values';
import { percentageOf } from './money';
import { RAW_MARKETING_RETENTION_DAYS } from './marketingPolicy';

/**
 * Affiliate programme settings: one versioned document the owner
 * edits in Marketing › Affiliates › Settings. Money is integer satang and percentages basis points.
 * Nothing else in the app hard-codes an offer, reward, rate, window, hold or payday.
 */

export const CATEGORIES = ['stays', 'spa', 'dining'] as const;
/** stays = booking, room and stay add-on lines · spa = service and appointment lines · dining = product and extra lines. */
export type Category = (typeof CATEGORIES)[number];
export const categoryValidator = v.union(v.literal('stays'), v.literal('spa'), v.literal('dining'));

export const rateValidator = v.union(
  v.object({ kind: v.literal('off') }),
  v.object({ kind: v.literal('percent'), bps: v.number() }),
  v.object({ kind: v.literal('fixed'), amount: v.number() }),
);
export type Rate = Infer<typeof rateValidator>;

const fixedOrPercent = v.union(
  v.object({ kind: v.literal('fixed'), amount: v.number() }),
  v.object({ kind: v.literal('percent'), bps: v.number() }),
);

export const friendOfferValidator = v.object({
  id: v.string(),
  category: categoryValidator,
  benefit: fixedOrPercent,
  minimum: v.union(
    v.object({ kind: v.literal('none') }),
    v.object({ kind: v.literal('nights'), nights: v.number() }),
    v.object({ kind: v.literal('spend'), amount: v.number() }),
  ),
});
export type FriendOffer = Infer<typeof friendOfferValidator>;

export const claimantValidator = v.union(v.literal('code'), v.literal('partner'), v.literal('invite'));
export type Claimant = Infer<typeof claimantValidator>;

const language = v.union(v.literal('en'), v.literal('th'), v.literal('zh'));

export const programmeSettingsValidator = v.object({
  invites: v.object({
    on: v.boolean(),
    who: v.union(v.literal('stayed'), v.literal('members'), v.literal('tier')),
    tier: v.union(v.literal('silver'), v.literal('gold'), v.literal('platinum')),
    offers: v.array(friendOfferValidator),
    bookWithinDays: v.number(),
    newGuestStrict: v.boolean(),
    reward: fixedOrPercent,
    releaseDays: v.number(),
    validMonths: v.number(),
    usableAt: v.array(categoryValidator),
    capPerYear: v.number(),
    milestones: v.array(v.object({ friends: v.number(), bonus: v.number() })),
    channels: v.array(v.union(v.literal('line'), v.literal('whatsapp'), v.literal('messenger'), v.literal('copy'), v.literal('qr'))),
    message: v.object({ en: v.string(), th: v.string(), zh: v.string() }),
  }),
  partners: v.object({
    types: v.array(v.object({
      id: v.string(), name: v.string(), note: v.string(),
      rates: v.object({ stays: rateValidator, spa: rateValidator, dining: rateValidator }),
    })),
    basis: v.union(v.literal('net'), v.literal('gross')),
    minBooking: v.number(),
    overrides: v.array(v.object({ affiliateId: v.id('marketingAffiliates'), category: categoryValidator, rate: rateValidator })),
  }),
  attribution: v.object({
    clickDays: v.number(),
    order: v.array(claimantValidator),
    conflicts: v.union(v.literal('prepick'), v.literal('review')),
    selfChecks: v.object({ email: v.boolean(), phone: v.boolean(), card: v.boolean() }),
    deviceLimit: v.number(),
    approveAbove: v.number(),
  }),
  payouts: v.object({
    holdDays: v.number(),
    schedule: v.union(v.literal('monthly'), v.literal('biweekly')),
    payday: v.number(),
    minPayout: v.number(),
    carryOver: v.boolean(),
    methods: v.array(v.union(v.literal('promptpay'), v.literal('bank'), v.literal('wise'))),
    withholding: v.array(v.object({
      payee: v.union(v.literal('company'), v.literal('individual'), v.literal('nonresident')),
      bps: v.union(v.number(), v.null()),
      form: v.string(),
    })),
    issue50: v.boolean(),
    resortTaxId: v.string(),
    resortBranch: v.string(),
  }),
  portal: v.object({
    signIn: v.array(v.union(v.literal('line'), v.literal('sms'), v.literal('email'))),
    guestName: v.union(v.literal('masked'), v.literal('first')),
    showDates: v.boolean(),
    showAmounts: v.boolean(),
    destinations: v.array(categoryValidator),
    languages: v.array(language),
    mediaKit: v.boolean(),
    joining: v.union(v.literal('invite'), v.literal('apply')),
  }),
});
export type ProgrammeSettings = Infer<typeof programmeSettingsValidator>;
export type PartnerType = ProgrammeSettings['partners']['types'][number];

const percent = (bps: number): Rate => ({ kind: 'percent', bps });
const OFF: Rate = { kind: 'off' };

/** Version 0: in force until the owner first saves (“defaults in use”). */
export const PROGRAMME_DEFAULTS: ProgrammeSettings = {
  invites: {
    on: true,
    who: 'stayed',
    tier: 'gold',
    offers: [
      { id: 'o-stays', category: 'stays', benefit: { kind: 'fixed', amount: 50_000 }, minimum: { kind: 'nights', nights: 2 } },
      { id: 'o-spa', category: 'spa', benefit: { kind: 'percent', bps: 1500 }, minimum: { kind: 'none' } },
    ],
    bookWithinDays: 30,
    newGuestStrict: true,
    reward: { kind: 'fixed', amount: 50_000 },
    releaseDays: 7,
    validMonths: 12,
    // Checkout can't take credit on a stay yet (canSpendVoucher).
    usableAt: ['spa', 'dining'],
    capPerYear: 10,
    milestones: [{ friends: 3, bonus: 100_000 }],
    channels: ['line', 'whatsapp', 'messenger', 'copy', 'qr'],
    message: {
      en: '{name} invited you to {resort}: {offer}.',
      th: '{name} ชวนคุณมา {resort}: {offer}',
      zh: '{name} 邀请您来 {resort}：{offer}',
    },
  },
  partners: {
    types: [
      { id: 'driver', name: 'Drivers and taxis', note: 'QR in the van', rates: { stays: OFF, spa: percent(1000), dining: OFF } },
      { id: 'desk', name: 'Tour desks and hotels', note: 'Code at the front desk', rates: { stays: percent(500), spa: percent(1000), dining: OFF } },
      { id: 'creator', name: 'Creators', note: 'Link or code', rates: { stays: percent(800), spa: percent(1000), dining: OFF } },
      { id: 'agency', name: 'Agencies', note: 'Monthly invoice', rates: { stays: percent(800), spa: percent(500), dining: OFF } },
    ],
    basis: 'net',
    minBooking: 0,
    overrides: [],
  },
  attribution: {
    clickDays: 30,
    order: ['code', 'partner', 'invite'],
    conflicts: 'prepick',
    // No card fingerprint is recorded yet, so the same-card check stays off.
    selfChecks: { email: true, phone: true, card: false },
    deviceLimit: 3,
    approveAbove: 500_000,
  },
  payouts: {
    holdDays: 14,
    schedule: 'monthly',
    payday: 5,
    minPayout: 50_000,
    carryOver: true,
    methods: ['promptpay', 'bank', 'wise'],
    withholding: [
      { payee: 'company', bps: 300, form: 'ภ.ง.ด.53' },
      { payee: 'individual', bps: null, form: 'ภ.ง.ด.1 · 40(2)' },
      { payee: 'nonresident', bps: 1500, form: 'ภ.ง.ด.54' },
    ],
    issue50: true,
    resortTaxId: '',
    resortBranch: '',
  },
  portal: {
    signIn: ['line', 'sms', 'email'],
    guestName: 'masked',
    showDates: true,
    showAmounts: false,
    destinations: ['stays', 'spa', 'dining'],
    languages: ['en', 'th', 'zh'],
    mediaKit: true,
    joining: 'invite',
  },
};

/* ---------- Setting keys: who edits them and when they apply ---------- */

export const SETTING_KEYS = [
  'invites.on', 'invites.who', 'invites.tier', 'invites.offers', 'invites.bookWithinDays', 'invites.newGuestStrict',
  'invites.reward', 'invites.releaseDays', 'invites.validMonths', 'invites.usableAt', 'invites.capPerYear',
  'invites.milestones', 'invites.channels', 'invites.message',
  'partners.types', 'partners.basis', 'partners.minBooking', 'partners.overrides',
  'attribution.clickDays', 'attribution.order', 'attribution.conflicts', 'attribution.selfChecks',
  'attribution.deviceLimit', 'attribution.approveAbove',
  'payouts.holdDays', 'payouts.schedule', 'payouts.payday', 'payouts.minPayout', 'payouts.carryOver', 'payouts.methods',
  'payouts.withholding', 'payouts.issue50', 'payouts.resortTaxId', 'payouts.resortBranch',
  'portal.signIn', 'portal.guestName', 'portal.showDates', 'portal.showAmounts', 'portal.destinations',
  'portal.languages', 'portal.mediaKit', 'portal.joining',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/**
 * money = 💰 rows: owner only, reason required, may start on a later date.
 * instant = owner only, no reason, effective now.
 * sharing = owner or marketing manager, no reason, effective now.
 */
export type ChangeKind = 'money' | 'instant' | 'sharing';
export const PATH_KIND: Record<SettingKey, ChangeKind> = {
  'invites.on': 'instant', 'invites.who': 'instant', 'invites.tier': 'instant', 'invites.offers': 'money',
  'invites.bookWithinDays': 'instant', 'invites.newGuestStrict': 'instant', 'invites.reward': 'money',
  'invites.releaseDays': 'money', 'invites.validMonths': 'money', 'invites.usableAt': 'money', 'invites.capPerYear': 'money',
  'invites.milestones': 'money', 'invites.channels': 'sharing', 'invites.message': 'sharing',
  'partners.types': 'money', 'partners.basis': 'money', 'partners.minBooking': 'money', 'partners.overrides': 'money',
  'attribution.clickDays': 'money', 'attribution.order': 'money', 'attribution.conflicts': 'instant',
  'attribution.selfChecks': 'instant', 'attribution.deviceLimit': 'sharing', 'attribution.approveAbove': 'money',
  'payouts.holdDays': 'money', 'payouts.schedule': 'money', 'payouts.payday': 'money', 'payouts.minPayout': 'money',
  'payouts.carryOver': 'money', 'payouts.methods': 'instant', 'payouts.withholding': 'money', 'payouts.issue50': 'instant',
  'payouts.resortTaxId': 'instant', 'payouts.resortBranch': 'instant',
  'portal.signIn': 'instant', 'portal.guestName': 'instant', 'portal.showDates': 'instant', 'portal.showAmounts': 'instant',
  'portal.destinations': 'sharing', 'portal.languages': 'sharing', 'portal.mediaKit': 'sharing', 'portal.joining': 'instant',
};

/**
 * Which version applies: sale = frozen on the booking or order when it is made;
 * statement = the version in force when a payout statement closes; display = the current version.
 */
export type FreezeGroup = 'sale' | 'statement' | 'display';
export const FREEZE: Record<SettingKey, FreezeGroup> = {
  'invites.on': 'display', 'invites.who': 'display', 'invites.tier': 'display', 'invites.offers': 'sale',
  'invites.bookWithinDays': 'sale', 'invites.newGuestStrict': 'sale', 'invites.reward': 'sale', 'invites.releaseDays': 'sale',
  'invites.validMonths': 'sale', 'invites.usableAt': 'sale', 'invites.capPerYear': 'sale', 'invites.milestones': 'sale',
  'invites.channels': 'display', 'invites.message': 'display',
  'partners.types': 'sale', 'partners.basis': 'sale', 'partners.minBooking': 'sale', 'partners.overrides': 'sale',
  'attribution.clickDays': 'sale', 'attribution.order': 'sale', 'attribution.conflicts': 'sale', 'attribution.selfChecks': 'sale',
  'attribution.deviceLimit': 'sale', 'attribution.approveAbove': 'sale',
  'payouts.holdDays': 'sale', 'payouts.schedule': 'statement', 'payouts.payday': 'statement', 'payouts.minPayout': 'statement',
  'payouts.carryOver': 'statement', 'payouts.methods': 'display', 'payouts.withholding': 'statement', 'payouts.issue50': 'statement',
  'payouts.resortTaxId': 'statement', 'payouts.resortBranch': 'statement',
  'portal.signIn': 'display', 'portal.guestName': 'display', 'portal.showDates': 'display', 'portal.showAmounts': 'display',
  'portal.destinations': 'display', 'portal.languages': 'display', 'portal.mediaKit': 'display', 'portal.joining': 'display',
};

/** List settings edited one item (one Settings row) at a time; their change paths carry the item key. */
type KeyedItem = { category?: string; id?: string; affiliateId?: string };
const KEYED: Partial<Record<SettingKey, (item: KeyedItem) => string>> = {
  'invites.offers': item => item.category ?? '',
  'partners.types': item => item.id ?? '',
  'partners.overrides': item => `${item.affiliateId}.${item.category}`,
};

/** `invites.offers.stays` → `invites.offers`; unknown paths → null. */
export function settingKeyOf(path: string): SettingKey | null {
  for (const key of SETTING_KEYS) {
    if (path === key && !KEYED[key]) return key;
    if (KEYED[key] && path.startsWith(`${key}.`) && path.length > key.length + 1) return key;
  }
  return null;
}

export function pathKind(path: string): ChangeKind {
  const key = settingKeyOf(path);
  if (!key) throw new Error(`Unknown programme path ${path}`);
  return PATH_KIND[key];
}

export function freezeGroup(path: string): FreezeGroup {
  const key = settingKeyOf(path);
  if (!key) throw new Error(`Unknown programme path ${path}`);
  return FREEZE[key];
}

function section(settings: ProgrammeSettings, key: SettingKey) {
  const [part, field] = key.split('.') as [keyof ProgrammeSettings, string];
  return { part, field, value: (settings[part] as Record<string, unknown>)[field] };
}

/** One change path's value: a whole setting, or one keyed list item (undefined when absent). */
export function getPath(settings: ProgrammeSettings, path: string): unknown {
  const key = settingKeyOf(path);
  if (!key) throw new Error(`Unknown programme path ${path}`);
  const { value } = section(settings, key);
  const keyOf = KEYED[key];
  if (!keyOf) return value;
  const itemKey = path.slice(key.length + 1);
  return (value as KeyedItem[]).find(item => keyOf(item) === itemKey);
}

/** A copy with one path set; for keyed items `undefined` removes the item and a new item is appended. */
export function setPath(settings: ProgrammeSettings, path: string, next: unknown): ProgrammeSettings {
  const key = settingKeyOf(path);
  if (!key) throw new Error(`Unknown programme path ${path}`);
  const { part, field, value } = section(settings, key);
  const keyOf = KEYED[key];
  let replaced: unknown = next;
  if (keyOf) {
    const itemKey = path.slice(key.length + 1);
    const items = value as KeyedItem[];
    const at = items.findIndex(item => keyOf(item) === itemKey);
    if (next === undefined) replaced = items.filter((_, index) => index !== at);
    else if (at < 0) replaced = [...items, next];
    else replaced = items.map((item, index) => (index === at ? next : item));
  }
  return { ...settings, [part]: { ...settings[part], [field]: replaced } } as ProgrammeSettings;
}

function stable(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const sameValue = (a: unknown, b: unknown) => stable(a) === stable(b);

/** Every change path that differs (keyed lists item by item), in settings order. */
export function changedPaths(before: ProgrammeSettings, after: ProgrammeSettings): string[] {
  const paths: string[] = [];
  for (const key of SETTING_KEYS) {
    const keyOf = KEYED[key];
    const b = section(before, key).value;
    const a = section(after, key).value;
    if (!keyOf) {
      if (!sameValue(b, a)) paths.push(key);
      continue;
    }
    const itemKeys = [...new Set([...(b as KeyedItem[]).map(keyOf), ...(a as KeyedItem[]).map(keyOf)])];
    for (const itemKey of itemKeys) {
      const path = `${key}.${itemKey}`;
      if (!sameValue(getPath(before, path), getPath(after, path))) paths.push(path);
    }
  }
  return paths;
}

export type ProgrammeChange = { path: string; before: string; after: string };

/** Path-level changes with readable before → after text (“8%”, “฿500”), and whether any is a 💰 rule. */
export function diffProgramme(before: ProgrammeSettings, after: ProgrammeSettings): { changes: ProgrammeChange[]; money: boolean } {
  const changes = changedPaths(before, after).map(path => ({
    path,
    before: valueText(path, getPath(before, path)),
    after: valueText(path, getPath(after, path)),
  }));
  return { changes, money: changes.some(change => pathKind(change.path) === 'money') };
}

/* ---------- Readable values (History, scheduled rows) ---------- */

const CATEGORY_LABEL: Record<Category, string> = { stays: 'Stays', spa: 'Spa', dining: 'Dining' };
const FIRST: Record<Category, string> = { stays: 'a first stay', spa: 'a first spa visit', dining: 'a first meal' };
const CHANNEL: Record<string, string> = { line: 'LINE', whatsapp: 'WhatsApp', messenger: 'Messenger', copy: 'Copy link', qr: 'QR code' };
const METHOD: Record<string, string> = { promptpay: 'PromptPay', bank: 'Bank transfer', wise: 'Wise' };
const SIGN_IN: Record<string, string> = { line: 'LINE', sms: 'SMS code', email: 'Email link' };
const LANGUAGE: Record<string, string> = { en: 'English', th: 'ไทย', zh: '中文' };
const CLAIMANT: Record<Claimant, string> = { code: 'code', partner: 'partner link', invite: 'guest invite' };
const PAYEE: Record<string, string> = { company: 'Thai company', individual: 'Thai individual', nonresident: 'Non-resident' };

function grouped(n: number) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
/** ฿500 · ฿1,250.50 */
export function bahtText(satang: number) {
  const sign = satang < 0 ? '-' : '';
  const abs = Math.abs(satang);
  const whole = Math.floor(abs / 100);
  const cents = abs % 100;
  return `${sign}฿${grouped(whole)}${cents ? `.${String(cents).padStart(2, '0')}` : ''}`;
}
/** 1500 → 15% · 50 → 0.5% */
export const percentText = (bps: number) => `${bps / 100}%`;
const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** A fixed rate is paid once per sale (shared/referralLedger expectedFor), so it reads “a sale”. */
export function rateText(rate: Rate) {
  if (rate.kind === 'off') return 'No commission';
  return rate.kind === 'percent' ? percentText(rate.bps) : `${bahtText(rate.amount)} a sale`;
}

/** “฿500 off a first stay of 2+ nights” · “15% off a first spa visit”. */
export function offerText(offer: FriendOffer) {
  const amount = offer.benefit.kind === 'fixed' ? bahtText(offer.benefit.amount) : percentText(offer.benefit.bps);
  const min = offer.minimum.kind === 'nights' ? ` of ${offer.minimum.nights}+ nights`
    : offer.minimum.kind === 'spend' ? ` over ${bahtText(offer.minimum.amount)}` : '';
  return `${amount} off ${FIRST[offer.category]}${min}`;
}

function ratesText(rates: PartnerType['rates']) {
  const on = CATEGORIES.filter(category => rates[category].kind !== 'off');
  if (!on.length) return 'No commission';
  const text = on.map(category => `${CATEGORY_LABEL[category]} ${rateText(rates[category])}`).join(' · ');
  // A sale over several fixed-rate categories pays only the highest fixed amount, once.
  const fixed = on.filter(category => rates[category].kind === 'fixed').length;
  return fixed > 1 ? `${text} (one fixed amount a sale: the highest)` : text;
}

export function valueText(path: string, value: unknown): string {
  const key = settingKeyOf(path);
  if (value === undefined) return key === 'partners.overrides' ? "Type's rate" : 'None';
  switch (key) {
    case 'invites.on': case 'invites.newGuestStrict': case 'payouts.issue50': case 'portal.mediaKit':
      return key === 'invites.newGuestStrict' ? (value ? 'No booking, no record' : 'No booking') : value ? 'On' : 'Off';
    case 'invites.who': return value === 'stayed' ? 'Completed stay' : value === 'members' ? 'Members' : 'Tier';
    case 'invites.tier': return `${String(value).charAt(0).toUpperCase()}${String(value).slice(1)}+`;
    case 'invites.offers': return offerText(value as FriendOffer);
    case 'invites.bookWithinDays': case 'invites.releaseDays': case 'attribution.clickDays': case 'payouts.holdDays':
      return days(value as number);
    case 'invites.reward': {
      const reward = value as ProgrammeSettings['invites']['reward'];
      return reward.kind === 'fixed' ? `${bahtText(reward.amount)} credit` : `${percentText(reward.bps)} of spend`;
    }
    case 'invites.validMonths': return `${value as number} months`;
    case 'invites.usableAt': case 'portal.destinations':
      return (value as Category[]).map(category => CATEGORY_LABEL[category]).join(', ') || 'None';
    case 'invites.capPerYear': return `${value as number} a year`;
    case 'invites.milestones': {
      const list = value as ProgrammeSettings['invites']['milestones'];
      return list.length ? list.map(m => `${m.friends} friends → ${bahtText(m.bonus)}`).join(', ') : 'None';
    }
    case 'invites.channels': return (value as string[]).map(c => CHANNEL[c] ?? c).join(', ');
    case 'invites.message': return (value as ProgrammeSettings['invites']['message']).en;
    case 'partners.types': {
      const type = value as PartnerType;
      return `${type.name}: ${ratesText(type.rates)}`;
    }
    case 'partners.basis': return value === 'net' ? 'Net (before VAT)' : 'Gross (VAT included)';
    case 'partners.minBooking': return value ? bahtText(value as number) : 'None';
    case 'partners.overrides': {
      const override = value as ProgrammeSettings['partners']['overrides'][number];
      return `${CATEGORY_LABEL[override.category]} ${rateText(override.rate)}`;
    }
    case 'attribution.order': return (value as Claimant[]).map(c => CLAIMANT[c]).join(' → ');
    case 'attribution.conflicts': return value === 'prepick' ? 'Pre-pick' : 'Always review';
    case 'attribution.selfChecks': {
      const checks = value as ProgrammeSettings['attribution']['selfChecks'];
      return (['email', 'phone', 'card'] as const).filter(k => checks[k]).join(', ') || 'Off';
    }
    case 'attribution.deviceLimit': return `${value as number} a week`;
    case 'attribution.approveAbove': case 'payouts.minPayout': return bahtText(value as number);
    case 'payouts.schedule': return value === 'monthly' ? 'Monthly' : 'Every two weeks';
    case 'payouts.payday': return `${ordinal(value as number)} of the month`;
    case 'payouts.carryOver': return value ? 'Carry over' : 'Wait';
    case 'payouts.methods': return (value as string[]).map(m => METHOD[m] ?? m).join(', ');
    case 'payouts.withholding':
      return (value as ProgrammeSettings['payouts']['withholding'])
        .map(w => `${PAYEE[w.payee] ?? w.payee} ${w.bps === null ? 'progressive' : percentText(w.bps)} (${w.form})`).join(', ');
    case 'payouts.resortTaxId': case 'payouts.resortBranch': return (value as string) || 'Not set';
    case 'portal.signIn': return (value as string[]).map(s => SIGN_IN[s] ?? s).join(', ');
    case 'portal.guestName': return value === 'masked' ? 'First letter' : 'First name';
    case 'portal.showDates': case 'portal.showAmounts': return value ? 'Shown' : 'Hidden';
    case 'portal.languages': return (value as string[]).map(l => LANGUAGE[l] ?? l).join(', ');
    case 'portal.joining': return value === 'invite' ? 'Invite only' : 'Apply form';
    default: return typeof value === 'string' ? value : JSON.stringify(value);
  }
}

/* ---------- Validation ---------- */

const PLACEHOLDERS = new Set(['name', 'offer', 'resort', 'link']);
const isInt = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
const steps = (n: number, step: number) => n % step === 0;
const unique = (items: readonly unknown[]) => new Set(items).size === items.length;

/** A 13-digit Thai tax ID with a valid check digit (dashes and spaces ignored). */
export function validThaiTaxId(text: string) {
  const digits = text.replace(/[\s-]/g, '');
  if (!/^\d{13}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(digits[12]);
}

function rateProblem(rate: Rate, label: string): string | null {
  if (rate.kind === 'percent' && !(isInt(rate.bps, 50, 3000) && steps(rate.bps, 50))) return `${label}: a percent rate is 0.5–30% in 0.5% steps.`;
  if (rate.kind === 'fixed' && !isInt(rate.amount, 5_000, 500_000)) return `${label}: a fixed rate is ฿50–5,000 a sale.`;
  return null;
}

/** User-facing English problems with a whole settings document; empty when valid. */
export function programmeProblems(s: ProgrammeSettings): string[] {
  const problems: string[] = [];
  const check = (ok: boolean, message: string) => {
    if (!ok) problems.push(message);
  };
  const inv = s.invites;
  check(unique(inv.offers.map(o => o.id)) && inv.offers.every(o => o.id.trim().length > 0 && o.id.length <= 40), 'Each friend offer needs its own id.');
  check(unique(inv.offers.map(o => o.category)), 'Add at most one friend offer per category.');
  for (const offer of inv.offers) {
    const label = `Friend offer · ${CATEGORY_LABEL[offer.category]}`;
    if (offer.benefit.kind === 'fixed') check(isInt(offer.benefit.amount, 10_000, 500_000) && steps(offer.benefit.amount, 10_000), `${label}: a fixed amount is ฿100–5,000 in ฿100 steps.`);
    else check(isInt(offer.benefit.bps, 100, 5000) && steps(offer.benefit.bps, 100), `${label}: a percent is 1–50% in whole percent.`);
    if (offer.minimum.kind === 'nights') {
      check(offer.category === 'stays', `${label}: a minimum number of nights applies to stays only.`);
      check(isInt(offer.minimum.nights, 1, 14), `${label}: the minimum stay is 1–14 nights.`);
    }
    if (offer.minimum.kind === 'spend') check(isInt(offer.minimum.amount, 50_000, 5_000_000), `${label}: the minimum spend is ฿500–50,000.`);
  }
  check(isInt(inv.bookWithinDays, 1, 90), 'Friend books within: 1–90 days.');
  if (inv.reward.kind === 'fixed') check(isInt(inv.reward.amount, 0, 500_000) && steps(inv.reward.amount, 10_000), "Inviter's reward: a fixed credit is ฿0–5,000 in ฿100 steps.");
  else check(isInt(inv.reward.bps, 100, 3000), "Inviter's reward: a percent is 1–30% of the friend's first spend.");
  check(isInt(inv.releaseDays, 0, 60), "Inviter's reward is released 0–60 days after the stay or treatment.");
  check(isInt(inv.validMonths, 1, 36), 'Credit is valid for 1–36 months.');
  check(inv.usableAt.length > 0 && unique(inv.usableAt), 'Choose where credit can be used: spa, dining or both.');
  check(!inv.usableAt.includes('stays'), "Credit can't pay stays yet: checkout can't take credit on a stay.");
  check(isInt(inv.capPerYear, 1, 50), 'Yearly cap: 1–50 rewards per guest.');
  check(inv.milestones.length <= 5, 'Add at most 5 milestone bonuses.');
  check(unique(inv.milestones.map(m => m.friends)), 'Each milestone needs a different number of friends.');
  for (const m of inv.milestones) {
    check(isInt(m.friends, 2, 50), 'A milestone is reached at 2–50 friends.');
    check(isInt(m.bonus, 10_000, 1_000_000), 'A milestone bonus is ฿100–10,000.');
  }
  check(inv.channels.length > 0 && unique(inv.channels), 'Choose at least one share button.');
  for (const [lang, text] of Object.entries(inv.message)) {
    const trimmed = text.trim();
    check(trimmed.length >= 1 && text.length <= 280, `Share message (${lang}): 1–280 characters.`);
    const unknown = [...text.matchAll(/\{([^}]*)\}/g)].map(match => match[1]).filter(name => !PLACEHOLDERS.has(name));
    check(unknown.length === 0, `Share message (${lang}): only {name}, {offer}, {resort} and {link} can be filled in.`);
  }

  const par = s.partners;
  check(par.types.length <= 12, 'Add at most 12 partner types.');
  check(unique(par.types.map(t => t.id)), 'Each partner type needs its own id.');
  for (const type of par.types) {
    check(/^[a-z0-9][a-z0-9-]{0,39}$/.test(type.id), 'A partner type id is 1–40 lowercase letters, digits or dashes.');
    check(type.name.trim().length >= 1 && type.name.length <= 40, 'A partner type name is 1–40 characters.');
    check(type.note.length <= 60, 'A partner type note is at most 60 characters.');
    for (const category of CATEGORIES) {
      const problem = rateProblem(type.rates[category], `${type.name || type.id} · ${CATEGORY_LABEL[category]}`);
      if (problem) problems.push(problem);
    }
  }
  check(isInt(par.minBooking, 0, 2_000_000) && steps(par.minBooking, 50_000), 'Minimum booking value: ฿0–20,000 in ฿500 steps.');
  check(unique(par.overrides.map(o => `${o.affiliateId}.${o.category}`)), 'A partner has at most one own rate per category.');
  for (const override of par.overrides) {
    check(CATEGORIES.includes(override.category), 'An own rate must name stays, spa or dining.');
    const problem = rateProblem(override.rate, `Own rate · ${CATEGORY_LABEL[override.category] ?? override.category}`);
    if (problem) problems.push(problem);
  }

  const att = s.attribution;
  check(isInt(att.clickDays, 1, Math.min(90, RAW_MARKETING_RETENTION_DAYS)), `Click window: 1–${Math.min(90, RAW_MARKETING_RETENTION_DAYS)} days.`);
  check(att.order.length === 3 && unique(att.order), 'Order code, partner link and guest invite, each once.');
  check(!att.selfChecks.card, "The same-card check isn't available: card fingerprints aren't recorded yet.");
  check(isInt(att.deviceLimit, 1, 20), 'Busy device: 1–20 bookings a week.');
  check(isInt(att.approveAbove, 50_000, 5_000_000) && steps(att.approveAbove, 50_000), 'Approve by hand above: ฿500–50,000 in ฿500 steps.');

  const pay = s.payouts;
  check(isInt(pay.holdDays, 0, 60), 'Hold: 0–60 days after the stay or treatment.');
  check(isInt(pay.payday, 1, 28), 'Payday: day 1–28 of the month.');
  check(isInt(pay.minPayout, 0, 1_000_000) && steps(pay.minPayout, 10_000), 'Minimum payout: ฿0–10,000 in ฿100 steps.');
  check(pay.methods.length > 0 && unique(pay.methods), 'Choose at least one payout method.');
  const payees = pay.withholding.map(w => w.payee);
  check(payees.length === 3 && unique(payees), 'Withholding tax needs one row each for Thai company, Thai individual and non-resident.');
  for (const row of pay.withholding) {
    if (row.payee === 'individual') check(row.bps === null, "Thai individual withholding is progressive (40(2)); finance enters it per statement.");
    else check(row.bps !== null && isInt(row.bps, 0, 3000), `${PAYEE[row.payee]} withholding: 0–30%.`);
    check(row.form.trim().length >= 1 && row.form.length <= 40, 'Each withholding row names its form (1–40 characters).');
  }
  check(pay.resortTaxId === '' || validThaiTaxId(pay.resortTaxId), "The resort's tax ID is 13 digits with a valid check digit.");
  check(pay.resortBranch === '' || pay.resortBranch === 'Head office (00000)' || /^\d{5}$/.test(pay.resortBranch), 'Branch: “Head office (00000)” or a 5-digit branch number.');

  const portal = s.portal;
  check(portal.signIn.length > 0 && unique(portal.signIn), 'Choose at least one partner sign-in.');
  check(portal.destinations.length > 0 && unique(portal.destinations), 'Choose at least one link destination.');
  check(portal.languages.length > 0 && unique(portal.languages), 'Choose at least one language.');
  check(portal.joining === 'invite', "Joining by a public apply form isn't available yet: partners join by invite.");
  return problems;
}

/* ---------- Money ---------- */

/** A partner's rate: their own rate for the category when the owner set one, else their type's, else off. */
export function rateFor(
  settings: ProgrammeSettings,
  partner: { affiliateId?: string; partnerType?: string },
  category: Category,
): Rate {
  const own = partner.affiliateId
    ? settings.partners.overrides.find(o => o.affiliateId === partner.affiliateId && o.category === category)
    : undefined;
  if (own) return own.rate;
  return settings.partners.types.find(t => t.id === partner.partnerType)?.rates[category] ?? OFF;
}

/** Commission on one category part of a sale: bps of its basis, or the fixed amount (paid once per sale: expectedFor). */
export function commissionFor(rate: Rate, basisAmount: number): number {
  if (rate.kind === 'off' || basisAmount <= 0) return 0;
  return rate.kind === 'percent' ? percentageOf(basisAmount, rate.bps) : rate.amount;
}

/** The inviting guest's reward for the friend's first sale. */
export function rewardFor(settings: ProgrammeSettings, basisAmount: number): number {
  if (basisAmount <= 0) return 0;
  const reward = settings.invites.reward;
  return reward.kind === 'fixed' ? reward.amount : percentageOf(basisAmount, reward.bps);
}

/** The friend's offer in one category, if the owner set one. */
export function offerFor(settings: ProgrammeSettings, category: Category): FriendOffer | undefined {
  return settings.invites.offers.find(offer => offer.category === category);
}
