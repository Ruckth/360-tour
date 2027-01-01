import { v, type Infer } from 'convex/values';
import { consentChannel, CONSENT_CHANNELS, type ConsentChannel } from './customerConsent';
import type { CustomerLens } from './customerLens';
import { tierValidator, type Tier } from './customerValue';

/**
 * Customers directory filters (Customers redesign PR 3): pure rules the server and the browser share.
 * Tags (has any / has all), tiers, has unpaid, birthday in a month and marketing consent combine with
 * the view the list shows (All, Archived, In house, Arriving, Lapsed, VIP and the sorted All views).
 */

/** Index rows one filtered page may read (pos/private/customerDirectory); the list says when it stopped there. */
export const FILTER_SCAN = 300;
/** Search hits a search with filters checks. */
export const SEARCH_CHECKED = 50;

/** Tags one filter may combine: each is its own index range (merged for "has any"). */
export const FILTER_TAGS_MAX = 10;

export const TAG_MODES = ['any', 'all'] as const;
export type TagMode = (typeof TAG_MODES)[number];

/** Highest first, as staff read them; `none` is "No tier". */
export const FILTER_TIERS: readonly Tier[] = ['platinum', 'gold', 'silver', 'bronze', 'none'];

export const directoryFiltersValidator = v.object({
	tags: v.optional(v.array(v.id('customerTags'))),
	tagMode: v.optional(v.union(v.literal('any'), v.literal('all'))),
	tiers: v.optional(v.array(tierValidator)),
	/** Has a bill that still owes money (the To chase row's count of unpaid bills). */
	unpaid: v.optional(v.boolean()),
	/** 1–12: the birthday (`MM-DD`) falls in this month. */
	birthdayMonth: v.optional(v.number()),
	/** Agreed to marketing on every one of these channels. */
	consent: v.optional(v.array(consentChannel)),
});
export type DirectoryFilters = Infer<typeof directoryFiltersValidator>;

/** The views a directory list can show; `all` and `archived` list customers newest first. */
export type DirectoryScope = 'all' | 'archived' | 'inHouse' | 'arriving' | 'lapsed' | 'vip' | 'byLastStay' | 'bySpend';

/** Whether any filter is set (no filters: the list reads exactly as it did before filters existed). */
export function hasFilters(filters: DirectoryFilters | undefined): filters is DirectoryFilters {
	if (!filters) return false;
	return Boolean(filters.tags?.length || filters.tiers?.length || filters.unpaid || filters.birthdayMonth !== undefined || filters.consent?.length);
}

/** The filter's own mistakes, in words that say what to fix; null when it is well formed. */
export function filterProblem(filters: DirectoryFilters): string | null {
	if ((filters.tags?.length ?? 0) > FILTER_TAGS_MAX) return `Filter by at most ${FILTER_TAGS_MAX} tags.`;
	if (new Set(filters.tags).size !== (filters.tags?.length ?? 0)) return 'Choose each tag once.';
	// The validator checks each value; a repeated tier or channel (or more than there are) is a malformed link.
	if (new Set(filters.tiers).size !== (filters.tiers?.length ?? 0)) return 'Choose each tier once.';
	if (new Set(filters.consent).size !== (filters.consent?.length ?? 0)) return 'Choose each consent channel once.';
	if (filters.birthdayMonth !== undefined && (!Number.isInteger(filters.birthdayMonth) || filters.birthdayMonth < 1 || filters.birthdayMonth > 12)) return 'Choose a birthday month from 1 to 12.';
	return null;
}

/**
 * Why this viewer may not ask for this list, or null. The lens decides: tags need tagsView, consent
 * needs consent, Has unpaid and the spend sort need money, VIP needs finance. The browser never offers
 * these (cleanFilters), so a refusal means an old link or a changed role.
 */
export function filterRefusal(lens: CustomerLens, filters: DirectoryFilters | undefined, scope: DirectoryScope): string | null {
	if (scope === 'vip' && !lens.finance) return 'The VIP view needs finance access.';
	if (scope === 'bySpend' && !lens.money) return 'Sorting by spend needs access to customer money.';
	if (!filters) return null;
	if (filters.unpaid && !lens.money) return 'The Has unpaid filter needs access to customer money.';
	if (filters.tags?.length && !lens.tagsView) return 'Filtering by tag needs access to customer tags.';
	if (filters.consent?.length && !lens.consent) return 'Filtering by consent needs access to customer consent.';
	return null;
}

/** The filters this viewer may use: forbidden ones are dropped (a shared link is cleaned, not refused). */
export function cleanFilters(lens: Pick<CustomerLens, 'money' | 'tagsView' | 'consent'> | null, filters: DirectoryFilters): DirectoryFilters {
	const tags = lens?.tagsView ? filters.tags : undefined;
	return {
		...(tags?.length ? { tags, ...(filters.tagMode === 'all' && tags.length > 1 ? { tagMode: 'all' as const } : {}) } : {}),
		...(filters.tiers?.length ? { tiers: filters.tiers } : {}),
		...(filters.unpaid && lens?.money ? { unpaid: true } : {}),
		...(filters.birthdayMonth !== undefined ? { birthdayMonth: filters.birthdayMonth } : {}),
		...(filters.consent?.length && lens?.consent ? { consent: filters.consent } : {}),
	};
}

/**
 * Where a filtered list starts reading. Newest-first lists (All, Archived) with a tag filter start from
 * the tags' links (one tag's links, or several merged for "has any"; for "has all", the tag with the
 * fewest customers), so they list the most recently tagged first. Every other list keeps its own order
 * and starts from its own range, checking the tags row by row: In house and Arriving are already
 * narrow, and Lapsed, VIP and the sorted views would lose the order staff chose.
 */
export function filterSource(scope: DirectoryScope, filters: DirectoryFilters | undefined): 'tags' | 'range' {
	return filters?.tags?.length && (scope === 'all' || scope === 'archived') ? 'tags' : 'range';
}

/** A birthday (`MM-DD`) in this month (1–12). */
export function birthdayInMonth(birthday: string | undefined, month: number) {
	return birthday?.slice(0, 2) === String(month).padStart(2, '0');
}

/** "Has any": at least one of the tags; "has all": every one. */
export function tagsMatch(has: ReadonlySet<string>, tags: readonly string[], mode: TagMode | undefined) {
	return mode === 'all' ? tags.every(tag => has.has(tag)) : tags.some(tag => has.has(tag));
}

export function isConsentChannel(value: string): value is ConsentChannel {
	return (CONSENT_CHANNELS as readonly string[]).includes(value);
}

export function isFilterTier(value: string): value is Tier {
	return (FILTER_TIERS as readonly string[]).includes(value);
}

/** "Not back in" 3, 6 or 12 months, in days without a visit and with nothing booked. 12 is the directory's old "Lapsed". */
export const QUIET_DAYS = { 3: 90, 6: 180, 12: 365 } as const;
export type QuietMonths = keyof typeof QUIET_DAYS;
