import { v, type Infer } from 'convex/values';
import type { Stage } from './referralLedger';
import { CATEGORIES, rateFor, type Category, type ProgrammeSettings } from './referralProgram';
import { serviceRangeFingerprint as fingerprint } from './serviceRange';

/**
 * The partner portal's pure rules. How a referral's stage reads to a partner, how a
 * guest's name is masked (server-side, before anything leaves Convex), and which link a destination
 * and page language make. No ctx, no data reads.
 */

/** A referral as the partner sees it. `booked`: the stay or treatment hasn't happened yet. */
export const portalStage = v.union(
  v.literal('booked'), v.literal('checking'), v.literal('on_hold'), v.literal('payable'), v.literal('paid'),
  v.literal('reversed'), v.literal('none'),
);
export type PortalStage = Infer<typeof portalStage>;

const STAGE: Record<Stage, PortalStage> = {
  tracked: 'booked', review: 'checking', on_hold: 'on_hold', payable: 'payable', paid: 'paid', void: 'reversed', tracked_only: 'none',
};
export const portalStageOf = (stage: Stage): PortalStage => STAGE[stage];

/** The customers filter: `waiting` is everything not yet payable (booked, resort checking, on hold). */
export const portalFilter = v.union(v.literal('all'), v.literal('waiting'), v.literal('payable'), v.literal('paid'));
export type PortalFilter = Infer<typeof portalFilter>;
const FILTER: Record<Exclude<PortalFilter, 'all'>, readonly Stage[]> = {
  waiting: ['tracked', 'review', 'on_hold'], payable: ['payable'], paid: ['paid'],
};
export const inPortalFilter = (stage: Stage, filter: PortalFilter) => filter === 'all' || FILTER[filter].includes(stage);

/** Titles a guest name may start with; never shown as the "first name". */
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'นาย', 'นาง', 'นางสาว', 'น.ส.', 'คุณ', 'ด.ช.', 'ด.ญ.']);
/** A Thai title typed onto the name ("นายสมชาย"); taken off only when a consonant or leading vowel follows ("คุณากร" stays). */
const GLUED_TITLE = /^(นางสาว|นาง|นาย|น\.ส\.|คุณ|ด\.[ชญ]\.)(?=[ก-ฮเแโใไ])/;
/** Family name first (Chinese, Japanese, Korean) or "Surname, Given": the first word may be the surname. */
const FAMILY_FIRST = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul},]/u;
/** Thai vowels written before their consonant; the masked letter is the consonant. */
const LEADING_VOWEL = /^[เแโใไ]/;

/** The name's first word after any title, or null when the name is empty. */
function leadWord(name: string): string | null {
  const first = name.trim().split(/\s+/).find(word => !TITLES.has(word.toLowerCase().replace(/\.$/, '')) && !TITLES.has(word.toLowerCase()));
  return first ? first.replace(GLUED_TITLE, '') : null;
}

/** The first name only (no title, never a surname), or null when the name is empty or may start with the surname. */
export function firstNameOf(name: string): string | null {
  const first = leadWord(name);
  return first && !FAMILY_FIRST.test(first) ? first : null;
}

/**
 * "ส***" (masked, the default) or the first name (`first`), from the guest's full name. A name that may
 * start with the surname (王小明, "Jaidee, Somchai") is masked in either mode.
 */
export function maskGuestName(name: string, mode: 'masked' | 'first'): string | null {
  const word = leadWord(name);
  if (!word) return null;
  const first = mode === 'first' ? firstNameOf(name) : null;
  return first ?? `${Array.from(word.replace(LEADING_VOWEL, '') || word)[0]}***`;
}

/** What a referral was for, without the guest: a stay or the main treatment of an order. */
export const portalService = v.union(
  v.object({ kind: v.literal('stay'), name: v.string(), nights: v.number() }),
  v.object({ kind: v.literal('service'), name: v.string(), minutes: v.union(v.number(), v.null()), more: v.number() }),
  v.object({ kind: v.literal('other') }),
);
export type PortalService = Infer<typeof portalService>;

/* ---------- Links a partner makes ---------- */

export const PORTAL_DESTINATIONS = ['stays', 'spa', 'dining', 'home'] as const;
export type PortalDestination = (typeof PORTAL_DESTINATIONS)[number];
export const portalDestination = v.union(v.literal('stays'), v.literal('spa'), v.literal('dining'), v.literal('home'));
export const portalLanguage = v.union(v.literal('en'), v.literal('th'), v.literal('zh'));
export type PortalLanguage = Infer<typeof portalLanguage>;

type LinkDestination =
  | { kind: 'home' } | { kind: 'booking'; propertySlug?: string } | { kind: 'villa'; propertySlug: string }
  | { kind: 'experiences' } | { kind: 'services' } | { kind: 'chat' };

/** Stays open booking, spa the spa menu; dining opens experiences until a dining page exists. */
export function linkDestinationOf(destination: PortalDestination): LinkDestination {
  if (destination === 'stays') return { kind: 'booking' };
  if (destination === 'spa') return { kind: 'services' };
  if (destination === 'dining') return { kind: 'experiences' };
  return { kind: 'home' };
}

/** The portal destination a stored link opens, or null for a link the portal doesn't make (a villa, chat). */
export function portalDestinationOf(destination: LinkDestination): PortalDestination | null {
  if (destination.kind === 'booking') return destination.propertySlug ? null : 'stays';
  if (destination.kind === 'services') return 'spa';
  if (destination.kind === 'experiences') return 'dining';
  if (destination.kind === 'home') return 'home';
  return null;
}

/** The site locale a page language opens in (marketing links use the site's locale codes). */
export const MARKETING_LOCALE: Record<PortalLanguage, string> = { en: 'en', th: 'th', 'zh': 'zh-CN' };
export function portalLanguageOf(locale: string | undefined): PortalLanguage | null {
  if (locale === undefined) return null;
  return (Object.keys(MARKETING_LOCALE) as PortalLanguage[]).find(language => MARKETING_LOCALE[language] === locale) ?? null;
}

/** Link slugs are at most 32 characters with the `r/` prefix. */
const SLUG_MAX = 32;

/**
 * `r/<partner>-<destination>[-<language>]`, with the partner part shortened to fit; a later `attempt`
 * (2, 3, …) adds `-2` so a taken slug never blocks the partner.
 */
export function portalLinkSlug(partnerSlug: string, destination: PortalDestination, language: PortalLanguage | null, attempt = 1) {
  const tail = `-${destination}${language ? `-${language}` : ''}${attempt > 1 ? `-${attempt}` : ''}`;
  const room = SLUG_MAX - 'r/'.length - tail.length;
  const head = partnerSlug.slice(0, room).replace(/-+$/, '');
  return `r/${head}${tail}`;
}

/** Destinations shown as a commission category (home has none). */
export const destinationCategory = (destination: PortalDestination): Category | null => (destination === 'home' ? null : destination);

/* ---------- Terms a partner accepts ---------- */

/** Object keys in a fixed order, so the same settings always give the same text. */
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value !== null && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]))
    : value;

/**
 * What a partner agrees to, as a short stable digest: their own rates, how commission is worked out
 * (basis, minimum booking), the click window and claim order, the hold, payday, minimum payout, payout
 * methods and withholding, and what the portal shows them. A programme save that changes none of these
 * (a share message, the busy-device limit, another partner type's rate) keeps the digest, so partners
 * aren't asked to accept again.
 */
export function partnerTermsDigest(settings: ProgrammeSettings, partner: { affiliateId: string; partnerType?: string }): string {
  const { partners, attribution, payouts, portal } = settings;
  const terms = {
    rates: CATEGORIES.map(category => rateFor(settings, partner, category)),
    basis: partners.basis, minBooking: partners.minBooking,
    clickDays: attribution.clickDays, order: attribution.order,
    holdDays: payouts.holdDays, schedule: payouts.schedule, payday: payouts.payday, minPayout: payouts.minPayout,
    methods: [...payouts.methods].sort(),
    withholding: [...payouts.withholding].sort((a, b) => a.payee.localeCompare(b.payee)),
    portal: { guestName: portal.guestName, showDates: portal.showDates, showAmounts: portal.showAmounts },
  };
  return `t1.${fingerprint(JSON.stringify(canonical(terms)))}`;
}

/** An id for something the portal lists that can't be traced back to the referral (or joined across lists). */
export const opaqueId = (scope: string, id: string) => fingerprint(`${scope}:${id}`);
